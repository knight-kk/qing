// 会话详情只读 CodeMirror 6 代码视图引擎（window.QDetailCM）。
// 复用 vendored editor.bundle.js（window.QCM），统一承接 JSON / Text / Raw / HTTP 原始报文视图：
// 按槽位复用 EditorView 池消除切流 DOM/GC 抖动，原生 Lezer 增量高亮与代码折叠，
// 可视区 Decoration 检索与超大单行自动降级护栏，保持既有快捷键/右键菜单/主题令牌一致。
(function(){
  'use strict';

  const GIANT_LINE_LIMIT = 20000;
  const STRUCTURED_MAX_LINE = 256 * 1024;
  const GIANT_SCAN_LINES = 4000;
  const STREAM_TOKEN_MAX_POS = 10500;
  // 大体积 JSON / HTTP+JSON 触发扁平 Uint32Array 一次性全量词法着色的阈值：
  // 高于 64KB 时避开 CM6 视口 + 100KB 懒解析导致的滚动分段上色，
  // 单行 >8,000 字符时避开 CM6 StreamLanguage 内置的 10,000 字符/行硬截断。
  const FLAT_JSON_THRESHOLD = 64 * 1024;
  const FLAT_LINE_TRIGGER = 8000;
  // CM6 在 lineWrapping 模式下会对单行 ≥20,000 字符启用 ensureLineGaps 插入占位 <div>，
  // 遇到中英混排时按当前片段像素密度线性外推会导致视口中间出现大片空白截断。
  // 在自动换行开启且存在超长行（>16,000 字符）时，将超长行按 ~2,048 字符切为虚拟展示子行，
  // 彻底避开 ensureLineGaps，由 CM6 原生行级 B-tree HeightMap 做 60fps 精确虚拟滚动。
  const WRAP_CHUNK_TRIGGER = 16000;
  const WRAP_CHUNK_MAX_LINE = 4096;
  const WRAP_CHUNK_LEN = 2048;
  const SYNC_PRETTY_MAX = 16 * 1024;
  const FIND_MAX_HITS = 20000;
  const FIND_TIME_BUDGET_MS = 35;
  const PENDING_MAX = 64;
  const PRETTY_CACHE_MAX = 16;
  const PRETTY_CACHE_BYTES = 8 * 1024 * 1024;
  const PRETTY_PREWARM_MAX = 2 * 1024 * 1024;
  const PRETTY_INFLIGHT_MAX = 2;
  const SLOT_KEEP_MAX = 2;
  const LINE_NUM_MIN_DIGITS = 4;

  const FOLDABLE_LANGS = {
    json: true, xml: true, html: true, css: true,
    js: true, jsx: true, ts: true, yaml: true, python: true, http: true,
  };

  let _pendingSeq = 0;
  const _pendingMounts = new Map();
  const _pool = Object.create(null); // slot -> entry (最近活跃)
  const _slotKeep = Object.create(null); // slot -> entry[] (同流切页签 LRU 保活，最多 SLOT_KEEP_MAX 项)
  const _activeCtrls = new Set();

  // 有界异步 JSON 格式化缓存（仅缓存格式化文本，高亮完全交给 CM6 视口增量解析）
  const _prettyCache = new Map();
  const _prettyInFlight = new Set();
  let _prettyCacheBytes = 0;

  let _sharedHighlightExt = null;
  let _sharedThemeExt = null;
  let _sharedFoldUiExt = null;
  let _sharedDefaultLnExt = null;
  let _setSearchEff = null;
  let _searchField = null;
  let _searchPlugin = null;
  let _setFlatTokEff = null;
  let _flatTokField = null;
  let _flatTokPlugin = null;
  let _flatFoldServiceExt = null;
  let _flatMarks = null;
  let _copyListenerWired = false;
  const _httpLangCache = Object.create(null);
  const _streamLangCache = Object.create(null);

  function getQCM(){
    const q = window.QCM;
    return (q && q.EditorView && q.EditorState && q.Compartment) ? q : null;
  }

  function isReady(){
    return !!getQCM();
  }

  function prettyCacheKey(text){
    const s = String(text || '');
    return s.length + '|' + s.slice(0, 48) + '|' + s.slice(-48);
  }

  function prettyCacheGet(key){
    const hit = _prettyCache.get(key);
    if(!hit) return null;
    _prettyCache.delete(key);
    _prettyCache.set(key, hit);
    return hit;
  }

  function prettyCachePut(key, val){
    const sz = (val && val.pretty ? val.pretty.length : 0) + 64;
    if(_prettyCache.has(key)){
      _prettyCacheBytes -= (_prettyCache.get(key)._sz || 0);
      _prettyCache.delete(key);
    }
    val._sz = sz;
    _prettyCache.set(key, val);
    _prettyCacheBytes += sz;
    while(_prettyCache.size > PRETTY_CACHE_MAX || _prettyCacheBytes > PRETTY_CACHE_BYTES){
      const k0 = _prettyCache.keys().next().value;
      if(k0 === undefined) break;
      _prettyCacheBytes -= ((_prettyCache.get(k0) || {})._sz || 0);
      _prettyCache.delete(k0);
    }
  }

  function analyzeDocLines(text, limit){
    const s = String(text || '');
    const lim = limit || GIANT_LINE_LIMIT;
    if(!s.length) return { lines: 1, maxLine: 0, hasGiant: false, useStreamFallback: false };
    let pos = 0;
    let lines = 0;
    let maxLine = 0;
    const n = s.length;
    while(pos <= n && lines < GIANT_SCAN_LINES){
      const nl = s.indexOf('\n', pos);
      const len = nl < 0 ? (n - pos) : (nl - pos);
      if(len > maxLine) maxLine = len;
      lines++;
      if(nl < 0) break;
      pos = nl + 1;
    }
    const hasGiant = maxLine > lim;
    // 结构化多行文档（如已格式化的 JSON 仅夹带单个中等 base64 字段）保留完整 Lezer 折叠；
    // 压缩少行大报文或单行超过 256KB 时切至 CM6 StreamLanguage（内置单行 10,000 字符上限），兼顾速度与着色。
    const useStreamFallback = hasGiant && (lines <= 10 || maxLine > STRUCTURED_MAX_LINE);
    return { lines, maxLine, hasGiant, useStreamFallback };
  }

  function hasGiantLine(text, limit){
    return analyzeDocLines(text, limit).hasGiant;
  }

  function isSoftBreakChar(code){
    return code === 0x20 || code === 0x09 || code === 0x2C || code === 0x3B ||
      code === 0x3E || code === 0x7D || code === 0x5D ||
      code === 0xFF0C || code === 0x3002 || code === 0x3001;
  }

  // 将含超长行的文档在自动换行态下构造为「展示分片视图」：
  // 原始文档 _normStr 与展示文档 displayText 之间通过有序数组 virtBreaks 建立 O(log K) 双向映射，
  // 保证行号、全文检索、选区复制均与原文严格一致，同时每行长度始终远低于 CM6 20K 阈值。
  function buildSoftWrapView(normStr, wrapWanted, maxLine){
    if(!wrapWanted || maxLine <= WRAP_CHUNK_TRIGGER){
      return { displayText: normStr, virtBreaks: null, dispLineNums: null };
    }
    const segs = [];
    const virtBreaks = [];
    const dispLineNums = [];
    const n = normStr.length;
    let lineStart = 0;
    let realLine = 1;
    while(lineStart <= n){
      const nl = normStr.indexOf('\n', lineStart);
      const lineEnd = nl < 0 ? n : nl;
      const lineLen = lineEnd - lineStart;
      if(lineLen <= WRAP_CHUNK_MAX_LINE){
        segs.push(normStr.slice(lineStart, lineEnd));
        dispLineNums.push(String(realLine));
      } else {
        let pos = lineStart;
        let first = true;
        while(pos < lineEnd){
          let cut;
          if(lineEnd - pos <= WRAP_CHUNK_LEN + 512){
            cut = lineEnd;
          } else {
            cut = pos + WRAP_CHUNK_LEN;
            const minCut = Math.max(pos + 256, cut - 128);
            for(let k = cut - 1; k >= minCut; k--){
              if(isSoftBreakChar(normStr.charCodeAt(k))){
                cut = k + 1;
                break;
              }
            }
            // 不在 UTF-16 代理对中间或反斜杠转义符中间断行
            if(cut > pos + 1){
              const prevCode = normStr.charCodeAt(cut - 1);
              if(prevCode >= 0xD800 && prevCode <= 0xDBFF) cut--;
            }
            let bs = 0;
            for(let k = cut - 1; k >= pos && normStr.charCodeAt(k) === 0x5C; k--) bs++;
            if((bs & 1) === 1 && cut > pos + 1) cut--;
            if(cut <= pos) cut = Math.min(lineEnd, pos + WRAP_CHUNK_LEN);
          }
          segs.push(normStr.slice(pos, cut));
          dispLineNums.push(first ? String(realLine) : '');
          first = false;
          if(cut < lineEnd) virtBreaks.push(cut);
          pos = cut;
        }
      }
      if(nl < 0) break;
      lineStart = nl + 1;
      realLine++;
    }
    if(!virtBreaks.length){
      return { displayText: normStr, virtBreaks: null, dispLineNums: null, maxRealLine: realLine };
    }
    return { displayText: segs.join('\n'), virtBreaks, dispLineNums, maxRealLine: realLine };
  }

  function origToDispStart(virtBreaks, pos){
    if(!virtBreaks || !virtBreaks.length) return pos;
    let lo = 0, hi = virtBreaks.length;
    while(lo < hi){
      const mid = (lo + hi) >>> 1;
      if(virtBreaks[mid] <= pos) lo = mid + 1;
      else hi = mid;
    }
    return pos + lo;
  }

  function origToDispEnd(virtBreaks, pos){
    if(!virtBreaks || !virtBreaks.length) return pos;
    let lo = 0, hi = virtBreaks.length;
    while(lo < hi){
      const mid = (lo + hi) >>> 1;
      if(virtBreaks[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    return pos + lo;
  }

  function dispToOrigPos(virtBreaks, dPos){
    if(!virtBreaks || !virtBreaks.length) return dPos;
    let lo = 0, hi = virtBreaks.length;
    while(lo < hi){
      const mid = (lo + hi) >>> 1;
      if(virtBreaks[mid] + mid < dPos) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, dPos - lo);
  }

  function normalizeLang(lang){
    const l = String(lang || '').toLowerCase().trim();
    if(!l || l === 'plain' || l === 'txt' || l === 'text') return 'plain';
    if(l === 'auto') return 'auto';
    if(l === 'javascript' || l === 'mjs' || l === 'cjs') return 'js';
    if(l === 'typescript' || l === 'tsx') return 'ts';
    if(l === 'htm' || l === 'xhtml') return 'html';
    if(l === 'svg') return 'xml';
    if(l === 'yml') return 'yaml';
    if(l === 'py') return 'python';
    if(l === 'sh' || l === 'bash' || l === 'zsh') return 'shell';
    if(l === 'proto') return 'protobuf';
    if(l === 'ini' || l === 'toml' || l === 'conf' || l === 'env') return 'properties';
    if(l === 'md') return 'markdown';
    if(l === 'gql') return 'graphql';
    if(l === 'ndjson' || l === 'jsonl') return 'json';
    if(l === 'c++' || l === 'cc' || l === 'cxx' || l === 'hpp') return 'cpp';
    if(l === 'cs' || l === 'c#') return 'csharp';
    if(l === 'kt') return 'kotlin';
    if(l === 'rb') return 'ruby';
    if(l === 'rs') return 'rust';
    return l;
  }

  function resolveAutoLang(text){
    const raw = String(text || '').slice(0, 4096);
    const head = (typeof window.bodySniffHead === 'function')
      ? window.bodySniffHead(raw)
      : raw.replace(/^\uFEFF/, '').trimStart();
    if(!head) return 'plain';
    if(head.charAt(0) === '{' || head.charAt(0) === '['){
      if(/^[\[{]\s*(?:"[^"\n]*"\s*:|[\[{]|true\b|false\b|null\b|-?\d|"[^"\n]*"\s*[,\]])/.test(head)) return 'json';
    }
    const tagHead = head.replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
    if(/^<!doctype html/i.test(tagHead) || /^<html[\s>]/i.test(tagHead)) return 'html';
    if(/^<\?xml/i.test(tagHead) || /^<[a-z_][\w:.-]*[\s>]/i.test(tagHead)) return 'xml';
    if(/^HTTP\/\d/i.test(head) || /^[A-Z]{3,10}\s+\S+\s+HTTP\/\d/i.test(head)) return 'http';
    if(/^(?:event|data|id|retry)\s*:/m.test(head) && /^data\s*:/m.test(head)) return 'sse';
    if(/^(?:query|mutation|subscription|fragment)\b[\s{(]/i.test(head)) return 'graphql';
    if(/^(?:diff --git|---\s+\S+|\+\+\+\s+\S+|@@\s+-\d)/m.test(head)) return 'diff';
    if(/^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i.test(head)) return 'sql';
    if(/^[.#@]?[^{}\n]+\{[\s\S]*[a-z-]+\s*:/i.test(head) && /\}/.test(head)) return 'css';
    if(/\b(?:function|const|let|var|import|export|async|return|class)\b/.test(head) && /[;{}]/.test(head)) return 'js';
    if(/^(?:#{1,6}\s|```)/m.test(head)) return 'markdown';
    if(/^[A-Za-z_][\w.-]*\s*:\s*\S/m.test(head) && !/[;{}]/.test(head.slice(0, 200))){
      const kvLines = head.match(/^[A-Za-z_][\w.-]*\s*:/gm);
      if(kvLines && kvLines.length >= 2) return 'yaml';
    }
    return 'plain';
  }

  function looksLikeJsonPayload(str, isTruncated){
    if(isTruncated) return true;
    const raw = String(str || '').slice(0, 512);
    const head = (typeof window.bodySniffHead === 'function')
      ? window.bodySniffHead(raw)
      : raw.replace(/^\uFEFF/, '').trimStart();
    return head.charAt(0) === '{' || head.charAt(0) === '[';
  }

  // 与 edx_editor.js 同源的 CSS 变量高亮表，保证 15 套 codethemes 与明暗主题零重绘实时联动。
  function getHighlightExt(Q){
    if(_sharedHighlightExt) return _sharedHighlightExt;
    const t = Q.tags;
    _sharedHighlightExt = Q.syntaxHighlighting(Q.HighlightStyle.define([
      { tag: t.propertyName, color: 'var(--hl-attr, inherit)' },
      { tag: t.attributeName, color: 'var(--hl-attribute, var(--hl-attr, inherit))' },
      { tag: [t.string, t.attributeValue, t.docString, t.special(t.string)], color: 'var(--hl-string, inherit)' },
      { tag: [t.number, t.integer, t.float], color: 'var(--hl-number, inherit)' },
      { tag: t.special(t.number), color: 'var(--hl-number, var(--orange, inherit))', fontWeight: '600' },
      { tag: [t.bool, t.null, t.atom, t.literal], color: 'var(--hl-literal, inherit)' },
      { tag: [t.punctuation, t.separator, t.bracket, t.squareBracket, t.paren, t.brace], color: 'var(--hl-punctuation, inherit)' },
      { tag: t.tagName, color: 'var(--hl-name, inherit)' },
      { tag: t.angleBracket, color: 'var(--hl-tag, inherit)' },
      { tag: [t.meta, t.documentMeta, t.processingInstruction, t.annotation], color: 'var(--hl-meta, inherit)' },
      { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--hl-comment, inherit)', fontStyle: 'var(--hl-comment-fs, normal)' },
      { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.self], color: 'var(--hl-keyword, inherit)' },
      { tag: t.special(t.keyword), color: 'var(--hl-keyword, var(--k-method, inherit))', fontWeight: '600' },
      { tag: t.operator, color: 'var(--hl-operator, inherit)' },
      { tag: t.variableName, color: 'var(--hl-variable, inherit)' },
      { tag: t.typeName, color: 'var(--hl-type, inherit)' },
      { tag: t.className, color: 'var(--hl-title-class, var(--hl-class, var(--hl-type, inherit)))' },
      { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.definition(t.propertyName)], color: 'var(--hl-title-function, var(--hl-title, var(--hl-attr, inherit)))' },
      { tag: t.standard(t.variableName), color: 'var(--hl-built-in, var(--hl-type, inherit))' },
      { tag: t.regexp, color: 'var(--hl-regexp, var(--hl-string, inherit))' },
      { tag: t.escape, color: 'var(--hl-char-escape, var(--hl-regexp, var(--hl-literal, inherit)))' },
      { tag: [t.link, t.url], color: 'var(--hl-link, var(--hl-string, inherit))' },
      { tag: t.heading, color: 'var(--hl-section, inherit)' },
      { tag: t.strong, color: 'var(--hl-strong, var(--hl-keyword, inherit))', fontWeight: '600' },
      { tag: t.emphasis, color: 'var(--hl-emphasis, var(--hl-string, inherit))', fontStyle: 'italic' },
      { tag: t.inserted, color: 'var(--hl-addition, var(--hl-string, inherit))' },
      { tag: t.deleted, color: 'var(--hl-deletion, var(--hl-name, inherit))' },
      { tag: t.invalid, color: 'var(--hl-deletion, var(--hl-name, inherit))' },
    ]));
    return _sharedHighlightExt;
  }

  function getBaseThemeExt(Q){
    if(_sharedThemeExt) return _sharedThemeExt;
    _sharedThemeExt = Q.EditorView.theme({
      '&': {
        backgroundColor: 'var(--bg)',
        color: 'var(--k-codefg)',
        fontFamily: 'var(--font-mono)',
        fontSize: 'var(--fs-2)',
        height: '100%',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        fontSize: 'var(--fs-2)',
        lineHeight: '1.6',
        overflow: 'auto',
      },
      '.cm-content': {
        padding: '10px 14px 12px 0',
        caretColor: 'transparent',
      },
      '.cm-line': {
        padding: '0 4px 0 2px',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--bg)',
        color: 'var(--k-ln)',
        borderRight: 'none',
        paddingLeft: '2px',
        paddingRight: '0',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        minWidth: '40px',
        textAlign: 'right',
        padding: '0 2px 0 2px',
        fontSize: 'var(--fs-1)',
        lineHeight: 'calc(var(--fs-2) * 1.6)',
        fontVariantNumeric: 'tabular-nums',
      },
      '.cm-foldGutter': {
        width: '14px',
        minWidth: '14px',
        flex: '0 0 14px',
      },
      '.cm-foldGutter .cm-gutterElement': {
        padding: '0',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
      },
      '.cm-foldGutter span': {
        padding: '0',
      },
      '.cm-foldPlaceholder': {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'var(--bg3)',
        border: '1px solid var(--line)',
        color: 'var(--fg3)',
        borderRadius: 'var(--r-xs)',
        padding: '0 5px',
        margin: '0 3px',
        lineHeight: '1.3',
        fontSize: 'var(--fs-0)',
        cursor: 'pointer',
      },
      '&.cm-focused': {
        outline: 'none',
      },
    });
    return _sharedThemeExt;
  }

  // 无回溯流式词法器集合：供 HTTP 复合报文正文、巨行降级以及无 Lezer 语法的语言共用，
  // 配合 CM6 StreamLanguage 内置的 10,000 字符/行硬停机机制，避免巨行卡顿同时不丢整篇配色。
  const _JS_KEYWORDS = new Set([
    'async','await','break','case','catch','class','const','continue','debugger','default',
    'delete','do','else','enum','export','extends','finally','for','from','function','if',
    'implements','import','in','instanceof','interface','let','new','of','package','private',
    'protected','public','return','static','super','switch','this','throw','try','type',
    'typeof','var','void','while','with','yield','func','go','defer','chan','map','struct',
    'select','range','fallthrough','final','abstract','synchronized','volatile','throws',
    'namespace','using','virtual','override','auto','extern','inline','sizeof','typedef',
    'template','typename','val','fun','object','when','companion','echo','foreach','endif',
    'def','end','module','require','elsif','unless','fn','mut','pub','impl','trait','match',
    'where','mod','use','crate','guard','protocol','actor'
  ]);
  const _JS_LITERALS = new Set(['true','false','null','undefined','NaN','Infinity','nil','None','True','False']);
  const _PY_KEYWORDS = new Set([
    'and','as','assert','async','await','break','class','continue','def','del','elif','else',
    'except','finally','for','from','global','if','import','in','is','lambda','nonlocal','not',
    'or','pass','raise','return','try','while','with','yield'
  ]);
  const _GQL_KEYWORDS = new Set([
    'query','mutation','subscription','fragment','on','type','interface','union','enum',
    'input','scalar','extend','implements','directive','schema','repeatable'
  ]);

  function _eatQuoted(stream, q){
    let escChar = false;
    while(!stream.eol() && stream.pos < STREAM_TOKEN_MAX_POS){
      const c = stream.next();
      if(escChar){ escChar = false; continue; }
      if(c === '\\'){ escChar = true; continue; }
      if(c === q) return true;
    }
    if(stream.pos >= STREAM_TOKEN_MAX_POS) stream.skipToEnd();
    return false;
  }

  function tokenJsonStream(stream, st){
    if(st && st.inJsonStr){
      const closed = _eatQuoted(stream, '"');
      if(closed){
        st.inJsonStr = false;
        if(stream.match(/^\s*:/, false)) return 'propertyName';
      }
      return 'string';
    }
    if(stream.eatSpace()) return null;
    const ch = stream.peek();
    if(ch === '"'){
      stream.next();
      const closed = _eatQuoted(stream, '"');
      if(!closed && st) st.inJsonStr = true;
      if(closed && stream.match(/^\s*:/, false)) return 'propertyName';
      return 'string';
    }
    if(ch === '-' || (ch >= '0' && ch <= '9')){
      if(stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number';
    }
    if(stream.match(/^(?:true|false)\b/)) return 'bool';
    if(stream.match(/^null\b/)) return 'null';
    if('{}[],:'.indexOf(ch) >= 0){
      stream.next();
      return 'punctuation';
    }
    stream.next();
    return null;
  }

  function tokenXmlStream(stream, st){
    if(st.attrQuote){
      const q = st.attrQuote;
      while(!stream.eol() && stream.pos < STREAM_TOKEN_MAX_POS){
        if(stream.next() === q){ st.attrQuote = ''; break; }
      }
      if(stream.pos >= STREAM_TOKEN_MAX_POS) stream.skipToEnd();
      return 'string';
    }
    if(st.inComment){
      if(stream.skipTo('-->')){
        stream.match('-->');
        st.inComment = false;
      } else {
        stream.skipToEnd();
      }
      return 'comment';
    }
    if(stream.match('<!--')){
      if(stream.skipTo('-->')){
        stream.match('-->');
      } else {
        st.inComment = true;
        stream.skipToEnd();
      }
      return 'comment';
    }
    if(stream.match(/^<!\[CDATA\[/)){
      if(stream.skipTo(']]>')) stream.match(']]>');
      else stream.skipToEnd();
      return 'meta';
    }
    if(!st.inTag){
      if(stream.match(/^<\/?/)){
        st.inTag = true;
        st.expectTagName = true;
        return 'angleBracket';
      }
      while(!stream.eol() && stream.peek() !== '<' && stream.pos < STREAM_TOKEN_MAX_POS) stream.next();
      if(stream.pos >= STREAM_TOKEN_MAX_POS) stream.skipToEnd();
      return null;
    }
    if(stream.eatSpace()) return null;
    if(stream.match(/^\/?>/)){
      st.inTag = false;
      st.expectTagName = false;
      return 'angleBracket';
    }
    if(st.expectTagName){
      st.expectTagName = false;
      if(stream.match(/^[?!]?[A-Za-z_][\w:.-]*/)) return 'tagName';
    }
    const ch = stream.peek();
    if(ch === '"' || ch === "'"){
      const q = stream.next();
      let closed = false;
      while(!stream.eol() && stream.pos < STREAM_TOKEN_MAX_POS){
        if(stream.next() === q){ closed = true; break; }
      }
      if(!closed) st.attrQuote = q;
      if(stream.pos >= STREAM_TOKEN_MAX_POS) stream.skipToEnd();
      return 'string';
    }
    if(ch === '='){
      stream.next();
      return 'punctuation';
    }
    if(stream.match(/^[A-Za-z_][\w:.-]*/)) return 'attributeName';
    stream.next();
    return null;
  }

  function tokenJsStream(stream, st, hashComment){
    if(st.inBlockComment){
      if(stream.skipTo('*/')){
        stream.match('*/');
        st.inBlockComment = false;
      } else {
        stream.skipToEnd();
      }
      return 'comment';
    }
    if(st.strQuote){
      if(_eatQuoted(stream, st.strQuote)) st.strQuote = '';
      return 'string';
    }
    if(st.inTemplate){
      if(_eatQuoted(stream, '`')) st.inTemplate = false;
      return 'string';
    }
    if(stream.eatSpace()) return null;
    if(stream.match('//')){
      stream.skipToEnd();
      return 'comment';
    }
    if(hashComment && stream.peek() === '#'){
      stream.skipToEnd();
      return 'comment';
    }
    if(stream.match('/*')){
      if(stream.skipTo('*/')){
        stream.match('*/');
      } else {
        st.inBlockComment = true;
        stream.skipToEnd();
      }
      return 'comment';
    }
    const ch = stream.peek();
    if(ch === '"' || ch === "'"){
      stream.next();
      if(!_eatQuoted(stream, ch)) st.strQuote = ch;
      return 'string';
    }
    if(ch === '`'){
      stream.next();
      if(!_eatQuoted(stream, '`')) st.inTemplate = true;
      return 'string';
    }
    if(ch >= '0' && ch <= '9'){
      if(stream.match(/^0[xX][0-9a-fA-F_]+/) || stream.match(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?n?/)) return 'number';
    }
    if(stream.match(/^[A-Za-z_$][\w$]*/)){
      const word = stream.current();
      if(_JS_KEYWORDS.has(word)) return 'keyword';
      if(_JS_LITERALS.has(word)) return 'bool';
      if(stream.match(/^\s*:/, false)) return 'propertyName';
      return 'variableName';
    }
    if(stream.match(/^[+\-*/%=!<>&|^~?:]+/)) return 'operator';
    if('{}()[],;.'.indexOf(ch) >= 0){
      stream.next();
      return 'punctuation';
    }
    stream.next();
    return null;
  }

  function tokenPythonStream(stream, st){
    if(st.pyQuote){
      if(stream.skipTo(st.pyQuote)){
        stream.match(st.pyQuote);
        st.pyQuote = '';
      } else {
        stream.skipToEnd();
      }
      return 'string';
    }
    if(stream.eatSpace()) return null;
    const ch = stream.peek();
    if(ch === '#'){ stream.skipToEnd(); return 'comment'; }
    if(ch === '@' && stream.match(/^@[A-Za-z_][\w.]*/)) return 'meta';
    if(stream.match(/^"""|^'''/)){
      const q3 = stream.current();
      if(stream.skipTo(q3)) stream.match(q3);
      else { st.pyQuote = q3; stream.skipToEnd(); }
      return 'string';
    }
    if(ch === '"' || ch === "'"){
      stream.next();
      _eatQuoted(stream, ch);
      return 'string';
    }
    if(ch >= '0' && ch <= '9'){
      if(stream.match(/^0[xXoObB][0-9a-fA-F_]+/) || stream.match(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?j?/)) return 'number';
    }
    if(stream.match(/^[A-Za-z_]\w*/)){
      const w = stream.current();
      if(_PY_KEYWORDS.has(w)) return 'keyword';
      if(w === 'True' || w === 'False' || w === 'None') return 'bool';
      return 'variableName';
    }
    if(stream.match(/^[+\-*/%=!<>&|^~]+/)) return 'operator';
    if('{}()[],:;.'.indexOf(ch) >= 0){ stream.next(); return 'punctuation'; }
    stream.next();
    return null;
  }

  function tokenCssStream(stream, st){
    if(st.inBlockComment){
      if(stream.skipTo('*/')){
        stream.match('*/');
        st.inBlockComment = false;
      } else {
        stream.skipToEnd();
      }
      return 'comment';
    }
    if(stream.eatSpace()) return null;
    if(stream.match('/*')){
      if(stream.skipTo('*/')) stream.match('*/');
      else { st.inBlockComment = true; stream.skipToEnd(); }
      return 'comment';
    }
    const ch = stream.peek();
    if(ch === '"' || ch === "'"){
      stream.next();
      _eatQuoted(stream, ch);
      return 'string';
    }
    if(ch === '{'){ stream.next(); st.braceDepth = (st.braceDepth || 0) + 1; return 'punctuation'; }
    if(ch === '}'){ stream.next(); st.braceDepth = Math.max(0, (st.braceDepth || 0) - 1); return 'punctuation'; }
    if(ch === '@' && stream.match(/^@[A-Za-z_-][\w-]*/)) return 'keyword';
    if(ch === '#' && stream.match(/^#[0-9a-fA-F]{3,8}\b/)) return (st.braceDepth > 0) ? 'number' : 'attributeName';
    if(ch === '!' && stream.match(/^!important\b/i)) return 'keyword';
    if((ch >= '0' && ch <= '9') || ch === '.' || ch === '-'){
      if(st.braceDepth > 0 && stream.match(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:%|px|em|rem|vh|vw|vmin|vmax|ch|ex|s|ms|deg|rad|fr|pt|cm|mm|in)?\b/)){
        return 'number';
      }
    }
    if(st.braceDepth > 0){
      if(stream.match(/^(?:--[A-Za-z0-9_-]+|[A-Za-z-][\w-]*)(?=\s*:)/)) return 'propertyName';
      if(stream.match(/^[A-Za-z_-][\w-]*/)) return 'variableName';
    } else {
      if(stream.match(/^[.#][A-Za-z_-][\w-]*/)) return 'attributeName';
      if(stream.match(/^::?[A-Za-z_-][\w-]*/)) return 'keyword';
      if(stream.match(/^[A-Za-z][\w-]*/)) return 'tagName';
    }
    if(':;,()>+~*[]='.indexOf(ch) >= 0){ stream.next(); return 'punctuation'; }
    stream.next();
    return null;
  }

  function tokenYamlStream(stream){
    if(stream.sol()){
      if(stream.match(/^(?:---|\.\.\.)(?=\s|$)/)) return 'meta';
      if(stream.eatSpace()) return null;
      if(stream.peek() === '#'){ stream.skipToEnd(); return 'comment'; }
      if(stream.match(/^-\s+/)) return 'punctuation';
      if(stream.match(/^[^:#\s][^:\n]{0,120}(?=\s*:(?:\s|$))/)) return 'propertyName';
    }
    if(stream.eatSpace()) return null;
    const ch = stream.peek();
    if(ch === '#'){ stream.skipToEnd(); return 'comment'; }
    if(ch === '"' || ch === "'"){
      stream.next();
      _eatQuoted(stream, ch);
      return 'string';
    }
    if((ch === '&' || ch === '*' || ch === '!') && stream.match(/^[&*!][A-Za-z0-9_.-]+/)) return 'meta';
    if(ch === ':'){ stream.next(); return 'punctuation'; }
    if(stream.match(/^(?:true|false|null|yes|no|on|off|~)(?=\s|$|[,\]}])/i)) return 'bool';
    if(stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?=\s|$|[,\]}])/)) return 'number';
    if('[]{},|>-'.indexOf(ch) >= 0){ stream.next(); return 'punctuation'; }
    while(!stream.eol() && stream.pos < STREAM_TOKEN_MAX_POS){
      const c = stream.peek();
      if(c === '#' || c === ':' || c === ',' || c === ']' || c === '}') break;
      stream.next();
    }
    if(stream.pos >= STREAM_TOKEN_MAX_POS) stream.skipToEnd();
    return 'string';
  }

  function tokenGraphqlStream(stream){
    if(stream.eatSpace()) return null;
    const ch = stream.peek();
    if(ch === '#'){ stream.skipToEnd(); return 'comment'; }
    if(stream.match('"""')){
      if(stream.skipTo('"""')) stream.match('"""');
      else stream.skipToEnd();
      return 'string';
    }
    if(ch === '"'){
      stream.next();
      _eatQuoted(stream, '"');
      return 'string';
    }
    if(ch === '$' && stream.match(/^\$[A-Za-z_]\w*/)) return 'variableName';
    if(ch === '@' && stream.match(/^@[A-Za-z_]\w*/)) return 'meta';
    if(ch === '-' || (ch >= '0' && ch <= '9')){
      if(stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number';
    }
    if(stream.match(/^[A-Za-z_]\w*/)){
      const w = stream.current();
      if(_GQL_KEYWORDS.has(w)) return 'keyword';
      if(w === 'true' || w === 'false' || w === 'null') return 'bool';
      if(w.charAt(0) >= 'A' && w.charAt(0) <= 'Z') return 'typeName';
      if(stream.match(/^\s*[:({]/, false)) return 'propertyName';
      return 'variableName';
    }
    if(stream.match('...')) return 'punctuation';
    if('{}()[]:!=|&,'.indexOf(ch) >= 0){ stream.next(); return 'punctuation'; }
    stream.next();
    return null;
  }

  function tokenMarkdownStream(stream, st){
    if(stream.sol()){
      if(stream.match(/^\s*(?:```|~~~)/)){
        st.inFence = !st.inFence;
        stream.skipToEnd();
        return 'meta';
      }
      if(st.inFence){
        stream.skipToEnd();
        return 'string';
      }
      if(stream.match(/^\s*#{1,6}\s.*/)) return 'heading';
      if(stream.match(/^\s*>\s?/)) return 'comment';
      if(stream.match(/^\s*(?:[-*+]|\d+\.)\s+/)) return 'punctuation';
    }
    if(st.inFence){ stream.skipToEnd(); return 'string'; }
    if(stream.match(/^`[^`\n]+`/)) return 'string';
    if(stream.match(/^\*\*[^*\n]+\*\*/) || stream.match(/^__[^_\n]+__/)) return 'strong';
    if(stream.match(/^\*[^*\n]+\*/) || stream.match(/^_[^_\n]+_/)) return 'emphasis';
    if(stream.match(/^\[[^\]\n]+\]\([^)\n]+\)/) || stream.match(/^https?:\/\/\S+/i)) return 'link';
    stream.next();
    return null;
  }

  function tokenSseStream(stream, st){
    if(stream.sol()){
      st.sseField = '';
      st.sseAfterColon = false;
      st.sseJson = false;
      if(stream.peek() === ':'){ stream.skipToEnd(); return 'comment'; }
      if(stream.match(/^(?:event|data|id|retry)(?=\s*:)/i)){
        st.sseField = stream.current().toLowerCase();
        return 'attributeName';
      }
    }
    if(!st.sseAfterColon){
      if(stream.match(/^\s*:/)){
        st.sseAfterColon = true;
        return 'punctuation';
      }
      stream.skipToEnd();
      return null;
    }
    if(st.sseJson) return tokenJsonStream(stream, null);
    if(stream.eatSpace()) return null;
    if(st.sseField === 'data'){
      const c = stream.peek();
      if(c === '{' || c === '['){
        st.sseJson = true;
        return tokenJsonStream(stream, null);
      }
      stream.skipToEnd();
      return 'string';
    }
    if(st.sseField === 'event'){ stream.skipToEnd(); return 'keyword'; }
    if(st.sseField === 'retry' || st.sseField === 'id'){
      if(stream.match(/^\d+\s*$/)) return 'number';
      stream.skipToEnd();
      return 'string';
    }
    stream.skipToEnd();
    return null;
  }

  function dispatchStreamBodyToken(key, stream, s, subMode){
    if(key === 'json') return tokenJsonStream(stream, s);
    if(key === 'xml' || key === 'html') return tokenXmlStream(stream, s);
    if(key === 'js' || key === 'jsx' || key === 'ts' || key === 'go' || key === 'java' ||
       key === 'c' || key === 'cpp' || key === 'csharp' || key === 'kotlin' ||
       key === 'rust' || key === 'swift'){
      return tokenJsStream(stream, s, false);
    }
    if(key === 'php' || key === 'ruby') return tokenJsStream(stream, s, true);
    if(key === 'python') return tokenPythonStream(stream, s);
    if(key === 'css') return tokenCssStream(stream, s);
    if(key === 'yaml') return tokenYamlStream(stream);
    if(key === 'graphql') return tokenGraphqlStream(stream);
    if(key === 'markdown') return tokenMarkdownStream(stream, s);
    if(key === 'sse') return tokenSseStream(stream, s);
    if(subMode && typeof subMode.token === 'function'){
      return subMode.token(stream, s.sub);
    }
    stream.skipToEnd();
    return null;
  }

  function makeStreamSubState(subMode){
    return {
      inJsonStr: false,
      attrQuote: '',
      strQuote: '',
      inTag: false,
      expectTagName: false,
      inComment: false,
      inBlockComment: false,
      inTemplate: false,
      braceDepth: 0,
      pyQuote: '',
      inFence: false,
      sseField: '',
      sseAfterColon: false,
      sseJson: false,
      sub: (subMode && subMode.startState) ? subMode.startState(2) : null,
    };
  }

  function copyStreamSubState(s, subMode){
    return {
      inJsonStr: s.inJsonStr,
      attrQuote: s.attrQuote,
      strQuote: s.strQuote,
      inTag: s.inTag,
      expectTagName: s.expectTagName,
      inComment: s.inComment,
      inBlockComment: s.inBlockComment,
      inTemplate: s.inTemplate,
      braceDepth: s.braceDepth,
      pyQuote: s.pyQuote,
      inFence: s.inFence,
      sseField: s.sseField,
      sseAfterColon: s.sseAfterColon,
      sseJson: s.sseJson,
      sub: (subMode && s.sub != null)
        ? (subMode.copyState ? subMode.copyState(s.sub) : Object.assign({}, s.sub))
        : null,
    };
  }

  function getLegacySubMode(Q, key){
    const lm = Q.legacyModes || {};
    return (key === 'shell' && lm.shell) ||
      (key === 'sql' && lm.sql) ||
      (key === 'protobuf' && lm.protobuf) ||
      (key === 'diff' && lm.diff) ||
      (key === 'properties' && lm.properties) ||
      null;
  }

  function getStreamLang(Q, lang){
    const key = normalizeLang(lang);
    if(key === 'plain' || key === 'auto') return [];
    if(_streamLangCache[key]) return _streamLangCache[key];
    const subMode = getLegacySubMode(Q, key);
    const hasCustom = (
      key === 'json' || key === 'xml' || key === 'html' || key === 'css' ||
      key === 'js' || key === 'jsx' || key === 'ts' || key === 'yaml' ||
      key === 'python' || key === 'graphql' || key === 'markdown' || key === 'sse' ||
      key === 'go' || key === 'java' || key === 'c' || key === 'cpp' ||
      key === 'csharp' || key === 'kotlin' || key === 'php' || key === 'ruby' ||
      key === 'rust' || key === 'swift'
    );
    if(!hasCustom && !subMode) return [];
    const ext = Q.StreamLanguage.define({
      name: 'qing-stream-' + key,
      startState(){ return makeStreamSubState(subMode); },
      copyState(s){ return copyStreamSubState(s, subMode); },
      blankLine(s){
        if(subMode && subMode.blankLine && s.sub != null) subMode.blankLine(s.sub, 2);
      },
      token(stream, s){
        return dispatchStreamBodyToken(key, stream, s, subMode);
      },
    });
    _streamLangCache[key] = ext;
    return ext;
  }

  function getHttpCompositeLang(Q, bodyLang){
    const key = normalizeLang(bodyLang);
    if(_httpLangCache[key]) return _httpLangCache[key];

    const subMode = getLegacySubMode(Q, key);
    const t = Q.tags;
    const lang = Q.StreamLanguage.define({
      name: 'qing-http-' + key,
      tokenTable: {
        httpMethod: t.special(t.keyword),
        httpStatus: t.special(t.number),
      },
      startState(){
        return Object.assign({ lineNo: 0, inBody: false, hdrDone: false }, makeStreamSubState(subMode));
      },
      copyState(s){
        return Object.assign({ lineNo: s.lineNo, inBody: s.inBody, hdrDone: s.hdrDone }, copyStreamSubState(s, subMode));
      },
      blankLine(s){
        if(!s.inBody){
          s.inBody = true;
        } else if(subMode && subMode.blankLine && s.sub != null){
          subMode.blankLine(s.sub, 2);
        }
      },
      token(stream, s){
        if(!s.inBody){
          if(stream.sol()){
            s.lineNo++;
            s.hdrDone = false;
            if(s.lineNo === 1){
              if(stream.match(/^HTTP\/\d(?:\.\d)?/i)) return 'meta';
              if(stream.match(/^[A-Z][A-Z0-9_-]{1,15}(?=\s)/)) return 'httpMethod';
            }
          }
          if(s.lineNo === 1){
            if(stream.eatSpace()) return null;
            if(stream.match(/^HTTP\/\d(?:\.\d)?/i)) return 'meta';
            if(stream.match(/^\d{3}(?=\s|$)/)) return 'httpStatus';
            if(stream.match(/^\S+/)){
              // 请求行完整 URL 走 link 色与头区保持一致，相对路径/host:port 着色为 string，状态原因短语保留正文色
              const cur = stream.current();
              if((window.QHLCore && QHLCore.qhlIsRawUrl) ? QHLCore.qhlIsRawUrl(cur) : /^(?:https?|wss?):\/\/[^/\s<>"']+/i.test(cur)) return 'link';
              if(cur.charAt(0) === '/' || cur.indexOf(':') > 0) return 'string';
              return null;
            }
            stream.skipToEnd();
            return null;
          }
          if(!s.hdrDone){
            if(stream.sol() && stream.match(/^[^:\s]+(?=\s*:)/)) return 'attributeName';
            if(stream.match(/^\s*:/)){ s.hdrDone = true; return 'punctuation'; }
            s.hdrDone = true;
          }
          const urlHeadRe = (window.QHLCore && QHLCore.QHL_RAW_URL_HEAD_RE) || /^(?:https?|wss?):\/\/[^\s<>"']+/i;
          const um = stream.match(urlHeadRe, false);
          if(um){
            const cleanUrl = (window.QHLCore && QHLCore.qhlTrimRawUrl) ? QHLCore.qhlTrimRawUrl(um[0]) : um[0];
            const isUrl = (window.QHLCore && QHLCore.qhlIsRawUrl) ? QHLCore.qhlIsRawUrl(cleanUrl) : true;
            if(isUrl && cleanUrl.length > 0){
              stream.pos += cleanUrl.length;
              return 'link';
            }
          }
          stream.next();
          return null;
        }

        return dispatchStreamBodyToken(key, stream, s, subMode);
      },
    });
    _httpLangCache[key] = lang;
    return lang;
  }

  function resolveLangExt(Q, lang, bodyLang){
    const l = normalizeLang(lang);
    if(l === 'plain' || l === 'auto') return [];
    try{
      if(l === 'http') return getHttpCompositeLang(Q, bodyLang || 'plain');
      if(l === 'sse') return getStreamLang(Q, 'sse');
      if(l === 'json' && typeof Q.json === 'function') return Q.json();
      if(l === 'xml' && typeof Q.xml === 'function') return Q.xml();
      if(l === 'html' && typeof Q.html === 'function') return Q.html();
      if(l === 'css' && typeof Q.css === 'function') return Q.css();
      if(l === 'js' && typeof Q.javascript === 'function') return Q.javascript();
      if(l === 'jsx' && typeof Q.javascript === 'function') return Q.javascript({ jsx: true });
      if(l === 'ts' && typeof Q.javascript === 'function') return Q.javascript({ typescript: true });
      if(l === 'yaml' && typeof Q.yaml === 'function') return Q.yaml();
      if(l === 'python' && typeof Q.python === 'function') return Q.python();
      return getStreamLang(Q, l);
    }catch(_e){}
    return [];
  }

  function getI18nTip(key){
    return (typeof window.QI18N === 'object' && window.QI18N && typeof window.QI18N.t === 'function')
      ? window.QI18N.t(key)
      : key;
  }

  function getDefaultLineNumbersExt(Q){
    if(_sharedDefaultLnExt) return _sharedDefaultLnExt;
    _sharedDefaultLnExt = Q.lineNumbers();
    return _sharedDefaultLnExt;
  }

  // 折叠槽 UI（codeFolding + foldGutter）常驻于 EditorView 静态扩展中，切页签/切流不重建插件，
  // 避免箭头闪烁与折叠列宽度塌缩；占位符禁用原生 title="unfold"，统一走全局 data-tip 气泡。
  function getStaticFoldUiExt(Q){
    if(_sharedFoldUiExt) return _sharedFoldUiExt;
    if(typeof Q.foldGutter !== 'function'){
      _sharedFoldUiExt = [];
      return _sharedFoldUiExt;
    }
    // 直接内联与 sprite.svg 同源的折线 chevron，避免新建折叠节点时外链 <use> 重解析导致图标闪烁。
    const chevronSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 9.5l5.5 5.5 5.5-5.5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const exts = [];
    if(typeof Q.codeFolding === 'function'){
      exts.push(Q.codeFolding({
        placeholderDOM(_view, onclick){
          const span = document.createElement('span');
          const expTip = getI18nTip('db.fold_expand');
          span.className = 'cm-foldPlaceholder';
          span.textContent = '…';
          span.setAttribute('role', 'button');
          span.setAttribute('tabindex', '0');
          span.setAttribute('aria-label', expTip);
          span.setAttribute('data-tip', expTip);
          span.onclick = onclick;
          span.onkeydown = (e) => {
            if(e.key === 'Enter' || e.key === ' '){
              e.preventDefault();
              onclick(e);
            }
          };
          return span;
        },
      }));
    }
    exts.push(Q.foldGutter({
      markerDOM(open){
        const span = document.createElement('span');
        const tip = open ? getI18nTip('db.fold_collapse') : getI18nTip('db.fold_expand');
        span.className = open ? 'qd-cm-fold' : 'qd-cm-fold is-closed';
        span.setAttribute('data-tip', tip);
        span.setAttribute('aria-label', tip);
        span.innerHTML = chevronSvg;
        return span;
      },
    }));
    _sharedFoldUiExt = exts;
    return _sharedFoldUiExt;
  }

  function _flatPush(bs, from, to, kind){
    if(to <= from) return;
    if(bs.len + 3 > bs.cap){
      const nextCap = bs.cap * 2;
      const next = new Uint32Array(nextCap);
      next.set(bs.out);
      bs.out = next;
      bs.cap = nextCap;
    }
    bs.out[bs.len++] = from;
    bs.out[bs.len++] = to;
    bs.out[bs.len++] = kind;
  }

  const EMPTY_FLAT_PAYLOAD = Object.freeze({ buf: null, count: 0, foldBuf: null, foldCount: 0 });
  const FOLD_MISMATCH_LOOKBACK = 32;

  function _foldPush(fs, from){
    const slot = fs.len;
    if(slot + 2 > fs.cap){
      const nextCap = fs.cap * 2;
      const next = new Uint32Array(nextCap);
      next.set(fs.out);
      fs.out = next;
      fs.cap = nextCap;
    }
    fs.out[slot] = from;
    fs.out[slot + 1] = 0;
    fs.len = slot + 2;
    return slot;
  }

  function _compactFoldBuf(fs){
    if(!fs || !fs.len) return { foldBuf: null, foldCount: 0 };
    const out = fs.out;
    const len = fs.len;
    let w = 0;
    for(let r = 0; r < len; r += 2){
      const from = out[r];
      const to = out[r + 1];
      if(to > from){
        out[w++] = from;
        out[w++] = to;
      }
    }
    return {
      foldBuf: w ? out.subarray(0, w) : null,
      foldCount: w >>> 1,
    };
  }

  function _isIdentCont(c){
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
  }

  // 无回溯全量 JSON / NDJSON 词法扫描器，将 token 三元组 [from, to, kind] 写入紧凑 Uint32Array，
  // 同步记录跨行括号对 [openPos+1, closePos] 供大文档 O(log N) 代码折叠。
  // 直接扫描展示文本（含软分片虚拟换行），字符串仅由未转义双引号闭合，保证跨分片不断色且不误采串内括号。
  function _fastLexJsonInto(src, startIdx, bs, fs){
    const n = src.length;
    let i = startIdx;
    let line = 0;
    const stackSlot = fs ? [] : null;
    const stackClose = fs ? [] : null;
    const stackLine = fs ? [] : null;
    while(i < n){
      let c = src.charCodeAt(i);
      while(i < n && (c === 32 || c === 10 || c === 13 || c === 9)){
        if(c === 10) line++;
        c = src.charCodeAt(++i);
      }
      if(i >= n) break;
      const start = i;
      if(c === 34){ // '"'
        i++;
        while(i < n){
          const ch = src.charCodeAt(i);
          if(ch === 34){ i++; break; }
          if(ch === 92){
            if(i + 1 < n && src.charCodeAt(i + 1) === 10) line++;
            i += 2;
            continue;
          }
          if(ch === 10) line++;
          i++;
        }
        const tokEnd = i > n ? n : i;
        let j = tokEnd;
        while(j < n){
          const ch = src.charCodeAt(j);
          if(ch === 32 || ch === 10 || ch === 13 || ch === 9) j++;
          else break;
        }
        _flatPush(bs, start, tokEnd, (j < n && src.charCodeAt(j) === 58) ? 2 : 1);
      } else if(c === 45 || (c >= 48 && c <= 57)){ // '-' or '0'-'9'
        if(c === 45) i++;
        const dStart = i;
        while(i < n){
          const ch = src.charCodeAt(i);
          if(ch >= 48 && ch <= 57) i++;
          else break;
        }
        if(i > dStart){
          if(i < n && src.charCodeAt(i) === 46){
            i++;
            while(i < n){
              const ch = src.charCodeAt(i);
              if(ch >= 48 && ch <= 57) i++;
              else break;
            }
          }
          if(i < n){
            const ec = src.charCodeAt(i);
            if(ec === 101 || ec === 69){
              i++;
              if(i < n){
                const sc = src.charCodeAt(i);
                if(sc === 43 || sc === 45) i++;
              }
              while(i < n){
                const ch = src.charCodeAt(i);
                if(ch >= 48 && ch <= 57) i++;
                else break;
              }
            }
          }
          _flatPush(bs, start, i, 3);
        } else {
          // 孤立 '-' 非合法数字起始，前进一字符防死循环
          if(i === start) i++;
        }
      } else if(c === 116 && i + 4 <= n && src.charCodeAt(i + 1) === 114 && src.charCodeAt(i + 2) === 117 && src.charCodeAt(i + 3) === 101 && (i + 4 >= n || !_isIdentCont(src.charCodeAt(i + 4)))){
        i += 4;
        _flatPush(bs, start, i, 4);
      } else if(c === 102 && i + 5 <= n && src.charCodeAt(i + 1) === 97 && src.charCodeAt(i + 2) === 108 && src.charCodeAt(i + 3) === 115 && src.charCodeAt(i + 4) === 101 && (i + 5 >= n || !_isIdentCont(src.charCodeAt(i + 5)))){
        i += 5;
        _flatPush(bs, start, i, 4);
      } else if(c === 110 && i + 4 <= n && src.charCodeAt(i + 1) === 117 && src.charCodeAt(i + 2) === 108 && src.charCodeAt(i + 3) === 108 && (i + 4 >= n || !_isIdentCont(src.charCodeAt(i + 4)))){
        i += 4;
        _flatPush(bs, start, i, 4);
      } else if(c === 123 || c === 125 || c === 91 || c === 93 || c === 44 || c === 58){
        if(fs){
          if(c === 123 || c === 91){
            // 预留槽位按 openPos 升序落盘，出栈回填 closePos 后无需排序即可二分查询
            stackSlot.push(_foldPush(fs, start + 1));
            stackClose.push(c === 123 ? 125 : 93);
            stackLine.push(line);
          } else if(c === 125 || c === 93){
            const minIdx = Math.max(0, stackClose.length - FOLD_MISMATCH_LOOKBACK);
            let matchIdx = stackClose.length - 1;
            while(matchIdx >= minIdx && stackClose[matchIdx] !== c) matchIdx--;
            if(matchIdx >= minIdx){
              const openLine = stackLine[matchIdx];
              const slot = stackSlot[matchIdx];
              stackSlot.length = matchIdx;
              stackClose.length = matchIdx;
              stackLine.length = matchIdx;
              if(line > openLine && start > fs.out[slot]){
                fs.out[slot + 1] = start;
              }
            }
          }
        }
        i++;
        _flatPush(bs, start, i, 5);
      } else if(c === 47 && i + 1 < n){
        const nc = src.charCodeAt(i + 1);
        if(nc === 47){
          const nl = src.indexOf('\n', i + 2);
          i = nl < 0 ? n : nl;
          _flatPush(bs, start, i, 11);
        } else if(nc === 42){
          const end = src.indexOf('*/', i + 2);
          const nextI = end < 0 ? n : end + 2;
          for(let p = i + 2; p < nextI; p++){
            if(src.charCodeAt(p) === 10) line++;
          }
          i = nextI;
          _flatPush(bs, start, i, 11);
        } else {
          i++;
        }
      } else {
        i++;
      }
    }
  }

  function fastLexJson(src){
    const n = src.length;
    if(!n) return EMPTY_FLAT_PAYLOAD;
    const cap = Math.max(256, ((n >> 2) + 16) * 3);
    const foldCap = Math.max(64, ((n >> 6) + 16) * 2);
    const bs = { out: new Uint32Array(cap), len: 0, cap };
    const fs = { out: new Uint32Array(foldCap), len: 0, cap: foldCap };
    _fastLexJsonInto(src, 0, bs, fs);
    const folded = _compactFoldBuf(fs);
    return {
      buf: bs.len ? bs.out.subarray(0, bs.len) : null,
      count: (bs.len / 3) | 0,
      foldBuf: folded.foldBuf,
      foldCount: folded.foldCount,
    };
  }

  function _lexHttpHeaderLine1(src, start, end, bs){
    const line = src.slice(start, end);
    let m;
    if((m = /^HTTP\/\d(?:\.\d)?/i.exec(line))){
      _flatPush(bs, start, start + m[0].length, 8);
      const rest = line.slice(m[0].length);
      const sm = /^(\s+)(\d{3})(?=\s|$)/.exec(rest);
      if(sm){
        const sPos = start + m[0].length + sm[1].length;
        _flatPush(bs, sPos, sPos + sm[2].length, 7);
      }
      return;
    }
    if((m = /^([A-Z][A-Z0-9_-]{1,15})(?=\s)/.exec(line))){
      _flatPush(bs, start, start + m[1].length, 6);
      let pos = m[1].length;
      while(pos < line.length && (line.charCodeAt(pos) === 32 || line.charCodeAt(pos) === 9)) pos++;
      if(pos < line.length){
        let pEnd = pos;
        while(pEnd < line.length && line.charCodeAt(pEnd) !== 32 && line.charCodeAt(pEnd) !== 9) pEnd++;
        const tok = line.slice(pos, pEnd);
        if((window.QHLCore && QHLCore.qhlIsRawUrl) ? QHLCore.qhlIsRawUrl(tok) : /^(?:https?|wss?):\/\/[^/\s<>"']+/i.test(tok)){
          _flatPush(bs, start + pos, start + pEnd, 10);
        } else if(tok.charAt(0) === '/' || tok.indexOf(':') > 0){
          _flatPush(bs, start + pos, start + pEnd, 1);
        }
        let vPos = pEnd;
        while(vPos < line.length && (line.charCodeAt(vPos) === 32 || line.charCodeAt(vPos) === 9)) vPos++;
        const vm = /^HTTP\/\d(?:\.\d)?/i.exec(line.slice(vPos));
        if(vm){
          _flatPush(bs, start + vPos, start + vPos + vm[0].length, 8);
        }
      }
    }
  }

  function fastLexHttpJson(src){
    const n = src.length;
    if(!n) return EMPTY_FLAT_PAYLOAD;
    const cap = Math.max(256, ((n >> 2) + 32) * 3);
    const bs = { out: new Uint32Array(cap), len: 0, cap };
    let fs = null;
    let pos = 0;
    let lineNo = 0;
    while(pos < n){
      const nl = src.indexOf('\n', pos);
      const lineEnd = nl < 0 ? n : nl;
      if(lineEnd === pos){
        const bodyStart = nl < 0 ? n : nl + 1;
        if(bodyStart < n){
          const bodyLen = n - bodyStart;
          const foldCap = Math.max(64, ((bodyLen >> 6) + 16) * 2);
          fs = { out: new Uint32Array(foldCap), len: 0, cap: foldCap };
          _fastLexJsonInto(src, bodyStart, bs, fs);
        }
        break;
      }
      lineNo++;
      if(lineNo === 1){
        _lexHttpHeaderLine1(src, pos, lineEnd, bs);
      } else {
        const col = src.indexOf(':', pos);
        if(col > pos && col < lineEnd){
          let hasWs = false;
          for(let k = pos; k < col; k++){
            const kc = src.charCodeAt(k);
            if(kc === 32 || kc === 9){ hasWs = true; break; }
          }
          if(!hasWs){
            _flatPush(bs, pos, col, 9);
            _flatPush(bs, col, col + 1, 5);
          }
          const val = src.slice(col + 1, lineEnd);
          const urlSrc = (window.QHLCore && QHLCore.QHL_RAW_URL_SRC) || '(?:https?|wss?):\\/\\/[^\\s<>"\']+';
          const urlRx = new RegExp(urlSrc, 'gi');
          let um;
          while((um = urlRx.exec(val)) !== null){
            const cleanUrl = (window.QHLCore && QHLCore.qhlTrimRawUrl) ? QHLCore.qhlTrimRawUrl(um[0]) : um[0];
            if(window.QHLCore && QHLCore.qhlIsRawUrl && !QHLCore.qhlIsRawUrl(cleanUrl)) continue;
            const uFrom = col + 1 + um.index;
            _flatPush(bs, uFrom, uFrom + cleanUrl.length, 10);
            if(cleanUrl.length < um[0].length) urlRx.lastIndex = um.index + cleanUrl.length;
          }
        }
      }
      if(nl < 0) break;
      pos = nl + 1;
    }
    const folded = _compactFoldBuf(fs);
    return {
      buf: bs.len ? bs.out.subarray(0, bs.len) : null,
      count: (bs.len / 3) | 0,
      foldBuf: folded.foldBuf,
      foldCount: folded.foldCount,
    };
  }

  function ensureFlatTokExts(Q){
    if(_flatTokField && _flatTokPlugin && _setFlatTokEff && _flatFoldServiceExt !== null) return;
    _setFlatTokEff = Q.StateEffect.define();
    _flatTokField = Q.StateField.define({
      create(){ return EMPTY_FLAT_PAYLOAD; },
      update(val, tr){
        let hasSet = false;
        let nextVal = val;
        for(let i = 0; i < tr.effects.length; i++){
          if(tr.effects[i].is(_setFlatTokEff)){
            nextVal = tr.effects[i].value || EMPTY_FLAT_PAYLOAD;
            hasSet = true;
          }
        }
        if(hasSet) return nextVal;
        if(tr.docChanged) return EMPTY_FLAT_PAYLOAD;
        return val;
      },
    });
    _flatMarks = [
      null,
      Q.Decoration.mark({ class: 'qd-cm-tok-str' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-key' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-num' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-lit' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-punc' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-method' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-status' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-meta' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-hname' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-link' }),
      Q.Decoration.mark({ class: 'qd-cm-tok-com' }),
    ];

    function lowerBoundTok(buf, count, pos){
      let lo = 0, hi = count;
      while(lo < hi){
        const mid = (lo + hi) >>> 1;
        if(buf[mid * 3 + 1] <= pos) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    function buildVisibleFlatDecos(view){
      const st = view.state.field(_flatTokField, false);
      if(!st || !st.buf || !st.count) return Q.Decoration.none;
      const buf = st.buf;
      const count = st.count;
      const docLen = view.state.doc.length;
      const ranges = [];
      const vis = view.visibleRanges;
      for(let r = 0; r < vis.length; r++){
        const vFrom = vis[r].from;
        const vTo = vis[r].to;
        if(vTo <= vFrom) continue;
        let idx = lowerBoundTok(buf, count, vFrom);
        while(idx < count){
          const base = idx * 3;
          const tFrom = buf[base];
          if(tFrom >= vTo) break;
          const tTo = buf[base + 1];
          const mark = _flatMarks[buf[base + 2]];
          const cFrom = tFrom < vFrom ? vFrom : tFrom;
          const cTo = tTo > vTo ? vTo : (tTo > docLen ? docLen : tTo);
          if(mark && cTo > cFrom){
            ranges.push(mark.range(cFrom, cTo));
          }
          idx++;
        }
      }
      return ranges.length ? Q.Decoration.set(ranges, true) : Q.Decoration.none;
    }

    _flatTokPlugin = Q.ViewPlugin.fromClass(class {
      constructor(view){
        this.decorations = buildVisibleFlatDecos(view);
      }
      update(update){
        if(update.docChanged || update.viewportChanged || update.startState.field(_flatTokField) !== update.state.field(_flatTokField)){
          this.decorations = buildVisibleFlatDecos(update.view);
        }
      }
    }, {
      decorations: v => v.decorations,
    });

    function lowerBoundFold(buf, count, pos){
      let lo = 0, hi = count;
      while(lo < hi){
        const mid = (lo + hi) >>> 1;
        if(buf[mid * 2] < pos) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    _flatFoldServiceExt = (Q.foldService && typeof Q.foldService.of === 'function')
      ? Q.foldService.of((state, lineStart, lineEnd) => {
          const st = state.field(_flatTokField, false);
          if(!st || !st.foldBuf || !st.foldCount) return null;
          const buf = st.foldBuf;
          const count = st.foldCount;
          const idx = lowerBoundFold(buf, count, lineStart);
          if(idx >= count) return null;
          const from = buf[idx * 2];
          if(from > lineEnd) return null;
          const to = buf[idx * 2 + 1];
          if(to <= lineEnd || to <= from || to > state.doc.length) return null;
          return { from, to };
        })
      : [];
  }

  function ensureSearchExts(Q){
    if(_searchField && _searchPlugin && _setSearchEff) return;
    _setSearchEff = Q.StateEffect.define();
    _searchField = Q.StateField.define({
      create(){ return { matches: [], cur: -1 }; },
      update(val, tr){
        if(tr.docChanged) return { matches: [], cur: -1 };
        for(let i = 0; i < tr.effects.length; i++){
          if(tr.effects[i].is(_setSearchEff)) return tr.effects[i].value;
        }
        return val;
      },
    });
    const hitMark = Q.Decoration.mark({ class: 'qd-cm-hit' });
    const curMark = Q.Decoration.mark({ class: 'qd-cm-hit qd-cm-hit-cur' });

    function lowerBound(arr, pos){
      let lo = 0, hi = arr.length;
      while(lo < hi){
        const mid = (lo + hi) >>> 1;
        if(arr[mid].to <= pos) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    function buildVisibleDecos(view){
      const st = view.state.field(_searchField, false);
      if(!st || !st.matches || !st.matches.length) return Q.Decoration.none;
      const matches = st.matches;
      const cur = st.cur;
      const ranges = [];
      const vis = view.visibleRanges;
      for(let r = 0; r < vis.length; r++){
        const vFrom = vis[r].from;
        const vTo = vis[r].to;
        let idx = lowerBound(matches, vFrom);
        while(idx < matches.length && matches[idx].from < vTo){
          const m = matches[idx];
          if(m.to > m.from){
            ranges.push((idx === cur ? curMark : hitMark).range(m.from, m.to));
          }
          idx++;
        }
      }
      return Q.Decoration.set(ranges, true);
    }

    _searchPlugin = Q.ViewPlugin.fromClass(class {
      constructor(view){
        this.decorations = buildVisibleDecos(view);
      }
      update(update){
        if(update.docChanged || update.viewportChanged || update.startState.field(_searchField) !== update.state.field(_searchField)){
          this.decorations = buildVisibleDecos(update.view);
        }
      }
    }, {
      decorations: v => v.decorations,
    });
  }

  function wireGlobalCopyHandler(){
    if(_copyListenerWired) return;
    _copyListenerWired = true;
    document.addEventListener('copy', (e) => {
      if(!_activeCtrls.size) return;
      const sel = window.getSelection ? window.getSelection() : null;
      const anchor = sel && sel.anchorNode
        ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)
        : null;
      for(const ctrl of _activeCtrls){
        if(!ctrl.host || !ctrl.host.isConnected) continue;
        const inHost = anchor
          ? ctrl.host.contains(anchor)
          : (document.activeElement === ctrl.host || ctrl.host.contains(document.activeElement));
        if(!inHost) continue;
        if(ctrl._allSelected){
          const txt = ctrl.getDocText();
          if(e.clipboardData){
            e.preventDefault();
            e.clipboardData.setData('text/plain', txt);
          }
          return;
        }
        // 虚拟软分片模式下拦截跨分片划选复制，还原不含合成换行符的精确原文。
        if(ctrl._virtBreaks && ctrl._virtBreaks.length && sel && !sel.isCollapsed){
          const txt = ctrl.getSelectedText();
          if(txt && e.clipboardData){
            e.preventDefault();
            e.clipboardData.setData('text/plain', txt);
          }
          return;
        }
      }
    }, true);
  }

  function createViewEntry(Q){
    ensureSearchExts(Q);
    ensureFlatTokExts(Q);
    const langComp = new Q.Compartment();
    const wrapComp = new Q.Compartment();
    const lnComp = new Q.Compartment();
    const rootDom = document.createElement('div');
    rootDom.className = 'qd-cm-view';

    const state = Q.EditorState.create({
      doc: '',
      extensions: [
        Q.EditorState.readOnly.of(true),
        Q.EditorView.editable.of(false),
        lnComp.of(getDefaultLineNumbersExt(Q)),
        getStaticFoldUiExt(Q),
        getBaseThemeExt(Q),
        getHighlightExt(Q),
        langComp.of([]),
        wrapComp.of([]),
        _flatTokField,
        _flatTokPlugin,
        _searchField,
        _searchPlugin,
      ],
    });
    const view = new Q.EditorView({ state, parent: rootDom });
    return {
      view, rootDom, langComp, wrapComp, lnComp,
      ctrl: null,
      _keepKey: '',
      _savedScrollTop: 0,
      _savedScrollLeft: 0,
      _curWrap: false,
      _curLnMode: 'default',
      _docMeta: null,
    };
  }

  function syncMeasureView(view, host){
    if(!view) return;
    // 在容器已挂载时同步完成 CM6 measure，确保首帧绘制前 lineHeight、paddingTop 与折行高度均已就绪，
    // 消除切流或切页签瞬间「按默认 14px 每行一个行号 → 跳回折行行号」的闪烁。
    try{
      if(host && host.isConnected && typeof view.measure === 'function'){
        view.measure(false);
        return;
      }
    }catch(_e){}
    if(typeof view.requestMeasure === 'function'){
      view.requestMeasure();
    }
  }

  function clearAllSelect(ctrl){
    if(!ctrl || !ctrl._allSelected) return;
    ctrl._allSelected = false;
    if(ctrl.host) ctrl.host.classList.remove('is-allsel');
  }

  function buildController(Q, entry, host, shell, spec){
    const ctrl = {
      slot: spec.slot || '',
      view: entry.view,
      host: host,
      shell: shell,
      lang: normalizeLang(spec.lang),
      bodyLang: normalizeLang(spec.bodyLang),
      _rawLang: normalizeLang(spec.lang),
      _rawBodyLang: normalizeLang(spec.bodyLang),
      wrapWanted: !!spec.wrap,
      giantLine: false,
      flatColored: false,
      flatTokenCount: 0,
      flatFoldCount: 0,
      _hasWrappableGiant: false,
      _allSelected: false,
      _docStr: '',
      _normStr: '',
      _virtBreaks: null,
      _matches: [],
      _cur: -1,
      _lastQuery: null,

      applyDoc(text, lang, bodyLang, wrapWanted, applyOpts){
        const preserveScroll = !!(applyOpts && applyOpts.preserveScroll);
        const prevTop = (preserveScroll && this.view.scrollDOM) ? this.view.scrollDOM.scrollTop : 0;
        const prevLeft = (preserveScroll && this.view.scrollDOM) ? this.view.scrollDOM.scrollLeft : 0;
        const docStr = String(text == null ? '' : text);
        const normStr = docStr.indexOf('\r') >= 0 ? docStr.replace(/\r\n?/g, '\n') : docStr;
        this._docStr = docStr;
        this._normStr = normStr;
        const reqLang = normalizeLang(lang != null ? lang : this._rawLang);
        const reqBodyLang = normalizeLang(bodyLang != null ? bodyLang : this._rawBodyLang);
        this._rawLang = reqLang;
        this._rawBodyLang = reqBodyLang;
        const effLang = reqLang === 'auto' ? resolveAutoLang(normStr) : reqLang;
        let effBodyLang = reqBodyLang;
        if(effLang === 'http' && effBodyLang === 'auto'){
          const sep = normStr.indexOf('\n\n');
          effBodyLang = sep >= 0 ? resolveAutoLang(normStr.slice(sep + 2, sep + 4098)) : 'plain';
        }
        this.lang = effLang;
        this.bodyLang = effBodyLang;
        if(wrapWanted !== undefined) this.wrapWanted = !!wrapWanted;
        const shape = analyzeDocLines(normStr, GIANT_LINE_LIMIT);
        this._hasWrappableGiant = shape.maxLine > WRAP_CHUNK_TRIGGER;
        const soft = buildSoftWrapView(normStr, this.wrapWanted, shape.maxLine);
        this._virtBreaks = soft.virtBreaks;
        const isSoftChunked = !!(soft.virtBreaks && soft.virtBreaks.length);
        this.giantLine = shape.useStreamFallback || isSoftChunked;
        const needFlat = normStr.length > FLAT_JSON_THRESHOLD || shape.maxLine > FLAT_LINE_TRIGGER || isSoftChunked;
        const useFlatJson = needFlat && (effLang === 'json' || (effLang === 'http' && effBodyLang === 'json'));
        let langExt;
        let flatPayload = EMPTY_FLAT_PAYLOAD;
        if(useFlatJson){
          // 同步一次性全量词法扫描 + 视口 Decoration 贴色，消除 CM6 懒解析分段变色与单行 10KB 截断；
          // 扫描阶段顺带采集跨行 JSON 括号折叠表并挂载 _flatFoldServiceExt，HTTP 头部保持无折叠。
          flatPayload = effLang === 'http' ? fastLexHttpJson(soft.displayText) : fastLexJson(soft.displayText);
          langExt = _flatFoldServiceExt || [];
        } else if(effLang === 'http'){
          langExt = getHttpCompositeLang(Q, effBodyLang);
        } else if(effLang === 'sse'){
          langExt = getStreamLang(Q, 'sse');
        } else if(shape.useStreamFallback || isSoftChunked){
          // 软分片模式在超长字符串内插入虚拟换行，必须走支持跨行字符串状态的流式词法器，避免 Lezer 报语法错误。
          langExt = getStreamLang(Q, effLang);
        } else {
          langExt = resolveLangExt(Q, effLang, effBodyLang);
        }
        this.flatColored = useFlatJson;
        this.flatTokenCount = flatPayload.count;
        this.flatFoldCount = flatPayload.foldCount || 0;
        const effs = [
          entry.langComp.reconfigure(langExt),
          _setFlatTokEff.of(flatPayload),
          _setSearchEff.of({ matches: [], cur: -1 }),
        ];
        if(entry._curWrap !== this.wrapWanted){
          entry._curWrap = this.wrapWanted;
          effs.push(entry.wrapComp.reconfigure(this.wrapWanted ? Q.EditorView.lineWrapping : []));
        }
        const dispNums = soft.dispLineNums;
        const nextLnMode = dispNums ? 'soft' : 'default';
        if(dispNums){
          const maxRealDigits = Math.max(LINE_NUM_MIN_DIGITS, String(soft.maxRealLine || 1).length);
          const spacerDigits = '9'.repeat(maxRealDigits);
          // CM6 测量行号宽度时会用 mf(doc.lines)（如 99/999/9999）探测 formatNumber，
          // 超出 dispNums.length 时返回等宽占位数字，避免 spacer 坍缩导致行号列跳动。
          const lnExt = Q.lineNumbers({
            formatNumber: (n) => (n >= 1 && n <= dispNums.length ? dispNums[n - 1] : spacerDigits),
          });
          entry._curLnMode = 'soft';
          effs.push(entry.lnComp.reconfigure(lnExt));
        } else if(entry._curLnMode !== nextLnMode){
          entry._curLnMode = 'default';
          effs.push(entry.lnComp.reconfigure(getDefaultLineNumbersExt(Q)));
        }
        entry._docMeta = {
          docStr: this._docStr,
          normStr: this._normStr,
          lang: this.lang,
          bodyLang: this.bodyLang,
          rawLang: this._rawLang,
          rawBodyLang: this._rawBodyLang,
          wrapWanted: this.wrapWanted,
          giantLine: this.giantLine,
          flatColored: this.flatColored,
          flatTokenCount: this.flatTokenCount,
          flatFoldCount: this.flatFoldCount,
          hasWrappableGiant: this._hasWrappableGiant,
          virtBreaks: this._virtBreaks,
        };
        clearAllSelect(this);
        this._matches = [];
        this._cur = -1;
        this.view.dispatch({
          changes: { from: 0, to: this.view.state.doc.length, insert: soft.displayText },
          effects: effs,
        });
        // 同步完成测量后再恢复滚动位置，防止首帧出现未测量的默认 14px/0px 行号错位或 scrollHeight 截断。
        syncMeasureView(this.view, this.host);
        if(this.view.scrollDOM){
          this.view.scrollDOM.scrollTop = prevTop;
          this.view.scrollDOM.scrollLeft = prevLeft;
        }
        if(this._lastQuery && this._lastQuery.q){
          const refreshed = this.search(this._lastQuery.q, Object.assign({}, this._lastQuery.opts, { scroll: false }));
          if(typeof this._lastQuery.onRefresh === 'function'){
            try{ this._lastQuery.onRefresh(refreshed); }catch(_e){}
          }
        }
      },

      setWrap(want){
        const nextWrap = !!want;
        if(this._hasWrappableGiant && nextWrap !== this.wrapWanted){
          this.applyDoc(this._docStr, this._rawLang, this._rawBodyLang, nextWrap);
          return;
        }
        this.wrapWanted = nextWrap;
        entry._curWrap = nextWrap;
        if(entry._docMeta) entry._docMeta.wrapWanted = nextWrap;
        const wrapExt = this.wrapWanted ? Q.EditorView.lineWrapping : [];
        this.view.dispatch({
          effects: entry.wrapComp.reconfigure(wrapExt),
        });
        syncMeasureView(this.view, this.host);
      },

      search(query, opts){
        const q = String(query || '');
        const o = opts || {};
        this._lastQuery = q ? {
          q,
          opts: { cs: !!o.cs, re: !!o.re },
          onRefresh: typeof o.onRefresh === 'function' ? o.onRefresh : (this._lastQuery && this._lastQuery.onRefresh) || null,
        } : null;
        if(!q){
          this.clear();
          return { hits: 0, cur: 0, capped: false, err: '' };
        }
        let rx;
        try{
          const pat = o.re ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          rx = new RegExp(pat, o.cs ? 'gm' : 'gim');
        }catch(_e){
          this._matches = [];
          this._cur = -1;
          this.view.dispatch({ effects: _setSearchEff.of({ matches: [], cur: -1 }) });
          return { hits: 0, cur: 0, capped: false, err: 'regex' };
        }
        const searchStr = this._normStr != null ? this._normStr : this.view.state.doc.toString();
        const vBreaks = this._virtBreaks;
        const matches = [];
        let capped = false;
        const t0 = performance.now();
        try{
          let m;
          let stepCount = 0;
          while((m = rx.exec(searchStr)) !== null){
            if(m[0].length === 0){
              rx.lastIndex++;
              continue;
            }
            const origFrom = m.index;
            const origTo = m.index + m[0].length;
            matches.push({
              from: origToDispStart(vBreaks, origFrom),
              to: origToDispEnd(vBreaks, origTo),
            });
            if(matches.length >= FIND_MAX_HITS){ capped = true; break; }
            stepCount++;
            if((stepCount & 255) === 0 && (performance.now() - t0) > FIND_TIME_BUDGET_MS){
              capped = true;
              break;
            }
          }
        }catch(_e){
          this._matches = [];
          this._cur = -1;
          this.view.dispatch({ effects: _setSearchEff.of({ matches: [], cur: -1 }) });
          return { hits: 0, cur: 0, capped: false, err: 'regex' };
        }
        this._matches = matches;
        if(!matches.length){
          this._cur = -1;
          this.view.dispatch({ effects: _setSearchEff.of({ matches: [], cur: -1 }) });
          return { hits: 0, cur: 0, capped: false, err: '' };
        }
        this._cur = 0;
        const target = matches[0];
        const effs = [_setSearchEff.of({ matches, cur: 0 })];
        if(o.scroll !== false){
          effs.push(Q.EditorView.scrollIntoView(target.from, { y: 'center' }));
        }
        this.view.dispatch({ effects: effs });
        return { hits: matches.length, cur: 0, capped, err: '' };
      },

      step(delta){
        const n = this._matches.length;
        if(!n) return { hits: 0, cur: 0 };
        const next = ((this._cur < 0 ? 0 : this._cur) + delta + n) % n;
        this._cur = next;
        const target = this._matches[next];
        this.view.dispatch({
          effects: [
            _setSearchEff.of({ matches: this._matches, cur: next }),
            Q.EditorView.scrollIntoView(target.from, { y: 'center' }),
          ],
        });
        return { hits: n, cur: next };
      },

      clear(){
        this._lastQuery = null;
        this._matches = [];
        this._cur = -1;
        this.view.dispatch({ effects: _setSearchEff.of({ matches: [], cur: -1 }) });
      },

      selectAll(){
        const len = this.view.state.doc.length;
        if(!len) return false;
        this._allSelected = true;
        this.host.classList.add('is-allsel');
        try{
          const sel = window.getSelection();
          if(sel){
            const r = document.createRange();
            r.selectNodeContents(this.view.contentDOM);
            sel.removeAllRanges();
            sel.addRange(r);
          }
        }catch(_e){}
        return true;
      },

      isAllSelected(){
        return !!this._allSelected;
      },

      getSelectedText(){
        if(this._allSelected) return this.getDocText();
        try{
          const sel = window.getSelection();
          if(!sel || sel.isCollapsed || !sel.rangeCount) return '';
          const r = sel.getRangeAt(0);
          if(!this.host.contains(r.startContainer) || !this.host.contains(r.endContainer)) return '';
          if(this._virtBreaks && this._virtBreaks.length && typeof this.view.posAtDOM === 'function'){
            try{
              const dFrom = this.view.posAtDOM(r.startContainer, r.startOffset);
              const dTo = this.view.posAtDOM(r.endContainer, r.endOffset);
              if(typeof dFrom === 'number' && typeof dTo === 'number'){
                const a = dispToOrigPos(this._virtBreaks, Math.min(dFrom, dTo));
                const b = dispToOrigPos(this._virtBreaks, Math.max(dFrom, dTo));
                return (this._normStr || '').slice(a, b);
              }
            }catch(_e2){}
          }
          return String(sel);
        }catch(_e){ return ''; }
      },

      getDocText(){
        return this._docStr != null ? this._docStr : this.view.state.doc.toString();
      },

      foldAll(){
        if(typeof Q.foldAll === 'function') Q.foldAll(this.view);
      },

      unfoldAll(){
        if(typeof Q.unfoldAll === 'function') Q.unfoldAll(this.view);
      },

      destroy(){
        clearAllSelect(this);
        this._docStr = '';
        this._normStr = '';
        this._virtBreaks = null;
        this._matches = [];
        _activeCtrls.delete(this);
        if(this.host && this.host._qdCmCtrl === this) this.host._qdCmCtrl = null;
        if(this.shell && this.shell._qdCmCtrl === this) this.shell._qdCmCtrl = null;
      },
    };

    host.addEventListener('pointerdown', () => clearAllSelect(ctrl), true);
    host._qdCmCtrl = ctrl;
    shell._qdCmCtrl = ctrl;
    entry.ctrl = ctrl;
    _activeCtrls.add(ctrl);
    wireGlobalCopyHandler();
    return ctrl;
  }

  function createMarker(spec){
    const s = spec || {};
    const id = 'cm' + (++_pendingSeq);
    _pendingMounts.set(id, s);
    while(_pendingMounts.size > PENDING_MAX){
      const first = _pendingMounts.keys().next().value;
      if(first === undefined) break;
      _pendingMounts.delete(first);
    }
    const noteHtml = s.noteHtml || '';
    const footerHtml = s.footerHtml || '';
    const fullCls = s.inline ? ' qd-cm-inline' : ' qd-cm-full';
    return `<div class="qd-cm-shell${fullCls}" data-qd-cm="${id}">${noteHtml}<div class="qd-cm-host" data-qd-cm-host="${id}"></div>${footerHtml}</div>`;
  }

  function makeKeepKey(spec, rawStr){
    const lang = normalizeLang(spec.lang);
    const bodyLang = normalizeLang(spec.bodyLang);
    const head = rawStr.length > 64 ? rawStr.slice(0, 64) : rawStr;
    const tail = rawStr.length > 64 ? rawStr.slice(-64) : '';
    return [
      spec.prettyJson ? '1' : '0',
      spec.isTruncated ? '1' : '0',
      spec.wrap ? '1' : '0',
      lang,
      bodyLang,
      rawStr.length,
      head,
      tail,
    ].join('|');
  }

  function clearEntryState(entry){
    if(!entry) return;
    entry._keepKey = '';
    entry._docMeta = null;
    entry._savedScrollTop = 0;
    entry._savedScrollLeft = 0;
    if(entry.rootDom && entry.rootDom.parentNode){
      entry.rootDom.parentNode.removeChild(entry.rootDom);
    }
    try{
      if(entry.view.state.doc.length > 0){
        entry.view.dispatch({
          changes: { from: 0, to: entry.view.state.doc.length, insert: '' },
          effects: [
            ...(_setFlatTokEff ? [_setFlatTokEff.of(EMPTY_FLAT_PAYLOAD)] : []),
            ...(_setSearchEff ? [_setSearchEff.of({ matches: [], cur: -1 })] : []),
          ],
        });
      }
    }catch(_e){}
  }

  function prewarmJson(text){
    const rawStr = String(text == null ? '' : text);
    if(!rawStr || rawStr.length <= SYNC_PRETTY_MAX || rawStr.length > PRETTY_PREWARM_MAX) return false;
    if(!looksLikeJsonPayload(rawStr, false)) return false;
    const cKey = prettyCacheKey(rawStr);
    if(_prettyCache.has(cKey) || _prettyInFlight.has(cKey)) return false;
    if(_prettyInFlight.size >= PRETTY_INFLIGHT_MAX) return false;
    if(typeof window.qhlCanUseWorker !== 'function' || !window.qhlCanUseWorker() || typeof window.qhlRunWorker !== 'function') return false;
    _prettyInFlight.add(cKey);
    window.qhlRunWorker({ op: 'jsonPretty', text: rawStr }).then((res) => {
      if(!res || !res.ok) return;
      const isJson = !!res.isJson;
      const outText = typeof res.pretty === 'string' ? res.pretty : rawStr;
      prettyCachePut(cKey, { isJson, pretty: outText });
    }).catch(() => {}).finally(() => {
      _prettyInFlight.delete(cKey);
    });
    return true;
  }

  function _restoreCtrlFromEntry(ctrl, entry){
    const m = entry._docMeta;
    if(!m) return false;
    ctrl._docStr = m.docStr;
    ctrl._normStr = m.normStr;
    ctrl.lang = m.lang;
    ctrl.bodyLang = m.bodyLang;
    ctrl._rawLang = m.rawLang;
    ctrl._rawBodyLang = m.rawBodyLang;
    ctrl.wrapWanted = m.wrapWanted;
    ctrl.giantLine = m.giantLine;
    ctrl.flatColored = m.flatColored;
    ctrl.flatTokenCount = m.flatTokenCount;
    ctrl.flatFoldCount = m.flatFoldCount || 0;
    ctrl._hasWrappableGiant = m.hasWrappableGiant;
    ctrl._virtBreaks = m.virtBreaks;
    return true;
  }

  function mountShell(shell, slotHint){
    const Q = getQCM();
    if(!Q || !shell) return null;
    const id = shell.getAttribute('data-qd-cm');
    if(!id) return shell._qdCmCtrl || null;
    const spec = _pendingMounts.get(id);
    if(!spec) return shell._qdCmCtrl || null;
    _pendingMounts.delete(id);

    const host = shell.querySelector('[data-qd-cm-host="' + id + '"]');
    if(!host) return null;

    const rawStr = String(spec.text == null ? '' : spec.text);
    const slot = spec.slot || slotHint || '';
    const keepKey = (slot && !spec.inline) ? makeKeepKey(spec, rawStr) : '';
    let entry = null;
    let cacheHit = false;

    if(slot && !spec.inline){
      let list = _slotKeep[slot];
      if(!list){
        list = [];
        _slotKeep[slot] = list;
      }
      // 命中同流保活视图：直接重挂 DOM 并恢复滚动位置，零 dispatch、零重词法、零闪烁。
      const hitIdx = list.findIndex((it) => it && it._keepKey === keepKey && it._docMeta);
      if(hitIdx >= 0){
        entry = list.splice(hitIdx, 1)[0];
        list.push(entry);
        cacheHit = true;
      } else if(list.length >= SLOT_KEEP_MAX){
        entry = list.shift();
        list.push(entry);
      } else {
        entry = createViewEntry(Q);
        list.push(entry);
      }
      if(entry && entry.ctrl) entry.ctrl.destroy();
      _pool[slot] = entry;
    } else {
      entry = createViewEntry(Q);
    }

    host.textContent = '';
    host.appendChild(entry.rootDom);

    const gen = (shell._qdCmGen || 0) + 1;
    shell._qdCmGen = gen;

    const ctrl = buildController(Q, entry, host, shell, Object.assign({}, spec, { slot }));

    if(cacheHit && _restoreCtrlFromEntry(ctrl, entry)){
      if(spec.prettyJson){
        const cached = prettyCacheGet(prettyCacheKey(rawStr));
        const isTrunc = !!spec.isTruncated;
        const keepJsonLang = looksLikeJsonPayload(rawStr, isTrunc);
        if(cached){
          if(!cached.isJson && !isTrunc && spec.notJsonNoteHtml && !shell.querySelector('.det-note')){
            host.insertAdjacentHTML('beforebegin', spec.notJsonNoteHtml);
          }
          const nextLang = (cached.isJson || keepJsonLang) ? 'json' : 'plain';
          if(entry._docMeta.docStr !== cached.pretty || entry._docMeta.lang !== nextLang){
            ctrl.applyDoc(cached.pretty, nextLang, 'plain', spec.wrap);
            return ctrl;
          }
        }
      }
      syncMeasureView(entry.view, host);
      if(entry.view.scrollDOM){
        entry.view.scrollDOM.scrollTop = entry._savedScrollTop || 0;
        entry.view.scrollDOM.scrollLeft = entry._savedScrollLeft || 0;
      }
      return ctrl;
    }

    entry._keepKey = keepKey;
    entry._savedScrollTop = 0;
    entry._savedScrollLeft = 0;

    // 浏览 HTTP 原始报文且包含 >16KB JSON 正文时，空闲预热格式化缓存，切到「响应体」可首帧直出。
    if(!spec.prettyJson && normalizeLang(spec.lang) === 'http'){
      const sep = rawStr.indexOf('\r\n\r\n');
      const bodyPart = sep >= 0 ? rawStr.slice(sep + 4) : (() => { const s2 = rawStr.indexOf('\n\n'); return s2 >= 0 ? rawStr.slice(s2 + 2) : ''; })();
      if(bodyPart.length > SYNC_PRETTY_MAX) prewarmJson(bodyPart);
    }

    // JSON 模式：小文本同步格式化，大文本先 0ms 挂载原文，再由 Worker 异步格式化后无感替换文档。
    // 截断预览、JSONC 或 NDJSON 无法完整 JSON.parse 时仍保留 json 语法着色，仅对非截断的非 JSON 正文展示提示。
    if(spec.prettyJson){
      const isTrunc = !!spec.isTruncated;
      const keepJsonLang = looksLikeJsonPayload(rawStr, isTrunc);
      const cKey = prettyCacheKey(rawStr);
      const cached = prettyCacheGet(cKey);
      if(cached){
        if(!cached.isJson && !isTrunc && spec.notJsonNoteHtml && !shell.querySelector('.det-note')){
          host.insertAdjacentHTML('beforebegin', spec.notJsonNoteHtml);
        }
        ctrl.applyDoc(cached.pretty, (cached.isJson || keepJsonLang) ? 'json' : 'plain', 'plain', spec.wrap);
        return ctrl;
      }
      if(rawStr.length <= SYNC_PRETTY_MAX){
        const pretty = typeof window.tryPrettyJSON === 'function' ? window.tryPrettyJSON(rawStr) : null;
        const isJson = !!pretty;
        const outText = isJson ? pretty.pretty : rawStr;
        prettyCachePut(cKey, { isJson, pretty: outText });
        if(!isJson && !isTrunc && spec.notJsonNoteHtml && !shell.querySelector('.det-note')){
          host.insertAdjacentHTML('beforebegin', spec.notJsonNoteHtml);
        }
        ctrl.applyDoc(outText, (isJson || keepJsonLang) ? 'json' : 'plain', 'plain', spec.wrap);
        return ctrl;
      }
      // >16KB：首帧立即挂载原文，交 Worker 后台格式化，避免主线程 JSON.parse 阻塞。
      ctrl.applyDoc(rawStr, 'json', 'plain', spec.wrap);
      if(typeof window.qhlCanUseWorker === 'function' && window.qhlCanUseWorker() && typeof window.qhlRunWorker === 'function'){
        window.qhlRunWorker({ op: 'jsonPretty', text: rawStr }).then((res) => {
          if(!res || !res.ok) return;
          const isJson = !!res.isJson;
          const outText = typeof res.pretty === 'string' ? res.pretty : rawStr;
          prettyCachePut(cKey, { isJson, pretty: outText });
          if(!shell.isConnected || shell._qdCmGen !== gen || entry.ctrl !== ctrl) return;
          if(!isJson && !isTrunc && spec.notJsonNoteHtml && !shell.querySelector('.det-note')){
            host.insertAdjacentHTML('beforebegin', spec.notJsonNoteHtml);
          }
          const nextLang = (isJson || keepJsonLang) ? 'json' : 'plain';
          if(outText !== rawStr || nextLang !== ctrl.lang){
            ctrl.applyDoc(outText, nextLang, 'plain', ctrl.wrapWanted, { preserveScroll: true });
          }
        }).catch(() => {});
      } else {
        const pretty = typeof window.tryPrettyJSON === 'function' ? window.tryPrettyJSON(rawStr) : null;
        if(pretty && pretty.pretty !== rawStr){
          prettyCachePut(cKey, { isJson: true, pretty: pretty.pretty });
          ctrl.applyDoc(pretty.pretty, 'json', 'plain', spec.wrap, { preserveScroll: true });
        } else if(!pretty){
          prettyCachePut(cKey, { isJson: false, pretty: rawStr });
          if(!isTrunc && spec.notJsonNoteHtml && !shell.querySelector('.det-note')){
            host.insertAdjacentHTML('beforebegin', spec.notJsonNoteHtml);
          }
          const nextLang = keepJsonLang ? 'json' : 'plain';
          if(nextLang !== ctrl.lang){
            ctrl.applyDoc(rawStr, nextLang, 'plain', spec.wrap, { preserveScroll: true });
          }
        }
      }
      return ctrl;
    }

    ctrl.applyDoc(rawStr, spec.lang, spec.bodyLang, spec.wrap);
    return ctrl;
  }

  function mountAll(rootEl, slotHint){
    if(!rootEl || !rootEl.querySelectorAll || !isReady()) return [];
    const shells = rootEl.querySelectorAll('.qd-cm-shell[data-qd-cm]');
    const ctrls = [];
    for(let i = 0; i < shells.length; i++){
      // 同容器若存在多个编辑器，仅首个复用槽位池，避免相互覆盖 DOM。
      const slot = i === 0 ? slotHint : '';
      const c = mountShell(shells[i], slot);
      if(c) ctrls.push(c);
    }
    return ctrls;
  }

  // 同会话切页签时仅剥离 DOM 并记录滚动位置，保留 CM6 doc / 扁平词法缓冲 / 折叠态以便 0ms 切回。
  function detach(slot){
    const list = slot ? _slotKeep[slot] : null;
    if(!list || !list.length){
      const single = slot ? _pool[slot] : null;
      if(single && single.rootDom && single.rootDom.parentNode){
        if(single.view && single.view.scrollDOM){
          single._savedScrollTop = single.view.scrollDOM.scrollTop || 0;
          single._savedScrollLeft = single.view.scrollDOM.scrollLeft || 0;
        }
        if(single.ctrl) single.ctrl.destroy();
        single.ctrl = null;
        single.rootDom.parentNode.removeChild(single.rootDom);
      }
      return;
    }
    for(let i = 0; i < list.length; i++){
      const entry = list[i];
      if(!entry) continue;
      if(entry.rootDom && entry.rootDom.parentNode){
        if(entry.view && entry.view.scrollDOM){
          entry._savedScrollTop = entry.view.scrollDOM.scrollTop || 0;
          entry._savedScrollLeft = entry.view.scrollDOM.scrollLeft || 0;
        }
        if(entry.ctrl) entry.ctrl.destroy();
        entry.ctrl = null;
        entry.rootDom.parentNode.removeChild(entry.rootDom);
      }
    }
  }

  function release(slot){
    const list = slot ? _slotKeep[slot] : null;
    if(list && list.length){
      const keep = list[list.length - 1];
      for(let i = 0; i < list.length; i++){
        const entry = list[i];
        if(!entry) continue;
        if(entry.ctrl) entry.ctrl.destroy();
        entry.ctrl = null;
        clearEntryState(entry);
      }
      _slotKeep[slot] = keep ? [keep] : [];
      _pool[slot] = keep || null;
      return;
    }
    const entry = slot ? _pool[slot] : null;
    if(!entry) return;
    if(entry.ctrl) entry.ctrl.destroy();
    entry.ctrl = null;
    clearEntryState(entry);
  }

  function ctrlOf(rootEl){
    if(!rootEl || !rootEl.querySelector) return null;
    const shell = rootEl.classList && rootEl.classList.contains('qd-cm-shell')
      ? rootEl
      : rootEl.querySelector('.qd-cm-shell');
    return (shell && shell._qdCmCtrl) ? shell._qdCmCtrl : null;
  }

  window.QDetailCM = {
    isReady,
    createMarker,
    mountAll,
    detach,
    release,
    ctrlOf,
    hasGiantLine,
    prewarmJson,
  };
})();
