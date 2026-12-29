// JSON / XML 共享扁平虚拟树引擎（window.QDetailVTree）。
// 配合 detail_tree_worker.js 将解析与检索移出主线程，仅挂载可视区约 35-50 行 DOM，
// 彻底解除 2500 节点展开上限与 4MB 阻塞闸门，100% 保留原有交互、主题与右键菜单。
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
  const BASE_ROW_H = 24;
  const OVERSCAN = 14;
  const STR_PREVIEW = 512;
  const STR_HL_MAX = 32768;
  const WORKER_PARSE_MIN = 32 * 1024;
  const WORKER_FILTER_MIN = 2000;

  let _worker = null;
  let _workerFailed = false;
  let _reqSeq = 0;
  const _inflight = new Map();

  // 小体积或已解析树的有界 LRU 缓存（切流秒回）
  const _cache = new Map();
  const CACHE_MAX_ITEMS = 6;
  const CACHE_MAX_CHARS = 12 * 1024 * 1024;
  let _cacheChars = 0;

  function canUseWorker(){
    if(_workerFailed || typeof Worker !== 'function') return false;
    if(typeof location === 'object' && location.protocol === 'file:') return false;
    return true;
  }

  function getWorker(){
    if(!canUseWorker()) return null;
    if(_worker) return _worker;
    try{
      const base = (typeof CORE === 'string' && CORE) ? CORE : '';
      const w = new Worker(base + '/web/js/detail_tree_worker.js');
      w.onmessage = function(ev){
        const msg = ev && ev.data;
        if(!msg || !msg.id) return;
        const cb = _inflight.get(msg.id);
        if(!cb) return;
        _inflight.delete(msg.id);
        cb.resolve(msg);
      };
      w.onerror = function(){
        _workerFailed = true;
        try{ w.terminate(); }catch(_e){}
        _worker = null;
        _inflight.forEach(cb => cb.reject(new Error('tree worker error')));
        _inflight.clear();
      };
      _worker = w;
      return w;
    }catch(_e){
      _workerFailed = true;
      return null;
    }
  }

  function callWorker(payload){
    const w = getWorker();
    if(!w) return Promise.reject(new Error('worker unavailable'));
    const id = ++_reqSeq;
    return new Promise((resolve, reject) => {
      _inflight.set(id, { resolve, reject });
      try{
        w.postMessage(Object.assign({}, payload, { id }));
      }catch(err){
        _inflight.delete(id);
        reject(err);
      }
    });
  }

  function cacheKey(fmt, str){
    const n = str.length;
    if(n <= 192) return fmt + ':' + n + ':' + str;
    const mid = (n >> 1) - 32;
    return fmt + ':' + n + ':' + str.slice(0, 64) + '\u0000' + str.slice(mid, mid + 64) + '\u0000' + str.slice(-64);
  }

  function cacheGet(fmt, str){
    const k = cacheKey(fmt, str);
    const hit = _cache.get(k);
    if(!hit || hit.raw !== str) return null;
    _cache.delete(k);
    _cache.set(k, hit);
    return hit;
  }

  function cachePut(fmt, str, entry){
    if(str.length > CACHE_MAX_CHARS) return;
    const k = cacheKey(fmt, str);
    if(_cache.has(k)){
      const prev = _cache.get(k);
      if(prev) _cacheChars -= prev.raw.length;
      _cache.delete(k);
    }
    _cache.set(k, entry);
    _cacheChars += str.length;
    while(_cache.size > 1 && (_cache.size > CACHE_MAX_ITEMS || _cacheChars > CACHE_MAX_CHARS)){
      const k0 = _cache.keys().next().value;
      const old = _cache.get(k0);
      if(old) _cacheChars -= old.raw.length;
      _cache.delete(k0);
    }
  }

  function fmtSizeCompact(len){
    const n = Number(len) || 0;
    if(typeof fmtSize === 'function') return fmtSize(n);
    if(n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    if(n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  // ---------- 主线程同步扁平化（小体积 <=32KB 直接同步免 Worker 往返，或 Worker 不可用时兜底） ----------
  function flattenJsonSync(root){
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
        if(firstChildren[parent] === -1) firstChildren[parent] = id;
        else nextSiblings[lastChild[parent]] = id;
        lastChild[parent] = id;
      }
      if(val === null){ kinds.push(KIND_NULL); counts.push(0); vals.push(null); return { id, isContainer: false }; }
      const tp = typeof val;
      if(tp === 'string'){ kinds.push(KIND_STR); counts.push(0); vals.push(val); return { id, isContainer: false }; }
      if(tp === 'number'){ kinds.push(KIND_NUM); counts.push(0); vals.push(val); return { id, isContainer: false }; }
      if(tp === 'boolean'){ kinds.push(KIND_BOOL); counts.push(0); vals.push(val); return { id, isContainer: false }; }
      if(Array.isArray(val)){ kinds.push(KIND_ARR); counts.push(val.length); vals.push(null); return { id, isContainer: true, isArr: true }; }
      const ks = Object.keys(val);
      kinds.push(KIND_OBJ); counts.push(ks.length); vals.push(null);
      return { id, isContainer: true, isArr: false, objKeys: ks };
    }

    const stack = [{ parent: -1, depth: 0, key: null, isArrItem: false, val: root }];
    while(stack.length){
      const cur = stack.pop();
      const info = pushNode(cur.parent, cur.depth, cur.key, cur.isArrItem, cur.val);
      if(info.isContainer){
        const nextD = cur.depth + 1;
        if(info.isArr){
          const arr = cur.val;
          for(let i = arr.length - 1; i >= 0; i--){
            stack.push({ parent: info.id, depth: nextD, key: i, isArrItem: true, val: arr[i] });
          }
        } else {
          const obj = cur.val;
          const ks = info.objKeys;
          for(let i = ks.length - 1; i >= 0; i--){
            const k = ks[i];
            stack.push({ parent: info.id, depth: nextD, key: k, isArrItem: false, val: obj[k] });
          }
        }
      }
    }
    return {
      format: 'json',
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
      attrs: null,
      rss: null,
    };
  }

  function flattenXmlDomSync(rawStr){
    let doc = null;
    try{ doc = new DOMParser().parseFromString(rawStr, 'application/xml'); }catch(_e){ doc = null; }
    const parseErr = doc ? doc.querySelector('parsererror') : null;
    if(!doc || !doc.documentElement || parseErr){
      const msg = parseErr ? (parseErr.textContent || QI18N.t('dp.xml_fmt_err')).trim().slice(0, 200) : QI18N.t('dp.xml_parse_unavail');
      return { ok: false, errMsg: msg };
    }
    const rootEl = doc.documentElement;
    let rss = null;
    const rootLow = rootEl.tagName.toLowerCase();
    if(rootLow === 'rss' || rootLow === 'feed'){
      const titleEl = rootEl.querySelector('channel > title, title');
      const descEl = rootEl.querySelector('channel > description, subtitle');
      const items = rootEl.querySelectorAll('item, entry');
      if(titleEl || items.length){
        rss = {
          title: (titleEl && titleEl.textContent) || '',
          desc: (descEl && descEl.textContent) ? descEl.textContent.trim().slice(0, 180) : '',
          count: items.length,
        };
      }
    }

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

    const stack = [{ parent: -1, depth: 0, el: rootEl }];
    while(stack.length){
      const frame = stack.pop();
      const el = frame.el;
      let directText = '';
      for(let c = el.firstChild; c; c = c.nextSibling){
        if((c.nodeType === 3 || c.nodeType === 4) && c.nodeValue) directText += c.nodeValue;
      }
      directText = directText.trim();
      let attrs = null;
      if(el.attributes && el.attributes.length){
        attrs = [];
        for(let a = 0; a < el.attributes.length; a++){
          attrs.push([el.attributes[a].name, el.attributes[a].value]);
        }
      }
      const ch = el.children;
      const chCount = ch ? ch.length : 0;
      const id = appendFlat(frame.parent, frame.depth, KIND_XML_EL, el.tagName, directText, attrs, chCount);
      if(chCount > 0){
        const nextD = frame.depth + 1;
        if(directText) appendFlat(id, nextD, KIND_XML_TEXT, null, directText, null, 0);
        for(let k = chCount - 1; k >= 0; k--){
          stack.push({ parent: id, depth: nextD, el: ch[k] });
        }
      }
    }
    return {
      ok: true,
      tree: {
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
      },
    };
  }

  // 主线程同步过滤（用于小树或无 treeId 时）
  function filterTreeSync(tree, rx){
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
    const testRx = new RegExp(rx.source, rx.flags.replace(/g/g, ''));

    for(let i = n - 1; i >= 0; i--){
      let hit = false;
      if(isXml){
        if(kind[i] === KIND_XML_TEXT){
          if(vals[i] && testRx.test(vals[i])) hit = true;
        } else {
          if(keys[i] && testRx.test(keys[i])) hit = true;
          if(!hit && attrs && attrs[i]){
            const al = attrs[i];
            for(let a = 0; a < al.length; a++){
              if(testRx.test(al[a][0]) || testRx.test(al[a][1])){ hit = true; break; }
            }
          }
          if(!hit && tree.count[i] === 0 && vals[i] && testRx.test(vals[i])) hit = true;
        }
      } else {
        const k = keys[i];
        if(k !== null && testRx.test(String(k))) hit = true;
        if(!hit){
          const kd = kind[i];
          if(kd === KIND_STR){
            if(testRx.test(JSON.stringify(vals[i]))) hit = true;
          } else if(kd === KIND_NUM || kd === KIND_BOOL || kd === KIND_NULL){
            if(testRx.test(String(vals[i]))) hit = true;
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
    return { selfHit, subHit, hitIds: Int32Array.from(hitIdsRev) };
  }

  // ---------- 路径、值物化与 XML 序列化（按需计算，避免 200K 节点预分配内存） ----------
  function computeJsonPath(tree, id){
    const parts = [];
    let cur = id;
    while(cur > 0){
      const k = tree.keys[cur];
      const isArr = (tree.flags[cur] & FLAG_ARR_ITEM) !== 0;
      if(isArr){
        parts.push('[' + k + ']');
      } else if(/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(k))){
        parts.push('.' + k);
      } else {
        parts.push('[' + JSON.stringify(String(k)) + ']');
      }
      cur = tree.parent[cur];
    }
    parts.reverse();
    return '$' + parts.join('');
  }

  function materializeJsonValue(tree, id){
    const kd = tree.kind[id];
    if(kd === KIND_NULL) return null;
    if(kd === KIND_STR || kd === KIND_NUM || kd === KIND_BOOL) return tree.vals[id];
    const rootVal = kd === KIND_ARR ? [] : {};
    const stack = [{ id, target: rootVal }];
    while(stack.length){
      const cur = stack.pop();
      let c = tree.firstChild[cur.id];
      while(c >= 0){
        const ckd = tree.kind[c];
        let v;
        if(ckd === KIND_OBJ){
          v = {};
          stack.push({ id: c, target: v });
        } else if(ckd === KIND_ARR){
          v = [];
          stack.push({ id: c, target: v });
        } else if(ckd === KIND_NULL){
          v = null;
        } else {
          v = tree.vals[c];
        }
        if(Array.isArray(cur.target)) cur.target.push(v);
        else cur.target[tree.keys[c]] = v;
        c = tree.nextSibling[c];
      }
    }
    return rootVal;
  }

  function xmlAttrEsc(s){
    return esc(String(s == null ? '' : s));
  }

  function serializeXmlSubtree(tree, rootId){
    const out = [];
    const stack = [{ id: rootId, phase: 0 }];
    while(stack.length){
      const frame = stack.pop();
      const id = frame.id;
      const kd = tree.kind[id];
      if(kd === KIND_XML_TEXT){
        out.push(xmlAttrEsc(tree.vals[id] || ''));
        continue;
      }
      const tag = tree.keys[id] || '';
      if(frame.phase === 1){
        out.push('</' + tag + '>');
        continue;
      }
      let open = '<' + tag;
      const attrs = tree.attrs && tree.attrs[id];
      if(attrs && attrs.length){
        for(let a = 0; a < attrs.length; a++){
          open += ' ' + attrs[a][0] + '="' + xmlAttrEsc(attrs[a][1]) + '"';
        }
      }
      const fc = tree.firstChild[id];
      const txt = tree.vals[id] || '';
      if(fc < 0 && !txt){
        out.push(open + '/>');
        continue;
      }
      open += '>';
      out.push(open);
      stack.push({ id, phase: 1 });
      if(fc < 0){
        out.push(xmlAttrEsc(txt));
      } else {
        const kids = [];
        for(let c = fc; c >= 0; c = tree.nextSibling[c]) kids.push(c);
        for(let k = kids.length - 1; k >= 0; k--) stack.push({ id: kids[k], phase: 0 });
      }
    }
    return out.join('');
  }

  function findFirstMatchIdx(text, rx){
    if(!rx) return -1;
    try{
      const single = new RegExp(rx.source, rx.flags.replace(/g/g, ''));
      const m = single.exec(text);
      return m ? m.index : -1;
    }catch(_e){ return -1; }
  }

  function formatSnippet(fullText, rx, isQuoted){
    if(fullText.length <= STR_PREVIEW) return fullText;
    const hitIdx = rx ? findFirstMatchIdx(fullText, rx) : -1;
    if(hitIdx >= STR_PREVIEW - 32){
      const half = STR_PREVIEW >> 1;
      const start = Math.max(0, hitIdx - half);
      const end = Math.min(fullText.length, start + STR_PREVIEW);
      const pre = start > 0 ? (isQuoted ? '"…' : '…') : '';
      const suf = end < fullText.length ? (isQuoted ? '…"' : '…') : '';
      return pre + fullText.slice(start, end) + suf;
    }
    return fullText.slice(0, STR_PREVIEW) + (isQuoted ? '…"' : '…');
  }

  // ---------- 共享扁平虚拟滚动渲染器 ----------
  function renderVirtualTree(host, opts){
    const {
      format,
      tree,
      treeId,
      rawLen,
      deps,
    } = opts;
    const isXml = format === 'xml';
    const { ICONS, clickCopy, detectSmartDecodes, renderSmartChipsHTML, toggleSmartDecodeBox, openJsonTreeMenu } = deps;

    const n = tree.n;
    const expanded = new Uint8Array(n);
    const strExpandedSet = new Set(); // 已展开的长字符串节点 ID

    const initDepth = isXml ? (rawLen > 1024 * 1024 ? 2 : 3) : (rawLen > 1024 * 1024 ? 1 : 2);
    function setDepthExpand(maxD){
      for(let i = 0; i < n; i++){
        expanded[i] = (tree.firstChild[i] >= 0 && tree.depth[i] < maxD) ? 1 : 0;
      }
    }
    setDepthExpand(initDepth);

    let filterQ = '';
    let filterCs = false;
    let filterRe = false;
    let curRx = null;
    let curRxErr = false;
    let selfHit = null;
    let subHit = null;
    let hitIds = null;
    let curHitIdx = 0;
    let filterSeq = 0;
    let selectedId = -1;

    let visibleIds = [];
    let rowH = BASE_ROW_H;
    let measuredOnce = false;
    const extraHeights = new Map(); // nodeId -> extraHeight (>0)

    const countText = isXml
      ? esc(QI18N.t('dp.xml_tree')) + ' · ' + esc(QI18N.t('dv.n_nodes', { n }))
      : esc(QI18N.t('dv.n_nodes', { n }));

    const rssHtml = (isXml && tree.rss)
      ? `<div class="qd-rss-card">` +
          `<div class="qd-rss-title">${esc(tree.rss.title || QI18N.t('dp.rss_title'))}</div>` +
          (tree.rss.desc ? `<div>${esc(tree.rss.desc)}</div>` : '') +
          `<div>${esc(QI18N.t('dp.rss_count', { n: tree.rss.count }))}</div></div>`
      : '';

    const barHtml = isXml
      ? `<div class="qd-jtree-bar">` +
          QFINDBAR.inlineHTML({ attr: 'data-xt-filter="1"', placeholder: QI18N.t('dp.xml_filter_ph') }) +
          `<button type="button" class="btn sm" data-vt-act="expandAll">${esc(QI18N.t('dp.expand_all'))}</button>` +
          `<button type="button" class="btn sm" data-vt-act="collapseAll">${esc(QI18N.t('dp.collapse_all'))}</button>` +
          `<span class="qd-jtree-meta">${countText}</span>` +
        `</div>`
      : `<div class="qd-jtree-bar">` +
          QFINDBAR.inlineHTML({ attr: 'data-jt-filter="1"', placeholder: QI18N.t('dv.filter_key_val_ph') }) +
          `<button type="button" class="btn sm" data-vt-act="expand2">${esc(QI18N.t('dv.expand_2'))}</button>` +
          `<button type="button" class="btn sm" data-vt-act="expandAll">${esc(QI18N.t('dp.expand_all'))}</button>` +
          `<button type="button" class="btn sm" data-vt-act="collapseAll">${esc(QI18N.t('dp.collapse_all'))}</button>` +
          `<span class="qd-jtree-meta">${countText}</span>` +
        `</div>`;

    const treeCoreHtml =
      `<div class="qd-jtree-wrap qd-vt-wrap">` +
        barHtml +
        `<div class="qd-jtree-scroll qd-vt-scroll">` +
          rssHtml +
          `<div class="qd-vt-pad-top"></div>` +
          `<div class="qd-vt-items"></div>` +
          `<div class="qd-vt-pad-bot"></div>` +
        `</div>` +
      `</div>`;

    host.innerHTML = isXml ? `<div class="qd-preview-wrap">${treeCoreHtml}</div>` : treeCoreHtml;

    const scrollEl = host.querySelector('.qd-vt-scroll');
    const padTopEl = host.querySelector('.qd-vt-pad-top');
    const itemsEl = host.querySelector('.qd-vt-items');
    const padBotEl = host.querySelector('.qd-vt-pad-bot');
    const rssEl = scrollEl ? scrollEl.querySelector('.qd-rss-card') : null;
    let findCtrl = null;
    let rafId = 0;

    function rebuildVisible(){
      const out = [];
      if(n === 0){ visibleIds = out; return; }
      const filtering = !!subHit;
      if(filtering && !subHit[0]){ visibleIds = out; return; }

      // 显式前序栈收集当前可见节点（跳过折叠或过滤未命中的子树）
      const stack = [0];
      while(stack.length){
        const id = stack.pop();
        out.push(id);
        const fc = tree.firstChild[id];
        if(fc >= 0 && expanded[id]){
          // 先暂存子节点再逆序压栈以保前序顺序
          const tmp = [];
          for(let c = fc; c >= 0; c = tree.nextSibling[c]){
            if(!filtering || subHit[c]) tmp.push(c);
          }
          for(let k = tmp.length - 1; k >= 0; k--) stack.push(tmp[k]);
        }
      }
      visibleIds = out;
    }

    function expandAllMatching(){
      if(!subHit) return;
      for(let i = 0; i < n; i++){
        if(tree.firstChild[i] >= 0 && subHit[i]) expanded[i] = 1;
      }
    }

    function expandAncestors(id){
      let changed = false;
      let p = tree.parent[id];
      while(p >= 0){
        if(!expanded[p]){ expanded[p] = 1; changed = true; }
        p = tree.parent[p];
      }
      return changed;
    }

    function setSubtreeExpanded(rootId, want){
      const val = want ? 1 : 0;
      const stack = [rootId];
      while(stack.length){
        const id = stack.pop();
        if(tree.firstChild[id] >= 0){
          expanded[id] = val;
          for(let c = tree.firstChild[id]; c >= 0; c = tree.nextSibling[c]){
            if(tree.firstChild[c] >= 0) stack.push(c);
          }
        }
      }
    }

    function rowOffsetTop(visIdx){
      let y = visIdx * rowH;
      if(extraHeights.size){
        for(let i = 0; i < visIdx; i++){
          const ex = extraHeights.get(visibleIds[i]);
          if(ex) y += ex;
        }
      }
      return y;
    }

    function findStartIndex(scrollTop){
      if(!extraHeights.size){
        return Math.max(0, Math.floor(scrollTop / rowH));
      }
      let y = 0;
      for(let i = 0; i < visibleIds.length; i++){
        const h = rowH + (extraHeights.get(visibleIds[i]) || 0);
        if(y + h >= scrollTop) return i;
        y += h;
      }
      return Math.max(0, visibleIds.length - 1);
    }

    function totalExtraHeight(){
      if(!extraHeights.size) return 0;
      let sum = 0;
      for(let i = 0; i < visibleIds.length; i++){
        const ex = extraHeights.get(visibleIds[i]);
        if(ex) sum += ex;
      }
      return sum;
    }

    function buildJsonRowEl(id, isCurHit){
      const kd = tree.kind[id];
      const depth = tree.depth[id];
      const key = tree.keys[id];
      const isArrItem = (tree.flags[id] & FLAG_ARR_ITEM) !== 0;
      const isObj = kd === KIND_OBJ || kd === KIND_ARR;
      const isArr = kd === KIND_ARR;
      const entriesLen = tree.count[id];
      const isHit = !!(selfHit && selfHit[id]);

      const row = document.createElement('div');
      row.className = 'qd-jn-row qd-vt-row' + (isHit ? ' hit' : '') + (selectedId === id ? ' sel' : '') + (isCurHit ? ' cur-hit' : '');
      row.dataset.vtId = String(id);
      row.style.setProperty('--vt-depth', String(depth));

      const toggle = document.createElement('span');
      toggle.className = 'qd-jn-toggle' + (!isObj || !entriesLen ? ' leaf' : (expanded[id] ? '' : ' collapsed'));
      toggle.innerHTML = ICONS.chevronDown;
      row.appendChild(toggle);

      if(key !== null){
        const kEl = document.createElement('span');
        kEl.className = 'qd-jn-key';
        const kText = isArrItem ? `[${key}]` : `"${key}"`;
        if(curRx && isHit) kEl.innerHTML = QFINDBAR.highlightText(kText, curRx);
        else kEl.textContent = kText;
        row.appendChild(kEl);
        const col = document.createElement('span');
        col.className = 'qd-jn-colon';
        col.textContent = ':';
        row.appendChild(col);
      }

      if(isObj){
        const openB = document.createElement('span');
        openB.className = 'qd-jn-brace';
        openB.textContent = isArr ? '[' : '{';
        row.appendChild(openB);
        const badge = document.createElement('span');
        badge.className = 'qd-jn-badge';
        badge.textContent = isArr ? QI18N.t('ms.n_items', { n: entriesLen }) : QI18N.t('dv.n_keys', { n: entriesLen });
        row.appendChild(badge);
        if(!entriesLen){
          const closeB = document.createElement('span');
          closeB.className = 'qd-jn-brace';
          closeB.textContent = isArr ? ']' : '}';
          row.appendChild(closeB);
        }
      } else {
        const val = tree.vals[id];
        const vEl = document.createElement('span');
        vEl.className = 'qd-jn-val ' + (
          kd === KIND_NULL ? 't-null' :
          kd === KIND_STR ? 't-str' :
          kd === KIND_NUM ? 't-num' : 't-bool'
        );
        const isStr = kd === KIND_STR;
        const vFull = isStr ? JSON.stringify(val) : String(val);
        const isLongStr = isStr && vFull.length > STR_PREVIEW;
        const strExp = isLongStr && strExpandedSet.has(id);
        const shown = (!isLongStr || strExp) ? vFull : formatSnippet(vFull, curRx, true);
        if(curRx && isHit && shown.length <= STR_HL_MAX) vEl.innerHTML = QFINDBAR.highlightText(shown, curRx);
        else vEl.textContent = shown;
        row.appendChild(vEl);

        if(isLongStr){
          const sizeLbl = fmtSizeCompact(val.length);
          const moreBtn = document.createElement('button');
          moreBtn.type = 'button';
          moreBtn.className = 'qd-jn-str-more';
          moreBtn.dataset.act = 'toggleStr';
          moreBtn.textContent = strExp ? QI18N.t('dv.str_collapse') : QI18N.t('dv.str_expand_all', { size: sizeLbl });
          row.appendChild(moreBtn);
        }
        if(isStr && val.length <= 32768 && typeof detectSmartDecodes === 'function'){
          const decs = detectSmartDecodes(val);
          if(decs && decs.length){
            const span = document.createElement('span');
            span.innerHTML = renderSmartChipsHTML(decs);
            row.appendChild(span);
          }
        }
      }

      const acts = document.createElement('span');
      acts.className = 'qd-jn-acts';
      acts.innerHTML =
        `<button type="button" class="qd-mini-btn" data-act="path" data-tip="${esc(QI18N.t('dv.copy_jsonpath'))}">${ICONS.path}</button>` +
        `<button type="button" class="qd-mini-btn" data-act="val" data-tip="${esc(QI18N.t('bc.copy_value'))}">${ICONS.copy}</button>`;
      row.appendChild(acts);
      return row;
    }

    function buildXmlRowEl(id, isCurHit){
      const kd = tree.kind[id];
      const depth = tree.depth[id];
      const isHit = !!(selfHit && selfHit[id]);
      const row = document.createElement('div');
      row.className = 'qd-jn-row qd-vt-row' + (isHit ? ' hit' : '') + (selectedId === id ? ' sel' : '') + (isCurHit ? ' cur-hit' : '');
      row.dataset.vtId = String(id);
      row.style.setProperty('--vt-depth', String(depth));

      if(kd === KIND_XML_TEXT){
        const fullText = tree.vals[id] || '';
        const vEl = document.createElement('span');
        vEl.className = 'qd-jn-val t-str';
        const isLong = fullText.length > STR_PREVIEW;
        const exp = isLong && strExpandedSet.has(id);
        const shown = (!isLong || exp) ? fullText : formatSnippet(fullText, curRx, false);
        if(curRx && isHit && shown.length <= STR_HL_MAX) vEl.innerHTML = QFINDBAR.highlightText(shown, curRx);
        else vEl.textContent = shown;
        row.appendChild(vEl);
        if(isLong){
          const moreBtn = document.createElement('button');
          moreBtn.type = 'button';
          moreBtn.className = 'qd-jn-str-more';
          moreBtn.dataset.act = 'toggleStr';
          moreBtn.textContent = exp ? QI18N.t('dv.str_collapse') : QI18N.t('dv.str_expand_all', { size: fmtSizeCompact(fullText.length) });
          row.appendChild(moreBtn);
        }
        return row;
      }

      const hasChildren = tree.firstChild[id] >= 0;
      const childElCount = tree.count[id];
      const directText = tree.vals[id] || '';

      const toggle = document.createElement('span');
      toggle.className = 'qd-jn-toggle' + (!hasChildren ? ' leaf' : (expanded[id] ? '' : ' collapsed'));
      toggle.innerHTML = ICONS.chevronDown;
      row.appendChild(toggle);

      const openLt = document.createElement('span');
      openLt.className = 'qd-xml-tag';
      openLt.textContent = '<';
      row.appendChild(openLt);

      const tagSpan = document.createElement('span');
      tagSpan.className = 'qd-xml-name';
      const tagName = tree.keys[id] || '';
      if(curRx && isHit) tagSpan.innerHTML = QFINDBAR.highlightText(tagName, curRx);
      else tagSpan.textContent = tagName;
      row.appendChild(tagSpan);

      const attrs = tree.attrs && tree.attrs[id];
      if(attrs && attrs.length){
        for(let a = 0; a < attrs.length; a++){
          const aEl = document.createElement('span');
          const nHtml = (curRx && isHit) ? QFINDBAR.highlightText(attrs[a][0], curRx) : esc(attrs[a][0]);
          const vHtml = (curRx && isHit && attrs[a][1].length <= STR_HL_MAX) ? QFINDBAR.highlightText(attrs[a][1], curRx) : esc(attrs[a][1]);
          aEl.innerHTML = ` <span class="qd-xml-attr">${nHtml}</span><span class="qd-xml-punct">=</span><span class="qd-xml-aval">"${vHtml}"</span>`;
          row.appendChild(aEl);
        }
      }

      const closeTag = document.createElement('span');
      closeTag.className = 'qd-xml-tag';
      closeTag.textContent = (hasChildren || directText) ? '>' : ' />';
      row.appendChild(closeTag);

      if(childElCount > 0){
        const badge = document.createElement('span');
        badge.className = 'qd-jn-badge';
        badge.textContent = QI18N.t('ms.n_items', { n: childElCount });
        row.appendChild(badge);
      } else if(directText){
        const vEl = document.createElement('span');
        vEl.className = 'qd-jn-val t-str';
        const isLong = directText.length > STR_PREVIEW;
        const exp = isLong && strExpandedSet.has(id);
        const shown = (!isLong || exp) ? directText : formatSnippet(directText, curRx, false);
        if(curRx && isHit && shown.length <= STR_HL_MAX) vEl.innerHTML = QFINDBAR.highlightText(shown, curRx);
        else vEl.textContent = shown;
        row.appendChild(vEl);
        if(isLong){
          const moreBtn = document.createElement('button');
          moreBtn.type = 'button';
          moreBtn.className = 'qd-jn-str-more';
          moreBtn.dataset.act = 'toggleStr';
          moreBtn.textContent = exp ? QI18N.t('dv.str_collapse') : QI18N.t('dv.str_expand_all', { size: fmtSizeCompact(directText.length) });
          row.appendChild(moreBtn);
        }
      }

      const acts = document.createElement('span');
      acts.className = 'qd-jn-acts';
      acts.innerHTML = `<button type="button" class="qd-mini-btn" data-act="xmlcp" data-tip="${esc(QI18N.t('dp.copy_node'))}">${ICONS.copy}</button>`;
      row.appendChild(acts);
      return row;
    }

    function paintViewport(){
      rafId = 0;
      if(!scrollEl || !scrollEl.isConnected) return;
      const total = visibleIds.length;
      if(!total){
        padTopEl.style.height = '0px';
        padBotEl.style.height = '0px';
        itemsEl.innerHTML = `<div class="qd-empty">${esc(QI18N.t('dp.no_match_node'))}</div>`;
        return;
      }

      const rssH = rssEl ? rssEl.offsetHeight : 0;
      const st = Math.max(0, scrollEl.scrollTop - rssH);
      const vh = scrollEl.clientHeight || 480;
      const firstVis = findStartIndex(st);
      const start = Math.max(0, firstVis - OVERSCAN);
      const countVis = Math.ceil(vh / rowH) + OVERSCAN * 2 + 4;
      const end = Math.min(total, start + countVis);

      const topH = rowOffsetTop(start);
      let midH = 0;
      for(let i = start; i < end; i++){
        midH += rowH + (extraHeights.get(visibleIds[i]) || 0);
      }
      const totalH = total * rowH + totalExtraHeight();
      const botH = Math.max(0, totalH - topH - midH);

      padTopEl.style.height = topH + 'px';
      padBotEl.style.height = botH + 'px';

      const activeHitId = (hitIds && hitIds.length && curHitIdx >= 0 && curHitIdx < hitIds.length) ? hitIds[curHitIdx] : -1;
      const frag = document.createDocumentFragment();
      for(let i = start; i < end; i++){
        const id = visibleIds[i];
        const rowEl = isXml ? buildXmlRowEl(id, id === activeHitId) : buildJsonRowEl(id, id === activeHitId);
        if(id === activeHitId){
          const firstMk = rowEl.querySelector('mark.search-mark');
          if(firstMk) firstMk.classList.add('cur');
        }
        frag.appendChild(rowEl);
      }
      itemsEl.textContent = '';
      itemsEl.appendChild(frag);

      // 首次测量行高与展开长文本/解码盒的额外高度，保持滚动条高度精准。
      const children = itemsEl.children;
      if(!measuredOnce && children.length){
        const h0 = children[0].offsetHeight;
        if(h0 >= 18 && h0 <= 36){
          rowH = h0;
          measuredOnce = true;
        }
      }
      let extraChanged = false;
      for(let i = 0; i < children.length; i++){
        const el = children[i];
        const id = Number(el.dataset.vtId);
        const h = el.offsetHeight;
        const diff = h > rowH + 1 ? (h - rowH) : 0;
        const prev = extraHeights.get(id) || 0;
        if(diff !== prev){
          if(diff > 0) extraHeights.set(id, diff);
          else extraHeights.delete(id);
          extraChanged = true;
        }
      }
      if(extraChanged){
        const newTotalH = total * rowH + totalExtraHeight();
        let newMidH = 0;
        for(let i = start; i < end; i++) newMidH += rowH + (extraHeights.get(visibleIds[i]) || 0);
        padBotEl.style.height = Math.max(0, newTotalH - topH - newMidH) + 'px';
      }
    }

    function schedulePaint(){
      if(!rafId) rafId = requestAnimationFrame(paintViewport);
    }

    function jumpToNodeId(targetId){
      if(targetId < 0) return;
      if(expandAncestors(targetId)) rebuildVisible();
      const visIdx = visibleIds.indexOf(targetId);
      if(visIdx < 0) return;
      const rssH = rssEl ? rssEl.offsetHeight : 0;
      const y = rssH + rowOffsetTop(visIdx);
      const vh = scrollEl.clientHeight || 400;
      scrollEl.scrollTop = Math.max(0, y - Math.floor(vh / 3));
      paintViewport();
    }

    function updateFindStatus(){
      if(!findCtrl) return;
      const totalHits = hitIds ? hitIds.length : 0;
      findCtrl.updateStatus({
        q: filterQ,
        cur: totalHits ? curHitIdx : 0,
        hits: totalHits,
        rowMatched: totalHits,
        rowTotal: n,
        err: curRxErr,
      });
    }

    function applyFilter(scrollCur){
      const mySeq = ++filterSeq;
      if(!filterQ){
        curRx = null;
        curRxErr = false;
        selfHit = null;
        subHit = null;
        hitIds = null;
        curHitIdx = 0;
        rebuildVisible();
        paintViewport();
        updateFindStatus();
        return;
      }
      const built = QFINDBAR.buildRx(filterQ, filterCs, filterRe);
      curRx = built.rx;
      curRxErr = built.err;
      if(built.err || !built.rx){
        selfHit = null;
        subHit = null;
        hitIds = null;
        curHitIdx = 0;
        rebuildVisible();
        paintViewport();
        updateFindStatus();
        return;
      }

      const finish = (res) => {
        if(mySeq !== filterSeq || !scrollEl.isConnected) return;
        selfHit = res.selfHit;
        subHit = res.subHit;
        hitIds = res.hitIds;
        curHitIdx = 0;
        expandAllMatching();
        rebuildVisible();
        if(scrollCur && hitIds && hitIds.length){
          jumpToNodeId(hitIds[0]);
        } else {
          scrollEl.scrollTop = 0;
          paintViewport();
        }
        updateFindStatus();
      };

      if(treeId && n >= WORKER_FILTER_MIN && canUseWorker()){
        callWorker({ op: 'filter', treeId, q: filterQ, cs: filterCs, re: filterRe }).then((msg) => {
          if(mySeq !== filterSeq || !scrollEl.isConnected) return;
          if(msg && msg.ok && !msg.err && !msg.cleared && msg.selfHit){
            finish(msg);
          } else {
            finish(filterTreeSync(tree, curRx));
          }
        }).catch(() => {
          if(mySeq !== filterSeq || !scrollEl.isConnected) return;
          finish(filterTreeSync(tree, curRx));
        });
      } else {
        finish(filterTreeSync(tree, curRx));
      }
    }

    // 滚动监听（单帧合并）
    scrollEl.addEventListener('scroll', schedulePaint, { passive: true });

    // 事件委托：展开/折叠、长字符串展开、智能解码、快捷复制、行选中
    scrollEl.addEventListener('click', (e) => {
      const strBtn = e.target.closest('.qd-jn-str-more[data-act="toggleStr"]');
      if(strBtn){
        e.stopPropagation();
        const r = strBtn.closest('.qd-vt-row');
        if(!r) return;
        const id = Number(r.dataset.vtId);
        if(strExpandedSet.has(id)) strExpandedSet.delete(id);
        else strExpandedSet.add(id);
        extraHeights.delete(id);
        paintViewport();
        return;
      }
      const actBtn = e.target.closest('.qd-mini-btn[data-act]');
      if(actBtn){
        e.stopPropagation();
        const r = actBtn.closest('.qd-vt-row');
        if(!r) return;
        const id = Number(r.dataset.vtId);
        const act = actBtn.getAttribute('data-act');
        if(act === 'path'){
          clickCopy(actBtn, computeJsonPath(tree, id), QI18N.t('dv.copied_jsonpath'));
        } else if(act === 'val'){
          const kd = tree.kind[id];
          const isObj = kd === KIND_OBJ || kd === KIND_ARR;
          const val = isObj ? JSON.stringify(materializeJsonValue(tree, id), null, 2) : String(tree.vals[id]);
          clickCopy(actBtn, val, QI18N.t('df.copied_value'));
        } else if(act === 'xmlcp'){
          clickCopy(actBtn, serializeXmlSubtree(tree, id), QI18N.t('dp.copied_xml_node'));
        }
        return;
      }
      const decBtn = e.target.closest('.qd-dec-chip');
      if(decBtn){
        e.stopPropagation();
        const r = decBtn.closest('.qd-vt-row');
        if(!r || typeof detectSmartDecodes !== 'function' || typeof toggleSmartDecodeBox !== 'function') return;
        const id = Number(r.dataset.vtId);
        const val = tree.vals[id];
        if(typeof val !== 'string') return;
        const decs = detectSmartDecodes(val);
        if(decs && decs.length) toggleSmartDecodeBox(decBtn, decs);
        return;
      }
      const tog = e.target.closest('.qd-jn-toggle');
      if(tog && !tog.classList.contains('leaf')){
        e.stopPropagation();
        const r = tog.closest('.qd-vt-row');
        if(!r) return;
        const id = Number(r.dataset.vtId);
        expanded[id] = expanded[id] ? 0 : 1;
        rebuildVisible();
        paintViewport();
        return;
      }
      if(e.target.closest('button, .qd-dec-box')) return;
      const r = e.target.closest('.qd-vt-row');
      if(r){
        const id = Number(r.dataset.vtId);
        if(selectedId !== id){
          selectedId = id;
          itemsEl.querySelectorAll('.qd-vt-row.sel').forEach(el => el.classList.remove('sel'));
          r.classList.add('sel');
        }
      }
    });

    scrollEl.addEventListener('dblclick', (e) => {
      if(e.target.closest('button, .qd-dec-box')) return;
      const r = e.target.closest('.qd-vt-row');
      if(!r) return;
      const id = Number(r.dataset.vtId);
      if(tree.firstChild[id] >= 0){
        expanded[id] = expanded[id] ? 0 : 1;
        rebuildVisible();
        paintViewport();
      }
    });

    if(!isXml && typeof openJsonTreeMenu === 'function'){
      scrollEl.addEventListener('contextmenu', (e) => {
        const r = e.target.closest('.qd-vt-row');
        if(!r) return;
        const id = Number(r.dataset.vtId);
        e.preventDefault();
        e.stopPropagation();
        selectedId = id;
        itemsEl.querySelectorAll('.qd-vt-row.sel').forEach(el => el.classList.remove('sel'));
        r.classList.add('sel');
        const kd = tree.kind[id];
        const isContainer = (kd === KIND_OBJ || kd === KIND_ARR) && tree.count[id] > 0;
        openJsonTreeMenu(e.clientX, e.clientY, {
          key: tree.keys[id],
          value: (kd === KIND_OBJ || kd === KIND_ARR) ? materializeJsonValue(tree, id) : tree.vals[id],
          path: computeJsonPath(tree, id),
          isContainer,
          onSub(exp){
            setSubtreeExpanded(id, exp);
            rebuildVisible();
            paintViewport();
          },
        });
      });
    }

    findCtrl = QFINDBAR.bindInline(host, {
      debounceMs: 110,
      onChange(st){
        filterQ = st.q;
        filterCs = st.cs;
        filterRe = st.re;
        curHitIdx = 0;
        applyFilter(true);
      },
      onStep(delta){
        if(!hitIds || !hitIds.length) return;
        curHitIdx = (curHitIdx + delta + hitIds.length) % hitIds.length;
        jumpToNodeId(hitIds[curHitIdx]);
        updateFindStatus();
      },
    });

    const btnExp2 = host.querySelector('[data-vt-act="expand2"]');
    if(btnExp2){
      btnExp2.onclick = () => { setDepthExpand(2); rebuildVisible(); scrollEl.scrollTop = 0; paintViewport(); };
    }
    const btnExpAll = host.querySelector('[data-vt-act="expandAll"]');
    if(btnExpAll){
      btnExpAll.onclick = () => {
        for(let i = 0; i < n; i++) expanded[i] = tree.firstChild[i] >= 0 ? 1 : 0;
        rebuildVisible();
        paintViewport();
      };
    }
    const btnColAll = host.querySelector('[data-vt-act="collapseAll"]');
    if(btnColAll){
      btnColAll.onclick = () => {
        expanded.fill(0);
        rebuildVisible();
        scrollEl.scrollTop = 0;
        paintViewport();
      };
    }

    rebuildVisible();
    paintViewport();
  }

  // ---------- 公共入口：JSON 虚拟树 ----------
  function mountJsonTree(host, rawText, deps){
    const rawStr = String(rawText || '');
    const myGen = (host._jtGen || 0) + 1;
    host._jtGen = myGen;
    const _QD = window._QDetail || {};
    if(typeof _QD.cancelAreaLoading === 'function') _QD.cancelAreaLoading(host);

    const cached = cacheGet('json', rawStr);
    if(cached){
      renderVirtualTree(host, { format: 'json', tree: cached.tree, treeId: cached.treeId, rawLen: rawStr.length, deps });
      return;
    }

    if(rawStr.length < WORKER_PARSE_MIN || !canUseWorker()){
      try{
        const trimmed = rawStr.charCodeAt(0) === 0xFEFF ? rawStr.slice(1).trim() : rawStr.trim();
        const parsed = JSON.parse(trimmed);
        const flat = flattenJsonSync(parsed);
        cachePut('json', rawStr, { raw: rawStr, tree: flat, treeId: '' });
        renderVirtualTree(host, { format: 'json', tree: flat, treeId: '', rawLen: rawStr.length, deps });
      }catch(_e){
        host.innerHTML = `<div class="qd-empty">${esc(QI18N.t('dv.invalid_json_tree'))}</div>`;
      }
      return;
    }

    const loadingCtrl = typeof _QD.mountAreaLoading === 'function'
      ? _QD.mountAreaLoading(host, { kind: 'parse', sizeBytes: rawStr.length })
      : null;

    callWorker({ op: 'parseJson', text: rawStr }).then((msg) => {
      if(loadingCtrl && typeof loadingCtrl.cancel === 'function') loadingCtrl.cancel();
      if(!host.isConnected || host._jtGen !== myGen) return;
      if(!msg || !msg.ok || !msg.tree){
        host.innerHTML = `<div class="qd-empty">${esc(QI18N.t('dv.invalid_json_tree'))}</div>`;
        return;
      }
      cachePut('json', rawStr, { raw: rawStr, tree: msg.tree, treeId: msg.treeId || '' });
      renderVirtualTree(host, { format: 'json', tree: msg.tree, treeId: msg.treeId || '', rawLen: rawStr.length, deps });
    }).catch(() => {
      if(loadingCtrl && typeof loadingCtrl.cancel === 'function') loadingCtrl.cancel();
      if(!host.isConnected || host._jtGen !== myGen) return;
      try{
        const parsed = JSON.parse(rawStr.trim());
        const flat = flattenJsonSync(parsed);
        renderVirtualTree(host, { format: 'json', tree: flat, treeId: '', rawLen: rawStr.length, deps });
      }catch(_e){
        host.innerHTML = `<div class="qd-empty">${esc(QI18N.t('dv.invalid_json_tree'))}</div>`;
      }
    });
  }

  // ---------- 公共入口：XML 虚拟树 ----------
  function mountXmlTree(host, xmlText, deps){
    const rawStr = String(xmlText || '');
    const myGen = (host._xtGen || 0) + 1;
    host._xtGen = myGen;
    const _QD = window._QDetail || {};
    if(typeof _QD.cancelAreaLoading === 'function') _QD.cancelAreaLoading(host);

    const cached = cacheGet('xml', rawStr);
    if(cached){
      renderVirtualTree(host, { format: 'xml', tree: cached.tree, treeId: cached.treeId, rawLen: rawStr.length, deps });
      return;
    }

    const fallbackDom = () => {
      const res = flattenXmlDomSync(rawStr);
      if(!res.ok){
        host.innerHTML = `<div class="qd-preview-wrap"><div class="qd-preview-bar"><span class="qd-pv-badge warn">${esc(QI18N.t('dp.xml_parse_fail'))}</span></div><div class="qd-empty">${esc(res.errMsg)}</div></div>`;
        return;
      }
      cachePut('xml', rawStr, { raw: rawStr, tree: res.tree, treeId: '' });
      renderVirtualTree(host, { format: 'xml', tree: res.tree, treeId: '', rawLen: rawStr.length, deps });
    };

    if(rawStr.length < WORKER_PARSE_MIN || !canUseWorker()){
      fallbackDom();
      return;
    }

    const loadingCtrl = typeof _QD.mountAreaLoading === 'function'
      ? _QD.mountAreaLoading(host, { kind: 'parse', sizeBytes: rawStr.length })
      : null;

    callWorker({ op: 'parseXml', text: rawStr }).then((msg) => {
      if(loadingCtrl && typeof loadingCtrl.cancel === 'function') loadingCtrl.cancel();
      if(!host.isConnected || host._xtGen !== myGen) return;
      if(!msg || !msg.ok || !msg.tree){
        fallbackDom();
        return;
      }
      cachePut('xml', rawStr, { raw: rawStr, tree: msg.tree, treeId: msg.treeId || '' });
      renderVirtualTree(host, { format: 'xml', tree: msg.tree, treeId: msg.treeId || '', rawLen: rawStr.length, deps });
    }).catch(() => {
      if(loadingCtrl && typeof loadingCtrl.cancel === 'function') loadingCtrl.cancel();
      if(!host.isConnected || host._xtGen !== myGen) return;
      fallbackDom();
    });
  }

  window.QDetailVTree = {
    mountJsonTree,
    mountXmlTree,
  };
})();
