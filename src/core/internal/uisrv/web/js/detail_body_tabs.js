let _vbodyAllSel = null;
let _vbodyOffEsc = null;
function _vbodyAllSelDismiss(){ restoreVirtualBodyAll(); }
function _vbodyAllSelSelChange(){
  const sel = getSelection();
  if(!sel || sel.rangeCount === 0 || sel.isCollapsed) restoreVirtualBodyAll();
}
function restoreVirtualBodyAll(){
  const st = _vbodyAllSel;
  if(!st) return;
  _vbodyAllSel = null;
  document.removeEventListener('mousedown', _vbodyAllSelDismiss, true);
  if(_vbodyOffEsc){ _vbodyOffEsc(); _vbodyOffEsc = null; }
  document.removeEventListener('selectionchange', _vbodyAllSelSelChange);
  try{ st.pre.remove(); }catch(e){}
  try{ st.view.style.display = ''; }catch(e){}
  try{ getSelection().removeAllRanges(); }catch(e){}
}
const VBODY_ALLSEL_DOM_MAX = 2 * 1024 * 1024;
function selectVirtualBodyAll(view){
  const rec = VBODY_SRC.get(view.getAttribute('data-vid'));
  if(!rec) return false;
  restoreVirtualBodyAll();
  // 极端超大正文（> 2 MB）避免整段塞进单个 <pre> 引发同步布局卡死，直接写入剪贴板。
  if(rec.text.length > VBODY_ALLSEL_DOM_MAX){
    qCopyText(rec.text, {
      okMsg: QI18N.t('dbt.copied_big_mb', { mb: (rec.text.length / (1024 * 1024)).toFixed(2) }),
      errMsg: QI18N.t('dbt.copy_big_fail')
    });
    return true;
  }
  const scroller = view.parentElement || view;
  const pre = document.createElement('pre');
  pre.className = 'vbody-allsel-plain';
  // ：Chrome 的 Range.toString 会吞掉 <pre> 末尾一个 \n（SSE 正文以 \n\n 结尾 ⇒ 少 1 字节）。
  // 追加零宽哨兵并把 range 收在原文长度处：尾部换行照常渲染，选区仍精确等于原文。
  pre.textContent = rec.text + '\u200b';
  view.style.display = 'none';
  scroller.appendChild(pre);
  const r = document.createRange();
  r.setStart(pre.firstChild, 0);
  r.setEnd(pre.firstChild, rec.text.length);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  _vbodyAllSel = { view: view, pre: pre };
  // 自己的 range 设置会触发一次 selectionchange；推迟一轮再挂监听
  setTimeout(function(){
    if(!_vbodyAllSel) return;
    document.addEventListener('mousedown', _vbodyAllSelDismiss, true);
    if(window.LAYER && LAYER.regEsc) _vbodyOffEsc = LAYER.regEsc({ id: 'vbodyAllSel', priority: 80, isOpen: () => !!_vbodyAllSel, onEscape: restoreVirtualBodyAll });
    document.addEventListener('selectionchange', _vbodyAllSelSelChange);
  }, 0);
  return true;
}

// 大正文的「整段纯文本」视图（原始报文等）：不截断，滚动时视口着色。
function bindPlainTextHL(targetHost){
  const hosts = targetHost ? [targetHost] : [$('#reqBody'), $('#respBody')];
  hosts.forEach((host) => {
    if(!host) return;
    if(host._qhlAbort){ try{ host._qhlAbort.abort(); }catch(e){} host._qhlAbort = null; }
    const pre = host.querySelector('.plain-pre');
    if(!pre) return;
    const pid = pre.getAttribute('data-qhl-pid');
    const cachedSrc = (pid && typeof PLAIN_TEXT_SRC !== 'undefined') ? PLAIN_TEXT_SRC.get(pid) : undefined;
    const src = (cachedSrc !== undefined) ? cachedSrc : (pre.textContent || '');
    if(src.length <= QHL_WINDOW_MAX) return;
    const lang = pre.getAttribute('data-qhlang') || 'plain';
    const splitChar = Number(pre.getAttribute('data-qhlsplit') || 0);
    // 超长少行压缩文本（无头部拆段且超单行着色上限）永不触发视口着色，跳过 rAF 与滚动监听避免无效读布局。
    if(splitChar <= 0 && src.length > QHL_DENSE_MAX && typeof qhlRawLineCount === 'function' && qhlRawLineCount(src) <= QHL_DENSE_LINES){
      return;
    }
    let raf = 0;
    const paint = () => {
      raf = 0;
      qhlPaintPreWindowed(pre, src, lang, { scrollTop: host.scrollTop, clientHeight: host.clientHeight });
    };
    const ac = new AbortController();
    host._qhlAbort = ac;
    host.addEventListener('scroll', () => { if(!raf) raf = requestAnimationFrame(paint); }, { passive: true, signal: ac.signal });
    // 首帧纯文本已可读，将视口着色延至 rAF，避免刚写完 innerHTML 就读 getComputedStyle/clientHeight 触发强制布局。
    raf = requestAnimationFrame(() => { if(!ac.signal.aborted) paint(); });
  });
}

// 语言判定：Content-Type → 内容嗅探 → URL 后缀 → 'auto'（交给 hljs.highlightAuto）
// 返回 QHL_LANG 的键，或 'auto' / 'plain'
// bodySniffHead 已收口至 web/js/detail_hl_core.js（M6）。

function pickLang(ct, body, url){
  const t = String(ct || '').toLowerCase();
  const s = String(body || '');
  const u = String(url || '').toLowerCase().split('?')[0].split('#')[0];
  const head = bodySniffHead(s.slice(0, 8192));

  // 1) Content-Type：明确写了 JSON / NDJSON / SSE 直接判
  if(/json|ndjson|jsonl/.test(t)) return 'json';
  if(/event-stream/.test(t)) return 'sse';
  // 2) 正文优先：以 { / [ 开头就按 JSON。有些接口把 JSON 标成 text/html，
  // 以前会被下面的 html 分支抢走 ⇒ Raw 子视图按 HTML 着色（实测 2 个 span vs 30 个）。
  if(/^[\[{]/.test(head)) return 'json';
  // 3) 其余 Content-Type
  if(/graphql/.test(t)) return 'graphql';
  if(/yaml|yml/.test(t)) return 'yaml';
  if(/html/.test(t)) return 'html';
  if(/xml/.test(t)) return 'xml';
  if(/css/.test(t)) return 'css';
  if(/typescript/.test(t)) return 'ts';
  if(/javascript|ecmascript/.test(t)) return 'js';
  // 表单走键值表，不逐行上色
  if(/x-www-form-urlencoded/.test(t)) return 'plain';

  // 4) 其余内容嗅探（剥离前导 HTML/XML 注释后再判标签，避免 <!-- banner --> 导致漏判）
  if(!head) return 'plain';
  const tagHead = head.replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
  if(/^<!doctype html/i.test(tagHead) || /^<html[\s>]/i.test(tagHead)) return 'html';
  if(/^<\?xml/i.test(tagHead) || /^<[a-z_][\w:.-]*[\s>]/i.test(tagHead)) return 'xml';
  if(/^\s*(query|mutation|subscription)\b[\s{(]/i.test(head) || /^\s*\{\s*\w+\s*(\(|\{)/.test(head)) return 'graphql';
  // YAML：至少一行 `key:`，且没有 `;`/`{}`（放在 markdown 之前，否则 `- item` 会被误判成列表）
  if(/^[A-Za-z_][\w.-]*\s*:/m.test(head) && !/[;{}]/.test(head.slice(0, 200))) return 'yaml';
  if(/^(#{1,6}\s|```)/m.test(head)) return 'markdown';
  if(/^[A-Z]+\s+\S+\s+HTTP\/\d/i.test(head) || /^HTTP\/\d/i.test(head)) return 'http';
  if(/^[.#@]?[^{}\n]+\{[\s\S]*[a-z-]+\s*:/i.test(head) && /\}/.test(head)) return 'css';

  // 3) URL 后缀
  const ext = (u.match(/\.([a-z0-9]{1,8})$/) || [])[1] || '';
  const BY_EXT = {
    json:'json', ndjson:'json', jsonl:'json', sse:'sse',
    xml:'xml', html:'html', htm:'html', css:'css',
    js:'js', mjs:'js', cjs:'js', ts:'ts', jsx:'jsx',
    yaml:'yaml', yml:'yaml', graphql:'graphql', gql:'graphql',
    py:'python', go:'go', java:'java', php:'php', rb:'ruby',
    sql:'sql', ini:'ini', toml:'toml', md:'markdown', proto:'protobuf'
  };
  return BY_EXT[ext] || 'auto';
}

/* ==== QING-CODE-COLOR-END ==== */

// 用正则对一行内的 JSON token 上色（key / string / number / bool / null / 标点）。
function syntaxLine(line){
  let out = '', i = 0, n = line.length;
  while(i < n){
    const ch = line[i];
    if(ch === '"'){
      // 读取完整字符串（含转义）
      let j = i + 1, closed = false;
      while(j < n){
        if(line[j] === '\\'){ j += 2; continue; }
        if(line[j] === '"'){ closed = true; break; }
        j++;
      }
      const raw = line.slice(i, (closed ? j + 1 : n));
      // 判断其后是否为 key：跳过空白后是冒号
      let k = closed ? j + 1 : n;
      while(k < n && line[k] === ' ') k++;
      const isKey = line[k] === ':';
      out += `<span class="${isKey ? 'jk' : 'js'}">${esc(raw)}</span>`;
      i = closed ? j + 1 : n;
      continue;
    }
    if(/[-\d]/.test(ch)){
      const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(line.slice(i));
      if(m){
        const before = i === 0 ? '' : line[i-1];
        // 避免把字符串内的内容误配（此时前一个非空白是冒号或逗号或括号才算数字）
        if(/[\s:,\[{]/.test(before) || i === 0){
          out += `<span class="jn">${esc(m[0])}</span>`;
          i += m[0].length; continue;
        }
      }
    }
    if(line.startsWith('true', i) || line.startsWith('false', i) || line.startsWith('null', i)){
      const word = line.startsWith('true', i) ? 'true' : line.startsWith('false', i) ? 'false' : 'null';
      out += `<span class="jb">${word}</span>`;
      i += word.length; continue;
    }
    if('{}[],:'.includes(ch)){ out += `<span class="jp">${esc(ch)}</span>`; i++; continue; }
    out += esc(ch); i++;
  }
  return out;
}

function renderJSONView(text, opts){
  const o = opts || {};
  const cls = classifyBody(text, o.bytes || null, o.ct || '', o.url || '', { forceText: !!o.forceText });
  if(cls.kind === 'binary') return binPlaceholder(cls.reason, { side: o.side || '' });
  const wantWrap = o.wrap !== undefined ? !!o.wrap : !!state.wrapDet;
  const rawStr = String(text == null ? '' : text);
  if(window.QDetailCM && window.QDetailCM.isReady() && (o.cm === true || (o.cm !== false && (!!o.part || !!o.slot)))){
    return window.QDetailCM.createMarker({
      text: rawStr,
      lang: 'json',
      prettyJson: true,
      isTruncated: !!o.isTruncated,
      wrap: wantWrap,
      slot: o.slot || o.side || '',
      inline: !!o.inline,
      footerHtml: o.footerHtml || '',
      notJsonNoteHtml: `<div class="det-note muted">${esc(QI18N.t('db.not_json_raw'))}</div>`,
    });
  }
  if(rawStr.length > VIEW_MAX){
    if(!wantWrap) return renderVirtualBodyView(rawStr, 'json', 'json', o);
    if(rawStr.length > QHL_RAW_COLOR_MAX || qhlRawLineCount(rawStr) > QHL_RAW_MAX_LINES){
      return renderPlainTextHTML(rawStr, 'json');
    }
    const bigKey = o.id ? codeCacheKey(o.id, (o.part || 'json') + ':big', rawStr) : '';
    const bigHit = bigKey ? codeCacheGet(bigKey) : null;
    if(bigHit && Array.isArray(bigHit.rawLines)){
      const notJsonBig = bigHit.isJson ? '' : `<div class="det-note muted">${esc(QI18N.t('db.not_json_raw'))}</div>`;
      if(bigHit.rawLines.length > QHL_MOUNT_FIRST + 100 && typeof qhlRegisterChunkJob === 'function'){
        const cid = qhlRegisterChunkJob({ kind: 'json', rawLines: bigHit.rawLines, hlLines: bigHit.lines, startIdx: QHL_MOUNT_FIRST });
        return notJsonBig + `<div class="json-view" data-qhl-chunk="${cid}">${buildJsonRowsHTML(bigHit.rawLines, bigHit.lines, 0, QHL_MOUNT_FIRST)}</div>`;
      }
      return notJsonBig + `<div class="json-view">${buildJsonRowsHTML(bigHit.rawLines, bigHit.lines)}</div>`;
    }
    if(qhlCanUseWorker()){
      const jid = qhlRegisterAsyncJob({ kind: 'json', text: rawStr, maxLen: 0, doHl: true, cacheKey: bigKey });
      const previewLines = rawStr.slice(0, VIEW_MAX).split('\n');
      const firstEnd = previewLines.length > QHL_MOUNT_FIRST + 100 ? QHL_MOUNT_FIRST : previewLines.length;
      return `<div class="qhl-async-wrap" data-qhl-job="${jid}"><div class="json-view">${buildJsonRowsHTML(previewLines, null, 0, firstEnd)}</div></div>`;
    }
    const prettyBig = tryPrettyJSON(rawStr);
    const srcBig = prettyBig ? prettyBig.pretty : rawStr;
    const notJsonBig = prettyBig ? '' : `<div class="det-note muted">${esc(QI18N.t('db.not_json_raw'))}</div>`;
    if(srcBig.length > QHL_RAW_COLOR_MAX || qhlRawLineCount(srcBig) > QHL_RAW_MAX_LINES){
      return notJsonBig + renderPlainTextHTML(srcBig, 'json');
    }
    const rawLinesBig = srcBig.split('\n');
    const linesBig = qhlLines(srcBig, 'json');
    return notJsonBig + `<div class="json-view">${buildJsonRowsHTML(rawLinesBig, linesBig)}</div>`;
  }
  // 中等体积 JSON（>12KB）：优先命中缓存，否则先瞬时出纯文本并交由 Worker 异步格式化与着色。
  if(rawStr.length > QHL_SYNC_MAX && qhlCanUseWorker()){
    const cKey = o.id ? codeCacheKey(o.id, (o.part || 'json') + ':w', rawStr) : '';
    const cHit = cKey ? codeCacheGet(cKey) : null;
    if(cHit && Array.isArray(cHit.rawLines)){
      const tip = cHit.clipped
        ? `<div class="det-note muted">${esc(QI18N.t('db.oversize_kb', { shown: (VIEW_MAX/1024)|0, total: ((cHit.prettyLen || rawStr.length)/1024)|0 }))}</div>`
        : '';
      const notJson = cHit.isJson ? '' : `<div class="det-note muted">${esc(QI18N.t('db.not_json_raw'))}</div>`;
      if(cHit.rawLines.length > QHL_MOUNT_FIRST + 100 && typeof qhlRegisterChunkJob === 'function'){
        const cid = qhlRegisterChunkJob({ kind: 'json', rawLines: cHit.rawLines, hlLines: cHit.lines, startIdx: QHL_MOUNT_FIRST });
        return tip + notJson + `<div class="json-view" data-qhl-chunk="${cid}">${buildJsonRowsHTML(cHit.rawLines, cHit.lines, 0, QHL_MOUNT_FIRST)}</div>`;
      }
      return tip + notJson + `<div class="json-view">${buildJsonRowsHTML(cHit.rawLines, cHit.lines)}</div>`;
    }
    const jid = qhlRegisterAsyncJob({ kind: 'json', text: rawStr, maxLen: VIEW_MAX, doHl: true, cacheKey: cKey });
    const rawLines = rawStr.split('\n');
    const firstEnd = rawLines.length > QHL_MOUNT_FIRST + 100 ? QHL_MOUNT_FIRST : rawLines.length;
    return `<div class="qhl-async-wrap" data-qhl-job="${jid}"><div class="json-view">${buildJsonRowsHTML(rawLines, null, 0, firstEnd)}</div></div>`;
  }
  const pretty = tryPrettyJSON(text);
  const src = pretty ? pretty.pretty : text;
  const _rz = renderLines(src, 'json', o.id ? codeCacheKey(o.id, o.part, src) : '');
  const clipped = _rz.capped;
  const body = clipped ? src.slice(0, VIEW_MAX) : src;
  const rawLines = body.split('\n');
  const lines = _rz.lines;
  const rows = buildJsonRowsHTML(rawLines, lines);
  const tip = clipped
    ? `<div class="det-note muted">${esc(QI18N.t('db.oversize_kb', { shown: (VIEW_MAX/1024)|0, total: (src.length/1024)|0 }))}</div>`
    : '';
  const notJson = pretty ? '' : `<div class="det-note muted">${esc(QI18N.t('db.not_json_raw'))}</div>`;
  return tip + notJson + `<div class="json-view">${rows}</div>`;
}

// isJson = true 时按 JSON 词法逐行着色。
function renderRawView(text, lang, opts){
  const o = opts || {};
  const cls = classifyBody(text, o.bytes || null, o.ct || '', o.url || '', { forceText: !!o.forceText });
  if(cls.kind === 'binary') return binPlaceholder(cls.reason, { side: o.side || '' });
  const wantWrap = o.wrap !== undefined ? !!o.wrap : !!state.wrapDet;
  const rawStr = String(text == null ? '' : text);
  if(window.QDetailCM && window.QDetailCM.isReady() && (o.cm === true || (o.cm !== false && (!!o.part || !!o.slot)))){
    return window.QDetailCM.createMarker({
      text: rawStr,
      lang: lang || 'plain',
      wrap: wantWrap,
      slot: o.slot || o.side || '',
      inline: !!o.inline,
      footerHtml: o.footerHtml || '',
    });
  }
  if(rawStr.length > VIEW_MAX){
    if(!wantWrap) return renderVirtualBodyView(rawStr, 'raw', lang, o);
    if(rawStr.length > QHL_RAW_COLOR_MAX || qhlRawLineCount(rawStr) > QHL_RAW_MAX_LINES){
      return renderPlainTextHTML(rawStr, lang || 'plain');
    }
    const bigKey = o.id ? codeCacheKey(o.id, (o.part || 'raw') + ':big', rawStr) : '';
    const bigHit = bigKey ? codeCacheGet(bigKey) : null;
    const rawLinesBig = rawStr.split('\n');
    if(bigHit && Array.isArray(bigHit.lines)){
      if(rawLinesBig.length > QHL_MOUNT_FIRST + 100 && typeof qhlRegisterChunkJob === 'function'){
        const cid = qhlRegisterChunkJob({ kind: 'raw', rawLines: rawLinesBig, hlLines: bigHit.lines, startIdx: QHL_MOUNT_FIRST, lang: lang || 'plain', lineOffset: 0 });
        return `<div class="raw-view" data-qhl-chunk="${cid}">${buildRawRowsHTML(rawLinesBig, bigHit.lines, 0, QHL_MOUNT_FIRST, lang)}</div>`;
      }
      return `<div class="raw-view">${buildRawRowsHTML(rawLinesBig, bigHit.lines)}</div>`;
    }
    if(qhlCanUseWorker()){
      const jid = qhlRegisterAsyncJob({ kind: 'raw', text: rawStr, rawLines: rawLinesBig, lang: lang || 'plain', capped: false, cacheKey: bigKey });
      const firstEnd = rawLinesBig.length > QHL_MOUNT_FIRST + 100 ? QHL_MOUNT_FIRST : rawLinesBig.length;
      return `<div class="raw-view" data-qhl-job="${jid}">${buildRawRowsHTML(rawLinesBig, null, 0, firstEnd, lang)}</div>`;
    }
    const linesBig = qhlLines(rawStr, lang);
    return `<div class="raw-view">${buildRawRowsHTML(rawLinesBig, linesBig)}</div>`;
  }
  const cKey = o.id ? codeCacheKey(o.id, o.part, rawStr) : '';
  const cHit = cKey ? codeCacheGet(cKey) : null;
  if(!cHit && rawStr.length > QHL_SYNC_MAX && qhlCanUseWorker()){
    const capped = rawStr.length > VIEW_MAX;
    const body = capped ? rawStr.slice(0, VIEW_MAX) : rawStr;
    const rawLines = body.split('\n');
    const jid = qhlRegisterAsyncJob({ kind: 'raw', text: body, rawLines: rawLines, lang: lang || 'plain', capped: capped, cacheKey: cKey });
    const tip = capped
      ? `<div class="det-note muted">${esc(QI18N.t('db.oversize_kb', { shown: (VIEW_MAX/1024)|0, total: (rawStr.length/1024)|0 }))}</div>`
      : '';
    const firstEnd = rawLines.length > QHL_MOUNT_FIRST + 100 ? QHL_MOUNT_FIRST : rawLines.length;
    return tip + `<div class="raw-view" data-qhl-job="${jid}">${buildRawRowsHTML(rawLines, null, 0, firstEnd, lang)}</div>`;
  }
  const _rz = renderLines(rawStr, lang, cKey);
  const clipped = _rz.capped;
  const body = clipped ? rawStr.slice(0, VIEW_MAX) : rawStr;
  const rawLines = body.split('\n');
  const tip = clipped
    ? `<div class="det-note muted">${esc(QI18N.t('db.oversize_kb', { shown: (VIEW_MAX/1024)|0, total: (rawStr.length/1024)|0 }))}</div>`
    : '';
  return tip + `<div class="raw-view">${buildRawRowsHTML(rawLines, _rz.lines)}</div>`;
}

// 预建 256 字节十六进制与 ASCII 查找表，消除 Hex 视图循环内逐字节 toString/padStart 分配。
const _HEX_BYTE_LO = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, '0'));
const _HEX_ASCII_LO = Array.from({ length: 256 }, (_, b) => (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : '.');

// 见 SPEC/ref §10
// input 可以是字符串（按 UTF-8 编码）或原始字节（请求体的 reqBodyBase64 通道），
// 后者能保证二进制内容（如图片）在 Hex 里与真实报文逐字节一致。
function renderHexView(input){
  let bytes;
  if(input instanceof Uint8Array){
    bytes = input;
  } else {
    const text = String(input || '');
    try{ bytes = new TextEncoder().encode(text); }
    catch(e){ bytes = Uint8Array.from(Array.from(text).map(c => c.charCodeAt(0) & 0xff)); }
  }
  const clipped = bytes.length > HEX_MAX;
  const total = bytes.length;
  const view = clipped ? bytes.subarray(0, HEX_MAX) : bytes;
  const rows = [];
  for(let off = 0; off < view.length; off += 16){
    const end = Math.min(view.length, off + 16);
    const len = end - off;
    let hex = '';
    for(let i = 0; i < 16; i++){
      hex += (i < len ? _HEX_BYTE_LO[view[off + i]] : '  ') + ' ';
      if(i === 7) hex += ' ';
    }
    let ascii = '';
    for(let i = 0; i < len; i++){
      ascii += _HEX_ASCII_LO[view[off + i]];
    }
    rows.push(`<div class="hxrow"><span class="hxoff">${off.toString(16).padStart(8, '0')}</span><span class="hxbytes">${hex.trimEnd()}</span><span class="hxascii">|${ascii}|</span></div>`);
  }
  const tip = clipped
    ? `<div class="u-warn-tip-pad">${esc(QI18N.t('db.oversize_kb', { shown: (HEX_MAX/1024)|0, total: (total/1024)|0 }))}</div>`
    : '';
  const empty = view.length ? '' : `<div class="empty-hdr">${esc(QI18N.t('db.empty_paren'))}</div>`;
  return tip + empty + `<div class="hex-view">${rows.join('')}</div>`;
}

// 响应头：表格视图（左列名 34% 粗体，右值等宽，行分隔）
function renderHeaderTable(headers){
  if(!headers || !headers.length) return `<div class="empty-hdr">${esc(QI18N.t('dbt.no_resp_headers'))}</div>`;
  const rows = headers.map(h => `<tr><td class="hk" tabindex="0">${esc(h[0])}</td><td class="hv" tabindex="0">${kvCell(esc(h[1]))}</td></tr>`).join('');
  return `<table class="hdr-table"><tbody>${rows}</tbody></table>`;
}

// 尾部（trailers）页签：与响应头同样的键值表，只是数据源不同。
// 勾出来而会话没数据时，这里给一句明确说明而不是空白。
// 常显档 checked：`备注` —— 勾选即始终显示，没内容也显示
// 内容档 content：其余 —— 本会话有这份数据才显示
const TAB_TIER = {
  // 备注页签移除，改走列表右键 + 备注列
  req:  { headers:'fixed', body:'fixed',
          overview:'content', raw:'content', query:'content', trailers:'content',
          cookies:'content', console:'content', intercept:'content' },
  // 同上
  resp: { headers:'fixed', body:'fixed',
          raw:'content', trailers:'content', ws:'content', sse:'content', tcp:'content',
          earlyHint:'content', setCookie:'content', console:'content', intercept:'content' }
};
function tabTierOf(side, key){ return (TAB_TIER[side] || {})[key] || 'content'; }
function tabHasContentFor(side, key, f){
  // 总览 / 原始 恒有内容 —— **不依赖会话**。必须排在 !f 之前：init 时 state._detailCache 还是空的，
  // 若先判 !f 把它们也算成「无内容」，applyTabVisibility 的兜底就会把 state.reqTab 从 overview
  // 改成第一个可见档（头部），详情区不再默认显示总览。
  if(key === 'overview' || key === 'raw') return true;
  // 没有会话（init）⇒ 其余内容档一律不可见；同时**不要去读** f.url / f.reqHeaders（会抛异常拖垮整页）。
  if(!f) return false;
  if(key === 'query'){ return typeof detFlowTabMeta === 'function' ? detFlowTabMeta(f).hasQuery : String(flowURL(f) || '').indexOf('?') >= 0; }
  if(key === 'setCookie'){
    if(f._metaLoading && (state.respTab === 'setCookie' || state.respTabPref === 'setCookie')) return true;
    return typeof detFlowTabMeta === 'function' ? detFlowTabMeta(f).nSC > 0 : !!(f && (f.respHeaders || []).some(h => String(h[0] || '').toLowerCase() === 'set-cookie'));
  }
  if(key === 'console'){
    const curTab = side === 'req' ? state.reqTab : state.respTab;
    const prefTab = side === 'req' ? state.reqTabPref : state.respTabPref;
    if(f._metaLoading && (curTab === 'console' || prefTab === 'console')) return true;
    const hasAlerts = typeof flowAlertsBySide === 'function' ? flowAlertsBySide(f, side).length > 0 : !!(f && Array.isArray(f.notes) && f.notes.length);
    const hasScriptLogs = typeof flowScriptLogsBySide === 'function' ? flowScriptLogsBySide(f, side).length > 0 : !!(f && Array.isArray(f.scriptLogs) && f.scriptLogs.length);
    return hasAlerts || hasScriptLogs;
  }
  if(key === 'trailers'){ return side === 'req' ? hasReqTrailers(f) : hasRespTrailers(f); }
  if(key === 'ws'){ return !!(f && f.isWebSocket); }
  if(key === 'sse'){ return !!(f && f.isSSE); }
  if(key === 'tcp'){ return !!(f && (Number(f.tcpChunkCount || 0) > 0 || String(f.protocol || '').toUpperCase() === 'TCP')); }
  if(key === 'intercept'){
    // 按方向分侧
    if(typeof detFlowTabMeta === 'function'){
      const m = detFlowTabMeta(f);
      return (side === 'resp' ? m.nIHResp : m.nIHReq) > 0;
    }
    if(interceptorSideHits(f, side).length) return true;
    // ：脚本失败等 notes 已改到「控制台」页签，不再让拦截器页签因它现身。
    return false;
  }
  if(key === 'cookies'){
    if(f._metaLoading && (f.reqCookie || state.reqTab === 'cookies' || state.reqTabPref === 'cookies')) return true;
    return typeof detFlowTabMeta === 'function' ? detFlowTabMeta(f).nC > 0 : parseCookies(f).length > 0;
  }
  if(key === 'earlyHint'){ return !!(f && Array.isArray(f.earlyHints) && f.earlyHints.length); }
  return true;
}
function tabTierVisible(side, key, f){
  const tier = tabTierOf(side, key);
  if(tier === 'fixed') return true;
  const hiddenSet = side === 'req' ? state.reqTabHidden : state.respTabHidden;
  if(hiddenSet.has(key)) return false;
  if(tier === 'checked') return true;
  return tabHasContentFor(side, key, f);
}

// ---------- R4-a/B1：三个新页签的内容（都用现有组件，不新造样式） ----------
// 参数：从 URL 里解析 query（复用 parseForm —— 它带 try/catch，href 里有畸形 % 也不会炸）
function renderReqQuery(f){
  const u = String(flowURL(f) || '');
  const i = u.indexOf('?');
  const pairs = i < 0 ? [] : parseForm(u.slice(i + 1));
  if(!pairs.length) return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('dbt.no_query_params'))}</div></div>`;
  return kvRenderTable({ kind:'query', title:QI18N.t('dbt.query_params'), rows: kvPairsRows(pairs) }, f, 'req');
}

// Set-Cookie：一条响应头一行，值保留原文（含 Path/HttpOnly 等属性），不做二次解析
// 早期提示：1xx 中间响应（RFC 8297 的 103 Early Hints 最常见）—— 上游在**最终响应之前**
// 单独发的那几段头（通常是 Link: rel=preload，让客户端提前预热资源）。
// 这里按「全部列出」做【推断】；数据侧本来就一条不丢，改展示形态不用重抓）。
function renderEarlyHintTab(f){
  const hs = (f && Array.isArray(f.earlyHints)) ? f.earlyHints : [];
  if(!hs.length) return renderTrailerTab([], QI18N.t('dbt.no_early_hints'));
  return `<div class="det-scroll">` + hs.map(function(h, i){
    const status = String((h && h.status) || QI18N.t('dbt.status_code_n', { code: (h && h.code) || '?' }));
    const title = (hs.length > 1 ? QI18N.t('dbt.item_seq_prefix', { i: i + 1 }) : '') + status;
    const rows = (h && h.headers) || [];
    return `<div class="empty-hdr empty-hdr-1xx">${esc(title)}</div>`
         + (rows.length ? renderHeaderTable(rows)
                         : '<div class="mut small mut-1xx-empty">' + esc(QI18N.t('dbt.early_hint_empty')) + '</div>');
  }).join('') + '</div>';
}
function renderRespSetCookie(f){
  const hs = (f && f.respHeaders ? f.respHeaders : []).filter(h => String(h[0] || '').toLowerCase() === 'set-cookie');
  if(!hs.length) return renderTrailerTab([], QI18N.t('dbt.no_set_cookie'));
  const rows = hs.map(function(h){
    const raw = String(h[1] || '');
    const j = raw.indexOf(';');
    const nv = j < 0 ? raw : raw.slice(0, j);
    const k = nv.indexOf('=');
    return [k < 0 ? nv : nv.slice(0, k), raw];
  });
  return `<div class="det-scroll">${renderHeaderTable(rows)}</div>`;
}
// 提醒页签：筛选状态按当前会话隔离，切换会话自动重置为全部
const _qalFilterState = { flowId: '', req: 'all', resp: 'all', all: 'all' };

function getQalFilter(side){
  const normSide = (side === 'req' || side === 'resp') ? side : 'all';
  return _qalFilterState[normSide] || 'all';
}

function setQalFilter(side, lvl){
  const normSide = (side === 'req' || side === 'resp') ? side : 'all';
  _qalFilterState[normSide] = (lvl === 'err' || lvl === 'warn' || lvl === 'info') ? lvl : 'all';
}

function qalVisibleItems(f, side){
  const normSide = (side === 'req' || side === 'resp') ? side : 'all';
  const items = (typeof flowConsoleData === 'function')
    ? (flowConsoleData(f, normSide).alerts || [])
    : ((typeof flowAlertsBySide === 'function')
      ? flowAlertsBySide(f, normSide)
      : ((f && Array.isArray(f.notes)) ? f.notes.map(n => ({ raw: String(n || ''), side: 'resp', level: 'warn', category: 'other', action: '' })).filter(it => it.raw) : []));
  const fid = String((f && f.id) || '');
  if(_qalFilterState.flowId !== fid){
    _qalFilterState.flowId = fid;
    _qalFilterState.req = 'all';
    _qalFilterState.resp = 'all';
    _qalFilterState.all = 'all';
  }
  const activeLvl = getQalFilter(normSide);
  const indexed = items.map((item, origIdx) => ({ item, origIdx }));
  if(activeLvl === 'all') return { items, activeLvl: 'all', visible: indexed };
  const filtered = indexed.filter(x => x.item.level === activeLvl);
  if(!filtered.length){
    _qalFilterState[normSide] = 'all';
    return { items, activeLvl: 'all', visible: indexed };
  }
  return { items, activeLvl, visible: filtered };
}

// 纯文本单次扫描高亮导航路径与 IP，其余分段统一转义防止注入
function formatAlertMsgHtml(raw){
  const text = String(raw == null ? '' : raw);
  const re = /「([^」]*→[^」]*)」|((?:\d{1,3}\.){3}(?:\d{1,3}|x\.x)(?:\/\d{1,2}|:\d{1,5})?)/g;
  let out = '';
  let last = 0;
  let m;
  while((m = re.exec(text)) !== null){
    if(m.index > last) out += esc(text.slice(last, m.index));
    if(m[1] != null){
      out += `<span class="qal-path">${esc(m[1])}</span>`;
    } else if(m[2] != null){
      out += `<code class="qal-code">${esc(m[2])}</code>`;
    }
    last = re.lastIndex;
  }
  if(last < text.length) out += esc(text.slice(last));
  return out;
}

// 全站共享键值单元格覆盖展开浮层（只读数值查看器与断点可编辑表共用）。
// 用 fixed 浮层原地覆盖单元格展开，避免改变原行高而挤走下方行。
window.QKVOverlay = (function(){
  const PREF_KEY = 'qing_kv_viewer_prefs';
  const PREF_VERSION = 4;
  const CODE_PREVIEW_MAX = 256 * 1024;
  const JSON_CORE_MAX = 1024 * 1024;
  const NARROW_TOOLBAR_W = 460;
  const HEX_PREVIEW_MAX = 64 * 1024;
  const DEFAULT_MAX_BODY_H_RATIO = 0.62;
  const DEFAULT_MAX_BODY_H_CAP = 520;
  const MIN_VIEWER_W = 320;
  const MIN_VIEWER_H = 64;
  const MIN_BODY_H = 34;
  const DEFAULT_BORDER_H = 2;
  const BODY_PAD_X = 11;
  const BODY_PAD_TOP = 6;
  const BORDER_X = 1;
  const BORDER_TOP = 1;
  const UPWARD_THRESHOLD = 140;
  const AUTO_SNAP_SLACK = 8;
  const AUTO_SNAP_UNDER = 6;
  const STRETCH_EPSILON = 4;
  const SE_VERT_DEADZONE = 6;
  const PROBE_MAX_CHARS = 400;
  const HEX_IDEAL_W = 660;
  const VIEWPORT_PAD = 12;
  const PANE_PAD = 12;
  const HEAD_H = 28;
  const FIND_BAR_H = 34;
  const META_H = 32;
  const FIND_DEBOUNCE_MS = 100;
  const FIND_MAX_MARKS = 2000;
  const HEX_FIND_CAP = 5000;
  const HEX_BYTE_UP = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, '0').toUpperCase());
  const HEX_ASCII = Array.from({ length: 256 }, (_, b) => (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : '.');

  let ov = null;
  let fmtMenu = null;
  let widthProbe = null;
  let fmtBtnEl = null;
  let anchorTd = null;
  let mode = '';
  let curInput = null;
  let curOpts = null;
  let roState = null;
  let roShell = null;
  let boundGlobal = false;
  let boundMenuLayer = false;

  function qkvIcon(name){
    if(typeof qSvg === 'function') return qSvg(name);
    return '';
  }

  function loadPrefs(){
    const def = { v: PREF_VERSION, wrap: true, pretty: false };
    try{
      const raw = localStorage.getItem(PREF_KEY);
      if(!raw) return def;
      const parsed = JSON.parse(raw);
      if(!parsed || typeof parsed !== 'object'){
        savePrefs(def);
        return def;
      }
      if(parsed.v === 2 || parsed.v === 3){
        // 宽高改为仅当次有效并按内容自适应，迁移旧版缓存时仅保留阅读开关。
        const migrated = {
          v: PREF_VERSION,
          wrap: parsed.wrap !== false,
          pretty: parsed.pretty === true,
        };
        savePrefs(migrated);
        return migrated;
      }
      if(parsed.v !== PREF_VERSION){
        savePrefs(def);
        return def;
      }
      return {
        v: PREF_VERSION,
        wrap: parsed.wrap !== false,
        pretty: parsed.pretty === true,
      };
    }catch(_e){
      return def;
    }
  }

  function savePrefs(patch){
    try{
      const cur = (patch && patch.v === PREF_VERSION && 'wrap' in patch && 'pretty' in patch)
        ? patch
        : Object.assign(loadPrefs(), patch || {});
      const out = { v: PREF_VERSION, wrap: !!cur.wrap, pretty: !!cur.pretty };
      localStorage.setItem(PREF_KEY, JSON.stringify(out));
    }catch(_e){}
  }

  // 仅将合法 JSON 对象 {...} 或数组 [...] 判为 JSON，避免把纯数字或布尔参数误判成 JSON。
  function parseJsonContainer(raw){
    const s = String(raw == null ? '' : raw).trim();
    if(s.length < 2) return null;
    if(window.QJSONCore && typeof QJSONCore.parseContainer === 'function' && s.length <= JSON_CORE_MAX){
      const res = QJSONCore.parseContainer(s, { stripPrefix: true });
      return res.ok ? res : null;
    }
    const c0 = s[0], c1 = s[s.length - 1];
    if(!((c0 === '{' && c1 === '}') || (c0 === '[' && c1 === ']'))) return null;
    try{
      const obj = JSON.parse(s);
      if(obj && typeof obj === 'object') return obj;
    }catch(_e){}
    return null;
  }

  function hasLikelyEscape(raw){
    return typeof raw === 'string' && raw.indexOf('\\') >= 0;
  }

  function syncNarrowClass(widthPx){
    if(!ov) return;
    ov.classList.toggle('qkv-narrow', Number(widthPx || 0) > 0 && Number(widthPx) < NARROW_TOOLBAR_W);
  }

  function looksLikeXmlValue(raw){
    const s = String(raw == null ? '' : raw).trim();
    if(s.length < 3 || s[0] !== '<') return false;
    return /^<\?xml\b/i.test(s) || (/^<[A-Za-z_][\w:.-]*[\s>]/.test(s) && /<\/[A-Za-z_][\w:.-]*>\s*$/.test(s));
  }

  function detectDefaultFmt(raw){
    if(parseJsonContainer(raw) !== null) return 'json';
    if(looksLikeXmlValue(raw)) return 'xml';
    return 'text';
  }

  function utf8BytesOf(str){
    const s = String(str == null ? '' : str);
    try{ return new TextEncoder().encode(s); }
    catch(_e){ return Uint8Array.from(Array.from(s).map(c => c.charCodeAt(0) & 0xff)); }
  }

  function fmtByteSize(n){
    if(!isFinite(n) || n <= 0) return '0 B';
    if(n < 1024) return n + ' B';
    if(n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  // 子窗未加载 detail_body_tabs.js 时提供等价 JSON 词法着色兜底，确保全局统一配色生效。
  function hlJsonLine(line){
    if(typeof syntaxLine === 'function') return syntaxLine(line);
    let out = '', i = 0, n = line.length;
    while(i < n){
      const ch = line[i];
      if(ch === '"'){
        let j = i + 1, closed = false;
        while(j < n){
          if(line[j] === '\\'){ j += 2; continue; }
          if(line[j] === '"'){ closed = true; break; }
          j++;
        }
        const raw = line.slice(i, closed ? j + 1 : n);
        let k = closed ? j + 1 : n;
        while(k < n && line[k] === ' ') k++;
        out += `<span class="${line[k] === ':' ? 'jk' : 'js'}">${esc(raw)}</span>`;
        i = closed ? j + 1 : n;
        continue;
      }
      if(/[-\d]/.test(ch)){
        const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(line.slice(i));
        if(m){
          const before = i === 0 ? '' : line[i - 1];
          if(/[\s:,\[{]/.test(before) || i === 0){
            out += `<span class="jn">${esc(m[0])}</span>`;
            i += m[0].length;
            continue;
          }
        }
      }
      if(line.startsWith('true', i) || line.startsWith('false', i) || line.startsWith('null', i)){
        const w = line.startsWith('true', i) ? 'true' : (line.startsWith('false', i) ? 'false' : 'null');
        out += `<span class="jb">${w}</span>`;
        i += w.length;
        continue;
      }
      if('{}[],:'.includes(ch)){
        out += `<span class="jp">${esc(ch)}</span>`;
        i++;
        continue;
      }
      out += esc(ch);
      i++;
    }
    return out;
  }

  function renderNumberedLines(src, lineColorFn){
    const lines = src.split('\n');
    if(lines.length <= 1) return { html: lineColorFn(src), multi: false };
    let out = '';
    for(let i = 0; i < lines.length; i++){
      // 行号走 CSS 伪元素（attr(data-ln)），避免拖选或 Ctrl+A 时把行号带入剪贴板。
      out += `<div class="qkv-ln-row"><span class="qkv-ln-no" data-ln="${i + 1}"></span><span class="qkv-ln-txt">${lineColorFn(lines[i]) || ' '}</span></div>`;
    }
    return { html: out, multi: true };
  }

  function renderBinaryView(rawStr){
    const bytes = utf8BytesOf(rawStr);
    const total = bytes.length;
    const clipped = total > HEX_PREVIEW_MAX;
    const view = clipped ? bytes.subarray(0, HEX_PREVIEW_MAX) : bytes;
    const rows = [];
    const plainLines = [];
    for(let off = 0; off < view.length; off += 16){
      const end = Math.min(view.length, off + 16);
      const len = end - off;
      let hexPlain = '';
      let hexHtml = '';
      let asciiPlain = '';
      let asciiHtml = '';
      for(let i = 0; i < 16; i++){
        const sep = (i < 15 ? ' ' : '') + (i === 7 ? ' ' : '');
        if(i < len){
          const bi = off + i;
          const bHex = HEX_BYTE_UP[view[bi]];
          const aCh = HEX_ASCII[view[bi]];
          hexPlain += bHex + sep;
          hexHtml += `<span class="qkv-hxb" data-bi="${bi}">${bHex}</span>${sep}`;
          asciiPlain += aCh;
          asciiHtml += `<span class="qkv-hxa" data-bi="${bi}">${esc(aCh)}</span>`;
        } else {
          hexPlain += '  ' + sep;
          hexHtml += '  ' + sep;
        }
      }
      const offStr = off.toString(16).padStart(8, '0').toUpperCase();
      rows.push(`<div class="qkv-hx-row"><span class="qkv-hx-off" data-off="${offStr}"></span><span class="qkv-hx-bytes">${hexHtml}</span><span class="qkv-hx-ascii">|${asciiHtml}|</span></div>`);
      plainLines.push(`${offStr}  ${hexPlain.trimEnd()}  |${asciiPlain}|`);
    }
    const clipNote = clipped
      ? QI18N.t('df.kv_large_clip', { shown: (HEX_PREVIEW_MAX / 1024) | 0 })
      : '';
    const emptyHtml = !view.length
      ? `<div class="qkv-empty">${esc(QI18N.t('df.kv_empty'))}</div>`
      : `<div class="qkv-hex-rows">${rows.join('')}</div>`;
    const html = `<div class="qkv-hex">`
      + `<div class="qkv-hex-head"><span class="qkv-hx-off-lbl">Offset</span><span class="qkv-hx-bytes-lbl">00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F</span><span>ASCII</span></div>`
      + emptyHtml
      + `</div>`;
    return {
      html,
      clipNote,
      copyText: plainLines.join('\n'),
      saveData: bytes,
      saveMime: 'application/octet-stream',
      ext: 'bin',
      isRich: true,
      isBinary: true,
      hexBytes: view,
      measureText: '',
      hasLn: false,
    };
  }

  function ensureEl(){
    if(ov && ov.isConnected) return ov;
    ov = document.createElement('div');
    ov.id = 'qkvOverlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('data-sel-scope', 'qkv-overlay');
    ov.addEventListener('keydown', (e) => {
      if(e.key === 'F3' && mode === 'ro' && roState && roState.findOpen && roState.findQ){
        e.preventDefault();
        e.stopPropagation();
        stepFind(e.shiftKey ? -1 : 1);
      }
    });
    document.body.appendChild(ov);
    return ov;
  }

  function ensureWidthProbe(){
    if(widthProbe && widthProbe.isConnected) return widthProbe;
    widthProbe = document.createElement('div');
    widthProbe.id = 'qkvWidthProbe';
    widthProbe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(widthProbe);
    return widthProbe;
  }

  function ensureFmtMenu(){
    if(fmtMenu && fmtMenu.isConnected) return fmtMenu;
    fmtMenu = document.createElement('div');
    fmtMenu.id = 'qkvFmtMenu';
    fmtMenu.className = 'colmenu qkv-fmt-menu';
    fmtMenu.setAttribute('role', 'menu');
    document.body.appendChild(fmtMenu);
    if(!boundMenuLayer && window.LAYER && typeof LAYER.reg === 'function'){
      boundMenuLayer = true;
      LAYER.reg({
        id: 'qkvFmtMenu',
        els: [() => fmtMenu],
        anchors: [() => fmtBtnEl],
        close: () => closeFmtMenu(false),
      });
    }
    return fmtMenu;
  }

  function closeFmtMenu(syncLayer){
    if(fmtMenu) fmtMenu.classList.remove('show');
    if(fmtBtnEl) fmtBtnEl.classList.remove('open');
    if(syncLayer && window.LAYER && typeof LAYER.sync === 'function') LAYER.sync();
  }

  function hideTip(){
    if(window.RCTIP && typeof window.RCTIP.hide === 'function'){
      try{ window.RCTIP.hide(); }catch(_e){}
    }
    const tip = document.getElementById('rcTip');
    if(tip) tip.classList.remove('show');
  }

  function bindGlobal(){
    if(boundGlobal) return;
    boundGlobal = true;
    if(window.LAYER && typeof LAYER.reg === 'function'){
      LAYER.reg({
        id: 'qkvOverlay',
        els: [() => ov],
        soft: true,
        closeOnBlur: false,
        close: () => close(true),
      });
    }
    window.addEventListener('resize', () => {
      if(mode !== 'ro' || !ov || !ov.classList.contains('open') || !roState || !anchorTd || !anchorTd.isConnected) return;
      positionViewer(anchorTd, getRoExtraH(), {});
    });
  }

  function getRoFindBarH(){
    if(!roShell || !roShell.findBar || !roShell.findBar.classList.contains('show')) return 0;
    return roShell.findBar.offsetHeight || FIND_BAR_H;
  }

  function getRoClipNoteH(){
    if(!roShell || !roShell.clipNoteEl || roShell.clipNoteEl.hidden) return 0;
    return roShell.clipNoteEl.offsetHeight || 22;
  }

  function getRoExtraH(){
    if(!roShell) return 0;
    let extra = getRoFindBarH() + getRoClipNoteH();
    if(roShell.metaEl && !roShell.metaEl.hidden){
      extra += roShell.metaEl.offsetHeight || META_H;
    }
    return extra;
  }

  function getHeadH(){
    return (roShell && roShell.head && roShell.head.offsetHeight) ? roShell.head.offsetHeight : HEAD_H;
  }

  function getBorderH(){
    if(!ov) return DEFAULT_BORDER_H;
    const diff = (ov.offsetHeight || 0) - (ov.clientHeight || 0);
    return (diff > 0 && diff <= 16) ? diff : DEFAULT_BORDER_H;
  }

  function getChromeH(extraH){
    return getHeadH() + (extraH || 0) + getBorderH();
  }

  function getMinViewerH(extraH){
    return Math.max(MIN_VIEWER_H, getChromeH(extraH) + MIN_BODY_H);
  }

  function measureIdealWidth(payload){
    if(!payload) return MIN_VIEWER_W;
    if(payload.isBinary) return HEX_IDEAL_W;
    const text = String(payload.measureText != null ? payload.measureText : (payload.plainText || payload.copyText || ''));
    const lines = text.split('\n');
    let longest = '';
    for(let i = 0; i < lines.length; i++){
      if(lines[i].length > longest.length) longest = lines[i];
    }
    const sample = longest.slice(0, PROBE_MAX_CHARS);
    let textW = 0;
    if(sample){
      try{
        const probe = ensureWidthProbe();
        probe.textContent = sample;
        const rect = typeof probe.getBoundingClientRect === 'function' ? probe.getBoundingClientRect() : null;
        if(rect && rect.width > 0) textW = Math.ceil(rect.width);
      }catch(_e){}
      if(!textW){
        // 无布局引擎环境（如单测）按等宽字符均值估算，保持宽度自适应分支可测。
        textW = Math.ceil(sample.length * 7.8);
      }
    }
    const padAndScroll = (BODY_PAD_X + BORDER_X) * 2 + 14;
    const lnW = payload.hasLn ? 36 : 0;
    return Math.max(MIN_VIEWER_W, textW + padAndScroll + lnW);
  }

  function measureAnchorTextBox(td){
    const rect = td.getBoundingClientRect();
    let padL = 0, padT = 0, borderL = 0, borderT = 0, lineH = 20;
    if(typeof window.getComputedStyle === 'function'){
      try{
        const cs = window.getComputedStyle(td);
        if(cs){
          padL = parseFloat(cs.paddingLeft) || 0;
          padT = parseFloat(cs.paddingTop) || 0;
          borderL = parseFloat(cs.borderLeftWidth) || 0;
          borderT = parseFloat(cs.borderTopWidth) || 0;
          lineH = parseFloat(cs.lineHeight) || 20;
        }
      }catch(_e){}
    }
    const inner = typeof td.querySelector === 'function' ? td.querySelector('.ov-url-text') : null;
    let textLeft = rect.left + borderL + padL;
    let textTop = rect.top + borderT + padT;
    if(inner && typeof inner.getBoundingClientRect === 'function'){
      const ir = inner.getBoundingClientRect();
      textLeft = ir.left;
      textTop = ir.top;
    } else if(rect.height > lineH){
      textTop = rect.top + Math.max(0, (rect.height - lineH) / 2);
    }
    return {
      rect,
      textLeft: Math.round(textLeft),
      textTop: Math.round(textTop),
      anchorBottom: Math.round(rect.bottom),
    };
  }

  function resolveHorizontalBounds(td, textLeft){
    const vw = window.innerWidth;
    const idealLeft = Math.max(VIEWPORT_PAD, textLeft - (BODY_PAD_X + BORDER_X));
    const vpRight = vw - VIEWPORT_PAD;
    const pane = (td && typeof td.closest === 'function')
      ? td.closest('.detailbody, .reqpane, .resppane, .pane, .qs-console, .qs-dr-console')
      : null;

    if(pane && typeof pane.getBoundingClientRect === 'function'){
      const pr = pane.getBoundingClientRect();
      const sbW = Math.max(0, (pane.offsetWidth || 0) - (pane.clientWidth || 0));
      const paneRight = Math.min(vpRight, Math.round(pr.right - sbW - PANE_PAD));
      if(paneRight - idealLeft >= MIN_VIEWER_W){
        return { left: idealLeft, rightEdge: paneRight, maxW: paneRight - idealLeft };
      }
    }

    if(vpRight - idealLeft >= MIN_VIEWER_W){
      return { left: idealLeft, rightEdge: vpRight, maxW: vpRight - idealLeft };
    }
    const fallbackW = Math.min(MIN_VIEWER_W, Math.max(240, vw - VIEWPORT_PAD * 2));
    const shiftedLeft = Math.max(VIEWPORT_PAD, vpRight - fallbackW);
    return { left: shiftedLeft, rightEdge: vpRight, maxW: Math.max(fallbackW, vpRight - shiftedLeft) };
  }

  function measureNaturalViewerH(extraH){
    const bodyEl = roShell ? roShell.ro : (ov ? ov.querySelector('.qkv-ro') : null);
    const chromeH = getChromeH(extraH);
    if(!bodyEl || !ov) return chromeH + MIN_BODY_H;
    const prevCustom = ov.classList.contains('qkv-custom-h');
    const prevInlineH = ov.style.getPropertyValue('height');
    const prevMaxH = bodyEl.style.getPropertyValue('max-height');
    if(prevCustom) ov.classList.remove('qkv-custom-h');
    if(prevInlineH) ov.style.removeProperty('height');
    bodyEl.style.setProperty('max-height', 'none');
    const hScroll = Math.max(0, (bodyEl.offsetHeight || 0) - (bodyEl.clientHeight || 0));
    const bodyNat = (bodyEl.scrollHeight || 0) + hScroll;
    if(prevMaxH) bodyEl.style.setProperty('max-height', prevMaxH);
    else bodyEl.style.removeProperty('max-height');
    if(prevCustom) ov.classList.add('qkv-custom-h');
    if(prevInlineH) ov.style.setProperty('height', prevInlineH);
    return Math.max(getMinViewerH(extraH), Math.ceil(chromeH + bodyNat));
  }

  function positionBox(td, contentEl, extraH){
    const rect = td.getBoundingClientRect();
    const w = Math.max(Math.round(rect.width), 80);
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - w - 4));
    const top = Math.max(4, rect.top);
    const avail = Math.max(120, window.innerHeight - top - 8 - (extraH || 0));
    const maxH = Math.min(260, avail);
    // 单行单元格覆盖保底不超过 40px：防止同行另一列把 tr 拉高后在底部留下大片空白。
    const minH = Math.max(28, Math.min(Math.round(rect.height), 40));
    ov.style.setProperty('left', left + 'px');
    ov.style.setProperty('top', top + 'px');
    ov.style.setProperty('width', w + 'px');
    ov.style.setProperty('min-height', minH + 'px');
    if(contentEl){
      contentEl.style.setProperty('max-height', maxH + 'px');
    }
    requestAnimationFrame(() => {
      if(!ov || !ov.classList.contains('open')) return;
      const r2 = ov.getBoundingClientRect();
      if(r2.bottom > window.innerHeight - 6){
        const shift = Math.min(r2.top - 6, r2.bottom - (window.innerHeight - 6));
        if(shift > 0) ov.style.setProperty('top', Math.max(4, r2.top - shift) + 'px');
      }
    });
  }

  function positionViewer(td, extraH, posOpts){
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const bodyEl = roShell ? roShell.ro : ov.querySelector('.qkv-ro');
    const expanded = !!(roState && roState.expanded);
    const keepDir = !!(posOpts && posOpts.keepDir);
    const extra = extraH || 0;
    ov.classList.toggle('qkv-expanded', expanded);
    ov.style.removeProperty('min-width');
    ov.style.removeProperty('max-width');
    if(expanded){
      ov.classList.remove('qkv-custom-h', 'qkv-grow-up');
      const targetW = Math.max(Math.min(360, vw - 24), Math.min(vw - 32, Math.round(vw * 0.86)));
      const targetH = Math.max(Math.min(240, vh - 24), Math.min(vh - 32, Math.round(vh * 0.84)));
      const left = Math.max(12, Math.round((vw - targetW) / 2));
      const top = Math.max(12, Math.round((vh - targetH) / 2));
      const bodyH = Math.max(80, targetH - getChromeH(extra));
      ov.style.setProperty('left', left + 'px');
      ov.style.setProperty('top', top + 'px');
      ov.style.setProperty('width', targetW + 'px');
      ov.style.setProperty('height', targetH + 'px');
      ov.style.setProperty('min-height', '0px');
      syncNarrowClass(targetW);
      if(bodyEl) bodyEl.style.setProperty('max-height', bodyH + 'px');
      return;
    }

    const anchorBox = measureAnchorTextBox(td);
    const hBounds = resolveHorizontalBounds(td, anchorBox.textLeft);
    const chromeH = getChromeH(extra);
    const minHBase = getMinViewerH(extra);
    const vwCap = Math.max(240, vw - VIEWPORT_PAD * 2);
    const minW = Math.min(MIN_VIEWER_W, vwCap);

    // 宽度以内容理想宽度自适应并受限于所属面板/视口右缘，当次手动拖宽仅在本次打开内生效。
    const idealW = measureIdealWidth(roState ? roState.lastPayload : null);
    const useCustomW = !!(roState && roState.userCustomW && typeof roState.customW === 'number');
    const targetW = useCustomW
      ? Math.min(Math.max(roState.customW, minW), vwCap)
      : Math.min(Math.max(idealW, minW), Math.max(minW, hBounds.maxW));
    const left = (useCustomW && typeof roState.customLeft === 'number')
      ? Math.max(VIEWPORT_PAD, Math.min(roState.customLeft, vw - targetW - VIEWPORT_PAD))
      : hBounds.left;

    ov.style.setProperty('left', left + 'px');
    ov.style.setProperty('width', targetW + 'px');
    ov.style.setProperty('min-height', '0px');
    syncNarrowClass(targetW);
    ov.classList.remove('qkv-custom-h');
    ov.style.removeProperty('height');

    const naturalH = measureNaturalViewerH(extra);

    // 默认使正文首行与原单元格文字原位重合；下方空间不足或装不下且上方更宽敞时切换底边锚定向上展开。
    const desiredDownTop = Math.max(
      VIEWPORT_PAD,
      Math.round(anchorBox.textTop - getHeadH() - getRoClipNoteH() - BODY_PAD_TOP - BORDER_TOP)
    );
    const availBelow = Math.max(0, vh - VIEWPORT_PAD - desiredDownTop);
    const anchorBottom = Math.min(vh - VIEWPORT_PAD, Math.max(minHBase + VIEWPORT_PAD, anchorBox.anchorBottom + 4));
    const availAbove = Math.max(0, anchorBottom - VIEWPORT_PAD);

    let growDir = 'down';
    if((availBelow < UPWARD_THRESHOLD && availAbove > availBelow) || (naturalH > availBelow && availAbove > availBelow)){
      growDir = 'up';
    }
    if(keepDir && roState && roState.growDir) growDir = roState.growDir;
    if(roState){
      roState.growDir = growDir;
      roState.anchorBottom = anchorBottom;
    }
    ov.classList.toggle('qkv-grow-up', growDir === 'up');

    const defaultCapBody = Math.min(Math.round(vh * DEFAULT_MAX_BODY_H_RATIO), DEFAULT_MAX_BODY_H_CAP);
    const useCustomH = !!(roState && roState.userCustomH && typeof roState.customH === 'number');
    const capH = useCustomH ? roState.customH : (defaultCapBody + chromeH);

    if(growDir === 'up'){
      const maxH = Math.max(minHBase, Math.min(capH, availAbove));
      const bodyMaxH = Math.max(MIN_BODY_H, maxH - chromeH);
      if(bodyEl) bodyEl.style.setProperty('max-height', bodyMaxH + 'px');
      const shownH = Math.min(naturalH, maxH);
      const top = Math.max(VIEWPORT_PAD, Math.round(anchorBottom - shownH));
      ov.style.setProperty('top', top + 'px');
    } else {
      const maxH = Math.max(minHBase, Math.min(capH, availBelow));
      const bodyMaxH = Math.max(MIN_BODY_H, maxH - chromeH);
      if(bodyEl) bodyEl.style.setProperty('max-height', bodyMaxH + 'px');
      ov.style.setProperty('top', desiredDownTop + 'px');
    }
  }

  function reflowHeightForWidth(extraH){
    if(!roState || !roShell || !ov || roState.userCustomH) return;
    const vh = window.innerHeight;
    const chromeH = getChromeH(extraH);
    const minHBase = getMinViewerH(extraH);
    const naturalH = measureNaturalViewerH(extraH);
    const defaultCapBody = Math.min(Math.round(vh * DEFAULT_MAX_BODY_H_RATIO), DEFAULT_MAX_BODY_H_CAP);

    if(roState.growDir === 'up'){
      const anchorBottom = roState.anchorBottom || (vh - VIEWPORT_PAD);
      const maxH = Math.max(minHBase, Math.min(defaultCapBody + chromeH, anchorBottom - VIEWPORT_PAD));
      roShell.ro.style.setProperty('max-height', Math.max(MIN_BODY_H, maxH - chromeH) + 'px');
      const shownH = Math.min(naturalH, maxH);
      ov.style.setProperty('top', Math.max(VIEWPORT_PAD, Math.round(anchorBottom - shownH)) + 'px');
    } else {
      const curTop = parseFloat(ov.style.getPropertyValue('top')) || VIEWPORT_PAD;
      const availBelow = Math.max(minHBase, vh - VIEWPORT_PAD - curTop);
      const maxH = Math.max(minHBase, Math.min(defaultCapBody + chromeH, availBelow));
      roShell.ro.style.setProperty('max-height', Math.max(MIN_BODY_H, maxH - chromeH) + 'px');
    }
  }

  function reflowViewerForFind(){
    if(!roState || !roShell || !ov || !ov.classList.contains('open')) return;
    const extraH = getRoExtraH();
    if(roState.expanded && anchorTd && anchorTd.isConnected){
      positionViewer(anchorTd, extraH, { keepDir: true });
      return;
    }
    const chromeH = getChromeH(extraH);
    if(roState.userCustomH && typeof roState.customH === 'number'){
      const curH = Math.max(getMinViewerH(extraH), roState.customH);
      ov.style.setProperty('height', curH + 'px');
      roShell.ro.style.setProperty('max-height', Math.max(MIN_BODY_H, curH - chromeH) + 'px');
      return;
    }
    reflowHeightForWidth(extraH);
  }

  function close(commit, instant){
    if(roState && roState.findTimer){
      clearTimeout(roState.findTimer);
      roState.findTimer = 0;
    }
    closeFmtMenu(false);
    if(mode === 'edit' && commit && curInput && ov){
      const ta = ov.querySelector('.qkv-ta');
      if(ta){
        const cleaned = ta.value.replace(/[\r\n]+/g, ' ');
        if(curInput.value !== cleaned){
          curInput.value = cleaned;
          curInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      if(curOpts && typeof curOpts.onCommit === 'function'){
        try{ curOpts.onCommit(); }catch(_e){}
      }
    }
    if(ov){
      const ae = document.activeElement;
      if(ae && ov.contains(ae) && typeof ae.blur === 'function'){
        try{ ae.blur(); }catch(_e){}
      }
      const sel = window.getSelection && window.getSelection();
      if(sel && sel.rangeCount && ov.contains(sel.anchorNode)){
        try{ sel.removeAllRanges(); }catch(_e){}
      }
      const wasOpen = ov.classList.contains('open');
      ov.classList.remove('open');
      if(wasOpen && !instant && window.QMOTION && typeof QMOTION.leaveStyle === 'function'){
        const elRef = ov;
        QMOTION.leaveStyle(elRef, 'menu', () => {
          if(!elRef.classList.contains('open')){
            elRef.classList.remove('qkv-viewer', 'qkv-expanded', 'qkv-custom-h', 'qkv-grow-up', 'qkv-resizing');
            elRef.style.removeProperty('height');
            elRef.style.removeProperty('min-width');
            elRef.style.removeProperty('max-width');
            elRef.innerHTML = '';
          }
        });
      }else{
        if(window.QMOTION && typeof QMOTION.cancelLeave === 'function') QMOTION.cancelLeave(ov);
        ov.classList.remove('qkv-viewer', 'qkv-expanded', 'qkv-custom-h', 'qkv-grow-up', 'qkv-resizing');
        ov.style.removeProperty('height');
        ov.style.removeProperty('min-width');
        ov.style.removeProperty('max-width');
        ov.innerHTML = '';
      }
    }
    const closedOpts = curOpts;
    if(anchorTd){
      anchorTd.removeAttribute('data-qkv-anchor');
      anchorTd.classList.remove('rh-sel', 'rh-edit');
      anchorTd = null;
    }
    mode = '';
    curInput = null;
    curOpts = null;
    roState = null;
    roShell = null;
    fmtBtnEl = null;
    if(closedOpts && typeof closedOpts.onClose === 'function'){
      try{ closedOpts.onClose(); }catch(_e){}
    }
  }

  function selectAllInside(el){
    try{
      const r = document.createRange();
      r.selectNodeContents(el);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    }catch(_e){}
  }

  function inferTitleFromTd(td, opts){
    const o = opts || {};
    let base = typeof o.title === 'string' ? o.title.trim() : '';
    if(!base && td){
      const tr = td.closest('tr');
      const firstCell = tr ? tr.querySelector('td:first-child') : null;
      if(firstCell) base = (firstCell.textContent || '').trim();
    }
    if(!base) return QI18N.t('df.kv_viewer_aria');
    if(o.isKey) return QI18N.t('df.kv_key_prefix', { name: base });
    return base;
  }

  function computeRoPayload(rawStr, fmt, prefs, opts, state){
    const wrap = !!prefs.wrap;
    const pretty = !!prefs.pretty;
    const deep = !!(state && state.deepMode);
    if(fmt === 'binary') return renderBinaryView(rawStr);

    if(fmt === 'json'){
      const qj = window.QJSONCore;
      const tooLarge = rawStr.length > JSON_CORE_MAX;
      let fullText = rawStr;
      let jsonMeta = {
        tooLarge,
        checked: false,
        ok: false,
        empty: !String(rawStr || '').trim(),
        line: 0,
        column: 0,
        msg: '',
        riskyNumbers: [],
        expandedCount: 0,
        expandedLayers: 0,
        maxDepthHit: false,
        deepActive: false,
      };
      if(qj && !tooLarge){
        jsonMeta.checked = true;
        if(deep){
          const dRes = qj.deepFormat(rawStr, { indent: 2, stripPrefix: true });
          if(dRes.ok){
            fullText = dRes.text;
            jsonMeta.ok = true;
            jsonMeta.riskyNumbers = dRes.riskyNumbers || [];
            jsonMeta.expandedCount = dRes.expandedCount || 0;
            jsonMeta.expandedLayers = dRes.expandedLayers || 0;
            jsonMeta.maxDepthHit = !!dRes.maxDepthHit;
            jsonMeta.deepActive = true;
          } else {
            jsonMeta.ok = false;
            jsonMeta.empty = !!dRes.empty;
            jsonMeta.line = (dRes.error && dRes.error.line) || 0;
            jsonMeta.column = (dRes.error && dRes.error.column) || 0;
            jsonMeta.msg = (dRes.error && dRes.error.msg) || '';
            jsonMeta.riskyNumbers = dRes.riskyNumbers || [];
          }
        } else {
          const vRes = qj.validate(rawStr, { stripPrefix: true });
          jsonMeta.ok = !!vRes.ok;
          jsonMeta.empty = !!vRes.empty;
          jsonMeta.line = vRes.line || 0;
          jsonMeta.column = vRes.column || 0;
          jsonMeta.msg = vRes.msg || '';
          jsonMeta.riskyNumbers = vRes.riskyNumbers || [];
          if(vRes.ok && !vRes.empty && pretty){
            const fRes = qj.format(rawStr, { indent: 2, stripPrefix: true });
            if(fRes.ok) fullText = fRes.text;
          }
        }
      } else if(!tooLarge){
        const parsed = parseJsonContainer(rawStr);
        fullText = (parsed !== null && pretty) ? JSON.stringify(parsed, null, 2) : rawStr;
      }
      const clipped = fullText.length > CODE_PREVIEW_MAX;
      const shown = clipped ? fullText.slice(0, CODE_PREVIEW_MAX) : fullText;
      const rendered = renderNumberedLines(shown, hlJsonLine);
      const clipNote = clipped
        ? QI18N.t('df.kv_large_clip', { shown: (CODE_PREVIEW_MAX / 1024) | 0 })
        : '';
      const cls = `qkv-code${wrap ? ' wrap' : ''}${rendered.multi ? ' has-ln' : ''}`;
      return {
        html: `<div class="${cls}">${rendered.html}</div>`,
        clipNote,
        copyText: fullText,
        saveData: fullText,
        saveMime: 'application/json;charset=utf-8',
        ext: 'json',
        isRich: true,
        measureText: shown,
        hasLn: rendered.multi,
        jsonMeta,
      };
    }

    if(fmt === 'xml'){
      const fullText = (pretty && looksLikeXmlValue(rawStr) && typeof xmlPretty === 'function')
        ? xmlPretty(rawStr) : rawStr;
      const clipped = fullText.length > CODE_PREVIEW_MAX;
      const shown = clipped ? fullText.slice(0, CODE_PREVIEW_MAX) : fullText;
      const xmlLineFn = typeof syntaxLineXml === 'function' ? syntaxLineXml : esc;
      const rendered = renderNumberedLines(shown, xmlLineFn);
      const clipNote = clipped
        ? QI18N.t('df.kv_large_clip', { shown: (CODE_PREVIEW_MAX / 1024) | 0 })
        : '';
      const cls = `qkv-code${wrap ? ' wrap' : ''}${rendered.multi ? ' has-ln' : ''}`;
      return {
        html: `<div class="${cls}">${rendered.html}</div>`,
        clipNote,
        copyText: fullText,
        saveData: fullText,
        saveMime: 'application/xml;charset=utf-8',
        ext: 'xml',
        isRich: true,
        measureText: shown,
        hasLn: rendered.multi,
      };
    }

    // Text 模式：着色 URL 统一走单层 .qkv-ro-code 内边距，避免外层 .qkv-ro 叠出双层留白。
    const clipped = rawStr.length > CODE_PREVIEW_MAX;
    const shown = clipped ? rawStr.slice(0, CODE_PREVIEW_MAX) : rawStr;
    const urlHtml = (opts && opts.html && !clipped)
      ? opts.html
      : (typeof window.isDisplayUrl === 'function' && window.isDisplayUrl(shown) && typeof window.renderHighlightUrlHtml === 'function'
          ? window.renderHighlightUrlHtml(shown) : '');
    const clipNote = clipped
      ? QI18N.t('df.kv_large_clip', { shown: (CODE_PREVIEW_MAX / 1024) | 0 })
      : '';
    return {
      html: urlHtml ? `<div class="qkv-code${wrap ? ' wrap' : ''}">${urlHtml}</div>` : '',
      plainText: shown,
      clipNote,
      wrap,
      copyText: rawStr,
      saveData: rawStr,
      saveMime: 'text/plain;charset=utf-8',
      ext: 'txt',
      isRich: !!urlHtml,
      measureText: shown,
      hasLn: false,
    };
  }

  function saveViewerContent(title, payload){
    const cleanBase = String(title || 'value').replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'value';
    const fname = `${cleanBase}.${payload.ext}`;
    const blob = new Blob([payload.saveData], { type: payload.saveMime });
    if(typeof qingDownload === 'function'){
      qingDownload(fname, blob);
      return;
    }
    if(typeof toast === 'function') toast(t('io.export_desktop_only'));
  }

  function copyViewerContent(text){
    if(typeof qCopyText === 'function'){
      qCopyText(text, QI18N.t('df.copied_value'));
    } else if(typeof copyText === 'function'){
      copyText(text, QI18N.t('df.copied_value'));
    }
  }

  function fmtMetaOf(fmt){
    if(fmt === 'binary') return { label: 'Binary', icon: qkvIcon('ic_editor_binary') };
    if(fmt === 'json') return { label: 'JSON', icon: qkvIcon('ic_code_json') };
    if(fmt === 'xml') return { label: 'XML', icon: qkvIcon('ic_editor_xml') };
    return { label: 'Text', icon: qkvIcon('ic_editor_text') };
  }

  function effectivePrefs(){
    const base = loadPrefs();
    if(roState && typeof roState.prettyOverride === 'boolean'){
      return { v: base.v, wrap: base.wrap, pretty: roState.prettyOverride };
    }
    return base;
  }

  function applyUnescapeStep(){
    if(!roState || roState.fmt === 'binary' || !window.QJSONCore || typeof QJSONCore.unescape !== 'function') return;
    const res = QJSONCore.unescape(roState.rawStr);
    if(!res.ok || !res.changed){
      if(typeof toast === 'function') toast(QI18N.t('df.kv_no_escape'));
      return;
    }
    roState.rawStr = res.text;
    roState.unescDepth = (roState.unescDepth || 0) + 1;
    roState.deepMode = false;
    const nextFmt = detectDefaultFmt(roState.rawStr);
    if(nextFmt !== 'text' || roState.fmt !== 'json'){
      roState.fmt = nextFmt;
      if(nextFmt === 'json' && typeof roState.prettyOverride === 'boolean'){
        roState.prettyOverride = true;
      }
    }
    roState.userCustomH = false;
    roState.customH = null;
    closeFmtMenu(true);
    renderReadonlyBody(false, false);
  }

  function resetToOrigin(){
    if(!roState) return;
    roState.rawStr = roState.origRawStr;
    roState.unescDepth = 0;
    roState.deepMode = false;
    roState.fmt = (roState.opts && roState.opts.initialFmt) ? roState.opts.initialFmt : detectDefaultFmt(roState.rawStr);
    if(roState.opts && typeof roState.opts.defaultPretty === 'boolean'){
      roState.prettyOverride = roState.opts.defaultPretty;
    }
    roState.userCustomH = false;
    roState.customH = null;
    closeFmtMenu(true);
    renderReadonlyBody(false, true);
  }

  function toggleDeepMode(){
    if(!roState || roState.fmt !== 'json') return;
    roState.deepMode = !roState.deepMode;
    if(roState.deepMode){
      if(typeof roState.prettyOverride === 'boolean'){
        roState.prettyOverride = true;
      }
    }
    roState.userCustomH = false;
    roState.customH = null;
    closeFmtMenu(true);
    renderReadonlyBody(false, false);
  }

  function buildMetaHtml(opts, fmt, payload, state){
    const parts = [];
    if(opts && opts.flagsHtml) parts.push(opts.flagsHtml);
    if(fmt === 'json' && payload && payload.jsonMeta){
      const jm = payload.jsonMeta;
      if(jm.tooLarge){
        parts.push(`<span class="qkv-st muted">${esc(QI18N.t('df.kv_json_too_large'))}</span>`);
      } else if(jm.checked && !jm.empty){
        if(jm.ok){
          parts.push(`<span class="qkv-st ok">${esc(QI18N.t('df.kv_json_valid'))}</span>`);
        } else {
          const errSummary = QI18N.t('df.kv_json_err', { line: jm.line, col: jm.column, msg: jm.msg });
          parts.push(`<span class="qkv-st err" data-tip="${esc(errSummary)}">${esc(errSummary)}</span>`);
        }
        if(jm.riskyNumbers && jm.riskyNumbers.length){
          const sample = jm.riskyNumbers.slice(0, 3).join(', ');
          parts.push(`<span class="qkv-st warn" data-tip="${esc(QI18N.t('df.kv_json_bigint_tip', { sample }))}">${esc(QI18N.t('df.kv_json_bigint'))}</span>`);
        }
        if(jm.deepActive && jm.ok){
          if(jm.expandedCount > 0){
            const key = jm.maxDepthHit ? 'df.kv_json_deep_capped' : 'df.kv_json_deep_ok';
            parts.push(`<span class="qkv-st info">${esc(QI18N.t(key, { count: jm.expandedCount, layers: jm.expandedLayers }))}</span>`);
          } else {
            parts.push(`<span class="qkv-st muted">${esc(QI18N.t('df.kv_json_deep_none'))}</span>`);
          }
        }
      }
    }
    if(state && state.unescDepth > 0){
      parts.push(`<span class="qkv-st info">${esc(QI18N.t('df.kv_unesc_count', { n: state.unescDepth }))}</span>`);
    }
    if(state && (state.unescDepth > 0 || state.deepMode)){
      parts.push(`<button type="button" class="qkv-reset-btn" data-qkv-act="reset-raw">${esc(QI18N.t('df.kv_reset_raw'))}</button>`);
    }
    return parts.join('');
  }

  function openFmtMenu(btn){
    if(!roState) return;
    const m = ensureFmtMenu();
    if(m.classList.contains('show')){
      closeFmtMenu(true);
      return;
    }
    hideTip();
    const prefs = effectivePrefs();
    const curFmt = roState.fmt;
    const items = ['binary', 'json', 'text', 'xml'].map(k => {
      const meta = fmtMetaOf(k);
      const on = curFmt === k;
      return `<button type="button" class="item${on ? ' is-checked' : ''}" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}" data-qkv-fmt="${k}">`
        + `<span class="tick">${on ? '✓' : ''}</span>`
        + `<span class="qkv-m-ico">${meta.icon}</span>`
        + `<span>${meta.label}</span>`
        + (k === 'binary' ? '<span class="sc">Hex</span>' : '')
        + `</button>`;
    }).join('');
    let extraOps = '';
    if(curFmt === 'json'){
      extraOps += `<button type="button" class="item${roState.deepMode ? ' is-checked' : ''}" role="menuitemcheckbox" aria-checked="${roState.deepMode ? 'true' : 'false'}" data-qkv-opt="deep">`
        + `<span class="tick">${roState.deepMode ? '✓' : ''}</span><span>${esc(QI18N.t('df.kv_deep_fmt'))}</span>`
      + `</button>`;
    }
    if(curFmt !== 'binary'){
      extraOps += `<button type="button" class="item" role="menuitem" data-qkv-act-item="unesc">`
        + `<span class="tick"></span><span>${esc(QI18N.t('df.kv_unesc_step'))}</span>`
      + `</button>`;
    }
    if(roState.unescDepth > 0 || roState.deepMode){
      extraOps += `<button type="button" class="item" role="menuitem" data-qkv-act-item="reset">`
        + `<span class="tick"></span><span>${esc(QI18N.t('df.kv_reset_raw'))}</span>`
      + `</button>`;
    }
    m.innerHTML = items
      + `<div class="sep"></div>`
      + `<button type="button" class="item${prefs.wrap ? ' is-checked' : ''}" role="menuitemcheckbox" aria-checked="${prefs.wrap ? 'true' : 'false'}" data-qkv-opt="wrap">`
        + `<span class="tick">${prefs.wrap ? '✓' : ''}</span><span>${esc(QI18N.t('df.kv_auto_wrap'))}</span>`
      + `</button>`
      + `<button type="button" class="item${prefs.pretty ? ' is-checked' : ''}" role="menuitemcheckbox" aria-checked="${prefs.pretty ? 'true' : 'false'}" data-qkv-opt="pretty">`
        + `<span class="tick">${prefs.pretty ? '✓' : ''}</span><span>${esc(QI18N.t('df.kv_auto_fmt'))}</span>`
      + `</button>`
      + (extraOps ? `<div class="sep"></div>${extraOps}` : '');

    m.querySelectorAll('[data-qkv-fmt]').forEach(it => {
      it.onclick = (e) => {
        e.stopPropagation();
        if(!roState) return;
        const nextFmt = it.getAttribute('data-qkv-fmt') || 'text';
        const fmtChanged = nextFmt !== roState.fmt;
        roState.fmt = nextFmt;
        if(nextFmt !== 'json') roState.deepMode = false;
        roState.userCustomH = false;
        roState.customH = null;
        closeFmtMenu(true);
        renderReadonlyBody(false, fmtChanged);
      };
    });
    m.querySelectorAll('[data-qkv-opt]').forEach(it => {
      it.onclick = (e) => {
        e.stopPropagation();
        if(!roState) return;
        const optKey = it.getAttribute('data-qkv-opt');
        if(optKey === 'deep'){
          toggleDeepMode();
          return;
        }
        if(optKey === 'pretty'){
          if(roState.deepMode) roState.deepMode = false;
          if(typeof roState.prettyOverride === 'boolean'){
            roState.prettyOverride = !roState.prettyOverride;
          } else {
            const nextPrefs = loadPrefs();
            savePrefs({ pretty: !nextPrefs.pretty });
          }
        } else {
          const nextPrefs = loadPrefs();
          savePrefs({ [optKey]: !nextPrefs[optKey] });
        }
        roState.userCustomH = false;
        roState.customH = null;
        closeFmtMenu(true);
        renderReadonlyBody(false, false);
      };
    });
    m.querySelectorAll('[data-qkv-act-item]').forEach(it => {
      it.onclick = (e) => {
        e.stopPropagation();
        const act = it.getAttribute('data-qkv-act-item');
        if(act === 'unesc') applyUnescapeStep();
        else if(act === 'reset') resetToOrigin();
      };
    });

    m.classList.add('show');
    btn.classList.add('open');
    const r = btn.getBoundingClientRect();
    const mw = m.offsetWidth || 176;
    const x = Math.max(8, r.right - mw);
    const y = r.bottom + 4;
    if(window.QUI && typeof QUI.placeMenu === 'function'){
      QUI.placeMenu(m, x, y, 8);
    } else {
      m.style.setProperty('left', Math.round(x) + 'px');
      m.style.setProperty('top', Math.round(y) + 'px');
    }
    if(window.LAYER && typeof LAYER.sync === 'function') LAYER.sync();
  }

  function bindResizeHandle(handle, dir){
    handle.addEventListener('pointerdown', (e) => {
      if(e.button !== 0 || !roState || roState.expanded || !ov) return;
      e.preventDefault();
      e.stopPropagation();
      hideTip();
      closeFmtMenu(false);

      const startX = e.clientX;
      const startY = e.clientY;
      // 优先读取布局尺寸与行内定位，避开入场 scale 过渡对 getBoundingClientRect() 的测量缩放。
      const fallbackRect = ov.getBoundingClientRect();
      const parsedLeft = parseFloat(ov.style.getPropertyValue('left'));
      const parsedTop = parseFloat(ov.style.getPropertyValue('top'));
      const startLeft = isFinite(parsedLeft) ? parsedLeft : fallbackRect.left;
      const startTop = isFinite(parsedTop) ? parsedTop : fallbackRect.top;
      const startW = ov.offsetWidth || fallbackRect.width;
      const startH = ov.offsetHeight || fallbackRect.height;
      const startRight = startLeft + startW;
      const startBottom = startTop + startH;
      const extraH = getRoExtraH();
      const chromeH = getChromeH(extraH);
      const naturalH0 = measureNaturalViewerH(extraH);
      const resizeBottom = dir === 'b' || dir === 'se';
      const resizeTop = dir === 't' || dir === 'ne';
      const isCorner = dir === 'se' || dir === 'ne';

      let curW = startW;
      let curH = startH;
      let curLeft = startLeft;
      let curTop = startTop;
      let movedW = false;
      let movedH = false;
      let vertEngaged = !isCorner;
      let everStretched = startH > naturalH0 + STRETCH_EPSILON;

      handle.classList.add('is-dragging');
      ov.classList.add('qkv-resizing');
      try{ handle.setPointerCapture(e.pointerId); }catch(_err){}

      function onMove(ev){
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const minW = Math.min(MIN_VIEWER_W, Math.max(240, vw - VIEWPORT_PAD * 2));
        const minH = Math.min(getMinViewerH(extraH), Math.max(MIN_VIEWER_H, vh - VIEWPORT_PAD * 2));
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if(dir === 'r' || dir === 'se' || dir === 'ne'){
          if(dx !== 0 || movedW){
            const maxW = Math.max(minW, vw - startLeft - VIEWPORT_PAD);
            curW = Math.min(Math.max(startW + dx, minW), maxW);
            ov.style.setProperty('width', Math.round(curW) + 'px');
            syncNarrowClass(curW);
            movedW = true;
          }
        } else if(dir === 'l'){
          if(dx !== 0 || movedW){
            const maxW = Math.max(minW, startRight - VIEWPORT_PAD);
            curW = Math.min(Math.max(startW - dx, minW), maxW);
            curLeft = Math.max(VIEWPORT_PAD, Math.round(startRight - curW));
            ov.style.setProperty('left', curLeft + 'px');
            ov.style.setProperty('width', Math.round(curW) + 'px');
            syncNarrowClass(curW);
            movedW = true;
          }
        }

        // 边角手柄增加垂直死区，避免水平拉宽长单行时顺带锁定高度。
        if(isCorner && !vertEngaged && Math.abs(dy) >= SE_VERT_DEADZONE){
          vertEngaged = true;
        }

        if(movedW && !movedH && !((resizeBottom || resizeTop) && vertEngaged) && !roState.userCustomH){
          reflowHeightForWidth(extraH);
          return;
        }

        if((resizeBottom || resizeTop) && vertEngaged && (movedH || dy !== 0)){
          if(resizeBottom){
            const maxH = Math.max(minH, vh - startTop - VIEWPORT_PAD);
            curH = Math.min(Math.max(startH + dy, minH), maxH);
            curTop = startTop;
          } else {
            const maxH = Math.max(minH, startBottom - VIEWPORT_PAD);
            curH = Math.min(Math.max(startH - dy, minH), maxH);
            curTop = Math.max(VIEWPORT_PAD, Math.round(startBottom - curH));
            ov.style.setProperty('top', curTop + 'px');
          }
          const bodyH = Math.max(MIN_BODY_H, Math.round(curH) - chromeH);
          ov.classList.add('qkv-custom-h');
          ov.style.setProperty('height', Math.round(curH) + 'px');
          if(roShell && roShell.ro) roShell.ro.style.setProperty('max-height', bodyH + 'px');
          movedH = true;

          const curNat = measureNaturalViewerH(extraH);
          if(curH > curNat + STRETCH_EPSILON) everStretched = true;
        }
      }

      function onEnd(ev){
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onEnd);
        handle.removeEventListener('pointercancel', onEnd);
        handle.classList.remove('is-dragging');
        if(ov) ov.classList.remove('qkv-resizing');
        try{ handle.releasePointerCapture(ev.pointerId); }catch(_err){}

        if(movedW && roState){
          roState.userCustomW = true;
          roState.customW = Math.round(curW);
          roState.customLeft = Math.round(curLeft);
        }
        if(movedH && roState){
          const curNat = measureNaturalViewerH(extraH);
          // 压矮多行内容时严格停留在当前像素不回弹；仅在拉出多余空白后拉回自然高度附近时静默贴合。
          const canQuietSnap = everStretched && curH >= curNat - AUTO_SNAP_UNDER && curH <= curNat + AUTO_SNAP_SLACK;
          if(canQuietSnap){
            roState.userCustomH = false;
            roState.customH = null;
            ov.classList.remove('qkv-custom-h');
            ov.style.removeProperty('height');
            const vh = window.innerHeight;
            const minHBase = getMinViewerH(extraH);
            const defaultCapBody = Math.min(Math.round(vh * DEFAULT_MAX_BODY_H_RATIO), DEFAULT_MAX_BODY_H_CAP);
            if(resizeTop){
              const maxH = Math.max(minHBase, Math.min(defaultCapBody + chromeH, startBottom - VIEWPORT_PAD));
              if(roShell && roShell.ro) roShell.ro.style.setProperty('max-height', Math.max(MIN_BODY_H, maxH - chromeH) + 'px');
              const shownH = Math.min(curNat, maxH);
              ov.style.setProperty('top', Math.max(VIEWPORT_PAD, Math.round(startBottom - shownH)) + 'px');
              roState.anchorBottom = Math.round(startBottom);
            } else {
              const availBelow = Math.max(minHBase, vh - VIEWPORT_PAD - startTop);
              const maxH = Math.max(minHBase, Math.min(defaultCapBody + chromeH, availBelow));
              if(roShell && roShell.ro) roShell.ro.style.setProperty('max-height', Math.max(MIN_BODY_H, maxH - chromeH) + 'px');
            }
          } else {
            roState.userCustomH = true;
            roState.customH = Math.round(curH);
            if(resizeTop) roState.anchorBottom = Math.round(startBottom);
          }
        }
      }

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onEnd);
      handle.addEventListener('pointercancel', onEnd);
    });

    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if(!roState || !anchorTd || !anchorTd.isConnected) return;
      const resetW = dir === 'l' || dir === 'r' || dir === 'se' || dir === 'ne';
      const resetH = dir === 't' || dir === 'b' || dir === 'se' || dir === 'ne';
      if(resetW){
        roState.userCustomW = false;
        roState.customW = null;
        roState.customLeft = null;
      }
      if(resetH){
        roState.userCustomH = false;
        roState.customH = null;
      }
      positionViewer(anchorTd, getRoExtraH(), {});
    });
  }

  function ensureRoShell(){
    if(roShell && roShell.head && roShell.head.isConnected) return roShell;
    ov.innerHTML = '';
    ov.setAttribute('aria-label', QI18N.t('df.kv_viewer_aria'));
    ov.classList.add('qkv-viewer');

    const head = document.createElement('div');
    head.className = 'qkv-head';
    head.innerHTML =
      `<div class="qkv-title-wrap">`
      + `<span class="qkv-title"></span>`
      + `<span class="qkv-subtag"></span>`
      + `</div>`
      + `<div class="qkv-acts">`
      + `<button type="button" class="qkv-toggle-btn" data-qkv-act="pretty" data-tip="${esc(QI18N.t('df.kv_fmt_toggle'))}">${esc(QI18N.t('df.kv_fmt_toggle'))}</button>`
      + `<button type="button" class="qkv-toggle-btn qkv-inline-opt" data-qkv-act="deep" data-tip="${esc(QI18N.t('df.kv_deep_fmt_tip'))}">${esc(QI18N.t('df.kv_deep_short'))}</button>`
      + `<button type="button" class="qkv-toggle-btn qkv-inline-opt" data-qkv-act="unesc" data-tip="${esc(QI18N.t('df.kv_unesc_tip'))}">${esc(QI18N.t('df.kv_unesc_short'))}</button>`
      + `<button type="button" class="qkv-fmt-btn" data-qkv-act="fmt" data-tip="${esc(QI18N.t('df.kv_fmt_tip'))}"><span class="qkv-fmt-ico"></span><span class="qkv-fmt-lbl"></span><span class="qkv-chev">${qkvIcon('ui_chevron_down')}</span></button>`
      + `<button type="button" class="qkv-ico-btn" data-qkv-act="find" aria-expanded="false" data-tip="${esc(QI18N.t('detail.find_tip'))}" data-tip-k="Ctrl+F">${qkvIcon('ui_search')}</button>`
      + `<button type="button" class="qkv-ico-btn" data-qkv-act="expand"></button>`
      + `<button type="button" class="qkv-ico-btn" data-qkv-act="copy" data-tip="${esc(QI18N.t('df.kv_copy_view'))}">${qkvIcon('ic_action_copy')}</button>`
      + `<button type="button" class="qkv-ico-btn" data-qkv-act="save">${qkvIcon('ic_action_download')}</button>`
      + `</div>`;

    const findBar = document.createElement('div');
    findBar.className = 'qkv-find qfind qfind-dock';
    findBar.setAttribute('data-qkv-find', '1');
    findBar.innerHTML =
      `<div class="qfind-row">`
      + `<div class="qfind-box">`
      + `<span class="qfind-ico" aria-hidden="true">${qkvIcon('ui_search')}</span>`
      + `<input type="text" data-qsearch data-qkv-find-in="1" placeholder="${esc(QI18N.t('common.find_placeholder'))}" spellcheck="false" autocomplete="off">`
      + `<button type="button" class="qfind-opt" data-qkv-find-aa="1" data-tip="${esc(QI18N.t('common.case_sensitive'))}">Aa</button>`
      + `<button type="button" class="qfind-opt" data-qkv-find-re="1" data-tip="${esc(QI18N.t('common.regex'))}">.*</button>`
      + `<button type="button" class="qfind-opt qfind-mode" data-qkv-find-hex="1" hidden data-tip="${esc(QI18N.t('detail.find_hex_tip'))}">Hex</button>`
      + `</div>`
      + `<span class="qfind-count" data-qkv-find-cnt="1"></span>`
      + `<div class="qfind-nav">`
      + `<button type="button" class="qicon sm qfind-btn" data-qkv-find-prev="1" data-tip="${esc(QI18N.t('detail.prev_tip'))}" data-tip-k="Shift+Enter" disabled>${qkvIcon('ui_arrow_up')}</button>`
      + `<button type="button" class="qicon sm qfind-btn" data-qkv-find-next="1" data-tip="${esc(QI18N.t('detail.next_tip'))}" data-tip-k="Enter" disabled>${qkvIcon('ui_arrow_down')}</button>`
      + `<button type="button" class="qicon sm qfind-btn" data-qkv-find-close="1" data-tip="${esc(QI18N.t('common.close'))}" data-tip-k="Esc">${qkvIcon('ic_close')}</button>`
      + `</div>`
      + `</div>`;

    const clipNoteEl = document.createElement('div');
    clipNoteEl.className = 'qkv-clip-note';
    clipNoteEl.hidden = true;

    const ro = document.createElement('div');
    ro.className = 'qkv-ro';
    ro.setAttribute('tabindex', '0');
    ro.setAttribute('spellcheck', 'false');

    const metaEl = document.createElement('div');
    metaEl.className = 'qkv-meta';
    metaEl.hidden = true;

    ov.appendChild(head);
    ov.appendChild(findBar);
    ov.appendChild(clipNoteEl);
    ov.appendChild(ro);
    ov.appendChild(metaEl);

    const resizeHandles = {};
    ['t', 'b', 'l', 'r', 'se', 'ne'].forEach((dir) => {
      const h = document.createElement('div');
      h.className = `qkv-rz qkv-rz-${dir}`;
      h.setAttribute('aria-hidden', 'true');
      h.setAttribute('data-tip-always', '1');
      bindResizeHandle(h, dir);
      ov.appendChild(h);
      resizeHandles[dir] = h;
    });

    const prettyBtn = head.querySelector('[data-qkv-act="pretty"]');
    const deepBtn = head.querySelector('[data-qkv-act="deep"]');
    const unescBtn = head.querySelector('[data-qkv-act="unesc"]');
    const fmtBtn = head.querySelector('[data-qkv-act="fmt"]');
    const findBtn = head.querySelector('[data-qkv-act="find"]');
    const expandBtn = head.querySelector('[data-qkv-act="expand"]');
    const copyBtn = head.querySelector('[data-qkv-act="copy"]');
    const saveBtn = head.querySelector('[data-qkv-act="save"]');
    const findInput = findBar.querySelector('[data-qkv-find-in="1"]');
    const findAaBtn = findBar.querySelector('[data-qkv-find-aa="1"]');
    const findReBtn = findBar.querySelector('[data-qkv-find-re="1"]');
    const findHexBtn = findBar.querySelector('[data-qkv-find-hex="1"]');
    const findCntEl = findBar.querySelector('[data-qkv-find-cnt="1"]');
    const findPrevBtn = findBar.querySelector('[data-qkv-find-prev="1"]');
    const findNextBtn = findBar.querySelector('[data-qkv-find-next="1"]');
    const findCloseBtn = findBar.querySelector('[data-qkv-find-close="1"]');
    fmtBtnEl = fmtBtn;

    if(findInput && window.QSEARCH && typeof QSEARCH.mount === 'function'){
      try{ QSEARCH.mount(findInput); }catch(_e){}
    }

    prettyBtn.onclick = (e) => {
      e.stopPropagation();
      if(!roState) return;
      if(roState.deepMode){
        roState.deepMode = false;
      } else if(typeof roState.prettyOverride === 'boolean'){
        roState.prettyOverride = !roState.prettyOverride;
      } else {
        const nextPrefs = loadPrefs();
        savePrefs({ pretty: !nextPrefs.pretty });
      }
      roState.userCustomH = false;
      roState.customH = null;
      closeFmtMenu(true);
      renderReadonlyBody(false, false);
    };
    if(deepBtn){
      deepBtn.onclick = (e) => {
        e.stopPropagation();
        toggleDeepMode();
      };
    }
    if(unescBtn){
      unescBtn.onclick = (e) => {
        e.stopPropagation();
        applyUnescapeStep();
      };
    }
    metaEl.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-qkv-act="reset-raw"]') : null;
      if(!btn) return;
      e.stopPropagation();
      resetToOrigin();
    });
    fmtBtn.onclick = (e) => {
      e.stopPropagation();
      openFmtMenu(fmtBtn);
    };
    if(findBtn){
      findBtn.onclick = (e) => {
        e.stopPropagation();
        toggleFind();
      };
    }
    if(findInput){
      findInput.addEventListener('input', () => {
        if(!roState) return;
        roState.findQ = findInput.value;
        roState.findCur = 0;
        clearTimeout(roState.findTimer);
        let ran = false;
        const tid = setTimeout(() => {
          ran = true;
          if(roState) roState.findTimer = 0;
          applyFind(true);
        }, FIND_DEBOUNCE_MS);
        roState.findTimer = ran ? 0 : tid;
      });
      findInput.addEventListener('keydown', (e) => {
        if(e.key === 'Enter'){
          e.preventDefault();
          e.stopPropagation();
          if(roState && roState.findTimer){
            clearTimeout(roState.findTimer);
            roState.findTimer = 0;
            applyFind(true);
            return;
          }
          stepFind(e.shiftKey ? -1 : 1);
        }
      });
    }
    if(findAaBtn){
      findAaBtn.onclick = (e) => {
        e.stopPropagation();
        if(!roState) return;
        roState.findCs = !roState.findCs;
        roState.findCur = 0;
        syncFindModeBtns();
        applyFind(true);
      };
    }
    if(findReBtn){
      findReBtn.onclick = (e) => {
        e.stopPropagation();
        if(!roState) return;
        roState.findRe = !roState.findRe;
        roState.findCur = 0;
        syncFindModeBtns();
        applyFind(true);
      };
    }
    if(findHexBtn){
      findHexBtn.onclick = (e) => {
        e.stopPropagation();
        if(!roState) return;
        roState.findHex = !roState.findHex;
        roState.findCur = 0;
        syncFindModeBtns();
        applyFind(true);
      };
    }
    if(findPrevBtn){
      findPrevBtn.onclick = (e) => { e.stopPropagation(); stepFind(-1); };
    }
    if(findNextBtn){
      findNextBtn.onclick = (e) => { e.stopPropagation(); stepFind(1); };
    }
    if(findCloseBtn){
      findCloseBtn.onclick = (e) => { e.stopPropagation(); closeFind(true); };
    }
    expandBtn.onclick = (e) => {
      e.stopPropagation();
      if(!roState || !anchorTd || !anchorTd.isConnected) return;
      roState.expanded = !roState.expanded;
      const nextExp = !!roState.expanded;
      expandBtn.classList.toggle('is-on', nextExp);
      expandBtn.setAttribute('data-tip', QI18N.t(nextExp ? 'df.kv_restore' : 'df.kv_expand'));
      expandBtn.innerHTML = qkvIcon(nextExp ? 'ic_windows_normal' : 'ic_windows_maximum');
      positionViewer(anchorTd, getRoExtraH(), {});
    };
    copyBtn.onclick = (e) => {
      e.stopPropagation();
      if(roState && roState.lastPayload) copyViewerContent(roState.lastPayload.copyText);
    };
    saveBtn.onclick = (e) => {
      e.stopPropagation();
      if(roState && roState.lastPayload) saveViewerContent(roState.title, roState.lastPayload);
    };

    // 复用同一 .qkv-ro 节点时只挂一次监听，按 contenteditable 属性切换只读保护与复制清洗。
    const guardEdit = (e) => { if(ro.getAttribute('contenteditable') === 'true') e.preventDefault(); };
    ro.addEventListener('beforeinput', guardEdit);
    ro.addEventListener('paste', guardEdit);
    ro.addEventListener('drop', guardEdit);
    ro.addEventListener('cut', guardEdit);
    ro.addEventListener('click', (e) => {
      if(ro.getAttribute('contenteditable') === 'true' && e.detail >= 3){
        e.preventDefault();
        selectAllInside(ro);
      }
    });
    ro.addEventListener('copy', (e) => {
      if(ro.getAttribute('contenteditable') === 'true') return;
      try{
        const sel = window.getSelection();
        const txt = sel ? sel.toString() : '';
        if(txt && e.clipboardData){
          e.preventDefault();
          e.clipboardData.setData('text/plain', txt);
        }
      }catch(_e){}
    });
    ro.addEventListener('keydown', (e) => {
      if((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')){
        e.preventDefault();
        const target = ro.querySelector('.qkv-code, .qkv-hex-rows') || ro;
        selectAllInside(target);
        return;
      }
      if(e.key === 'Enter' && ro.getAttribute('contenteditable') === 'true'){
        e.preventDefault();
        return;
      }
      if(ro.getAttribute('contenteditable') === 'true' && (e.ctrlKey || e.metaKey) && !['c', 'a', 'f', 'insert'].includes(e.key.toLowerCase())){
        e.preventDefault();
      }
    });

    roShell = {
      head,
      titleEl: head.querySelector('.qkv-title'),
      subtagEl: head.querySelector('.qkv-subtag'),
      prettyBtn,
      deepBtn,
      unescBtn,
      fmtBtn,
      findBtn,
      fmtIcoEl: head.querySelector('.qkv-fmt-ico'),
      fmtLblEl: head.querySelector('.qkv-fmt-lbl'),
      expandBtn,
      copyBtn,
      saveBtn,
      findBar,
      findInput,
      findAaBtn,
      findReBtn,
      findHexBtn,
      findCntEl,
      findPrevBtn,
      findNextBtn,
      findCloseBtn,
      clipNoteEl,
      ro,
      metaEl,
      resizeHandles,
    };
    return roShell;
  }

  function buildSearchRx(q, cs, isRe){
    if(window.QFINDBAR && typeof QFINDBAR.buildRx === 'function'){
      return QFINDBAR.buildRx(q, cs, isRe);
    }
    const s = String(q == null ? '' : q);
    if(!s) return { rx: null, err: false };
    try{
      const pat = isRe ? s : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return { rx: new RegExp(pat, cs ? 'g' : 'gi'), err: false };
    }catch(_e){
      return { rx: null, err: true };
    }
  }

  function parseHexBytesQuery(q){
    const cleaned = String(q || '').replace(/0x|\\x/gi, '').replace(/[\s,:\-]/g, '');
    if(!cleaned || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) return null;
    const out = new Uint8Array(cleaned.length / 2);
    for(let i = 0; i < out.length; i++) out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  function findPatternBytes(bytes, pat){
    const res = [];
    const total = bytes ? bytes.length : 0;
    const plen = pat ? pat.length : 0;
    if(!plen || plen > total) return { matches: res, capped: false };
    const first = pat[0];
    for(let i = 0; i <= total - plen; i++){
      if(bytes[i] !== first) continue;
      let ok = true;
      for(let j = 1; j < plen; j++){
        if(bytes[i + j] !== pat[j]){ ok = false; break; }
      }
      if(ok){
        res.push({ start: i, len: plen });
        i += plen - 1;
        if(res.length >= HEX_FIND_CAP) return { matches: res, capped: true };
      }
    }
    return { matches: res, capped: false };
  }

  function findTextBytes(bytes, q, cs, isRe){
    const built = buildSearchRx(q, cs, isRe);
    if(built.err) return { matches: [], capped: false, err: 'regex' };
    if(!built.rx) return { matches: [], capped: false, err: '' };
    if(!isRe && cs){
      return Object.assign(findPatternBytes(bytes, utf8BytesOf(q)), { err: '' });
    }
    const total = bytes ? bytes.length : 0;
    let txt = '';
    try{
      txt = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }catch(_e){
      for(let i = 0; i < total; i++) txt += String.fromCharCode(bytes[i]);
    }
    const charToByte = new Int32Array(txt.length + 1);
    let bOff = 0;
    for(let ci = 0; ci < txt.length; ){
      const cp = txt.codePointAt(ci);
      const step = cp > 0xffff ? 2 : 1;
      const ch = txt.slice(ci, ci + step);
      const bLen = utf8BytesOf(ch).length;
      charToByte[ci] = bOff;
      if(step === 2) charToByte[ci + 1] = bOff;
      bOff += bLen;
      ci += step;
    }
    charToByte[txt.length] = bOff;
    const rx = built.rx;
    rx.lastIndex = 0;
    const res = [];
    let m, capped = false;
    while((m = rx.exec(txt))){
      if(!m[0].length){ rx.lastIndex++; continue; }
      const bs = charToByte[m.index];
      const be = charToByte[m.index + m[0].length];
      if(be > bs && bs < total){
        res.push({ start: bs, len: Math.min(be, total) - bs });
        if(res.length >= HEX_FIND_CAP){ capped = true; break; }
      }
    }
    return { matches: res, capped, err: '' };
  }

  function setFindBarStatus(text, bad, hasHits, boxBad){
    if(!roShell || !roShell.findBar) return;
    if(window.QFINDBAR && typeof QFINDBAR.setStatus === 'function'){
      QFINDBAR.setStatus(roShell.findBar, { text: text || '', bad: !!bad, hasHits: !!hasHits, boxBad: !!boxBad });
      return;
    }
    if(roShell.findCntEl){
      roShell.findCntEl.textContent = text || '';
      roShell.findCntEl.classList.toggle('bad', !!bad);
      roShell.findCntEl.classList.toggle('err', !!bad);
    }
    const box = roShell.findBar.querySelector('.qfind-box');
    if(box) box.classList.toggle('bad', !!boxBad);
    if(roShell.findPrevBtn) roShell.findPrevBtn.disabled = !hasHits;
    if(roShell.findNextBtn) roShell.findNextBtn.disabled = !hasHits;
  }

  function syncFindModeBtns(){
    if(!roShell || !roState) return;
    const isBinary = roState.fmt === 'binary';
    if(roShell.findHexBtn){
      roShell.findHexBtn.hidden = !isBinary;
      roShell.findHexBtn.classList.toggle('on', !!roState.findHex);
    }
    const hideTextOpts = !!(isBinary && roState.findHex);
    if(roShell.findAaBtn){
      roShell.findAaBtn.hidden = hideTextOpts;
      roShell.findAaBtn.classList.toggle('on', !!roState.findCs);
    }
    if(roShell.findReBtn){
      roShell.findReBtn.hidden = hideTextOpts;
      roShell.findReBtn.classList.toggle('on', !!roState.findRe);
    }
    if(roShell.findBtn){
      roShell.findBtn.classList.toggle('is-on', !!roState.findOpen);
      roShell.findBtn.setAttribute('aria-expanded', roState.findOpen ? 'true' : 'false');
    }
  }

  function clearFindHighlights(){
    if(!roShell || !roShell.ro) return;
    if(roState && roState.hexHighlightedEls && roState.hexHighlightedEls.length){
      const els = roState.hexHighlightedEls;
      for(let i = 0; i < els.length; i++){
        els[i].classList.remove('hit', 'hit-cur');
      }
      roState.hexHighlightedEls = [];
    }
    if(roState){
      roState.findHitGroups = [];
      roState.hexMatches = [];
    }
    const marks = typeof roShell.ro.querySelectorAll === 'function'
      ? roShell.ro.querySelectorAll('mark.search-mark')
      : [];
    if(!marks || !marks.length) return;
    const parents = new Set();
    for(let i = 0; i < marks.length; i++){
      const mk = marks[i];
      const p = mk.parentNode;
      if(p){
        p.replaceChild(document.createTextNode(mk.textContent), mk);
        parents.add(p);
      }
    }
    parents.forEach((p) => { if(typeof p.normalize === 'function') p.normalize(); });
  }

  function ensureHexElMap(){
    if(!roState || !roShell || !roShell.ro) return null;
    if(roState.hexElMap) return roState.hexElMap;
    const bytes = roState.lastPayload && roState.lastPayload.hexBytes;
    const len = bytes ? bytes.length : 0;
    const map = { b: new Array(len), a: new Array(len) };
    const bEls = roShell.ro.querySelectorAll('.qkv-hxb');
    for(let i = 0; i < bEls.length; i++){
      const bi = Number(bEls[i].getAttribute('data-bi'));
      if(bi >= 0 && bi < len) map.b[bi] = bEls[i];
    }
    const aEls = roShell.ro.querySelectorAll('.qkv-hxa');
    for(let i = 0; i < aEls.length; i++){
      const bi = Number(aEls[i].getAttribute('data-bi'));
      if(bi >= 0 && bi < len) map.a[bi] = aEls[i];
    }
    roState.hexElMap = map;
    return map;
  }

  function setHexCurHit(prevIdx, nextIdx, scroll){
    if(!roState || !roState.hexMatches.length) return;
    const map = ensureHexElMap();
    if(!map) return;
    const toggleRange = (mt, on) => {
      if(!mt) return;
      for(let i = mt.start; i < mt.start + mt.len; i++){
        if(map.b[i]) map.b[i].classList.toggle('hit-cur', on);
        if(map.a[i]) map.a[i].classList.toggle('hit-cur', on);
      }
    };
    if(prevIdx >= 0 && prevIdx < roState.hexMatches.length) toggleRange(roState.hexMatches[prevIdx], false);
    const curMt = roState.hexMatches[nextIdx];
    toggleRange(curMt, true);
    if(scroll && curMt && map.b[curMt.start] && typeof map.b[curMt.start].scrollIntoView === 'function'){
      map.b[curMt.start].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function highlightTextUnits(root, rx, cap){
    const hitGroups = [];
    let capped = false;
    if(!root || !rx || typeof document.createTreeWalker !== 'function') return { hitGroups, capped };

    // 按逻辑行（.qkv-ln-txt）或整块容器拼合文本偏移，支持 JSON/XML 跨语法 Token 精确匹配。
    const lnUnits = typeof root.querySelectorAll === 'function' ? Array.from(root.querySelectorAll('.qkv-ln-txt')) : [];
    const units = lnUnits.length ? lnUnits : [root];

    for(let ui = 0; ui < units.length && !capped; ui++){
      const unit = units[ui];
      const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT, {
        acceptNode(n){
          const p = n.parentElement;
          if(!p) return NodeFilter.FILTER_REJECT;
          if(p.closest && p.closest('.qkv-ln-no,.qkv-hex-head,.qkv-hx-off,.qkv-empty')) return NodeFilter.FILTER_REJECT;
          return n.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      });
      const textNodes = [];
      let full = '';
      let tn;
      while((tn = walker.nextNode())){
        const start = full.length;
        full += tn.nodeValue;
        textNodes.push({ node: tn, start, end: full.length });
      }
      if(!full) continue;

      const matches = [];
      rx.lastIndex = 0;
      let m;
      while((m = rx.exec(full))){
        if(!m[0].length){ rx.lastIndex++; continue; }
        if(hitGroups.length + matches.length >= cap){
          capped = true;
          break;
        }
        matches.push({ start: m.index, end: m.index + m[0].length, hitIdx: hitGroups.length + matches.length });
      }
      if(!matches.length) continue;

      const baseHitIdx = hitGroups.length;
      for(let k = 0; k < matches.length; k++) hitGroups.push([]);

      let mi = 0;
      for(let ni = 0; ni < textNodes.length && mi < matches.length; ni++){
        const info = textNodes[ni];
        while(mi < matches.length && matches[mi].end <= info.start) mi++;
        if(mi >= matches.length || matches[mi].start >= info.end) continue;

        const s = info.node.nodeValue;
        const frag = document.createDocumentFragment();
        let pos = 0;
        let mj = mi;
        while(mj < matches.length && matches[mj].start < info.end){
          const mt = matches[mj];
          const segStart = Math.max(0, mt.start - info.start);
          const segEnd = Math.min(s.length, mt.end - info.start);
          if(segStart > pos) frag.appendChild(document.createTextNode(s.slice(pos, segStart)));
          if(segEnd > segStart){
            const mk = document.createElement('mark');
            mk.className = 'search-mark';
            mk.textContent = s.slice(segStart, segEnd);
            frag.appendChild(mk);
            hitGroups[mt.hitIdx].push(mk);
          }
          pos = segEnd;
          if(mt.end <= info.end) mj++;
          else break;
        }
        if(pos < s.length) frag.appendChild(document.createTextNode(s.slice(pos)));
        if(info.node.parentNode) info.node.parentNode.replaceChild(frag, info.node);
        mi = mj;
      }

      // 防止极少数空组残留，仅保留含节点的命中组
      for(let k = hitGroups.length - 1; k >= baseHitIdx; k--){
        if(!hitGroups[k].length) hitGroups.splice(k, 1);
      }
    }
    return { hitGroups, capped };
  }

  function setTextCurHit(prevIdx, nextIdx, scroll){
    if(!roState || !roState.findHitGroups.length) return;
    if(prevIdx >= 0 && prevIdx < roState.findHitGroups.length){
      const prevGrp = roState.findHitGroups[prevIdx];
      for(let i = 0; i < prevGrp.length; i++) prevGrp[i].classList.remove('cur');
    }
    const nextGrp = roState.findHitGroups[nextIdx];
    if(!nextGrp) return;
    for(let i = 0; i < nextGrp.length; i++) nextGrp[i].classList.add('cur');
    if(scroll && nextGrp[0] && typeof nextGrp[0].scrollIntoView === 'function'){
      nextGrp[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function applyFind(scrollCur){
    if(!roState || !roShell) return;
    clearFindHighlights();
    syncFindModeBtns();
    const q = roState.findOpen ? String(roState.findQ || '') : '';
    if(!q){
      roState.findCur = 0;
      setFindBarStatus('', false, false, false);
      return;
    }

    if(roState.fmt === 'binary'){
      const bytes = (roState.lastPayload && roState.lastPayload.hexBytes) || new Uint8Array(0);
      let res;
      if(roState.findHex){
        const pat = parseHexBytesQuery(q);
        if(!pat){
          roState.findCur = 0;
          setFindBarStatus(QI18N.t('detail.find_hex_invalid'), true, false, true);
          return;
        }
        res = Object.assign(findPatternBytes(bytes, pat), { err: '' });
      } else {
        res = findTextBytes(bytes, q, roState.findCs, roState.findRe);
      }
      if(res.err){
        roState.findCur = 0;
        setFindBarStatus(QI18N.t('ex.regex_invalid'), true, false, true);
        return;
      }
      if(!res.matches.length){
        roState.findCur = 0;
        setFindBarStatus(QI18N.t('common.no_results'), true, false, false);
        return;
      }
      roState.hexMatches = res.matches;
      const map = ensureHexElMap();
      const marked = [];
      if(map){
        for(let mi = 0; mi < res.matches.length; mi++){
          const mt = res.matches[mi];
          for(let i = mt.start; i < mt.start + mt.len; i++){
            if(map.b[i]){ map.b[i].classList.add('hit'); marked.push(map.b[i]); }
            if(map.a[i]){ map.a[i].classList.add('hit'); marked.push(map.a[i]); }
          }
        }
      }
      roState.hexHighlightedEls = marked;
      const n = res.matches.length;
      if(roState.findCur >= n || roState.findCur < 0) roState.findCur = 0;
      setHexCurHit(-1, roState.findCur, !!scrollCur);
      setFindBarStatus(`${roState.findCur + 1}/${n}${res.capped ? '+' : ''}`, false, true, false);
      return;
    }

    const built = buildSearchRx(q, roState.findCs, roState.findRe);
    if(built.err){
      roState.findCur = 0;
      setFindBarStatus(QI18N.t('ex.regex_invalid'), true, false, true);
      return;
    }
    if(!built.rx){
      roState.findCur = 0;
      setFindBarStatus('', false, false, false);
      return;
    }

    const res = highlightTextUnits(roShell.ro, built.rx, FIND_MAX_MARKS);
    if(!res.hitGroups.length){
      roState.findCur = 0;
      setFindBarStatus(QI18N.t('common.no_results'), true, false, false);
      return;
    }
    roState.findHitGroups = res.hitGroups;
    const n = res.hitGroups.length;
    if(roState.findCur >= n || roState.findCur < 0) roState.findCur = 0;
    setTextCurHit(-1, roState.findCur, !!scrollCur);
    setFindBarStatus(`${roState.findCur + 1}/${n}${res.capped ? '+' : ''}`, false, true, false);
  }

  function stepFind(delta){
    if(!roState || !roState.findOpen || !roState.findQ) return;
    if(roState.fmt === 'binary'){
      const n = roState.hexMatches.length;
      if(!n) return;
      const prev = roState.findCur;
      roState.findCur = ((prev + delta) % n + n) % n;
      setHexCurHit(prev, roState.findCur, true);
      setFindBarStatus(`${roState.findCur + 1}/${n}`, false, true, false);
      return;
    }
    const n = roState.findHitGroups.length;
    if(!n) return;
    const prev = roState.findCur;
    roState.findCur = ((prev + delta) % n + n) % n;
    setTextCurHit(prev, roState.findCur, true);
    setFindBarStatus(`${roState.findCur + 1}/${n}`, false, true, false);
  }

  function openFind(){
    if(mode !== 'ro' || !ov || !ov.classList.contains('open') || !roState || !roShell || !roShell.findBar) return false;
    closeFmtMenu(false);
    const wasOpen = !!roState.findOpen;
    roState.findOpen = true;
    roShell.findBar.classList.add('show');
    syncFindModeBtns();
    if(roShell.findInput){
      if(roShell.findInput.value !== roState.findQ) roShell.findInput.value = roState.findQ || '';
      if(window.QSEARCH && typeof QSEARCH.refresh === 'function'){
        try{ QSEARCH.refresh(roShell.findInput); }catch(_e){}
      }
      if(window.QFINDBAR && typeof QFINDBAR.focusSelect === 'function'){
        QFINDBAR.focusSelect(roShell.findInput);
      } else {
        try{ roShell.findInput.focus(); if(roShell.findInput.select) roShell.findInput.select(); }catch(_e){}
      }
    }
    if(!wasOpen){
      reflowViewerForFind();
      if(roState.findQ) applyFind(true);
      else setFindBarStatus('', false, false, false);
    }
    return true;
  }

  function closeFind(restoreFocus){
    if(mode !== 'ro' || !roState || !roShell) return false;
    if(!roState.findOpen) return false;
    if(roState.findTimer){
      clearTimeout(roState.findTimer);
      roState.findTimer = 0;
    }
    roState.findOpen = false;
    if(roShell.findBar) roShell.findBar.classList.remove('show');
    clearFindHighlights();
    syncFindModeBtns();
    setFindBarStatus('', false, false, false);
    reflowViewerForFind();
    if(restoreFocus && roShell.ro && roShell.ro.isConnected){
      try{ roShell.ro.focus({ preventScroll: true }); }catch(_e){}
    }
    return true;
  }

  function toggleFind(){
    if(!roState) return false;
    return roState.findOpen ? closeFind(true) : openFind();
  }

  function handleEscape(){
    if(mode === 'ro' && ov && ov.classList.contains('open') && roState && roState.findOpen){
      return closeFind(true);
    }
    return false;
  }

  function renderReadonlyBody(autoSelectText, resetScroll){
    if(!ov || !roState || !anchorTd || !anchorTd.isConnected) return;
    const { rawStr, title, fmt, opts } = roState;
    const prefs = effectivePrefs();
    const meta = fmtMetaOf(fmt);
    const payload = computeRoPayload(rawStr, fmt, prefs, opts, roState);
    roState.lastPayload = payload;
    const sizeText = fmtByteSize(utf8BytesOf(rawStr).length);

    const sh = ensureRoShell();
    const expanded = !!roState.expanded;
    const canPretty = fmt === 'json' || fmt === 'xml';
    const isPrettyActive = !!(prefs.pretty || (fmt === 'json' && roState.deepMode));
    const showDeep = fmt === 'json';
    const showUnesc = fmt !== 'binary' && (hasLikelyEscape(rawStr) || (roState.unescDepth || 0) > 0);
    const prevTop = sh.ro.scrollTop;
    const prevLeft = sh.ro.scrollLeft;

    sh.titleEl.textContent = title;
    sh.subtagEl.textContent = sizeText;
    sh.prettyBtn.hidden = !canPretty;
    sh.prettyBtn.classList.toggle('is-on', isPrettyActive);
    sh.prettyBtn.setAttribute('aria-pressed', isPrettyActive ? 'true' : 'false');
    if(sh.deepBtn){
      sh.deepBtn.hidden = !showDeep;
      sh.deepBtn.classList.toggle('is-on', !!roState.deepMode);
      sh.deepBtn.setAttribute('aria-pressed', roState.deepMode ? 'true' : 'false');
    }
    if(sh.unescBtn){
      sh.unescBtn.hidden = !showUnesc;
      sh.unescBtn.classList.toggle('is-on', (roState.unescDepth || 0) > 0);
    }
    sh.fmtIcoEl.innerHTML = meta.icon;
    sh.fmtLblEl.textContent = meta.label;
    sh.expandBtn.classList.toggle('is-on', expanded);
    sh.expandBtn.setAttribute('data-tip', QI18N.t(expanded ? 'df.kv_restore' : 'df.kv_expand'));
    sh.expandBtn.innerHTML = qkvIcon(expanded ? 'ic_windows_normal' : 'ic_windows_maximum');
    sh.saveBtn.setAttribute('data-tip', QI18N.t('df.kv_save_file', { ext: payload.ext }));
    if(sh.resizeHandles){
      const tipW = QI18N.t('df.kv_resize_w_tip');
      const tipH = QI18N.t('df.kv_resize_h_tip');
      const tipSE = QI18N.t('df.kv_resize_se_tip');
      if(sh.resizeHandles.l) sh.resizeHandles.l.setAttribute('data-tip', tipW);
      if(sh.resizeHandles.r) sh.resizeHandles.r.setAttribute('data-tip', tipW);
      if(sh.resizeHandles.t) sh.resizeHandles.t.setAttribute('data-tip', tipH);
      if(sh.resizeHandles.b) sh.resizeHandles.b.setAttribute('data-tip', tipH);
      if(sh.resizeHandles.se) sh.resizeHandles.se.setAttribute('data-tip', tipSE);
      if(sh.resizeHandles.ne) sh.resizeHandles.ne.setAttribute('data-tip', tipSE);
    }

    sh.clipNoteEl.hidden = !payload.clipNote;
    sh.clipNoteEl.textContent = payload.clipNote || '';

    roState.hexElMap = null;
    roState.hexHighlightedEls = [];
    roState.findHitGroups = [];
    roState.hexMatches = [];

    sh.ro.className = 'qkv-ro' + (fmt === 'binary' ? ' qkv-ro-hex' : (payload.isRich ? ' qkv-ro-code' : ''));
    if(fmt === 'text' && !payload.html){
      // 纯文本模式保留 contenteditable 只读光标手感，便于单行快选与方向键微调。
      sh.ro.setAttribute('contenteditable', 'true');
      sh.ro.classList.toggle('qkv-nowrap', !payload.wrap);
      sh.ro.textContent = payload.plainText;
    } else {
      sh.ro.removeAttribute('contenteditable');
      sh.ro.innerHTML = payload.html;
    }

    if(sh.findBar) sh.findBar.classList.toggle('show', !!roState.findOpen);
    syncFindModeBtns();

    const metaHtml = buildMetaHtml(opts, fmt, payload, roState);
    if(metaHtml){
      sh.metaEl.hidden = false;
      sh.metaEl.innerHTML = metaHtml;
    } else {
      sh.metaEl.hidden = true;
      sh.metaEl.innerHTML = '';
    }

    ov.classList.add('open');
    positionViewer(anchorTd, getRoExtraH(), {});
    if(resetScroll){
      sh.ro.scrollTop = 0;
      sh.ro.scrollLeft = 0;
    } else {
      sh.ro.scrollTop = prevTop;
      sh.ro.scrollLeft = prevLeft;
    }
    if(window.LAYER && typeof LAYER.sync === 'function') LAYER.sync();

    if(roState.findOpen){
      applyFind(false);
    }

    const focusInFind = !!(sh.findBar && document.activeElement && sh.findBar.contains(document.activeElement));
    if(!focusInFind){
      sh.ro.focus({ preventScroll: true });
      // 仅纯 Text 首次打开默认全选；JSON/XML/Binary 不全选，避免系统选区底色遮住语法高亮。
      if(autoSelectText && fmt === 'text'){
        const target = sh.ro.querySelector('.qkv-code') || sh.ro;
        selectAllInside(target);
      }
    }
  }

  function openReadonly(td, text, opts){
    if(!td || !td.isConnected) return;
    bindGlobal();
    try{ if(window.QDetail && typeof QDetail.closePopovers === 'function') QDetail.closePopovers(); }catch(_e){}
    close(true, true);
    hideTip();
    const el = ensureEl();
    if(window.QMOTION && typeof QMOTION.cancelLeave === 'function') QMOTION.cancelLeave(el);
    el.style.display = '';
    anchorTd = td;
    mode = 'ro';
    curOpts = opts || null;
    // 浮层已自带单层强调边框，避免再给底层单元格挂 rh-sel 造成双框叠色。
    td.setAttribute('data-qkv-anchor', '1');

    const rawStr = String(text == null ? '' : text);
    const title = inferTitleFromTd(td, opts);
    const initFmt = (opts && opts.initialFmt) ? opts.initialFmt : detectDefaultFmt(rawStr);
    roState = {
      origRawStr: rawStr,
      rawStr,
      title,
      fmt: initFmt,
      deepMode: false,
      unescDepth: 0,
      expanded: false,
      prettyOverride: (opts && typeof opts.defaultPretty === 'boolean') ? opts.defaultPretty : null,
      userCustomW: false,
      customW: null,
      customLeft: null,
      userCustomH: false,
      customH: null,
      growDir: 'down',
      anchorBottom: 0,
      lastPayload: null,
      opts: opts || null,
      findOpen: false,
      findQ: '',
      findCs: false,
      findRe: false,
      findHex: false,
      findCur: 0,
      findTimer: 0,
      findHitGroups: [],
      hexMatches: [],
      hexHighlightedEls: [],
      hexElMap: null,
    };
    renderReadonlyBody(true, true);
  }

  function openEditable(td, inputEl, opts){
    if(!td || !td.isConnected || !inputEl) return;
    bindGlobal();
    try{ if(window.QDetail && typeof QDetail.closePopovers === 'function') QDetail.closePopovers(); }catch(_e){}
    close(true, true);
    hideTip();
    const el = ensureEl();
    if(window.QMOTION && typeof QMOTION.cancelLeave === 'function') QMOTION.cancelLeave(el);
    el.style.display = '';
    anchorTd = td;
    mode = 'edit';
    curInput = inputEl;
    curOpts = opts || null;
    td.setAttribute('data-qkv-anchor', '1');

    const ta = document.createElement('textarea');
    ta.className = 'qkv-ta';
    ta.setAttribute('spellcheck', 'false');
    ta.rows = 1;
    ta.value = inputEl.value || '';
    el.appendChild(ta);

    let metaH = 0;
    if(opts && opts.isJson && typeof opts.onOpenJson === 'function'){
      const meta = document.createElement('div');
      meta.className = 'qkv-meta';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn sm qkv-json-act';
      btn.textContent = QI18N.t('df.json_fmt_edit');
      btn.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const fn = opts.onOpenJson;
        close(true, true);
        fn();
      });
      meta.appendChild(btn);
      el.appendChild(meta);
      metaH = 32;
    }
    el.classList.add('open');

    const rect = td.getBoundingClientRect();
    const minEditH = Math.max(26, Math.min(Math.round(rect.height) - 2, 38));
    function autoGrow(){
      const maxH = Math.min(260, Math.max(120, window.innerHeight - rect.top - 12 - metaH));
      ta.style.setProperty('height', 'auto');
      const h = Math.max(minEditH, Math.min(maxH, ta.scrollHeight));
      ta.style.setProperty('height', h + 'px');
    }
    positionBox(td, ta, metaH);
    autoGrow();
    if(window.LAYER && typeof LAYER.sync === 'function') LAYER.sync();
    ta.focus({ preventScroll: true });
    ta.select();

    ta.addEventListener('input', () => {
      const cleaned = ta.value.replace(/[\r\n]+/g, ' ');
      if(cleaned !== ta.value){
        const pos = ta.selectionStart;
        ta.value = cleaned;
        try{ ta.setSelectionRange(pos, pos); }catch(_e){}
      }
      autoGrow();
      if(inputEl.value !== ta.value){
        inputEl.value = ta.value;
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    ta.addEventListener('keydown', (e) => {
      if(e.key === 'Enter'){
        e.preventDefault();
        close(true);
        return;
      }
      if(e.key === 'Escape'){
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      }
      if(e.key === 'Tab'){
        e.preventDefault();
        const shift = e.shiftKey;
        const onTab = curOpts && curOpts.onTab;
        close(true);
        if(typeof onTab === 'function') onTab(shift);
      }
    });
  }

  return {
    openReadonly,
    openEditable,
    close,
    openFind,
    closeFind,
    toggleFind,
    handleEscape,
    isOpen: () => !!(ov && ov.classList.contains('open')),
    isFindOpen: () => !!(mode === 'ro' && ov && ov.classList.contains('open') && roState && roState.findOpen),
    anchor: () => anchorTd,
  };
})();

// ==================== 共享 DevTools 风格脚本控制台视图（主窗 / /detail / /scriptedit 共用） ====================
// 独立于 detail_viewers.js（/scriptedit 会按 childlibs.go 裁剪 detail_viewers.js），
// 提供日志规范化、历史逐行 JSON 兼容合并、混合 text+JSON 拆段与懒加载折叠对象树。
window.QConsoleLogView = (function(){
  'use strict';

  const MAX_TREES = 1000;
  const MAX_JSON_SCAN_CHARS = 262144; // 256KB
  const MAX_LEGACY_LINES = 2000;
  const MAX_LEGACY_BYTES = 262144;    // 256KB
  const PREVIEW_MAX_ITEMS = 5;
  const PREVIEW_MAX_CHARS = 120;
  const PREVIEW_STR_MAX = 48;

  const _treeStore = new Map();
  let _treeSeq = 0;

  const LEVEL_LABEL = {
    info: 'INFO',
    warn: 'WARN',
    err: 'ERROR',
    debug: 'DEBUG',
    log: 'LOG'
  };

  function _hasSelection(targetEl){
    try{
      const sel = window.getSelection && window.getSelection();
      if(!sel || !String(sel).length) return false;
      const ov = (typeof document !== 'undefined' && typeof document.getElementById === 'function')
        ? document.getElementById('qkvOverlay')
        : null;
      if(ov && sel.anchorNode && ov.contains && ov.contains(sel.anchorNode) && (!targetEl || !ov.contains(targetEl))){
        return false;
      }
      return true;
    }catch(_e){
      return false;
    }
  }

  function _buildContextTitle(el, suffix){
    const list = el && el.closest ? el.closest('.qclog-list') : null;
    const src = list ? String(list.getAttribute('data-qclog-src') || '').trim() : '';
    if(src && suffix) return src + ' · ' + suffix;
    return src || suffix || '';
  }

  function _openKV(anchorEl, text, opts){
    if(!anchorEl || !window.QKVOverlay || typeof window.QKVOverlay.openReadonly !== 'function') return false;
    if(typeof window.QKVOverlay.isOpen === 'function' && window.QKVOverlay.isOpen() &&
       typeof window.QKVOverlay.anchor === 'function' && window.QKVOverlay.anchor() === anchorEl){
      return true;
    }
    window.QKVOverlay.openReadonly(anchorEl, text, opts);
    return true;
  }

  function _esc(s){
    if(typeof qEsc === 'function') return qEsc(s);
    if(typeof esc === 'function') return esc(s);
    if(window.QCore && typeof window.QCore.esc === 'function') return window.QCore.esc(s);
    return String(s == null ? '' : s);
  }

  function _tr(key, fallback, params){
    try{
      if(window.QI18N && typeof window.QI18N.t === 'function'){
        const res = window.QI18N.t(key, params);
        if(res && res !== key) return res;
      }
    }catch(_e){}
    let out = String(fallback == null ? key : fallback);
    if(params && typeof params === 'object'){
      out = out.replace(/\{(\w+)\}/g, function(_, k){
        return Object.prototype.hasOwnProperty.call(params, k) && params[k] != null ? String(params[k]) : ('{' + k + '}');
      });
    }
    return out;
  }

  function _svg(id, cls){
    if(typeof qSvg === 'function') return qSvg(id, cls);
    return '';
  }

  function _copy(text, btn){
    const s = String(text == null ? '' : text);
    const okMsg = _tr('common.copied', 'Copied');
    const errMsg = _tr('common.copy_failed', 'Copy failed');
    const flash = function(ok){
      if(!ok || !btn || !btn.isConnected) return;
      btn.classList.add('is-copied');
      const chk = _svg('ui_check', 'qclog-jt-copy-ico');
      if(chk) btn.innerHTML = chk;
      clearTimeout(btn._qclogCopyTimer);
      btn._qclogCopyTimer = setTimeout(function(){
        if(!btn.isConnected) return;
        btn.classList.remove('is-copied');
        const cp = _svg('ic_action_copy', 'qclog-jt-copy-ico');
        if(cp) btn.innerHTML = cp;
      }, 1200);
    };
    if(typeof qCopyText === 'function'){
      return Promise.resolve(qCopyText(s, { okMsg: okMsg, errMsg: errMsg })).then(flash);
    }
    if(window.QCore && typeof window.QCore.copyText === 'function'){
      return Promise.resolve(window.QCore.copyText(s, { okMsg: okMsg, errMsg: errMsg })).then(flash);
    }
    return Promise.resolve(false);
  }

  function _registerTree(val){
    if(_treeStore.size >= MAX_TREES){
      const oldest = _treeStore.keys().next().value;
      if(oldest !== undefined) _treeStore.delete(oldest);
    }
    const id = String(++_treeSeq);
    _treeStore.set(id, val);
    return id;
  }

  function parseLogLevel(rawLine){
    const s = String(rawLine == null ? '' : rawLine);
    let m;
    if((m = /^\s*\[(error|stderr)\]\s*/i.exec(s))){
      return { level: 'err', text: s.slice(m[0].length) };
    }
    if((m = /^\s*\[warn(?:ing)?\]\s*/i.exec(s))){
      return { level: 'warn', text: s.slice(m[0].length) };
    }
    if((m = /^\s*\[info\]\s*/i.exec(s))){
      return { level: 'info', text: s.slice(m[0].length) };
    }
    if((m = /^\s*\[debug\]\s*/i.exec(s))){
      return { level: 'debug', text: s.slice(m[0].length) };
    }
    return { level: 'log', text: s };
  }

  function _isJsonStartChar(ch){
    return ch === '{' || ch === '[';
  }

  function _isJsonStartBoundary(text, idx){
    if(idx <= 0) return true;
    const prev = text.charCodeAt(idx - 1);
    return prev === 32 || prev === 9 || prev === 10 || prev === 13 || prev === 58 || prev === 61; // space, \t, \n, \r, :, =
  }

  function _hasPlausibleJsonFollower(text, openIdx){
    const openCh = text[openIdx];
    let k = openIdx + 1;
    const n = text.length;
    while(k < n){
      const c = text.charCodeAt(k);
      if(c !== 32 && c !== 9 && c !== 10 && c !== 13) break;
      k++;
    }
    if(k >= n) return false;
    const next = text[k];
    if(openCh === '{') return next === '"' || next === '}';
    return next === '"' || next === '{' || next === '[' || next === ']' ||
      next === '-' || (next >= '0' && next <= '9') ||
      next === 't' || next === 'f' || next === 'n';
  }

  // 从 openIdx 处的 '{' 或 '[' 起扫描配对闭合位置（严格跟踪 JSON 字符串转义与括号栈）。
  function _findBalancedJsonEnd(text, openIdx){
    const n = text.length;
    const stack = [];
    let inStr = false;
    let escaped = false;
    for(let i = openIdx; i < n; i++){
      const ch = text[i];
      if(inStr){
        if(escaped){
          escaped = false;
        } else if(ch === '\\'){
          escaped = true;
        } else if(ch === '"'){
          inStr = false;
        }
        continue;
      }
      if(ch === '"'){
        inStr = true;
        continue;
      }
      if(ch === '{' || ch === '['){
        if(stack.length >= 512) return -1;
        stack.push(ch === '{' ? '}' : ']');
      } else if(ch === '}' || ch === ']'){
        if(!stack.length || stack[stack.length - 1] !== ch) return -1;
        stack.pop();
        if(stack.length === 0) return i;
      }
    }
    return -1;
  }

  // 供历史逐行日志合并使用的增量 JSON 括号栈推进器。
  function _advanceJsonScan(state, chunk){
    for(let i = 0; i < chunk.length; i++){
      const ch = chunk[i];
      if(state.inStr){
        if(state.escaped){
          state.escaped = false;
        } else if(ch === '\\'){
          state.escaped = true;
        } else if(ch === '"'){
          state.inStr = false;
        }
        continue;
      }
      if(ch === '"'){
        state.inStr = true;
        continue;
      }
      if(ch === '{' || ch === '['){
        if(state.stack.length >= 512){ state.invalid = true; return; }
        state.stack.push(ch === '{' ? '}' : ']');
        state.opened = true;
      } else if(ch === '}' || ch === ']'){
        if(!state.stack.length || state.stack[state.stack.length - 1] !== ch){
          state.invalid = true;
          return;
        }
        state.stack.pop();
        if(state.opened && state.stack.length === 0){
          state.doneAt = i;
          return;
        }
      }
    }
  }

  function _tryParseJsonContainer(raw){
    if(!raw || raw.length > MAX_JSON_SCAN_CHARS) return { ok: false, value: null };
    try{
      const v = JSON.parse(raw);
      if(v !== null && typeof v === 'object') return { ok: true, value: v };
    }catch(_e){}
    return { ok: false, value: null };
  }

  // 查找历史逐行 JSON 的起始偏移：
  // 1) 行首就是 '{' 或 '['（且本行自身不是完整合法 JSON）
  // 2) 行尾以 '{' 或 '[' 结束且前导为空白 / ':' / '='（如 "payload: {"）
  function _legacyJsonStartOffset(text){
    const lead = /^\s*/.exec(text)[0].length;
    if(lead < text.length && _isJsonStartChar(text[lead])){
      if(_tryParseJsonContainer(text.slice(lead).trim()).ok) return -1;
      return lead;
    }
    const trimmedRight = text.replace(/[ \t\r]+$/, '');
    if(trimmedRight.length >= 2){
      const lastIdx = trimmedRight.length - 1;
      if(_isJsonStartChar(trimmedRight[lastIdx]) && _isJsonStartBoundary(trimmedRight, lastIdx)){
        return lastIdx;
      }
    }
    return -1;
  }

  // 规范化日志数组：剥离 [LEVEL] 前缀，并兼容合并旧历史按行拆开的 [INFO] { ... } JSON 块。
  function normalizeLogEntries(rawLogs){
    let arr;
    if(Array.isArray(rawLogs)){
      arr = rawLogs;
    } else if(rawLogs != null && String(rawLogs) !== ''){
      arr = [String(rawLogs)];
    } else {
      return [];
    }

    const parsed = [];
    for(let i = 0; i < arr.length; i++){
      parsed.push(parseLogLevel(arr[i]));
    }

    const out = [];
    for(let i = 0; i < parsed.length; i++){
      const cur = parsed[i];
      const startOff = _legacyJsonStartOffset(cur.text);
      if(startOff >= 0 && i + 1 < parsed.length && cur.text.length <= MAX_LEGACY_BYTES){
        const st = { stack: [], inStr: false, escaped: false, opened: false, invalid: false, doneAt: -1 };
        const headSlice = cur.text.slice(startOff);
        _advanceJsonScan(st, headSlice);
        if(!st.invalid && st.opened && st.stack.length > 0){
          const chunks = [cur.text];
          let totalBytes = cur.text.length;
          let matchedEnd = -1;
          const limit = Math.min(parsed.length, i + MAX_LEGACY_LINES);
          for(let j = i + 1; j < limit; j++){
            if(parsed[j].level !== cur.level) break;
            const lineTxt = parsed[j].text;
            totalBytes += lineTxt.length + 1;
            if(totalBytes > MAX_LEGACY_BYTES) break;
            chunks.push(lineTxt);
            _advanceJsonScan(st, '\n' + lineTxt);
            if(st.invalid) break;
            if(st.doneAt >= 0 && st.stack.length === 0){
              const merged = chunks.join('\n');
              const jsonEnd = merged.length - lineTxt.length + st.doneAt;
              const jsonCandidate = merged.slice(startOff, jsonEnd).trim();
              if(_tryParseJsonContainer(jsonCandidate).ok){
                matchedEnd = j;
                out.push({ level: cur.level, text: merged });
              }
              break;
            }
          }
          if(matchedEnd >= 0){
            i = matchedEnd;
            continue;
          }
        }
      }
      out.push({ level: cur.level, text: cur.text });
    }
    return out;
  }

  // 将单条规范化日志拆分为有序的 text / json 段，支持纯 JSON 与混合 text + JSON。
  function splitLogSegments(text){
    const s = String(text == null ? '' : text);
    if(!s) return [{ type: 'text', text: '' }];
    if(s.length > MAX_JSON_SCAN_CHARS) return [{ type: 'text', text: s }];

    const segs = [];
    let textStart = 0;
    let i = 0;
    const n = s.length;

    while(i < n){
      const ch = s[i];
      if(_isJsonStartChar(ch) && _isJsonStartBoundary(s, i) && _hasPlausibleJsonFollower(s, i)){
        const end = _findBalancedJsonEnd(s, i);
        if(end >= i){
          const raw = s.slice(i, end + 1);
          const parsed = _tryParseJsonContainer(raw);
          if(parsed.ok){
            let before = s.slice(textStart, i);
            let isBlock = false;
            if(segs.length === 0 && !before.trim()){
              isBlock = true;
              before = '';
            } else if(before){
              if(/\r?\n[ \t]*$/.test(before)){
                before = before.replace(/\r?\n[ \t]*$/, '');
                isBlock = true;
              }
              if(before){
                segs.push({ type: 'text', text: before });
              }
            } else if(segs.length > 0){
              isBlock = false;
            }
            segs.push({ type: 'json', raw: raw, value: parsed.value, block: isBlock });
            i = end + 1;
            textStart = i;
            continue;
          }
        }
      }
      i++;
    }

    if(textStart < n){
      let tail = s.slice(textStart);
      if(segs.length > 0 && /^\r?\n/.test(tail)){
        tail = tail.replace(/^\r?\n/, '');
        if(tail) segs.push({ type: 'text', text: tail, block: true });
      } else if(tail.trim() || segs.length === 0){
        segs.push({ type: 'text', text: tail });
      }
    }
    return segs.length ? segs : [{ type: 'text', text: s }];
  }

  function _escapeSingleLineStr(str){
    return str
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  function _formatKeyText(k, isArrIdx){
    if(isArrIdx) return String(k);
    const s = String(k);
    if(/^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(s)) return s;
    return JSON.stringify(s);
  }

  function _renderCompactVal(v){
    if(v === null) return { html: '<span class="qclog-jb">null</span>', len: 4 };
    const tp = typeof v;
    if(tp === 'boolean'){
      const txt = v ? 'true' : 'false';
      return { html: '<span class="qclog-jb">' + txt + '</span>', len: txt.length };
    }
    if(tp === 'number'){
      const txt = String(v);
      return { html: '<span class="qclog-jn">' + _esc(txt) + '</span>', len: txt.length };
    }
    if(tp === 'string'){
      const clean = _escapeSingleLineStr(v);
      const clipped = clean.length > PREVIEW_STR_MAX ? (clean.slice(0, PREVIEW_STR_MAX) + '…') : clean;
      return { html: '<span class="qclog-js">"' + _esc(clipped) + '"</span>', len: clipped.length + 2 };
    }
    if(Array.isArray(v)){
      if(v.length === 0) return { html: '<span class="qclog-jp">[]</span>', len: 2 };
      return { html: '<span class="qclog-jp">[</span><span class="qclog-jmore">…</span><span class="qclog-jp">]</span>', len: 3 };
    }
    const keys = Object.keys(v);
    if(keys.length === 0) return { html: '<span class="qclog-jp">{}</span>', len: 2 };
    return { html: '<span class="qclog-jp">{</span><span class="qclog-jmore">…</span><span class="qclog-jp">}</span>', len: 3 };
  }

  function _renderPreviewHTML(val){
    if(Array.isArray(val)){
      const len = val.length;
      if(len === 0) return '<span class="qclog-jp">[]</span>';
      const parts = [];
      let budget = PREVIEW_MAX_CHARS;
      let shown = 0;
      const cap = Math.min(len, PREVIEW_MAX_ITEMS);
      for(let i = 0; i < cap; i++){
        const item = _renderCompactVal(val[i]);
        if(shown > 0 && budget - item.len - 2 < 0) break;
        parts.push(item.html);
        budget -= (item.len + 2);
        shown++;
      }
      const more = shown < len ? '<span class="qclog-jp">, </span><span class="qclog-jmore">…</span>' : '';
      return '<span class="qclog-jlen">(' + len + ')</span> ' +
        '<span class="qclog-jp">[</span>' +
        parts.join('<span class="qclog-jp">, </span>') +
        more +
        '<span class="qclog-jp">]</span>';
    }
    const keys = Object.keys(val);
    const len = keys.length;
    if(len === 0) return '<span class="qclog-jp">{}</span>';
    const parts = [];
    let budget = PREVIEW_MAX_CHARS;
    let shown = 0;
    const cap = Math.min(len, PREVIEW_MAX_ITEMS);
    for(let i = 0; i < cap; i++){
      const k = keys[i];
      const kDisp = _formatKeyText(k, false);
      const vPart = _renderCompactVal(val[k]);
      const cost = kDisp.length + 2 + vPart.len;
      if(shown > 0 && budget - cost - 2 < 0) break;
      parts.push('<span class="qclog-jk">' + _esc(kDisp) + '</span><span class="qclog-jp">: </span>' + vPart.html);
      budget -= (cost + 2);
      shown++;
    }
    const more = shown < len ? '<span class="qclog-jp">, </span><span class="qclog-jmore">…</span>' : '';
    return '<span class="qclog-jp">{</span>' +
      parts.join('<span class="qclog-jp">, </span>') +
      more +
      '<span class="qclog-jp">}</span>';
  }

  function _copyBtnHTML(){
    const tip = _tr('common.copy', 'Copy');
    return '<button type="button" class="qclog-jt-copy" data-qclog-copy="1" data-tip="' + _esc(tip) + '" aria-label="' + _esc(tip) + '">' +
      _svg('ic_action_copy', 'qclog-jt-copy-ico') +
    '</button>';
  }

  function _renderJsonRootHTML(val, isBlock){
    const id = _registerTree(val);
    return '<div class="qclog-jt' + (isBlock ? ' is-block' : ' is-inline') + '" data-qclog-jt="' + id + '">' +
      '<div class="qclog-jt-head" role="button" tabindex="0">' +
        '<span class="qclog-jt-preview">' + _renderPreviewHTML(val) + '</span>' +
        _copyBtnHTML() +
      '</div>' +
    '</div>';
  }

  function _levelIconHTML(level){
    if(level === 'err'){
      return '<span class="qclog-ico" aria-hidden="true">' + _svg('ic_state_error', 'qclog-ico-svg') + '</span>';
    }
    if(level === 'warn'){
      return '<span class="qclog-ico" aria-hidden="true">' + _svg('ic_warning', 'qclog-ico-svg') + '</span>';
    }
    if(level === 'info'){
      return '<span class="qclog-ico" aria-hidden="true">' + _svg('ic_editor_event', 'qclog-ico-svg') + '</span>';
    }
    if(level === 'debug'){
      return '<span class="qclog-ico" aria-hidden="true"><span class="qclog-dbg-dot"></span></span>';
    }
    return '<span class="qclog-ico" aria-hidden="true"></span>';
  }

  function renderLogsHTML(rawLogs, opts){
    const entries = normalizeLogEntries(rawLogs);
    if(!entries.length) return '';
    const compact = !!(opts && opts.compact);
    const source = (opts && opts.source != null) ? String(opts.source).trim() : '';
    const srcAttr = source ? (' data-qclog-src="' + _esc(source) + '"') : '';
    const rows = entries.map(function(entry){
      const segs = splitLogSegments(entry.text);
      const bodyHtml = segs.map(function(seg){
        if(seg.type === 'json'){
          return _renderJsonRootHTML(seg.value, !!seg.block);
        }
        const cls = seg.block ? 'qclog-txt is-block' : 'qclog-txt';
        return '<span class="' + cls + '">' + (seg.text ? _esc(seg.text) : '&nbsp;') + '</span>';
      }).join('');
      return '<div class="qclog-row lvl-' + entry.level + '" data-qclog-lvl="' + _esc(entry.level) + '">' +
        _levelIconHTML(entry.level) +
        '<div class="qclog-body">' + bodyHtml + '</div>' +
      '</div>';
    }).join('');
    return '<div class="qclog-list' + (compact ? ' is-compact' : '') + '"' + srcAttr + '>' + rows + '</div>';
  }

  function _resolveJsonRoot(el){
    const root = el && el.closest ? el.closest('.qclog-jt[data-qclog-jt]') : null;
    if(!root) return { ok: false };
    const id = root.getAttribute('data-qclog-jt');
    if(id && _treeStore.has(id)) return { ok: true, val: _treeStore.get(id) };
    return { ok: false };
  }

  function _openJsonPreviewKV(head){
    const found = _resolveJsonRoot(head);
    if(!found.ok) return;
    const title = _buildContextTitle(head, 'JSON');
    _openKV(head, JSON.stringify(found.val), { title: title, defaultPretty: true });
  }

  function _bindGlobalDelegation(){
    if(typeof document === 'undefined' || window.__qclogEventsBound) return;
    window.__qclogEventsBound = true;

    document.addEventListener('click', function(e){
      const target = e.target;
      if(!target || !target.closest) return;

      const copyBtn = target.closest('.qclog-jt-copy');
      if(copyBtn){
        e.preventDefault();
        e.stopPropagation();
        const found = _resolveJsonRoot(copyBtn);
        if(!found.ok) return;
        _copy(JSON.stringify(found.val, null, 2), copyBtn);
        return;
      }

      const head = target.closest('.qclog-jt-head');
      if(head){
        if(_hasSelection(head)) return;
        e.preventDefault();
        e.stopPropagation();
        _openJsonPreviewKV(head);
        return;
      }

      const txtEl = target.closest('.qclog-txt');
      if(txtEl){
        if(_hasSelection(txtEl)) return;
        if(target.closest('button, a, input, select, textarea')) return;
        e.preventDefault();
        const row = txtEl.closest('.qclog-row');
        const lvl = row ? String(row.getAttribute('data-qclog-lvl') || 'log') : 'log';
        const title = _buildContextTitle(txtEl, LEVEL_LABEL[lvl] || 'LOG');
        _openKV(txtEl, txtEl.textContent || '', { title: title });
        return;
      }

      const errOrMsg = target.closest('.qsc-err-pre, .qal-msg, .qs-log-err, .qs-dr-err');
      if(errOrMsg){
        if(_hasSelection(errOrMsg)) return;
        if(target.closest('button, a, input, select, textarea')) return;
        e.preventDefault();
        const title = errOrMsg.getAttribute('data-qkv-title') || _tr('al.error_label', 'Error');
        _openKV(errOrMsg, errOrMsg.textContent || '', { title: title });
        return;
      }
    });

    document.addEventListener('keydown', function(e){
      if(e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target;
      if(!target || !target.classList || !target.classList.contains('qclog-jt-head')) return;
      e.preventDefault();
      e.stopPropagation();
      _openJsonPreviewKV(target);
    });

    document.addEventListener('scroll', function(e){
      if(!window.QKVOverlay || typeof window.QKVOverlay.isOpen !== 'function' || !window.QKVOverlay.isOpen()) return;
      const scroller = e.target;
      if(!scroller || !scroller.contains || scroller === document || scroller === document.documentElement) return;
      const anchor = typeof window.QKVOverlay.anchor === 'function' ? window.QKVOverlay.anchor() : null;
      if(anchor && scroller.contains(anchor) && scroller.matches &&
         scroller.matches('.qal-scroll, #qsLogList, .qs-dr-body, .qs-log-console, .qs-dr-console, .qsc-term')){
        window.QKVOverlay.close(true);
      }
    }, { capture: true, passive: true });
  }

  _bindGlobalDelegation();

  return {
    parseLogLevel: parseLogLevel,
    normalizeLogEntries: normalizeLogEntries,
    splitLogSegments: splitLogSegments,
    renderLogsHTML: renderLogsHTML,
    _renderPreviewHTML: _renderPreviewHTML,
    _treeStoreSize: function(){ return _treeStore.size; }
  };
})();

function formatScriptLogBlockCopy(entry, includeHeader){
  if(!entry) return '';
  const parts = [];
  if(includeHeader){
    const name = String(entry.ruleName || '').trim() || QI18N.t('al.script_unnamed');
    const headBits = [name];
    if(entry.action) headBits.push(String(entry.action));
    if(entry.durationMs != null && entry.durationMs !== '' && Number.isFinite(Number(entry.durationMs))){
      headBits.push(Number(entry.durationMs) + 'ms');
    }
    parts.push('[' + headBits.join(' | ') + ']');
  }
  if(Array.isArray(entry.logs) && entry.logs.length){
    parts.push(entry.logs.map(l => String(l == null ? '' : l)).join('\n'));
  }
  if(entry.error){
    parts.push(String(entry.error));
  }
  return parts.join('\n');
}

function formatConsoleCopyAll(f, side){
  const data = (typeof flowConsoleData === 'function')
    ? flowConsoleData(f, side)
    : { alerts: (typeof flowAlertsBySide === 'function') ? flowAlertsBySide(f, side) : [], scriptLogs: [] };
  const sections = [];
  const visibleAlerts = (typeof qalVisibleItems === 'function')
    ? qalVisibleItems(f, side).visible.map(x => x.item)
    : (data.alerts || []);
  const alertLines = visibleAlerts.map(it => it && it.raw).filter(Boolean);
  if(alertLines.length) sections.push(alertLines.join('\n'));
  const scriptLogs = data.scriptLogs || [];
  if(scriptLogs.length){
    const needHead = alertLines.length > 0 || scriptLogs.length > 1;
    const blocks = scriptLogs.map(e => formatScriptLogBlockCopy(e, needHead)).filter(Boolean);
    if(blocks.length) sections.push(blocks.join('\n\n'));
  }
  return sections.join('\n\n');
}

// 控制台页签：统一展示单侧运行提醒与脚本输出（支持多级筛选芯片、脚本错误去重、单条/单块/全部复制与快捷跳转）
function renderConsoleTab(f, side){
  const normSide = (side === 'req' || side === 'resp') ? side : 'all';
  const data = (typeof flowConsoleData === 'function')
    ? flowConsoleData(f, normSide)
    : {
        alerts: (typeof flowAlertsBySide === 'function')
          ? flowAlertsBySide(f, normSide)
          : ((f && Array.isArray(f.notes)) ? f.notes.map(n => ({ raw: String(n || ''), side: 'resp', level: 'warn', category: 'other', action: '' })).filter(it => it.raw) : []),
        scriptLogs: (typeof flowScriptLogsBySide === 'function') ? flowScriptLogsBySide(f, normSide) : []
      };
  const { items, activeLvl, visible } = qalVisibleItems(f, normSide);
  const scriptLogs = data.scriptLogs || [];
  if(!items.length && !scriptLogs.length) return renderTrailerTab([], QI18N.t('dbt.no_console'));

  let nAlertErr = 0, nAlertWarn = 0, nAlertInfo = 0;
  for(let i = 0; i < items.length; i++){
    if(items[i].level === 'err') nAlertErr++;
    else if(items[i].level === 'warn') nAlertWarn++;
    else nAlertInfo++;
  }
  let nErr = nAlertErr, nWarn = nAlertWarn, nInfo = nAlertInfo;
  for(let i = 0; i < scriptLogs.length; i++){
    const e = scriptLogs[i];
    if(e.action === 'error' || !!e.error) nErr++;
    else if(Array.isArray(e.logs)){
      let hasErrLine = false, hasWarnLine = false;
      for(let j = 0; j < e.logs.length; j++){
        const lv = typeof flowScriptLogLineLevel === 'function' ? flowScriptLogLineLevel(e.logs[j]) : '';
        if(lv === 'err'){ hasErrLine = true; break; }
        if(lv === 'warn') hasWarnLine = true;
      }
      if(hasErrLine) nErr++;
      else if(hasWarnLine) nWarn++;
    }
  }
  const alertKindCount = (nAlertErr ? 1 : 0) + (nAlertWarn ? 1 : 0) + (nAlertInfo ? 1 : 0);
  let summaryHtml = '';
  if(alertKindCount >= 2){
    const chip = (lvl, label, count) =>
      `<button type="button" class="qal-chip lvl-${lvl}${activeLvl === lvl ? ' is-active' : ''}" data-qal-filter="${esc(normSide)}:${lvl}" aria-pressed="${activeLvl === lvl ? 'true' : 'false'}">${esc(label)} <span class="qal-chip-num">${count}</span></button>`;
    const chips = [chip('all', QI18N.t('al.filter_all'), items.length)];
    if(nAlertErr) chips.push(chip('err', QI18N.t('al.lvl_err'), nAlertErr));
    if(nAlertWarn) chips.push(chip('warn', QI18N.t('al.lvl_warn'), nAlertWarn));
    if(nAlertInfo) chips.push(chip('info', QI18N.t('al.lvl_info'), nAlertInfo));
    summaryHtml = chips.join('') + (scriptLogs.length
      ? `<span class="qal-sep">·</span><span class="qal-total">${esc(QI18N.t('al.head_scripts', { n: scriptLogs.length }))}</span>`
      : '');
  } else {
    const statParts = [];
    if(nErr) statParts.push(`<span class="qal-stat err">${esc(QI18N.t('al.lvl_err'))} ${nErr}</span>`);
    if(nWarn) statParts.push(`<span class="qal-stat warn">${esc(QI18N.t('al.lvl_warn'))} ${nWarn}</span>`);
    if(nInfo) statParts.push(`<span class="qal-stat info">${esc(QI18N.t('al.lvl_info'))} ${nInfo}</span>`);
    let totalLabel = '';
    if(items.length && scriptLogs.length){
      totalLabel = QI18N.t('al.head_alerts_scripts', { a: items.length, s: scriptLogs.length });
    } else if(scriptLogs.length){
      totalLabel = QI18N.t('al.head_scripts', { n: scriptLogs.length });
    } else {
      totalLabel = QI18N.t('al.head_total', { n: items.length });
    }
    summaryHtml = `<span class="qal-total">${esc(totalLabel)}</span>` +
      (statParts.length ? `<span class="qal-sep">·</span>${statParts.join('<span class="qal-sep">·</span>')}` : '');
  }

  const iconByLvl = { err: 'ic_state_error', warn: 'ic_warning', info: 'ic_state_info' };
  const lvlKey = { err: 'al.lvl_err', warn: 'al.lvl_warn', info: 'al.lvl_info' };
  const catKey = {
    proxy: 'al.cat_proxy',
    network: 'al.cat_network',
    tls: 'al.cat_tls',
    script: 'al.cat_script',
    body: 'al.cat_body',
    breakpoint: 'al.cat_breakpoint',
    throttle: 'al.cat_throttle',
    ws: 'al.cat_ws',
    other: 'al.cat_other'
  };
  const actMeta = {
    upstream: { icon: 'ic_upstream_plane_on', key: 'al.act_upstream' },
    tunBypass: { icon: 'ic_action_settings', key: 'al.act_tun_bypass' },
    scripts: { icon: 'ic_capture_script', key: 'al.act_scripts' }
  };

  const cards = visible.map(function(entry){
    const it = entry.item;
    const origIdx = entry.origIdx;
    const lvl = it.level === 'err' ? 'err' : (it.level === 'info' ? 'info' : 'warn');
    const ico = qSvg(iconByLvl[lvl], 'qal-ico-svg');
    const lvlLabel = QI18N.t(lvlKey[lvl]);
    const catLabel = QI18N.t(catKey[it.category] || 'al.cat_other');
    const titleText = QI18N.t('al.card_title', { cat: catLabel, lvl: lvlLabel });
    let actHtml = '';
    const am = it.action && actMeta[it.action];
    if(am){
      actHtml = `<div class="qal-foot"><button type="button" class="btn sm qal-act-btn" data-qal-act="${esc(it.action)}">${qSvg(am.icon, 'qal-act-ico')}<span>${esc(QI18N.t(am.key))}</span><span class="qal-act-arrow" aria-hidden="true">→</span></button></div>`;
    }
    return `<article class="qal-card lvl-${lvl}">` +
      `<div class="qal-card-head">` +
        `<div class="qal-head-left">` +
          `<span class="qal-ico" aria-hidden="true">${ico}</span>` +
          `<span class="qal-title">${esc(titleText)}</span>` +
        `</div>` +
        `<button type="button" class="qicon sm qal-copy-btn" data-qal-copy="${esc(normSide)}:${origIdx}" data-tip="${esc(QI18N.t('common.copy'))}" data-tip-always="1" aria-label="${esc(QI18N.t('common.copy'))}">${qSvg('ic_action_copy')}</button>` +
      `</div>` +
      `<div class="qal-msg" data-qkv-title="${esc(catLabel + ' · ' + lvlLabel)}">${formatAlertMsgHtml(it.raw)}</div>` +
      actHtml +
    `</article>`;
  }).join('');

  const copyAllHtml = (visible.length + scriptLogs.length) > 1
    ? `<button type="button" class="btn sm ghost qal-copy-all-btn" data-qal-copy-all="${esc(normSide)}">${qSvg('ic_action_copy')}<span>${esc(QI18N.t('al.copy_all'))}</span></button>`
    : '';

  const scriptActKey = {
    modified: 'al.act_modified',
    mock: 'al.act_mock',
    killed: 'al.act_killed',
    noop: 'al.act_noop',
    error: 'al.act_error'
  };
  const scriptBlocks = scriptLogs.map(function(e, idx){
    const rawAct = String(e.action || (e.error ? 'error' : 'noop')).toLowerCase();
    const actCls = scriptActKey[rawAct] ? rawAct : (e.error ? 'error' : 'noop');
    const actLabel = QI18N.t(scriptActKey[actCls]);
    const ruleName = String(e.ruleName || '').trim() || QI18N.t('al.script_unnamed');
    const ruleId = String(e.ruleId || '').trim();
    const hasDur = e.durationMs != null && e.durationMs !== '' && Number.isFinite(Number(e.durationMs));
    const durHtml = hasDur ? `<span class="qsc-dur">${esc(Number(e.durationMs) + 'ms')}</span>` : '';
    const openBtn = ruleId
      ? `<button type="button" class="btn sm ghost qsc-btn" data-qsc-open="${esc(ruleId)}" data-qsc-name="${esc(e.ruleName || '')}">${qSvg('ic_capture_script', 'qsc-btn-ico')}<span>${esc(QI18N.t('al.open_script'))}</span></button>`
      : '';
    const copyBtn = `<button type="button" class="btn sm ghost qsc-btn" data-qsc-copy="${esc(normSide)}:${idx}" data-tip="${esc(QI18N.t('common.copy'))}" data-tip-always="1" aria-label="${esc(QI18N.t('common.copy'))}">${qSvg('ic_action_copy', 'qsc-btn-ico')}<span>${esc(QI18N.t('common.copy'))}</span></button>`;

    let termHtml = '';
    if(Array.isArray(e.logs) && e.logs.length){
      const logsHtml = window.QConsoleLogView.renderLogsHTML(e.logs, { source: ruleName });
      if(logsHtml) termHtml = `<div class="qsc-term" role="log">${logsHtml}</div>`;
    }
    let errHtml = '';
    if(e.error){
      errHtml = `<div class="qsc-err-box">` +
        `<div class="qsc-err-head">${qSvg('ic_state_error', 'qsc-err-ico')}<span>${esc(QI18N.t('al.error_label'))}</span></div>` +
        `<pre class="qsc-err-pre" data-qkv-title="${esc(ruleName + ' · ' + QI18N.t('al.error_label'))}">${esc(String(e.error))}</pre>` +
      `</div>`;
    }
    const isErr = actCls === 'error' || !!e.error;
    return `<section class="qsc-card act-${actCls}${isErr ? ' is-err' : ''}">` +
      `<header class="qsc-head">` +
        `<div class="qsc-meta">` +
          `<span class="qsc-ico" aria-hidden="true">${qSvg('ic_capture_script', 'qsc-ico-svg')}</span>` +
          `<span class="qsc-name" title="${esc(ruleName)}">${esc(ruleName)}</span>` +
          `<span class="qsc-badge act-${actCls}">${esc(actLabel)}</span>` +
          durHtml +
        `</div>` +
        `<div class="qsc-acts">${openBtn}${copyBtn}</div>` +
      `</header>` +
      `<div class="qsc-body">${termHtml}${errHtml}</div>` +
    `</section>`;
  }).join('');

  const showSecHeaders = visible.length > 0 && scriptLogs.length > 0;
  let bodySections = '';
  if(visible.length){
    bodySections += (showSecHeaders
      ? `<div class="qcon-sec-head"><span class="qcon-sec-title">${esc(QI18N.t('al.sec_alerts'))}</span><span class="qcon-sec-cnt">${visible.length}</span></div>`
      : '') + `<div class="qal-list">${cards}</div>`;
  }
  if(scriptLogs.length){
    bodySections += (showSecHeaders
      ? `<div class="qcon-sec-head"><span class="qcon-sec-title">${esc(QI18N.t('al.sec_script'))}</span><span class="qcon-sec-cnt">${scriptLogs.length}</span></div>`
      : '') + `<div class="qsc-list">${scriptBlocks}</div>`;
  }

  return `<div class="qal-root">` +
    `<div class="qal-head">` +
      `<div class="qal-summary">${summaryHtml}</div>` +
      (copyAllHtml ? `<div class="qal-head-tools">${copyAllHtml}</div>` : '') +
    `</div>` +
    `<div class="qal-scroll">${bodySections}</div>` +
  `</div>`;
}
// ：备注页签已从请求/响应面板移除 —— 写/改备注只走列表右键「添加备注」与「备注」列。
function renderTrailerTab(list, emptyText){
  if(!list || !list.length) return `<div class="det-scroll"><div class="empty-hdr">${esc(emptyText)}</div></div>`;
  return `<div class="det-scroll">${renderHeaderTable(list)}</div>`;
}

// 组装「原始」视图文本：状态行 + 头 + 空行 + body
// 组装「原始」视图文本：默认响应报文；isReq=true 时组装请求报文
function statusReasonText(code, text){
  const s = String(text || '').trim();
  if(!s) return '';
  const n = Number(code);
  if(n > 0){
    const p = String(n);
    if(s === p) return '';
    if(s.startsWith(p) && /\s/.test(s.charAt(p.length))){
      return s.slice(p.length).trim();
    }
  }
  return s;
}
function buildRawText(f, isReq){
  if(isReq){
    const proto = f.protocol || 'HTTP/1.1';
    const first = `${f.method} ${f.path || pathOf(f.url)} ${proto}`;
    const hdrs = (f.reqHeaders || []).map(h => `${h[0]}: ${h[1]}`).join('\n');
    const body = f.reqBody || '';
    return first + '\n' + (hdrs ? hdrs + '\n' : '') + '\n' + body;
  }
  const proto = f.protocol || 'HTTP/1.1';
  const head = `${proto} ${f.statusCode} ${statusReasonText(f.statusCode, f.statusText)}`.trimEnd();
  const hdrs = (f.respHeaders || []).map(h => `${h[0]}: ${h[1]}`).join('\n');
  const body = f.respBody || '';
  return head + '\n' + (hdrs ? hdrs + '\n' : '') + '\n' + body;
}

// 原始页逐行渲染的行数闸门：10MB 级正文退回单 <pre>（否则几十万 DOM 节点）。
// 使用零分配 indexOf 扫描替代 s.match(/\n/g)，避免在 MB 级正文上分配数万元素数组。
function qhlRawLineCount(body){
  const s = String(body == null ? '' : body);
  if(s.length === 0) return 0;
  let n = 1, pos = 0;
  while((pos = s.indexOf('\n', pos)) >= 0){ n++; pos++; }
  return n;
}

// 渲染响应区主体：respTab=headers → 响应头表格；respTab=raw → 原始；respTab=body → JSON/Raw/Hex
// ==================== 响应体「图片」视图 ====================
// 为什么单独一个视图：图片是二进制，塞进 JSON/Raw 只有乱码。
// 数据来自后端额外下发的 respBodyBase64 —— RespBody 走 JSON 序列化时
// 无效 UTF-8 会被替换成 U+FFFD，直接用会把像素改坏。
// 见 SPEC/ref §10
// `JSON | Tree | Raw | Hex`（**有 `Raw`** ✓），图片响应为 `Image | Hex` ✓；只**请求体**才是 `Text | Hex` —— **两侧本就不同**，不该统一 ✗。
const RESP_VIEW_LABEL = { image:'Image', text:'Text', json:'JSON', tree:'Tree', raw:'Raw', hex:'Hex', get decoded(){ return QI18N.t('dbt.view_decoded'); }, urlencode:'Urlencode', multiparts:'Multiparts' };

// 是否是可预览的图片响应：**按 Content-Type 判定**。
// 为什么不要求 respBodyBase64：304 / 正文被裁 / 未落盘时也要保留 Image 页签，
// 由查看器给出「为什么没有字节」的可执行说明，而不是让页签凭空消失。
function hasRespImage(f){
  if(!f || f.pending) return false;
  const ct = f.respContentType || headerVal(f.respHeaders, 'content-type') || '';
  return /^\s*image\//i.test(ct);
}

// 只取请求体前 n 字节用于魔数嗅探，避免全量解码 base64 / UTF-8。
function reqFirstBytes(f, n){
  if(!f) return null;
  if(f._reqBytes instanceof Uint8Array) return f._reqBytes.subarray(0, n || 16);
  const b64 = f.reqBodyBase64 || f.reqBodyRaw;
  if(b64) return firstBytes(b64, n || 16);
  const txt = f.reqBody || '';
  if(!txt) return null;
  try{ return new TextEncoder().encode(txt.slice(0, n || 16)); }catch(e){ return null; }
}
// 请求体是否是图片：优先 Content-Type；缺失/错误时依次检查轻嗅探提示与前 16 字节魔数。
function hasReqImage(f){
  if(!f || f.pending) return false;
  const ct = String(f.reqContentType || headerVal(f.reqHeaders, 'content-type') || '');
  if(/^\s*image\//i.test(ct)) return true;
  if(f.reqBodySniff === 'image') return true;
  return looksLikeImageBytes(reqFirstBytes(f, 16));
}
function looksLikeImageBytes(b){
  if(!b || b.length < 4) return false;
  if(b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  if(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;                 // JPEG
  if(b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true; // GIF
  if(b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
     b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return true; // WEBP
  if(b[0] === 0x42 && b[1] === 0x4d) return true;                                  // BMP
  if(b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return true; // ICO
  return false;
}
function reqImageSub(f){
  const ct = String(headerVal(f.reqHeaders, 'content-type') || '');
  return (ct.split('/')[1] || '').split(';')[0].trim().toLowerCase();
}
function reqImageMime(f){
  const ct = String(f.reqContentType || headerVal(f.reqHeaders, 'content-type') || '').split(';')[0].trim();
  if(/^image\//i.test(ct)) return ct;
  const b = reqFirstBytes(f, 16);
  if(b && b.length > 3){
    if(b[0] === 0x89 && b[1] === 0x50) return 'image/png';
    if(b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if(b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
    if(b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    if(b.length > 12 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  }
  return 'image/png';
}
function isBinaryReqBody(f){
  if(typeof isForceTextEnabled === 'function' && isForceTextEnabled(f, 'req')) return false;
  const ct = headerVal(f.reqHeaders, 'content-type') || '';
  const sample = (f && f._reqBytes instanceof Uint8Array) ? f._reqBytes.subarray(0, 8192) : firstBytes(f.reqBodyRaw || f.reqBodyBase64, 8192);
  const cls = classifyBody(f.reqBody || '', sample, ct, f.url);
  return cls.kind === 'binary';
}
// 详情请求始终携带 ?lite=1：后端对 ≤64KB 内存 UTF-8 文本直接内联，
// 对 >64KB、图片/二进制、历史批次与断点快照剥离，统一经 /body/decoded（支持 ?maxBytes= 预览）按需拉取。
const REQ_LITE_MIN = 0;
function bodyLiteWanted(f){
  return !!f;
}

// ---------- 正文有界 LRU 缓存（16MB 硬顶，按 flowKey|side 隔离） ----------
const DET_BODY_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const _detBodyCache = new Map();
let _detBodyCacheBytes = 0;

function _detBodyKeyOf(f, side){
  if(!f || !f.id) return '';
  return flowRefKey(f.id, flowSource(f)) + '|' + side;
}
function _detBodyEntrySize(e){
  if(!e) return 0;
  if(e.size > 0) return e.size;
  return (e.bytes ? e.bytes.byteLength : 0) + (e.text ? e.text.length : 0);
}
function detBodyCacheGet(f, side){
  const k = _detBodyKeyOf(f, side);
  if(!k || !_detBodyCache.has(k)) return null;
  const v = _detBodyCache.get(k);
  _detBodyCache.delete(k);
  _detBodyCache.set(k, v);
  return v;
}
function detBodyCachePut(f, side, entry){
  const k = _detBodyKeyOf(f, side);
  if(!k || !entry) return;
  const sz = _detBodyEntrySize(entry);
  if(sz > DET_BODY_CACHE_MAX_BYTES) return;
  const existing = _detBodyCache.get(k);
  if(existing && !existing.preview && entry.preview) return;
  if(existing){
    _detBodyCacheBytes -= _detBodyEntrySize(existing);
    _detBodyCache.delete(k);
  }
  entry.size = sz;
  _detBodyCache.set(k, entry);
  _detBodyCacheBytes += sz;
  while(_detBodyCacheBytes > DET_BODY_CACHE_MAX_BYTES && _detBodyCache.size > 0){
    const oldestKey = _detBodyCache.keys().next().value;
    if(oldestKey === undefined) break;
    const oldVal = _detBodyCache.get(oldestKey);
    _detBodyCacheBytes -= _detBodyEntrySize(oldVal);
    _detBodyCache.delete(oldestKey);
  }
}
function detBodyCacheClear(){
  _detBodyCache.clear();
  _detBodyCacheBytes = 0;
}
function _applyBodyCacheEntry(f, side, entry){
  if(!f || !entry) return false;
  const isPreview = !!entry.preview;
  if(side === 'req'){
    const isMp = !!entry.isMp || /multipart\//i.test(entry.ct || '');
    const forceReq = typeof isForceTextEnabled === 'function' && isForceTextEnabled(f, 'req');
    const isBin = !!entry.isBin || BINARY_CT_RE.test(entry.ct || '') || (entry.bytes && (looksLikeImageBytes(entry.bytes.subarray(0, 16)) || !!binReasonFromBytes(entry.bytes, entry.ct || '')));
    if(!isPreview && entry.bytes instanceof Uint8Array) f._reqBytes = entry.bytes;
    if(entry.text != null){
      f.reqBody = entry.text;
    } else if((!isMp && !isBin || forceReq) && entry.bytes instanceof Uint8Array){
      f.reqBody = decodeBodyBytes(entry.bytes, entry.ct || '');
      if(!forceReq){
        entry.text = f.reqBody;
        entry.isBin = false;
        entry.isMp = false;
      }
    }
    if(!isPreview && !f.reqBodySize && entry.bytes) f.reqBodySize = entry.bytes.byteLength;
    entry.rawOnly = false;
    if(isPreview){
      f._reqBodyPreview = true;
      f._reqBodyPreviewTotal = Number(entry.previewTotal || f.reqBodySize || 0);
      f._reqBodyLoaded = false;
    } else {
      f._reqBodyPreview = false;
      f._reqBodyLoaded = true;
      f._largeReqRawLoaded = true;
    }
    f._reqBodyLoadErr = '';
    f._planReq = null; f._qdPlanReq = null; f._mpPartsReq = null;
    return true;
  }
  if(side === 'resp'){
    const isMp = !!entry.isMp || /multipart\//i.test(entry.ct || '');
    const forceResp = typeof isForceTextEnabled === 'function' && isForceTextEnabled(f, 'resp');
    const isBin = !!entry.isBin || BINARY_CT_RE.test(entry.ct || '') || (entry.bytes && !!binReasonFromBytes(entry.bytes, entry.ct || ''));
    if(!isPreview && entry.bytes instanceof Uint8Array){
      f._respBytes = entry.bytes;
      f._respBytesLoaded = true;
    }
    if(entry.text != null){
      f.respBody = entry.text;
    } else if((!isBin || forceResp) && entry.bytes instanceof Uint8Array){
      f.respBody = decodeBodyBytes(entry.bytes, entry.ct || '');
      if(!forceResp){
        entry.text = f.respBody;
        entry.isBin = false;
        entry.isMp = isMp;
      }
    }
    if(!isPreview && !f.respBodySize && entry.bytes) f.respBodySize = entry.bytes.byteLength;
    entry.rawOnly = false;
    if(isPreview){
      f._respBodyPreview = true;
      f._respBodyPreviewTotal = Number(entry.previewTotal || f.respBodySize || f.respSize || 0);
      f._respBodyLoaded = false;
    } else {
      f._respBodyPreview = false;
      f._respBodyLoaded = true;
      f._largeBodyLoaded = true;
      f._largeRawLoaded = true;
    }
    f._respBodyLoadErr = '';
    f._planResp = null; f._qdPlanResp = null;
    return true;
  }
  const snap = side === 'orig' ? f.respOrig : (side === 'draft' ? f.respDraft : null);
  if(!snap) return false;
  if(entry.bytes instanceof Uint8Array) snap._bytes = entry.bytes;
  if(entry.text != null){
    snap.body = entry.text;
  } else if(!entry.isBin && entry.bytes instanceof Uint8Array){
    snap.body = decodeBodyBytes(entry.bytes, entry.ct || '');
    entry.text = snap.body;
  }
  if(!snap.bodySize && entry.bytes) snap.bodySize = entry.bytes.byteLength;
  entry.rawOnly = false;
  snap._bodyLoaded = true;
  snap._bodyLoadErr = '';
  return true;
}
function detHydrateCachedBody(f){
  if(!f || !f.id) return f;
  if(isReqBodyLite(f)){
    const e = detBodyCacheGet(f, 'req');
    if(e && !e.rawOnly) _applyBodyCacheEntry(f, 'req', e);
  }
  if(isRespBodyLite(f)){
    const e = detBodyCacheGet(f, 'resp');
    if(e && !e.rawOnly) _applyBodyCacheEntry(f, 'resp', e);
  }
  if(f.respOrig && f.respOrig.bodyLite && !f.respOrig._bodyLoaded){
    const e = detBodyCacheGet(f, 'orig');
    if(e) _applyBodyCacheEntry(f, 'orig', e);
  }
  if(f.respDraft && f.respDraft.bodyLite && !f.respDraft._bodyLoaded){
    const e = detBodyCacheGet(f, 'draft');
    if(e) _applyBodyCacheEntry(f, 'draft', e);
  }
  return f;
}

// ---------- 按会话中断在途正文拉取（AbortController + 120ms 快速连切停稳保护） ----------
const BODY_SETTLE_DEBOUNCE_MS = 120;
const _bodyFetchCtls = { req: null, resp: null, orig: null, draft: null };
const _bodyInFlight = { req: null, resp: null, orig: null, draft: null };
const _bodySettleTimers = { req: null, resp: null };

function _cancelBodySettle(side, keepFlowKey){
  const rec = _bodySettleTimers[side];
  if(!rec) return;
  if(keepFlowKey && rec.flowKey === keepFlowKey) return;
  clearTimeout(rec.timer);
  _bodySettleTimers[side] = null;
  if(typeof rec.resolve === 'function') rec.resolve(false);
}

function _waitBodySettle(side, fk, signal){
  return new Promise(resolve => {
    _cancelBodySettle(side, '');
    if(signal && signal.aborted){ resolve(false); return; }
    const onAbort = () => {
      _cancelBodySettle(side, '');
    };
    if(signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      if(signal) signal.removeEventListener('abort', onAbort);
      if(_bodySettleTimers[side] && _bodySettleTimers[side].timer === timer){
        _bodySettleTimers[side] = null;
      }
      resolve(!(signal && signal.aborted));
    }, BODY_SETTLE_DEBOUNCE_MS);
    _bodySettleTimers[side] = { flowKey: fk, timer, resolve };
  });
}

function abortDetailBodyFetches(keepFlowKey){
  const keep = keepFlowKey ? String(keepFlowKey) : '';
  _cancelBodySettle('req', keep);
  _cancelBodySettle('resp', keep);
  ['req', 'resp', 'orig', 'draft'].forEach(side => {
    const rec = _bodyFetchCtls[side];
    if(rec && rec.flowKey !== keep){
      try{ rec.ctl.abort(); }catch(_e){}
      _bodyFetchCtls[side] = null;
      _bodyInFlight[side] = null;
    }
  });
}
function _isAbortErr(e){
  return !!(e && (e.name === 'AbortError' || e.code === 20));
}

function isReqBodyPreview(f){
  return !!(f && f._reqBodyPreview && !f._reqBodyLoaded);
}
function isRespBodyPreview(f){
  return !!(f && f._respBodyPreview && !f._respBodyLoaded);
}
function isReqBodyLite(f){
  if(!f || f._reqBodyLoaded) return false;
  // 防御性短路：WS 升级、无字节隧道与仅剩省略标记的请求均无可拉取 HTTP 正文，避免对 /body/decoded 空打 404。
  if(f.isWebSocket) return false;
  if((f.tunnel || f.reqBodyOmitted) && !f.reqBodyFile && !f.reqBody && !f.reqBodyBase64 && !f.reqBodyRaw && !Number(f.reqBodyKept || 0)) return false;
  if(typeof f.reqBodyLite === 'boolean') return f.reqBodyLite;
  return !!(f.bodyLite && !f.reqBody && !f._reqBytes && !f.reqBodyBase64 && !f.reqBodyRaw && Number(f.reqBodySize || 0) > 0);
}
function isRespBodyLite(f){
  if(!f || f._respBodyLoaded) return false;
  if(f.isWebSocket || Number(f.statusCode) === 101) return false;
  if((f.tunnel || f.respBodyOmitted) && !f.respBodyFile && !f.respBody && !f.respBodyBase64 && !Number(f.respBodyKept || 0)) return false;
  if(typeof f.respBodyLite === 'boolean') return f.respBodyLite;
  return !!(f.bodyLite && !f.respBody && !f._respBytes && !f.respBodyBase64 && Number(f.respBodySize || 0) > 0);
}

// 把被 ?lite=1 剥离的请求体按需拉回来；支持 ?maxBytes= 首段预览与快速连切 120ms 停稳防抖。
async function ensureReqBodyRaw(f, opts){
  opts = opts || {};
  const wantPreview = !!opts.preview && !opts.full;
  const wantFull = !!opts.full;
  if(!f) return f;
  if(!isReqBodyLite(f) && !wantFull) return f;
  if(!opts.force){
    const hit = detBodyCacheGet(f, 'req');
    if(hit && (!wantFull || !hit.preview)){
      _applyBodyCacheEntry(f, 'req', hit);
      if(typeof syncLoadedBodyToCache === 'function') syncLoadedBodyToCache(f, 'req');
      return f;
    }
  }
  const fk = flowRefKey(f.id, flowSource(f));
  if(_bodyInFlight.req && _bodyInFlight.req.flowKey === fk && !opts.force && (!wantFull || !_bodyInFlight.req.preview)){
    return _bodyInFlight.req.promise.then(() => {
      const hit = detBodyCacheGet(f, 'req');
      if(hit && (!wantFull || !hit.preview)) _applyBodyCacheEntry(f, 'req', hit);
      return f;
    });
  }
  if(f._reqBodyPromise && !opts.force && !wantFull) return f._reqBodyPromise;
  if(_bodyFetchCtls.req){ try{ _bodyFetchCtls.req.ctl.abort(); }catch(_e){} _bodyFetchCtls.req = null; }
  const ctl = new AbortController();
  _bodyFetchCtls.req = { flowKey: fk, ctl };
  f._reqBodyLoading = true;
  f._reqBodyLoadErr = '';
  const needSettle = !!opts.settle && !opts.force && !opts.immediate && !!window._detRapidSwitch;
  const maxBytes = wantPreview ? (Number(opts.maxBytes) || (typeof LARGE_PREVIEW_BYTES === 'number' ? LARGE_PREVIEW_BYTES : 65536)) : 0;
  const p = (async () => {
    try{
      if(needSettle){
        const ok = await _waitBodySettle('req', fk, ctl.signal);
        if(!ok || ctl.signal.aborted) return f;
      }
      const url = flowApiBase(f.id, flowSource(f)) + '/body/decoded?side=req' + (maxBytes > 0 ? ('&maxBytes=' + maxBytes) : '');
      const r = await coreFetch(url, { signal: ctl.signal });
      if(!r.ok){ const d = await r.json().catch(()=>({})); throw new Error((d && d.error) || ('HTTP ' + r.status)); }
      const buf = new Uint8Array(await r.arrayBuffer());
      const isPrev = maxBytes > 0 && r.headers.get('X-Qing-Body-Preview') === '1';
      const prevTotal = Number(r.headers.get('X-Qing-Body-Total') || f.reqBodySize || buf.byteLength);
      const ct = String(r.headers.get('Content-Type') || f.reqContentType || headerVal(f.reqHeaders, 'content-type') || '').toLowerCase();
      const isMp = /multipart\//i.test(ct);
      const isBin = BINARY_CT_RE.test(ct) || looksLikeImageBytes(buf.subarray(0, 16)) || !!binReasonFromBytes(buf, ct);
      const forceText = !!opts.forceText || (typeof isForceTextEnabled === 'function' && isForceTextEnabled(f, 'req'));
      const txt = ((!isMp && !isBin) || forceText) ? decodeBodyBytes(buf, ct) : null;
      const entry = { bytes: buf, text: (!isBin ? txt : null), size: buf.byteLength, ct, isBin, isMp, preview: isPrev, previewTotal: prevTotal };
      detBodyCachePut(f, 'req', entry);
      _applyBodyCacheEntry(f, 'req', entry);
      if(forceText && txt != null) f.reqBody = txt;
      return f;
    } catch(e){
      if(_isAbortErr(e)) return f;
      f._reqBodyLoadErr = (e && e.message) ? e.message : String(e);
      throw e;
    } finally {
      if(_bodyFetchCtls.req && _bodyFetchCtls.req.ctl === ctl) _bodyFetchCtls.req = null;
      if(_bodyInFlight.req && _bodyInFlight.req.promise === p) _bodyInFlight.req = null;
      f._reqBodyLoading = false;
      f._reqBodyPromise = null;
      if(typeof syncLoadedBodyToCache === 'function') syncLoadedBodyToCache(f, 'req');
    }
  })();
  f._reqBodyPromise = p;
  _bodyInFlight.req = { flowKey: fk, promise: p, preview: wantPreview };
  return p;
}

// 把被 ?lite=1 剥离的响应体按需拉回来；支持 ?maxBytes= 首段预览与快速连切 120ms 停稳防抖。
async function ensureRespBodyLoaded(f, opts){
  opts = opts || {};
  if(!f) return f;
  const needBytes = !!opts.needBytes;
  const wantPreview = !!opts.preview && !opts.full && !needBytes;
  const wantFull = !!opts.full;
  if(!isRespBodyLite(f) && !wantFull && (!needBytes || f._respBytes || f.respBodyBase64 || f._respBytesLoaded)) return f;
  if(!opts.force){
    const hit = detBodyCacheGet(f, 'resp');
    if(hit && (!wantFull || !hit.preview) && (!needBytes || !hit.preview)){
      _applyBodyCacheEntry(f, 'resp', hit);
      if(typeof syncLoadedBodyToCache === 'function') syncLoadedBodyToCache(f, 'resp');
      return f;
    }
  }
  const fk = flowRefKey(f.id, flowSource(f));
  if(_bodyInFlight.resp && _bodyInFlight.resp.flowKey === fk && !opts.force && (!wantFull || !_bodyInFlight.resp.preview)){
    return _bodyInFlight.resp.promise.then(() => {
      const hit = detBodyCacheGet(f, 'resp');
      if(hit && (!wantFull || !hit.preview)) _applyBodyCacheEntry(f, 'resp', hit);
      return f;
    });
  }
  if(f._respBodyPromise && !opts.force && !wantFull) return f._respBodyPromise;
  if(_bodyFetchCtls.resp){ try{ _bodyFetchCtls.resp.ctl.abort(); }catch(_e){} _bodyFetchCtls.resp = null; }
  const ctl = new AbortController();
  _bodyFetchCtls.resp = { flowKey: fk, ctl };
  f._respBodyLoading = true;
  f._respBodyLoadErr = '';
  const needSettle = !!opts.settle && !opts.force && !opts.immediate && !!window._detRapidSwitch;
  const maxBytes = wantPreview ? (Number(opts.maxBytes) || (typeof LARGE_PREVIEW_BYTES === 'number' ? LARGE_PREVIEW_BYTES : 65536)) : 0;
  const p = (async () => {
    try{
      if(needSettle){
        const ok = await _waitBodySettle('resp', fk, ctl.signal);
        if(!ok || ctl.signal.aborted) return f;
      }
      const url = flowApiBase(f.id, flowSource(f)) + '/body/decoded' + (maxBytes > 0 ? ('?maxBytes=' + maxBytes) : '');
      const r = await coreFetch(url, { signal: ctl.signal });
      if(!r.ok){ const d = await r.json().catch(()=>({})); throw new Error((d && d.error) || ('HTTP ' + r.status)); }
      const buf = new Uint8Array(await r.arrayBuffer());
      const isPrev = maxBytes > 0 && r.headers.get('X-Qing-Body-Preview') === '1';
      const prevTotal = Number(r.headers.get('X-Qing-Body-Total') || f.respBodySize || f.respSize || buf.byteLength);
      const ct = String(r.headers.get('Content-Type') || f.respContentType || headerVal(f.respHeaders, 'content-type') || '').toLowerCase();
      const isMp = /multipart\//i.test(ct);
      const isBin = BINARY_CT_RE.test(ct) || !!binReasonFromBytes(buf, ct);
      const forceText = !!opts.forceText || (typeof isForceTextEnabled === 'function' && isForceTextEnabled(f, 'resp'));
      const txt = (!isBin || forceText) ? decodeBodyBytes(buf, ct) : null;
      const entry = { bytes: buf, text: (!isBin ? txt : null), size: buf.byteLength, ct, isBin, isMp, preview: isPrev, previewTotal: prevTotal };
      detBodyCachePut(f, 'resp', entry);
      _applyBodyCacheEntry(f, 'resp', entry);
      if(forceText && txt != null) f.respBody = txt;
      return f;
    } catch(e){
      if(_isAbortErr(e)) return f;
      f._respBodyLoadErr = (e && e.message) ? e.message : String(e);
      throw e;
    } finally {
      if(_bodyFetchCtls.resp && _bodyFetchCtls.resp.ctl === ctl) _bodyFetchCtls.resp = null;
      if(_bodyInFlight.resp && _bodyInFlight.resp.promise === p) _bodyInFlight.resp = null;
      f._respBodyLoading = false;
      f._respBodyPromise = null;
      if(typeof syncLoadedBodyToCache === 'function') syncLoadedBodyToCache(f, 'resp');
    }
  })();
  f._respBodyPromise = p;
  _bodyInFlight.resp = { flowKey: fk, promise: p, preview: wantPreview };
  return p;
}

// 按需拉取断点快照（orig / draft）的解码后正文。
async function ensureSnapshotBodyLoaded(f, mode, opts){
  opts = opts || {};
  const side = mode === 'draft' ? 'draft' : 'orig';
  const snap = f ? (side === 'orig' ? f.respOrig : f.respDraft) : null;
  if(!f || !snap) return f;
  if(!snap.bodyLite && snap._bodyLoaded) return f;
  if(!snap.bodyLite && (snap.body || snap.bodyBase64)) { snap._bodyLoaded = true; return f; }
  if(!opts.force){
    const hit = detBodyCacheGet(f, side);
    if(hit){ _applyBodyCacheEntry(f, side, hit); return f; }
  }
  const fk = flowRefKey(f.id, flowSource(f));
  if(snap._bodyPromise && !opts.force) return snap._bodyPromise;
  if(_bodyFetchCtls[side]){ try{ _bodyFetchCtls[side].ctl.abort(); }catch(_e){} _bodyFetchCtls[side] = null; }
  const ctl = new AbortController();
  _bodyFetchCtls[side] = { flowKey: fk, ctl };
  snap._bodyLoading = true;
  snap._bodyLoadErr = '';
  const p = (async () => {
    try{
      const r = await coreFetch(flowApiBase(f.id, flowSource(f)) + '/body/decoded?side=' + side, { signal: ctl.signal });
      if(!r.ok){ const d = await r.json().catch(()=>({})); throw new Error((d && d.error) || ('HTTP ' + r.status)); }
      const buf = new Uint8Array(await r.arrayBuffer());
      const ct = String(r.headers.get('Content-Type') || snap.contentType || headerVal(snap.headers, 'content-type') || '').toLowerCase();
      const isBin = BINARY_CT_RE.test(ct) || !!binReasonFromBytes(buf, ct);
      const txt = !isBin ? decodeBodyBytes(buf, ct) : null;
      const entry = { bytes: buf, text: txt, size: buf.byteLength, ct, isBin, isMp: /multipart\//i.test(ct) };
      detBodyCachePut(f, side, entry);
      _applyBodyCacheEntry(f, side, entry);
      return f;
    } catch(e){
      if(_isAbortErr(e)) return f;
      snap._bodyLoadErr = (e && e.message) ? e.message : String(e);
      throw e;
    } finally {
      if(_bodyFetchCtls[side] && _bodyFetchCtls[side].ctl === ctl) _bodyFetchCtls[side] = null;
      snap._bodyLoading = false;
      snap._bodyPromise = null;
    }
  })();
  snap._bodyPromise = p;
  return p;
}

// ---------- 低耗空闲预热（驻留 ≥250ms、窗口聚焦、无滚动、单并发、≤256KB、仅缓存字节） ----------
const PREFETCH_DWELL_MS = 250;
const PREFETCH_MAX_BYTES = 256 * 1024;
let _prefetchTimer = 0;
let _prefetchIdleId = 0;
let _prefetchCtl = null;
let _prefetchFlowKey = '';
let _prefetchListenersBound = false;

function cancelBodyPrefetch(){
  if(_prefetchTimer){ clearTimeout(_prefetchTimer); _prefetchTimer = 0; }
  if(_prefetchIdleId){
    if(typeof cancelIdleCallback === 'function') cancelIdleCallback(_prefetchIdleId);
    else clearTimeout(_prefetchIdleId);
    _prefetchIdleId = 0;
  }
  if(_prefetchCtl){
    try{ _prefetchCtl.abort(); }catch(_e){}
    _prefetchCtl = null;
  }
  _prefetchFlowKey = '';
}
function _bindPrefetchGuards(){
  if(_prefetchListenersBound) return;
  _prefetchListenersBound = true;
  document.addEventListener('visibilitychange', () => {
    if(document.visibilityState !== 'visible') cancelBodyPrefetch();
  });
  window.addEventListener('blur', () => cancelBodyPrefetch());
  window.addEventListener('wheel', () => cancelBodyPrefetch(), { passive: true });
}
function _runSinglePrefetch(f, fk, queue){
  if(!queue.length) return;
  if(!state.detailOpen || _prefetchFlowKey !== fk) return;
  if(document.visibilityState !== 'visible') return;
  if(typeof document.hasFocus === 'function' && !document.hasFocus()) return;
  const cur = state._detailCache;
  if(!cur || flowRefKey(cur.id, flowSource(cur)) !== fk) return;
  const side = queue.shift();
  if(_bodyFetchCtls[side]) return;
  if(detBodyCacheGet(cur, side)){
    _runSinglePrefetch(cur, fk, queue);
    return;
  }
  const ctl = new AbortController();
  _prefetchCtl = ctl;
  const url = flowApiBase(cur.id, flowSource(cur)) + '/body/decoded' + (side === 'req' ? '?side=req' : '');
  coreFetch(url, { signal: ctl.signal, priority: 'low' })
    .then(r => r.ok ? r.arrayBuffer().then(ab => ({ buf: new Uint8Array(ab), ct: String(r.headers.get('Content-Type') || '').toLowerCase() })) : null)
    .then(res => {
      if(!res || ctl.signal.aborted) return;
      if(res.buf.byteLength <= PREFETCH_MAX_BYTES){
        const entry = { bytes: res.buf, text: null, size: res.buf.byteLength, ct: res.ct, rawOnly: true };
        detBodyCachePut(cur, side, entry);
        // JSON 响应空闲预热 Worker 格式化缓存，切入/切页签时首帧直接挂载多行结果，避免单行→多行跳动。
        const _prefBin = typeof binReasonFromBytes === 'function' && !!binReasonFromBytes(res.buf, res.ct);
        if(!_prefBin && /json/i.test(res.ct) && window.QDetailCM && typeof window.QDetailCM.prewarmJson === 'function' && typeof decodeBodyBytes === 'function'){
          try{
            const txt = decodeBodyBytes(res.buf, res.ct);
            entry.text = txt;
            entry.rawOnly = false;
            window.QDetailCM.prewarmJson(txt);
          }catch(_e){}
        }
      }
      if(_prefetchFlowKey === fk && queue.length){
        _runSinglePrefetch(cur, fk, queue);
      }
    })
    .catch(() => {})
    .finally(() => {
      if(_prefetchCtl === ctl) _prefetchCtl = null;
    });
}
function scheduleBodyPrefetch(f){
  _bindPrefetchGuards();
  cancelBodyPrefetch();
  if(!f || !f.id || f.pending || !state.detailOpen) return;
  if(document.visibilityState !== 'visible') return;
  if(typeof document.hasFocus === 'function' && !document.hasFocus()) return;
  const fk = flowRefKey(f.id, flowSource(f));
  const queue = [];
  const respSz = Number(f.respBodySize || f.respSize || 0);
  if(isRespBodyLite(f) && respSz > 0 && respSz <= PREFETCH_MAX_BYTES && !detBodyCacheGet(f, 'resp')){
    queue.push('resp');
  }
  const reqSz = Number(f.reqBodySize || 0);
  if(isReqBodyLite(f) && reqSz > 0 && reqSz <= PREFETCH_MAX_BYTES && !detBodyCacheGet(f, 'req')){
    queue.push('req');
  }
  if(!queue.length) return;
  _prefetchFlowKey = fk;
  _prefetchTimer = setTimeout(() => {
    _prefetchTimer = 0;
    if(_prefetchFlowKey !== fk) return;
    const kick = () => {
      _prefetchIdleId = 0;
      if(_prefetchFlowKey !== fk) return;
      _runSinglePrefetch(f, fk, queue);
    };
    if(typeof requestIdleCallback === 'function'){
      _prefetchIdleId = requestIdleCallback(kick, { timeout: 600 });
    } else {
      _prefetchIdleId = setTimeout(kick, 80);
    }
  }, PREFETCH_DWELL_MS);
}
// 响应体可用的子视图：图片只给 Image + Hex（对齐参考实现）
function respBodyViews(f){ return respBodyPlan(f).views; }
function currentRespViews(f){
  // 见 SPEC/ref §10
  if(state.respTab === 'raw') return ['text','hex'];
  return (state.respTab === 'body') ? respBodyViews(f) : [];
}
// 当前生效的子视图键（越界时回退到第一个，避免切到图片会话后停在 json）
function currentRespViewKey(f){
  const views = currentRespViews(f);
  if(!views.length) return '';
  if(views.includes(state.respView)) return state.respView;
  state.respView = views[0];
  return views[0];
}
function renderRespViewTabs(f){
  const bar = $('#respSubTabs');
  if(!bar) return;
  bar.querySelectorAll('.viewtab').forEach(el => el.remove());
  const views = currentRespViews(f);
  if(!views.length){
    state.respFindOpen = false;
    const fb0 = $('#respFindBar');
    if(fb0) fb0.classList.remove('show');
    return;
  }
  const cur = currentRespViewKey(f);
  bar.insertAdjacentHTML('afterbegin', views.map(v =>
    `<span class="viewtab ${cur===v?'active':''}" data-view="${v}">${RESP_VIEW_LABEL[v] || v}</span>`).join(''));
  syncViewTabList(bar, '.viewtab', QI18N.t('dbt.resp_content_view'), 'respBody');
  // 注意：这里**不能**沿用旧代码里的 rerender —— 它是 bindDetailViewEvents 的局部函数，
  // 而本函数是全局的（由 syncRespChrome 调用），取不到它（自验实测 ReferenceError）。
  // 用 state._detailCache + renderDetailBody 达到同样效果（后者会重绑所有详情事件）。
  bar.querySelectorAll('.viewtab').forEach(v => {
    v.onclick = () => {
      const restore = document.activeElement === v && v.matches(':focus-visible');
      state.respView = v.dataset.view;
      const cur = state._detailCache;
      if(cur) renderDetailBody(cur);
      if(restore) $('#respSubTabs .viewtab.active')?.focus();
    };
  });
  // ：不再用 inline display 控制输入框——查找条由 #respFindBar.show 统一管；
  // 旧逻辑只在 Hex 下显示，导致「原始/Text」里点查找看不到输入框。
}
