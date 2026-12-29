// JSON / XML 扁平树解析与检索专用 Web Worker（单例复用，空闲零唤醒）。
// 核心数据结构：前序 DFS 紧凑结构数组（SoA），天然满足 parent < child 不变量，
// 因而过滤检索只需单次逆序线性扫描（零递归栈、零 DOM 阻塞）。
(function(){
  'use strict';

  const KIND_OBJ = 0;
  const KIND_ARR = 1;
  const KIND_STR = 2;
  const KIND_NUM = 3;
  const KIND_BOOL = 4;
  const KIND_NULL = 5;
  const KIND_XML_EL = 6;
  const KIND_XML_TEXT = 7;

  const FLAG_ARR_ITEM = 1;

  const MAX_CACHED_TREES = 4;
  const _trees = new Map();
  let _treeSeq = 0;

  function cacheTree(entry){
    const tid = 't' + (++_treeSeq);
    _trees.set(tid, entry);
    while(_trees.size > MAX_CACHED_TREES){
      const k0 = _trees.keys().next().value;
      if(k0 === undefined) break;
      _trees.delete(k0);
    }
    return tid;
  }

  function stripBomHead(s){
    if(s.charCodeAt(0) === 0xFEFF) return s.slice(1);
    return s;
  }

  // ---------- JSON 扁平化（迭代前序 DFS，彻底规避深层嵌套递归爆栈） ----------
  function flattenJson(root){
    const parents = [];
    const depths = [];
    const kinds = [];
    const flags = [];
    const counts = [];
    const firstChildren = [];
    const nextSiblings = [];
    const keys = [];
    const vals = [];

    // 显式栈帧：{ parent, depth, key, isArrItem, val, prevChildTracker }
    // 为保证前序编号且正确串联 nextSibling，记录每个父节点的 lastChild。
    const lastChild = [];

    function pushNode(parent, depth, key, isArrItem, val){
      const id = parents.length;
      parents.push(parent);
      depths.push(depth > 65535 ? 65535 : depth);
      flags.push(isArrItem ? FLAG_ARR_ITEM : 0);
      firstChildren.push(-1);
      nextSiblings.push(-1);
      lastChild.push(-1);
      keys.push(key);

      if(parent >= 0){
        if(firstChildren[parent] === -1){
          firstChildren[parent] = id;
        } else {
          nextSiblings[lastChild[parent]] = id;
        }
        lastChild[parent] = id;
      }

      if(val === null){
        kinds.push(KIND_NULL);
        counts.push(0);
        vals.push(null);
        return { id, isContainer: false };
      }
      const tp = typeof val;
      if(tp === 'string'){
        kinds.push(KIND_STR);
        counts.push(0);
        vals.push(val);
        return { id, isContainer: false };
      }
      if(tp === 'number'){
        kinds.push(KIND_NUM);
        counts.push(0);
        vals.push(val);
        return { id, isContainer: false };
      }
      if(tp === 'boolean'){
        kinds.push(KIND_BOOL);
        counts.push(0);
        vals.push(val);
        return { id, isContainer: false };
      }
      if(Array.isArray(val)){
        kinds.push(KIND_ARR);
        counts.push(val.length);
        vals.push(null);
        return { id, isContainer: true, isArr: true };
      }
      const ks = Object.keys(val);
      kinds.push(KIND_OBJ);
      counts.push(ks.length);
      vals.push(null);
      return { id, isContainer: true, isArr: false, objKeys: ks };
    }

    const stack = [{ parent: -1, depth: 0, key: null, isArrItem: false, val: root }];
    while(stack.length){
      const cur = stack.pop();
      const info = pushNode(cur.parent, cur.depth, cur.key, cur.isArrItem, cur.val);
      if(info.isContainer){
        const nextDepth = cur.depth + 1;
        if(info.isArr){
          const arr = cur.val;
          for(let i = arr.length - 1; i >= 0; i--){
            stack.push({ parent: info.id, depth: nextDepth, key: i, isArrItem: true, val: arr[i] });
          }
        } else {
          const obj = cur.val;
          const ks = info.objKeys;
          for(let i = ks.length - 1; i >= 0; i--){
            const k = ks[i];
            stack.push({ parent: info.id, depth: nextDepth, key: k, isArrItem: false, val: obj[k] });
          }
        }
      }
    }

    const n = parents.length;
    return {
      format: 'json',
      n,
      parent: Int32Array.from(parents),
      depth: Uint16Array.from(depths),
      kind: Uint8Array.from(kinds),
      flags: Uint8Array.from(flags),
      count: Int32Array.from(counts),
      firstChild: Int32Array.from(firstChildren),
      nextSibling: Int32Array.from(nextSiblings),
      keys,
      vals,
      attrs: null,
      rss: null,
    };
  }

  // ---------- 轻量纯 JS XML 解析与扁平化（严格标签配对校验，异常则回退主线程 DOMParser） ----------
  function decodeXmlEntities(s){
    if(!s || s.indexOf('&') < 0) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, function(m, code){
      if(code === 'lt') return '<';
      if(code === 'gt') return '>';
      if(code === 'amp') return '&';
      if(code === 'quot') return '"';
      if(code === 'apos') return "'";
      if(code.charAt(0) === '#'){
        const cp = code.charAt(1) === 'x' || code.charAt(1) === 'X'
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
        if(isFinite(cp) && cp >= 0 && cp <= 0x10FFFF){
          try{ return String.fromCodePoint(cp); }catch(_e){}
        }
      }
      return m;
    });
  }

  function parseXmlToFlat(rawStr){
    const s = stripBomHead(String(rawStr || ''));
    const len = s.length;
    let i = 0;

    function skipWs(){
      while(i < len){
        const c = s.charCodeAt(i);
        if(c === 32 || c === 9 || c === 10 || c === 13) i++;
        else break;
      }
    }

    // 临时树节点：{ tag, attrs, children, texts }
    const stack = [];
    let root = null;

    while(i < len){
      const lt = s.indexOf('<', i);
      if(lt < 0){
        const tail = s.slice(i);
        if(tail.trim()){
          if(!stack.length) return null;
          stack[stack.length - 1].texts.push(decodeXmlEntities(tail));
        }
        break;
      }
      if(lt > i){
        const txt = s.slice(i, lt);
        if(stack.length){
          if(txt.trim()) stack[stack.length - 1].texts.push(decodeXmlEntities(txt));
        } else if(txt.trim()){
          return null;
        }
      }
      i = lt;

      // Comment
      if(s.startsWith('<!--', i)){
        const end = s.indexOf('-->', i + 4);
        if(end < 0) return null;
        i = end + 3;
        continue;
      }
      // CDATA
      if(s.startsWith('<![CDATA[', i)){
        const end = s.indexOf(']]>', i + 9);
        if(end < 0) return null;
        if(!stack.length) return null;
        const cdata = s.slice(i + 9, end);
        if(cdata) stack[stack.length - 1].texts.push(cdata);
        i = end + 3;
        continue;
      }
      // Processing instruction <?...?>
      if(s.startsWith('<?', i)){
        const end = s.indexOf('?>', i + 2);
        if(end < 0) return null;
        i = end + 2;
        continue;
      }
      // DOCTYPE / declaration <!DOCTYPE ...>
      if(s.startsWith('<!', i)){
        let depthBr = 0;
        let inQ = 0;
        i += 2;
        while(i < len){
          const ch = s.charCodeAt(i);
          if(inQ){
            if(ch === inQ) inQ = 0;
          } else if(ch === 34 || ch === 39){
            inQ = ch;
          } else if(ch === 91){ // [
            depthBr++;
          } else if(ch === 93){ // ]
            if(depthBr > 0) depthBr--;
          } else if(ch === 62 && depthBr === 0){ // >
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      // Closing tag </name>
      if(s.charCodeAt(i + 1) === 47){
        i += 2;
        skipWs();
        const start = i;
        while(i < len){
          const c = s.charCodeAt(i);
          if(c === 62 || c === 32 || c === 9 || c === 10 || c === 13) break;
          i++;
        }
        const closeName = s.slice(start, i);
        skipWs();
        if(i >= len || s.charCodeAt(i) !== 62) return null;
        i++;
        if(!stack.length) return null;
        const top = stack.pop();
        if(top.tag !== closeName) return null;
        continue;
      }

      // Opening tag <name ...>
      i++;
      const nameStart = i;
      while(i < len){
        const c = s.charCodeAt(i);
        if(c === 32 || c === 9 || c === 10 || c === 13 || c === 47 || c === 62) break;
        i++;
      }
      const tagName = s.slice(nameStart, i);
      if(!tagName || !/^[A-Za-z_:\u00C0-\uFFFF][\w:.\-\u00C0-\uFFFF]*$/.test(tagName)) return null;

      let attrs = null;
      let selfClose = false;
      while(i < len){
        skipWs();
        if(i >= len) return null;
        const c = s.charCodeAt(i);
        if(c === 62){ i++; break; }
        if(c === 47 && s.charCodeAt(i + 1) === 62){ selfClose = true; i += 2; break; }
        const aStart = i;
        while(i < len){
          const ac = s.charCodeAt(i);
          if(ac === 61 || ac === 32 || ac === 9 || ac === 10 || ac === 13 || ac === 47 || ac === 62) break;
          i++;
        }
        const aName = s.slice(aStart, i);
        if(!aName) return null;
        skipWs();
        if(s.charCodeAt(i) !== 61) return null;
        i++;
        skipWs();
        const q = s.charCodeAt(i);
        if(q !== 34 && q !== 39) return null;
        i++;
        const vStart = i;
        const vEnd = s.indexOf(q === 34 ? '"' : "'", i);
        if(vEnd < 0) return null;
        const aVal = decodeXmlEntities(s.slice(vStart, vEnd));
        i = vEnd + 1;
        if(!attrs) attrs = [];
        attrs.push([aName, aVal]);
      }

      const node = { tag: tagName, attrs, children: [], texts: [] };
      if(stack.length){
        stack[stack.length - 1].children.push(node);
      } else {
        if(root) return null; // 多个根节点非法 XML
        root = node;
      }
      if(!selfClose) stack.push(node);
    }

    if(!root || stack.length) return null;

    // 检测 RSS / Atom 摘要卡片元数据
    let rss = null;
    const rootLow = root.tag.toLowerCase();
    if(rootLow === 'rss' || rootLow === 'feed'){
      let title = '';
      let desc = '';
      let itemCount = 0;
      const walkRss = [root];
      while(walkRss.length){
        const cur = walkRss.pop();
        const low = cur.tag.toLowerCase();
        if(low === 'item' || low === 'entry') itemCount++;
        for(let k = cur.children.length - 1; k >= 0; k--) walkRss.push(cur.children[k]);
      }
      const metaContainer = (rootLow === 'rss' && root.children.find(c => c.tag.toLowerCase() === 'channel')) || root;
      for(let k = 0; k < metaContainer.children.length; k++){
        const ch = metaContainer.children[k];
        const low = ch.tag.toLowerCase();
        if(!title && low === 'title') title = ch.texts.join('').trim();
        if(!desc && (low === 'description' || low === 'subtitle')) desc = ch.texts.join('').trim().slice(0, 180);
      }
      if(title || itemCount > 0){
        rss = { title, desc, count: itemCount };
      }
    }

    // 前序扁平化为与 JSON 同构的 SoA
    const parents = [];
    const depths = [];
    const kinds = [];
    const flags = [];
    const counts = [];
    const firstChildren = [];
    const nextSiblings = [];
    const lastChild = [];
    const keys = [];
    const vals = [];
    const attrsArr = [];

    function appendFlat(parent, depth, kind, key, val, attrs, count){
      const id = parents.length;
      parents.push(parent);
      depths.push(depth > 65535 ? 65535 : depth);
      kinds.push(kind);
      flags.push(0);
      counts.push(count);
      firstChildren.push(-1);
      nextSiblings.push(-1);
      lastChild.push(-1);
      keys.push(key);
      vals.push(val);
      attrsArr.push(attrs);
      if(parent >= 0){
        if(firstChildren[parent] === -1) firstChildren[parent] = id;
        else nextSiblings[lastChild[parent]] = id;
        lastChild[parent] = id;
      }
      return id;
    }

    const fStack = [{ parent: -1, depth: 0, node: root }];
    while(fStack.length){
      const frame = fStack.pop();
      const nd = frame.node;
      const directText = nd.texts.join('').trim();
      const chCount = nd.children.length;
      const id = appendFlat(
        frame.parent,
        frame.depth,
        KIND_XML_EL,
        nd.tag,
        directText,
        nd.attrs,
        chCount
      );
      if(chCount > 0){
        const nextD = frame.depth + 1;
        // 混合内容（同时含文本与子元素）时，将直属文本作为首条子行，对齐原有 XML 树交互。
        if(directText){
          appendFlat(id, nextD, KIND_XML_TEXT, null, directText, null, 0);
        }
        for(let k = chCount - 1; k >= 0; k--){
          fStack.push({ parent: id, depth: nextD, node: nd.children[k] });
        }
      }
    }

    return {
      format: 'xml',
      n: parents.length,
      parent: Int32Array.from(parents),
      depth: Uint16Array.from(depths),
      kind: Uint8Array.from(kinds),
      flags: Uint8Array.from(flags),
      count: Int32Array.from(counts),
      firstChild: Int32Array.from(firstChildren),
      nextSibling: Int32Array.from(nextSiblings),
      keys,
      vals,
      attrs: attrsArr,
      rss,
    };
  }

  // ---------- 单次 O(N) 逆序过滤检索（利用前序编号 parent < child 不变量） ----------
  function buildRx(q, cs, isRe){
    if(!q) return { rx: null, err: false };
    try{
      const pat = isRe ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return { rx: new RegExp(pat, cs ? '' : 'i'), err: false };
    }catch(_e){
      return { rx: null, err: true };
    }
  }

  function filterTree(tree, q, cs, isRe){
    const built = buildRx(q, cs, isRe);
    if(built.err) return { err: true };
    const rx = built.rx;
    if(!rx) return { err: false, cleared: true };

    const n = tree.n;
    const parent = tree.parent;
    const kind = tree.kind;
    const keys = tree.keys;
    const vals = tree.vals;
    const attrs = tree.attrs;
    const isXml = tree.format === 'xml';

    const selfHit = new Uint8Array(n);
    const subHit = new Uint8Array(n);
    const hitIdsRev = [];

    for(let i = n - 1; i >= 0; i--){
      let hit = false;
      if(isXml){
        if(kind[i] === KIND_XML_TEXT){
          const tv = vals[i];
          if(tv && rx.test(tv)) hit = true;
        } else {
          const tag = keys[i];
          if(tag && rx.test(tag)) hit = true;
          if(!hit && attrs && attrs[i]){
            const al = attrs[i];
            for(let a = 0; a < al.length; a++){
              if(rx.test(al[a][0]) || rx.test(al[a][1])){ hit = true; break; }
            }
          }
          if(!hit && tree.count[i] === 0 && vals[i] && rx.test(vals[i])) hit = true;
        }
      } else {
        const k = keys[i];
        if(k !== null && rx.test(String(k))) hit = true;
        if(!hit){
          const kd = kind[i];
          if(kd === KIND_STR){
            if(rx.test(JSON.stringify(vals[i]))) hit = true;
          } else if(kd === KIND_NUM || kd === KIND_BOOL || kd === KIND_NULL){
            if(rx.test(String(vals[i]))) hit = true;
          }
        }
      }
      if(hit){
        selfHit[i] = 1;
        subHit[i] = 1;
        hitIdsRev.push(i);
      }
      if(subHit[i]){
        const p = parent[i];
        if(p >= 0) subHit[p] = 1;
      }
    }

    hitIdsRev.reverse();
    const hitIds = Int32Array.from(hitIdsRev);
    return {
      err: false,
      cleared: false,
      selfHit,
      subHit,
      hitIds,
    };
  }

  self.onmessage = function(ev){
    const msg = ev && ev.data;
    if(!msg || !msg.id) return;
    try{
      if(msg.op === 'parseJson'){
        const raw = stripBomHead(String(msg.text || '')).trim();
        if(!raw){
          self.postMessage({ id: msg.id, ok: false, err: 'empty' });
          return;
        }
        const parsed = JSON.parse(raw);
        const flat = flattenJson(parsed);
        const treeId = cacheTree(flat);
        self.postMessage({ id: msg.id, ok: true, treeId, tree: flat });
        return;
      }
      if(msg.op === 'parseXml'){
        const flat = parseXmlToFlat(msg.text || '');
        if(!flat){
          self.postMessage({ id: msg.id, ok: false, fallbackDom: true });
          return;
        }
        const treeId = cacheTree(flat);
        self.postMessage({ id: msg.id, ok: true, treeId, tree: flat });
        return;
      }
      if(msg.op === 'filter'){
        const tree = _trees.get(msg.treeId);
        if(!tree){
          self.postMessage({ id: msg.id, ok: false, missing: true });
          return;
        }
        const res = filterTree(tree, msg.q || '', !!msg.cs, !!msg.re);
        if(res.err){
          self.postMessage({ id: msg.id, ok: true, err: true });
          return;
        }
        if(res.cleared){
          self.postMessage({ id: msg.id, ok: true, err: false, cleared: true });
          return;
        }
        self.postMessage(
          {
            id: msg.id,
            ok: true,
            err: false,
            cleared: false,
            selfHit: res.selfHit,
            subHit: res.subHit,
            hitIds: res.hitIds,
          },
          [res.selfHit.buffer, res.subHit.buffer, res.hitIds.buffer]
        );
        return;
      }
      if(msg.op === 'release'){
        if(msg.treeId) _trees.delete(msg.treeId);
        self.postMessage({ id: msg.id, ok: true });
        return;
      }
      self.postMessage({ id: msg.id, ok: false, err: 'unknown op' });
    }catch(err){
      self.postMessage({ id: msg.id, ok: false, err: (err && err.message) || String(err) });
    }
  };
})();
