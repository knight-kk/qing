// ==================== 实时流面板（SSE / TCP / WebSocket） ====================
// 由 detail_image_viewer.js 拆分而出，统一承接 /api/flow/{id}/live WebSocket 推送、
// 断线自动回落 GET 轮询与大列表/气泡/事件表虚拟滚动。

function buildFlowLiveWsUrl(flowId, source, kind, after){
  if(typeof WebSocket !== 'function') return '';
  if(typeof isBatchTab === 'function' && isBatchTab()) return '';
  const apiBase = (typeof flowApiBase === 'function')
    ? flowApiBase(flowId, source)
    : ((typeof CORE === 'string' ? CORE : '') + '/api/flow/' + encodeURIComponent(flowId));
  // 仅实时会话 /api/flow/{id} 支持服务端 /live 推送；历史与导入文件标签直接走静态拉取。
  if(!/\/api\/flow\/[^/]+$/.test(apiBase)) return '';
  let httpUrl = apiBase + '/live';
  if(!/^https?:\/\//i.test(httpUrl)){
    if(typeof location !== 'undefined' && /^https?:$/i.test(location.protocol)){
      httpUrl = location.origin + (httpUrl.startsWith('/') ? httpUrl : '/' + httpUrl);
    } else {
      return '';
    }
  }
  const wsUrl = httpUrl.replace(/^http/i, 'ws');
  return `${wsUrl}?kind=${encodeURIComponent(kind)}&after=${Math.max(0, Number(after) || 0)}`;
}

// 建立单条会话实时增量推送通道；连接失败或意外中断时触发 onFallback 回落原轮询。
function openFlowLiveWS(flowId, source, kind, after, opts){
  const url = buildFlowLiveWsUrl(flowId, source, kind, after);
  if(!url) return null;
  let ws = null;
  try{
    ws = new WebSocket(url);
  }catch(_){
    return null;
  }
  let closedByClient = false;
  let gotAnyMsg = false;
  let fellBack = false;
  const fallbackOnce = (reason) => {
    if(closedByClient || fellBack) return;
    fellBack = true;
    if(opts && typeof opts.onFallback === 'function') opts.onFallback(reason, gotAnyMsg);
  };
  ws.onmessage = (ev) => {
    if(closedByClient) return;
    gotAnyMsg = true;
    try{
      const data = JSON.parse(ev.data);
      if(opts && typeof opts.onData === 'function') opts.onData(data);
    }catch(_){}
  };
  ws.onerror = () => {
    try{ ws.close(); }catch(_){}
    fallbackOnce('error');
  };
  ws.onclose = (ev) => {
    if(closedByClient) return;
    // 1000 为服务端确认流已结束后的正常收口；其余状态说明异常断开或尚未收到首包，交由调用方回落。
    if(!gotAnyMsg || (ev && ev.code !== 1000)){
      fallbackOnce('close');
    } else if(opts && typeof opts.onDone === 'function'){
      opts.onDone();
    }
  };
  return {
    close(){
      if(closedByClient) return;
      closedByClient = true;
      try{ ws.close(1000, 'client stop'); }catch(_){}
    },
    isOpen(){
      return !closedByClient && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
    },
  };
}

// ==================== 1. SSE 实时流面板（事件表虚拟滚动 / 原始流 CM6 双视图） ====================
const SSE_VIRT_THRESHOLD = 80;
const SSE_ROW_EST_H = 30;
const SSE_OVERSCAN = 14;
var _ssePanel = null;

function stopSsePoll(){
  if(_ssePanel){
    if(_ssePanel.timer){ clearTimeout(_ssePanel.timer); _ssePanel.timer = 0; }
    if(_ssePanel.liveWs){ _ssePanel.liveWs.close(); _ssePanel.liveWs = null; }
    if(_ssePanel._vRaf){ cancelAnimationFrame(_ssePanel._vRaf); _ssePanel._vRaf = 0; }
  }
  if(window.QDetailCM && typeof QDetailCM.release === 'function'){
    QDetailCM.release('sse-raw');
  }
}

function renderSseTab(f){
  stopSsePoll();
  if(!f) return '<div class="det-scroll"><div class="empty-hdr">' + esc(QI18N.t('di.no_sse_body')) + '</div></div>';
  const fid = f.id;
  const keepMode = (_ssePanel && _ssePanel.flowId === fid) ? _ssePanel.mode : 'events';
  const keepFilter = (_ssePanel && _ssePanel.flowId === fid) ? (_ssePanel.filter || '') : '';
  const keepCs = (_ssePanel && _ssePanel.flowId === fid) ? !!_ssePanel.filterCs : false;
  const keepRe = (_ssePanel && _ssePanel.flowId === fid) ? !!_ssePanel.filterRe : false;
  _ssePanel = {
    flowId: fid,
    source: typeof flowSource === 'function' ? flowSource(f) : '',
    mode: keepMode,
    filter: keepFilter,
    filterCs: keepCs,
    filterRe: keepRe,
    filterCur: 0,
    findCtrl: null,
    events: [],
    open: !!f.pending,
    total: 0,
    dropped: 0,
    timer: 0,
    liveWs: null,
    _rawBody: f.respBody || '',
    _heights: new Map(),
    _openSeqs: new Set(),
    _lastList: [],
    _lastRx: null,
    _lastMatched: 0,
    _vStart: -1,
    _vEnd: -1,
    _vRaf: 0,
  };
  const body = f.respBody || '';
  const html = `
    <div class="sse-wrap" data-sse-flow="${esc(fid)}">
      <div class="sse-bar">
        <span class="sse-badge" id="sseStatusBadge">${esc(QI18N.t('di.loading_sse'))}</span>
        ${QFINDBAR.inlineHTML({ id: 'sseFilterInp', placeholder: QI18N.t('di.filter_sse_ph'), value: keepFilter, cs: keepCs, re: keepRe })}
        <div class="sse-mode-grp">
          <button class="tb ${keepMode==='events'?'on':''}" id="sseModeEvents" type="button">${esc(QI18N.t('di.event_stream'))}</button>
          <button class="tb ${keepMode==='raw'?'on':''}" id="sseModeRaw" type="button">${esc(QI18N.t('di.raw_text'))}</button>
        </div>
      </div>
      <div id="sseContent" class="sse-content"></div>
    </div>`;
  setTimeout(() => mountSsePanel(f, body), 0);
  return html;
}

function mountSsePanel(f, rawBody){
  if(!_ssePanel || _ssePanel.flowId !== f.id) return;
  const host = document.querySelector(`.sse-wrap[data-sse-flow="${CSS.escape(f.id)}"]`);
  if(!host) return;
  const bEv = host.querySelector('#sseModeEvents');
  const bRaw = host.querySelector('#sseModeRaw');
  _ssePanel.findCtrl = QFINDBAR.bindInline(host, {
    debounceMs: 90,
    onChange(st){
      if(!_ssePanel) return;
      _ssePanel.filter = st.q;
      _ssePanel.filterCs = st.cs;
      _ssePanel.filterRe = st.re;
      _ssePanel.filterCur = 0;
      paintSseContent(host, rawBody, true);
    },
    onStep(delta){
      if(!_ssePanel) return;
      const box = host.querySelector('#sseContent');
      if(_ssePanel.mode === 'raw'){
        const cmCtrl = window.QDetailCM && box ? QDetailCM.ctrlOf(box) : null;
        if(cmCtrl){
          const r = cmCtrl.step(delta);
          if(_ssePanel.findCtrl){
            _ssePanel.findCtrl.updateStatus({
              q: _ssePanel.filter, cur: r.cur, hits: r.hits, err: false
            });
          }
          return;
        }
      }
      if(_ssePanel.mode === 'events' && _ssePanel._lastList.length > SSE_VIRT_THRESHOLD && _ssePanel._lastRx){
        const total = _ssePanel._lastList.length;
        const next = (((_ssePanel.filterCur || 0) + delta) % total + total) % total;
        _ssePanel.filterCur = next;
        sseScrollToRowIndex(box, next);
        sseRenderVirtWindow(host, box, true);
        if(_ssePanel.findCtrl){
          _ssePanel.findCtrl.updateStatus({
            q: _ssePanel.filter, cur: _ssePanel.filterCur, hits: total,
            rowMatched: total, rowTotal: _ssePanel.events.length, err: false
          });
        }
        return;
      }
      const hits = box ? box.querySelectorAll('mark.search-mark') : [];
      if(!hits.length) return;
      _ssePanel.filterCur = QFINDBAR.setCurrentHit(hits, (_ssePanel.filterCur || 0) + delta, true);
      if(_ssePanel.findCtrl){
        _ssePanel.findCtrl.updateStatus({
          q: _ssePanel.filter, cur: _ssePanel.filterCur, hits: hits.length,
          rowMatched: _ssePanel._lastMatched, rowTotal: _ssePanel.mode === 'raw' ? 0 : _ssePanel.events.length, err: false
        });
      }
    }
  });
  if(bEv) bEv.addEventListener('click', () => {
    if(!_ssePanel) return;
    _ssePanel.mode = 'events';
    bEv.classList.add('on');
    bRaw && bRaw.classList.remove('on');
    if(window.QDetailCM) QDetailCM.release('sse-raw');
    paintSseContent(host, rawBody, false);
  });
  if(bRaw) bRaw.addEventListener('click', () => {
    if(!_ssePanel) return;
    _ssePanel.mode = 'raw';
    bRaw.classList.add('on');
    bEv && bEv.classList.remove('on');
    paintSseContent(host, rawBody, false);
  });
  startSseStream(f, host, rawBody);
}

function applySsePayload(panel, host, rawBody, d){
  if(_ssePanel !== panel || !document.body.contains(host)) return;
  if(Array.isArray(d.events) && d.events.length){
    const seen = new Set(panel.events.map(e => e.seq));
    const added = d.events.filter(e => !seen.has(e.seq));
    if(added.length) panel.events = panel.events.concat(added);
  }
  panel.open = !!d.open;
  panel.total = d.total || panel.events.length;
  panel.dropped = d.dropped || 0;
  paintSseContent(host, rawBody);
}

function startSseStream(f, host, rawBody){
  if(!_ssePanel || _ssePanel.flowId !== f.id || !document.body.contains(host)) return;
  const panel = _ssePanel;
  const after = panel.events.length ? (panel.events[panel.events.length - 1].seq + 1) : 0;
  const conn = openFlowLiveWS(f.id, panel.source, 'sse', after, {
    onData(d){
      if(_ssePanel !== panel) return;
      applySsePayload(panel, host, rawBody, d);
    },
    onFallback(){
      if(_ssePanel !== panel) return;
      panel.liveWs = null;
      pollSseEvents(f, host, rawBody);
    },
    onDone(){
      if(_ssePanel !== panel) return;
      panel.liveWs = null;
    }
  });
  if(conn){
    panel.liveWs = conn;
    return;
  }
  pollSseEvents(f, host, rawBody);
}

async function pollSseEvents(f, host, rawBody){
  if(!_ssePanel || _ssePanel.flowId !== f.id || !document.body.contains(host)) return;
  const panel = _ssePanel;
  const after = panel.events.length ? (panel.events[panel.events.length - 1].seq + 1) : 0;
  try{
    const base = typeof flowApiBase === 'function' ? flowApiBase(f.id, panel.source) : `/api/flow/${encodeURIComponent(f.id)}`;
    const resp = await coreFetch(`${base}/sse?after=${after}`);
    if(resp.ok){
      const d = await resp.json();
      if(_ssePanel !== panel || !document.body.contains(host)) return;
      applySsePayload(panel, host, rawBody, d);
      if(panel.open){
        panel.timer = setTimeout(() => pollSseEvents(f, host, rawBody), 600);
      }
      return;
    }
  }catch(_){}
  // 历史旧批次或接口回落：若内存已有原始 SSE 文本，直接在前端解析出事件表，避免空白。
  if(_ssePanel === panel && !panel.events.length && rawBody){
    const parsed = parseSseBodyClient(rawBody);
    if(parsed.length){
      panel.events = parsed;
      panel.total = parsed.length;
      panel.open = false;
    }
  }
  paintSseContent(host, rawBody);
}

function parseSseBodyClient(raw){
  const lines = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out = [];
  let ev = '', id = '', data = [];
  const flush = () => {
    if(!data.length && !ev && !id) return;
    out.push({ seq: out.length, id, event: ev || (data.length ? 'message' : ''), data: data.join('\n'), timeMs: 0 });
    ev = ''; id = ''; data = [];
  };
  for(const ln of lines){
    if(ln === ''){ flush(); continue; }
    if(ln.startsWith(':')) continue;
    const idx = ln.indexOf(':');
    const k = idx < 0 ? ln : ln.slice(0, idx);
    let v = idx < 0 ? '' : ln.slice(idx + 1);
    if(v.startsWith(' ')) v = v.slice(1);
    if(k === 'data') data.push(v);
    else if(k === 'event') ev = v;
    else if(k === 'id') id = v;
  }
  flush();
  return out;
}

function sseRowHTML(ev, lazyRaw, openSeqs){
  const dt = ev.timeMs ? new Date(ev.timeMs).toTimeString().slice(0, 8) : '';
  const rawData = ev.data || '';
  let dataCell = rawData.length > 262144
    ? `${esc(rawData.slice(0, 4096))}… <span class="muted">${esc(QI18N.t('di.omitted_kb', { kb: (rawData.length / 1024).toFixed(1) }))}</span>`
    : esc(rawData);
  const t = rawData.trim();
  if(t.length <= 262144 && ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))){
    const isOpen = !!(openSeqs && openSeqs.has(ev.seq));
    if(t.length > 2048 && !isOpen){
      // 大块 JSON 事件在折叠态延迟至用户展开 <details> 时再格式化，消除切会话首帧全量 JSON.parse/stringify 卡顿。
      lazyRaw.set(String(ev.seq), t);
      dataCell = `<details class="qfold" data-sse-seq="${ev.seq}"><summary>${esc(t.slice(0, 140))}…</summary><pre class="qfold-body" data-sse-lazy="1"></pre></details>`;
    } else {
      try{
        const pretty = JSON.stringify(JSON.parse(t), null, 2);
        dataCell = `<details class="qfold" data-sse-seq="${ev.seq}"${isOpen ? ' open' : ''}><summary>${esc(t.slice(0, 140))}${t.length>140?'…':''}</summary><pre class="qfold-body">${esc(pretty)}</pre></details>`;
      }catch(_){}
    }
  }
  return `<tr data-sse-row="${ev.seq}">
    <td class="m">#${ev.seq + 1}</td>
    <td class="m">${esc(dt)}</td>
    <td class="acc">${esc(ev.event || 'message')}</td>
    <td class="m">${esc(ev.id || '')}</td>
    <td class="mono">${dataCell}</td>
  </tr>`;
}

function sseBindBoxEvents(host, box){
  if(box._sseToggleBound) return;
  box._sseToggleBound = true;
  box.addEventListener('toggle', (e) => {
    const det = e.target;
    if(!det || !det.matches || !det.matches('details.qfold[data-sse-seq]')) return;
    const seqNum = parseInt(det.getAttribute('data-sse-seq'), 10);
    if(_ssePanel && !Number.isNaN(seqNum)){
      if(det.open) _ssePanel._openSeqs.add(seqNum);
      else _ssePanel._openSeqs.delete(seqNum);
    }
    if(det.open){
      const pre = det.querySelector('pre.qfold-body[data-sse-lazy]');
      if(pre){
        pre.removeAttribute('data-sse-lazy');
        const raw = box._sseLazyRaw && box._sseLazyRaw.get(det.getAttribute('data-sse-seq'));
        if(raw != null){
          try{ pre.textContent = JSON.stringify(JSON.parse(raw), null, 2); }
          catch(_){ pre.textContent = raw; }
        }
      }
    }
    const tr = det.closest('tr[data-sse-row]');
    if(_ssePanel && tr && !Number.isNaN(seqNum)){
      const h = tr.offsetHeight;
      if(h > 0) _ssePanel._heights.set(seqNum, h);
    }
  }, true);
  box.addEventListener('scroll', () => {
    if(!_ssePanel || _ssePanel.mode !== 'events') return;
    if(_ssePanel._lastList.length <= SSE_VIRT_THRESHOLD) return;
    if(_ssePanel._vRaf) return;
    _ssePanel._vRaf = requestAnimationFrame(() => {
      if(!_ssePanel) return;
      _ssePanel._vRaf = 0;
      sseRenderVirtWindow(host, box, false);
    });
  }, { passive: true });
}

function sseEstimateRowH(panel, ev){
  const cached = panel._heights.get(ev.seq);
  if(cached) return cached;
  const len = (ev.data || '').length;
  return len > 240 ? 48 : SSE_ROW_EST_H;
}

function sseScrollToRowIndex(box, targetIdx){
  if(!_ssePanel || !box) return;
  const list = _ssePanel._lastList;
  let y = 0;
  for(let i = 0; i < targetIdx && i < list.length; i++){
    y += sseEstimateRowH(_ssePanel, list[i]);
  }
  const vh = box.clientHeight || 320;
  box.scrollTop = Math.max(0, y - Math.floor(vh / 3));
}

function sseRenderVirtWindow(host, box, force){
  if(!_ssePanel || !box) return;
  const tbody = box.querySelector('tbody[data-sse-vt="1"]');
  if(!tbody) return;
  const list = _ssePanel._lastList;
  const n = list.length;
  const scrollTop = box.scrollTop;
  const vh = box.clientHeight || 400;

  let acc = 0, start = 0;
  while(start < n){
    const h = sseEstimateRowH(_ssePanel, list[start]);
    if(acc + h >= scrollTop) break;
    acc += h;
    start++;
  }
  const winStart = Math.max(0, start - SSE_OVERSCAN);
  let topPad = 0;
  for(let i = 0; i < winStart; i++) topPad += sseEstimateRowH(_ssePanel, list[i]);

  let end = start, visAcc = acc;
  while(end < n && visAcc < scrollTop + vh){
    visAcc += sseEstimateRowH(_ssePanel, list[end]);
    end++;
  }
  const winEnd = Math.min(n, end + SSE_OVERSCAN);
  let botPad = 0;
  for(let i = winEnd; i < n; i++) botPad += sseEstimateRowH(_ssePanel, list[i]);

  if(!force && winStart === _ssePanel._vStart && winEnd === _ssePanel._vEnd) return;
  _ssePanel._vStart = winStart;
  _ssePanel._vEnd = winEnd;

  const lazyRaw = box._sseLazyRaw || new Map();
  box._sseLazyRaw = lazyRaw;
  const parts = [];
  if(topPad > 0) parts.push('<tr class="qd-vs-tr-pad" data-vs-pad="top"><td colspan="5"></td></tr>');
  for(let i = winStart; i < winEnd; i++){
    parts.push(sseRowHTML(list[i], lazyRaw, _ssePanel._openSeqs));
  }
  if(botPad > 0) parts.push('<tr class="qd-vs-tr-pad" data-vs-pad="bot"><td colspan="5"></td></tr>');
  tbody.innerHTML = parts.join('');
  const topTr = tbody.querySelector('tr[data-vs-pad="top"]');
  if(topTr && topTr.firstElementChild) topTr.firstElementChild.style.height = topPad + 'px';
  const botTr = tbody.querySelector('tr[data-vs-pad="bot"]');
  if(botTr && botTr.firstElementChild) botTr.firstElementChild.style.height = botPad + 'px';

  // 回写当前视窗内行的真实高度
  const trs = tbody.querySelectorAll('tr[data-sse-row]');
  for(let i = 0; i < trs.length; i++){
    const seqNum = parseInt(trs[i].getAttribute('data-sse-row'), 10);
    const h = trs[i].offsetHeight;
    if(!Number.isNaN(seqNum) && h > 0) _ssePanel._heights.set(seqNum, h);
  }
  if(_ssePanel._lastRx){
    QFINDBAR.highlightDom(tbody, _ssePanel._lastRx);
    const curEv = list[_ssePanel.filterCur || 0];
    if(curEv){
      const curTr = tbody.querySelector(`tr[data-sse-row="${curEv.seq}"]`);
      const mk = curTr && curTr.querySelector('mark.search-mark');
      if(mk) mk.classList.add('cur');
    }
  }
}

function paintSseContent(host, rawBody, scrollCur){
  if(!_ssePanel) return;
  const badge = host.querySelector('#sseStatusBadge');
  const box = host.querySelector('#sseContent');
  if(!box) return;
  if(badge){
    const stText = _ssePanel.open ? QI18N.t('di.sse_live') : QI18N.t('di.sse_ended');
    const dropText = _ssePanel.dropped ? QI18N.t('di.dropped_oldest_n', { n: _ssePanel.dropped }) : '';
    badge.textContent = QI18N.t('di.sse_badge_txt', { st: stText, total: _ssePanel.total, drop: dropText });
    badge.classList.toggle('is-live', !!_ssePanel.open);
    badge.classList.toggle('is-ended', !_ssePanel.open);
  }
  const built = QFINDBAR.buildRx(_ssePanel.filter || '', !!_ssePanel.filterCs, !!_ssePanel.filterRe);
  if(_ssePanel.mode === 'raw'){
    const rawStr = rawBody || _ssePanel.events.map(e => (e.event ? `event: ${e.event}\n` : '') + (e.id ? `id: ${e.id}\n` : '') + `data: ${e.data}\n`).join('\n');
    if(rawStr && window.QDetailCM && QDetailCM.isReady()){
      let ctrl = QDetailCM.ctrlOf(box);
      if(!ctrl){
        box.innerHTML = QDetailCM.createMarker({
          text: rawStr,
          lang: 'sse',
          wrap: typeof isSideWrapped === 'function' ? isSideWrapped('resp') : false,
          slot: 'sse-raw',
          inline: false,
        });
        QDetailCM.mountAll(box, 'sse-raw');
        ctrl = QDetailCM.ctrlOf(box);
      } else if(ctrl.getDocText() !== rawStr){
        const sd = ctrl.view && ctrl.view.scrollDOM;
        const atBot = sd ? (sd.scrollTop + sd.clientHeight >= sd.scrollHeight - 16) : false;
        const prevTop = sd ? sd.scrollTop : 0;
        ctrl.applyDoc(rawStr, 'sse', 'plain', ctrl.wrapWanted);
        if(sd){
          sd.scrollTop = (_ssePanel.open && atBot && !scrollCur) ? sd.scrollHeight : prevTop;
        }
      }
      _ssePanel._lastMatched = 0;
      if(ctrl){
        if(_ssePanel.filter){
          const r = ctrl.search(_ssePanel.filter, { cs: !!_ssePanel.filterCs, re: !!_ssePanel.filterRe, scroll: !!scrollCur });
          _ssePanel.filterCur = r.cur;
          if(_ssePanel.findCtrl){
            _ssePanel.findCtrl.updateStatus({ q: _ssePanel.filter, cur: r.cur, hits: r.hits, err: !!r.err });
          }
        } else {
          ctrl.clear();
          _ssePanel.filterCur = 0;
          if(_ssePanel.findCtrl) _ssePanel.findCtrl.updateStatus({ q: '', cur: 0, hits: 0, err: false });
        }
        return;
      }
    }
    box.innerHTML = renderSseRawFallback(rawStr);
    const hits = built.rx ? QFINDBAR.highlightDom(box, built.rx) : [];
    _ssePanel._lastMatched = 0;
    if(hits.length) _ssePanel.filterCur = QFINDBAR.setCurrentHit(hits, _ssePanel.filterCur || 0, !!scrollCur);
    else _ssePanel.filterCur = 0;
    if(_ssePanel.findCtrl){
      _ssePanel.findCtrl.updateStatus({ q: _ssePanel.filter, cur: _ssePanel.filterCur, hits: hits.length, err: built.err });
    }
    return;
  }

  if(window.QDetailCM) QDetailCM.release('sse-raw');
  const list = (!built.err && built.rx) ? _ssePanel.events.filter(e =>
    QFINDBAR.matchText(e.event || '', built.rx) ||
    QFINDBAR.matchText(e.id || '', built.rx) ||
    QFINDBAR.matchText(e.data || '', built.rx)
  ) : _ssePanel.events;
  _ssePanel._lastMatched = list.length;
  _ssePanel._lastList = list;
  _ssePanel._lastRx = built.err ? null : built.rx;
  if(!list.length){
    box.innerHTML = `<div class="empty-hdr">${esc(_ssePanel.open ? QI18N.t('di.sse_waiting') : QI18N.t('di.sse_empty'))}</div>`;
    if(_ssePanel.findCtrl){
      _ssePanel.findCtrl.updateStatus({ q: _ssePanel.filter, cur: 0, hits: 0, rowMatched: 0, rowTotal: _ssePanel.events.length, err: built.err });
    }
    return;
  }
  sseBindBoxEvents(host, box);
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;

  if(list.length > SSE_VIRT_THRESHOLD){
    box.classList.add('qd-vs-scroll');
    if(!box.querySelector('tbody[data-sse-vt="1"]')){
      box.innerHTML = `<table class="qdec-table qd-vs-table">
        <thead><tr>
          <th>#</th>
          <th>${esc(QI18N.t('di.col_time'))}</th>
          <th>Event</th>
          <th>ID</th>
          <th>Data</th>
        </tr></thead>
        <tbody data-sse-vt="1"></tbody>
      </table>`;
    }
    if(scrollCur && _ssePanel._lastRx){
      _ssePanel.filterCur = 0;
      sseScrollToRowIndex(box, 0);
    }
    sseRenderVirtWindow(host, box, true);
    if(_ssePanel.open && atBottom && !scrollCur){
      box.scrollTop = box.scrollHeight;
      sseRenderVirtWindow(host, box, true);
    }
    if(_ssePanel.findCtrl){
      _ssePanel.findCtrl.updateStatus({
        q: _ssePanel.filter, cur: _ssePanel.filterCur || 0,
        hits: _ssePanel._lastRx ? list.length : 0,
        rowMatched: list.length, rowTotal: _ssePanel.events.length, err: built.err
      });
    }
    return;
  }

  box.classList.remove('qd-vs-scroll');
  const lazyRaw = new Map();
  const rows = list.map(ev => sseRowHTML(ev, lazyRaw, _ssePanel._openSeqs)).join('');
  box._sseLazyRaw = lazyRaw;
  box.innerHTML = `<table class="qdec-table">
    <thead><tr>
      <th>#</th>
      <th>${esc(QI18N.t('di.col_time'))}</th>
      <th>Event</th>
      <th>ID</th>
      <th>Data</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
  const sseHits = built.rx ? QFINDBAR.highlightDom(box, built.rx, { skipSelector: 'thead' }) : [];
  if(sseHits.length) _ssePanel.filterCur = QFINDBAR.setCurrentHit(sseHits, _ssePanel.filterCur || 0, !!scrollCur);
  else _ssePanel.filterCur = 0;
  if(_ssePanel.findCtrl){
    _ssePanel.findCtrl.updateStatus({
      q: _ssePanel.filter, cur: _ssePanel.filterCur, hits: sseHits.length,
      rowMatched: list.length, rowTotal: _ssePanel.events.length, err: built.err
    });
  }
}

function renderSseRawFallback(body){
  if(!body) return '<div class="empty-hdr">' + esc(QI18N.t('di.no_raw_sse')) + '</div>';
  let nl = 0, p = -1;
  while((p = body.indexOf('\n', p + 1)) !== -1) nl++;
  const wrapped = isSideWrapped('resp');
  if(!wrapped && (body.length > VIEW_MAX || nl + 1 > 1000)){
    return renderVirtualBodyView(body, 'raw', 'sse');
  }
  if(wrapped && (body.length > QHL_RAW_COLOR_MAX || nl + 1 > QHL_RAW_MAX_LINES)){
    return renderPlainTextHTML(body, 'plain');
  }
  const rows = [];
  body.split('\n').forEach((ln, i) => {
    rows.push(`<div class="rawrow"><span class="rawln">${i + 1}</span><span class="rawtext">${esc(ln) || ' '}</span></div>`);
  });
  return `<div class="raw-view">${rows.join('')}</div>`;
}

// ==================== 2. TCP 实时流面板（WebSocket 推送 + 虚拟事件表） ====================
const TCP_VIRT_THRESHOLD = 80;
const TCP_ROW_EST_H = 30;
const TCP_OVERSCAN = 14;
var _tcpPanel = null;

function stopTcpPoll(){
  if(_tcpPanel){
    if(_tcpPanel.timer){ clearTimeout(_tcpPanel.timer); _tcpPanel.timer = 0; }
    if(_tcpPanel.liveWs){ _tcpPanel.liveWs.close(); _tcpPanel.liveWs = null; }
    if(_tcpPanel._vRaf){ cancelAnimationFrame(_tcpPanel._vRaf); _tcpPanel._vRaf = 0; }
  }
}

function renderTcpTab(f){
  stopTcpPoll();
  if(!f) return '<div class="det-scroll"><div class="empty-hdr">' + esc(QI18N.t('di.not_tcp_tunnel')) + '</div></div>';
  const fid = f.id;
  const keepMode = (_tcpPanel && _tcpPanel.flowId === fid) ? _tcpPanel.mode : 'text';
  const keepFilter = (_tcpPanel && _tcpPanel.flowId === fid) ? (_tcpPanel.filter || '') : '';
  const keepCs = (_tcpPanel && _tcpPanel.flowId === fid) ? !!_tcpPanel.filterCs : false;
  const keepRe = (_tcpPanel && _tcpPanel.flowId === fid) ? !!_tcpPanel.filterRe : false;
  _tcpPanel = {
    flowId: fid,
    source: typeof flowSource === 'function' ? flowSource(f) : '',
    mode: keepMode,
    filter: keepFilter,
    filterCs: keepCs,
    filterRe: keepRe,
    filterCur: 0,
    findCtrl: null,
    chunks: [],
    open: !!f.pending,
    total: 0,
    dropped: 0,
    appProto: f.appProto || '',
    timer: 0,
    liveWs: null,
    _heights: new Map(),
    _lastList: [],
    _lastRx: null,
    _lastMatched: 0,
    _vStart: -1,
    _vEnd: -1,
    _vRaf: 0,
  };
  const html = `
    <div class="sse-wrap" data-tcp-flow="${esc(fid)}">
      <div class="sse-bar">
        <span class="sse-badge" id="tcpStatusBadge">${esc(QI18N.t('di.loading_tcp'))}</span>
        ${QFINDBAR.inlineHTML({ id: 'tcpFilterInp', placeholder: QI18N.t('di.filter_tcp_ph'), value: keepFilter, cs: keepCs, re: keepRe })}
        <div class="sse-mode-grp">
          <button class="tb ${keepMode==='text'?'on':''}" id="tcpModeText" type="button">${esc(QI18N.t('fl.mime_text'))}</button>
          <button class="tb ${keepMode==='hex'?'on':''}" id="tcpModeHex" type="button">HEX</button>
        </div>
      </div>
      <div id="tcpContent" class="sse-content"></div>
    </div>`;
  setTimeout(() => mountTcpPanel(f), 0);
  return html;
}

function mountTcpPanel(f){
  if(!_tcpPanel || _tcpPanel.flowId !== f.id) return;
  const host = document.querySelector(`.sse-wrap[data-tcp-flow="${CSS.escape(f.id)}"]`);
  if(!host) return;
  const bTxt = host.querySelector('#tcpModeText');
  const bHex = host.querySelector('#tcpModeHex');
  _tcpPanel.findCtrl = QFINDBAR.bindInline(host, {
    debounceMs: 90,
    onChange(st){
      if(!_tcpPanel) return;
      _tcpPanel.filter = st.q;
      _tcpPanel.filterCs = st.cs;
      _tcpPanel.filterRe = st.re;
      _tcpPanel.filterCur = 0;
      paintTcpContent(host, true);
    },
    onStep(delta){
      if(!_tcpPanel) return;
      const box = host.querySelector('#tcpContent');
      if(_tcpPanel._lastList.length > TCP_VIRT_THRESHOLD && _tcpPanel._lastRx){
        const total = _tcpPanel._lastList.length;
        const next = (((_tcpPanel.filterCur || 0) + delta) % total + total) % total;
        _tcpPanel.filterCur = next;
        tcpScrollToRowIndex(box, next);
        tcpRenderVirtWindow(box, true);
        if(_tcpPanel.findCtrl){
          _tcpPanel.findCtrl.updateStatus({
            q: _tcpPanel.filter, cur: _tcpPanel.filterCur, hits: total,
            rowMatched: total, rowTotal: _tcpPanel.chunks.length, err: false
          });
        }
        return;
      }
      const hits = box ? box.querySelectorAll('mark.search-mark') : [];
      if(!hits.length) return;
      _tcpPanel.filterCur = QFINDBAR.setCurrentHit(hits, (_tcpPanel.filterCur || 0) + delta, true);
      if(_tcpPanel.findCtrl){
        _tcpPanel.findCtrl.updateStatus({
          q: _tcpPanel.filter, cur: _tcpPanel.filterCur, hits: hits.length,
          rowMatched: _tcpPanel._lastMatched, rowTotal: _tcpPanel.chunks.length, err: false
        });
      }
    }
  });
  if(bTxt) bTxt.addEventListener('click', () => { if(_tcpPanel){ _tcpPanel.mode = 'text'; bTxt.classList.add('on'); bHex && bHex.classList.remove('on'); _tcpPanel._heights.clear(); paintTcpContent(host, false); } });
  if(bHex) bHex.addEventListener('click', () => { if(_tcpPanel){ _tcpPanel.mode = 'hex'; bHex.classList.add('on'); bTxt && bTxt.classList.remove('on'); _tcpPanel._heights.clear(); paintTcpContent(host, false); } });
  startTcpStream(f, host);
}

function applyTcpPayload(panel, host, d){
  if(_tcpPanel !== panel || !document.body.contains(host)) return;
  if(Array.isArray(d.chunks) && d.chunks.length){
    const seen = new Set(panel.chunks.map(c => c.seq));
    const added = d.chunks.filter(c => !seen.has(c.seq));
    if(added.length) panel.chunks = panel.chunks.concat(added);
  }
  panel.open = !!d.open;
  panel.total = d.total || panel.chunks.length;
  panel.dropped = d.dropped || 0;
  if(d.appProto) panel.appProto = d.appProto;
  paintTcpContent(host);
}

function startTcpStream(f, host){
  if(!_tcpPanel || _tcpPanel.flowId !== f.id || !document.body.contains(host)) return;
  const panel = _tcpPanel;
  const after = panel.chunks.length ? (panel.chunks[panel.chunks.length - 1].seq + 1) : 0;
  const conn = openFlowLiveWS(f.id, panel.source, 'tcp', after, {
    onData(d){
      if(_tcpPanel !== panel) return;
      applyTcpPayload(panel, host, d);
    },
    onFallback(){
      if(_tcpPanel !== panel) return;
      panel.liveWs = null;
      pollTcpChunks(f, host);
    },
    onDone(){
      if(_tcpPanel !== panel) return;
      panel.liveWs = null;
    }
  });
  if(conn){
    panel.liveWs = conn;
    return;
  }
  pollTcpChunks(f, host);
}

async function pollTcpChunks(f, host){
  if(!_tcpPanel || _tcpPanel.flowId !== f.id || !document.body.contains(host)) return;
  const panel = _tcpPanel;
  const after = panel.chunks.length ? (panel.chunks[panel.chunks.length - 1].seq + 1) : 0;
  try{
    const base = typeof flowApiBase === 'function' ? flowApiBase(f.id, panel.source) : `/api/flow/${encodeURIComponent(f.id)}`;
    const resp = await coreFetch(`${base}/tcp?after=${after}`);
    if(resp.ok){
      const d = await resp.json();
      if(_tcpPanel !== panel || !document.body.contains(host)) return;
      applyTcpPayload(panel, host, d);
      if(panel.open){
        panel.timer = setTimeout(() => pollTcpChunks(f, host), 600);
      }
      return;
    }
  }catch(_){}
  paintTcpContent(host);
}

function tcpRowHTML(ch, mode){
  const dt = ch.timeMs ? new Date(ch.timeMs).toTimeString().slice(0, 8) : '';
  const dirLbl = ch.dir === 'up' ? QI18N.t('di.dir_up') : QI18N.t('di.dir_down');
  let bodyText = '';
  if(mode === 'hex'){
    if(ch.hex) bodyText = ch.hex;
    else if(ch.b64 && typeof bytesFromBase64 === 'function'){
      bodyText = Array.from(bytesFromBase64(ch.b64)).map(b => b.toString(16).padStart(2, '0')).join(' ');
    }
  } else {
    bodyText = ch.text || ch.summary || '';
    if(!bodyText && ch.b64 && typeof bytesFromBase64 === 'function'){
      try{ bodyText = new TextDecoder('utf-8').decode(bytesFromBase64(ch.b64)); }catch(_){ bodyText = ch.hex || ''; }
    }
  }
  return `<tr data-tcp-row="${ch.seq || 0}">
    <td class="m">#${(ch.seq || 0) + 1}</td>
    <td class="m">${esc(dt)}</td>
    <td class="acc">${dirLbl}</td>
    <td class="m">${ch.size || 0} B</td>
    <td class="mono">${esc(bodyText)}</td>
  </tr>`;
}

function tcpEstimateRowH(panel, ch){
  const cached = panel._heights.get(ch.seq);
  if(cached) return cached;
  const len = (ch.text || ch.hex || '').length;
  return len > 200 ? 48 : TCP_ROW_EST_H;
}

function tcpScrollToRowIndex(box, targetIdx){
  if(!_tcpPanel || !box) return;
  const list = _tcpPanel._lastList;
  let y = 0;
  for(let i = 0; i < targetIdx && i < list.length; i++){
    y += tcpEstimateRowH(_tcpPanel, list[i]);
  }
  const vh = box.clientHeight || 320;
  box.scrollTop = Math.max(0, y - Math.floor(vh / 3));
}

function tcpRenderVirtWindow(box, force){
  if(!_tcpPanel || !box) return;
  const tbody = box.querySelector('tbody[data-tcp-vt="1"]');
  if(!tbody) return;
  const list = _tcpPanel._lastList;
  const n = list.length;
  const scrollTop = box.scrollTop;
  const vh = box.clientHeight || 400;

  let acc = 0, start = 0;
  while(start < n){
    const h = tcpEstimateRowH(_tcpPanel, list[start]);
    if(acc + h >= scrollTop) break;
    acc += h;
    start++;
  }
  const winStart = Math.max(0, start - TCP_OVERSCAN);
  let topPad = 0;
  for(let i = 0; i < winStart; i++) topPad += tcpEstimateRowH(_tcpPanel, list[i]);

  let end = start, visAcc = acc;
  while(end < n && visAcc < scrollTop + vh){
    visAcc += tcpEstimateRowH(_tcpPanel, list[end]);
    end++;
  }
  const winEnd = Math.min(n, end + TCP_OVERSCAN);
  let botPad = 0;
  for(let i = winEnd; i < n; i++) botPad += tcpEstimateRowH(_tcpPanel, list[i]);

  if(!force && winStart === _tcpPanel._vStart && winEnd === _tcpPanel._vEnd) return;
  _tcpPanel._vStart = winStart;
  _tcpPanel._vEnd = winEnd;

  const parts = [];
  if(topPad > 0) parts.push('<tr class="qd-vs-tr-pad" data-vs-pad="top"><td colspan="5"></td></tr>');
  for(let i = winStart; i < winEnd; i++){
    parts.push(tcpRowHTML(list[i], _tcpPanel.mode));
  }
  if(botPad > 0) parts.push('<tr class="qd-vs-tr-pad" data-vs-pad="bot"><td colspan="5"></td></tr>');
  tbody.innerHTML = parts.join('');
  const topTr = tbody.querySelector('tr[data-vs-pad="top"]');
  if(topTr && topTr.firstElementChild) topTr.firstElementChild.style.height = topPad + 'px';
  const botTr = tbody.querySelector('tr[data-vs-pad="bot"]');
  if(botTr && botTr.firstElementChild) botTr.firstElementChild.style.height = botPad + 'px';

  const trs = tbody.querySelectorAll('tr[data-tcp-row]');
  for(let i = 0; i < trs.length; i++){
    const seqNum = parseInt(trs[i].getAttribute('data-tcp-row'), 10);
    const h = trs[i].offsetHeight;
    if(!Number.isNaN(seqNum) && h > 0) _tcpPanel._heights.set(seqNum, h);
  }
  if(_tcpPanel._lastRx){
    QFINDBAR.highlightDom(tbody, _tcpPanel._lastRx);
    const curCh = list[_tcpPanel.filterCur || 0];
    if(curCh){
      const curTr = tbody.querySelector(`tr[data-tcp-row="${curCh.seq || 0}"]`);
      const mk = curTr && curTr.querySelector('mark.search-mark');
      if(mk) mk.classList.add('cur');
    }
  }
}

function paintTcpContent(host, scrollCur){
  if(!_tcpPanel) return;
  const badge = host.querySelector('#tcpStatusBadge');
  const box = host.querySelector('#tcpContent');
  if(!box) return;
  if(badge){
    const stText = _tcpPanel.open ? QI18N.t('di.tcp_open') : QI18N.t('di.tcp_closed');
    const protoTag = _tcpPanel.appProto ? ` · ${_tcpPanel.appProto}` : '';
    const dropText = _tcpPanel.dropped ? QI18N.t('di.tcp_dropped', { n: _tcpPanel.dropped }) : '';
    badge.textContent = QI18N.t('di.tcp_badge_txt', { st: stText, proto: protoTag, total: _tcpPanel.total, drop: dropText });
    badge.classList.toggle('is-live', !!_tcpPanel.open);
    badge.classList.toggle('is-ended', !_tcpPanel.open);
  }
  const built = QFINDBAR.buildRx(_tcpPanel.filter || '', !!_tcpPanel.filterCs, !!_tcpPanel.filterRe);
  const list = (!built.err && built.rx) ? _tcpPanel.chunks.filter(c =>
    QFINDBAR.matchText(c.text || '', built.rx) ||
    QFINDBAR.matchText(c.hex || '', built.rx) ||
    QFINDBAR.matchText(c.summary || '', built.rx)
  ) : _tcpPanel.chunks;
  _tcpPanel._lastMatched = list.length;
  _tcpPanel._lastList = list;
  _tcpPanel._lastRx = built.err ? null : built.rx;
  if(!list.length){
    box.innerHTML = `<div class="empty-hdr">${esc(_tcpPanel.open ? QI18N.t('di.tcp_waiting') : QI18N.t('di.tcp_empty'))}</div>`;
    if(_tcpPanel.findCtrl){
      _tcpPanel.findCtrl.updateStatus({ q: _tcpPanel.filter, cur: 0, hits: 0, rowMatched: 0, rowTotal: _tcpPanel.chunks.length, err: built.err });
    }
    return;
  }
  if(!box._tcpScrollBound){
    box._tcpScrollBound = true;
    box.addEventListener('scroll', () => {
      if(!_tcpPanel || _tcpPanel._lastList.length <= TCP_VIRT_THRESHOLD) return;
      if(_tcpPanel._vRaf) return;
      _tcpPanel._vRaf = requestAnimationFrame(() => {
        if(!_tcpPanel) return;
        _tcpPanel._vRaf = 0;
        tcpRenderVirtWindow(box, false);
      });
    }, { passive: true });
  }
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;

  if(list.length > TCP_VIRT_THRESHOLD){
    box.classList.add('qd-vs-scroll');
    if(!box.querySelector('tbody[data-tcp-vt="1"]')){
      box.innerHTML = `<table class="qdec-table qd-vs-table">
        <thead><tr>
          <th>#</th><th>${esc(QI18N.t('di.col_time'))}</th><th>${esc(QI18N.t('di.col_dir'))}</th><th>${esc(QI18N.t('di.col_size'))}</th><th>${esc(QI18N.t('di.col_data'))}</th>
        </tr></thead>
        <tbody data-tcp-vt="1"></tbody>
      </table>`;
    }
    if(scrollCur && _tcpPanel._lastRx){
      _tcpPanel.filterCur = 0;
      tcpScrollToRowIndex(box, 0);
    }
    tcpRenderVirtWindow(box, true);
    if(_tcpPanel.open && atBottom && !scrollCur){
      box.scrollTop = box.scrollHeight;
      tcpRenderVirtWindow(box, true);
    }
    if(_tcpPanel.findCtrl){
      _tcpPanel.findCtrl.updateStatus({
        q: _tcpPanel.filter, cur: _tcpPanel.filterCur || 0,
        hits: _tcpPanel._lastRx ? list.length : 0,
        rowMatched: list.length, rowTotal: _tcpPanel.chunks.length, err: built.err
      });
    }
    return;
  }

  box.classList.remove('qd-vs-scroll');
  const rows = list.map(ch => tcpRowHTML(ch, _tcpPanel.mode)).join('');
  box.innerHTML = `<table class="qdec-table">
    <thead><tr>
      <th>#</th><th>${esc(QI18N.t('di.col_time'))}</th><th>${esc(QI18N.t('di.col_dir'))}</th><th>${esc(QI18N.t('di.col_size'))}</th><th>${esc(QI18N.t('di.col_data'))}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
  const tcpHits = built.rx ? QFINDBAR.highlightDom(box, built.rx, { skipSelector: 'thead' }) : [];
  if(tcpHits.length) _tcpPanel.filterCur = QFINDBAR.setCurrentHit(tcpHits, _tcpPanel.filterCur || 0, !!scrollCur);
  else _tcpPanel.filterCur = 0;
  if(_tcpPanel.findCtrl){
    _tcpPanel.findCtrl.updateStatus({
      q: _tcpPanel.filter, cur: _tcpPanel.filterCur, hits: tcpHits.length,
      rowMatched: list.length, rowTotal: _tcpPanel.chunks.length, err: built.err
    });
  }
}

// ==================== 3. WebSocket 实时消息面板（WS 推送 + 列表/对话双虚拟滚动） ====================
const WS_OP_LABEL = { ping:'PING', pong:'PONG', close:'CLOSE' };
const WS_MAX_KEEP = 2000;
const WS_CLOSE_CODES = {
  get 1000(){ return QI18N.t('di.ws_1000'); },
  get 1001(){ return QI18N.t('di.ws_1001'); },
  get 1002(){ return QI18N.t('di.ws_1002'); },
  get 1003(){ return QI18N.t('di.ws_1003'); },
  get 1005(){ return QI18N.t('di.ws_1005'); },
  get 1006(){ return QI18N.t('di.ws_1006'); },
  get 1007(){ return QI18N.t('di.ws_1007'); },
  get 1008(){ return QI18N.t('di.ws_1008'); },
  get 1009(){ return QI18N.t('di.ws_1009'); },
  get 1010(){ return QI18N.t('di.ws_1010'); },
  get 1011(){ return QI18N.t('di.ws_1011'); },
  get 1012(){ return QI18N.t('di.ws_1012'); },
  get 1013(){ return QI18N.t('di.ws_1013'); },
  get 1014(){ return QI18N.t('di.ws_1014'); },
  get 1015(){ return QI18N.t('di.ws_1015'); },
};
const WS_BIN_MODES = ['hex', 'b64', 'utf8', 'pb'];
const WS_BIN_LABELS = { hex: 'HEX', b64: 'B64', utf8: 'UTF-8', pb: 'PB' };
const WS_VIEW_MODE_KEY = 'qing.ws.viewMode';
const WS_HIDE_HB_KEY = 'qing.ws.hideHeartbeat';
const WS_SPLIT_RATIO_KEY = 'qing.ws.splitRatio';
const WS_SPLIT_DIR_KEY = 'qing.ws.splitDir';
const WS_SPLIT_ROW_MIN_W = 760;
const WS_LIST_ROW_H = 34;
const WS_LIST_OVERSCAN = 12;
const WS_CHAT_VIRT_THRESHOLD = 60;
const WS_CHAT_GAP = 14;
const WS_CHAT_OVERSCAN = 10;
let wsPanel = null;

function wsLoadPrefs(){
  let viewMode = 'list';
  let hideHeartbeat = true;
  try{
    const vm = localStorage.getItem(WS_VIEW_MODE_KEY);
    if(vm === 'chat' || vm === 'list') viewMode = vm;
    const hb = localStorage.getItem(WS_HIDE_HB_KEY);
    if(hb === '0') hideHeartbeat = false;
    else if(hb === '1') hideHeartbeat = true;
  }catch(e){}
  return { viewMode, hideHeartbeat };
}

function wsSavePrefs(){
  if(!wsPanel) return;
  try{
    localStorage.setItem(WS_VIEW_MODE_KEY, wsPanel.viewMode === 'chat' ? 'chat' : 'list');
    localStorage.setItem(WS_HIDE_HB_KEY, wsPanel.hideHeartbeat ? '1' : '0');
  }catch(e){}
}

// 极简方向斜箭头（无方底背景，复用现有排序箭头并旋转 45° 呈现 ↗ / ↙）
function wsDirArrowHTML(m){
  const isUp = m && m.dir === 'up';
  let cls = isUp ? 'up' : 'down';
  if(m && (m.kind === 'ping' || m.kind === 'pong')) cls = 'hb';
  else if(m && m.kind === 'close') cls = 'close';
  const icon = isUp ? 'ic_action_sort_up' : 'ic_action_sort_down';
  return `<span class="ws-dir-arrow ${cls}" aria-hidden="true">${qSvg(icon)}</span>`;
}

function wsFmtTimeMs(ts){
  const d = new Date(ts || Date.now());
  return String(d.getHours()).padStart(2, '0') + ':'
    + String(d.getMinutes()).padStart(2, '0') + ':'
    + String(d.getSeconds()).padStart(2, '0') + '.'
    + String(d.getMilliseconds()).padStart(3, '0');
}

function wsFmtDateTimeFull(ts){
  const d = new Date(ts || Date.now());
  return d.getFullYear() + '-'
    + String(d.getMonth() + 1).padStart(2, '0') + '-'
    + String(d.getDate()).padStart(2, '0') + ' '
    + wsFmtTimeMs(ts);
}

function wsIsHeartbeat(m){
  return !!(m && (m.kind === 'ping' || m.kind === 'pong'));
}

function wsIsJsonText(m){
  if(!m || WS_OP_LABEL[m.kind] || wsIsBinaryLike(m)) return false;
  if(m._isJson !== undefined) return m._isJson;
  const t = (m.text || '').trim();
  if(!t || m.trunc || t.length > VIEW_MAX || (t[0] !== '{' && t[0] !== '[')){
    m._isJson = false;
    return false;
  }
  try{
    m._jsonVal = JSON.parse(t);
    m._isJson = true;
  }catch(e){
    m._isJson = false;
  }
  return m._isJson;
}

function wsPrettyJsonText(m){
  if(!wsIsJsonText(m)) return m ? (m.text || '') : '';
  if(m._prettyText === undefined){
    try{ m._prettyText = JSON.stringify(m._jsonVal, null, 2); }
    catch(e){ m._prettyText = m.text || ''; }
  }
  return m._prettyText;
}

function wsPrettyJsonHTML(m){
  if(m._hlPretty !== undefined) return m._hlPretty;
  const txt = wsPrettyJsonText(m);
  m._hlPretty = txt.length > VIEW_MAX ? esc(txt) : txt.split('\n').map(syntaxLine).join('\n');
  return m._hlPretty;
}

function wsTextMayOverflow(text){
  const s = String(text || '');
  if(s.length > 260) return true;
  let nl = 0;
  for(let i = 0; i < s.length; i++){
    if(s.charCodeAt(i) === 10 && ++nl >= 6) return true;
  }
  return false;
}

function wsMsgKey(m, fallbackIdx){
  return (m && typeof m.seq === 'number') ? m.seq : fallbackIdx;
}

function wsMsgBytes(m){
  if(!m) return new Uint8Array(0);
  if(m._rawBytes instanceof Uint8Array) return m._rawBytes;
  if(m.rawB64){
    try{
      m._rawBytes = bytesFromBase64(m.rawB64);
      return m._rawBytes;
    }catch(e){}
  }
  if(m.text){
    try{ return new TextEncoder().encode(m.text); }catch(e){}
  }
  return new Uint8Array(0);
}

function wsMsgBase64(m){
  if(!m) return '';
  if(m._fullB64 !== undefined) return m._fullB64;
  if(m.rawB64) return m.rawB64;
  const u8 = wsMsgBytes(m);
  return u8.length ? bytesToBase64(u8) : '';
}

function wsBytesToHexInline(u8, maxBytes){
  const lim = Math.min(u8.length, maxBytes || 64);
  const parts = [];
  for(let i = 0; i < lim; i++){
    parts.push((u8[i] < 16 ? '0' : '') + u8[i].toString(16));
  }
  return parts.join(' ') + (u8.length > lim ? ' …' : '');
}

function wsBytesToHexDump(u8, maxBytes){
  const lim = Math.min(u8.length, maxBytes || 16384);
  const lines = [];
  for(let off = 0; off < lim; off += 16){
    const addr = off.toString(16).padStart(8, '0');
    let hexL = '', hexR = '', ascii = '';
    for(let j = 0; j < 16; j++){
      const idx = off + j;
      if(idx < lim){
        const b = u8[idx];
        const h = (b < 16 ? '0' : '') + b.toString(16);
        if(j < 8) hexL += (j ? ' ' : '') + h;
        else hexR += (j > 8 ? ' ' : '') + h;
        ascii += (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.';
      } else {
        if(j < 8) hexL += (j ? ' ' : '') + '  ';
        else hexR += (j > 8 ? ' ' : '') + '  ';
      }
    }
    lines.push(`${addr}  ${hexL}  ${hexR}  |${ascii}|`);
  }
  if(u8.length > lim) lines.push(QI18N.t('di.ws_folded', { size: fmtSize(u8.length - lim) }));
  return lines.join('\n');
}

function wsParseClose(m){
  if(!m || m.kind !== 'close') return { code: 0, desc: '', reason: '' };
  let code = Number(m.closeCode || 0);
  let reason = String(m.closeReason || '');
  if(!code && m.rawB64){
    const u8 = wsMsgBytes(m);
    if(u8.length >= 2){
      code = (u8[0] << 8) | u8[1];
      if(u8.length > 2) reason = utf8FromBytes(u8.subarray(2));
    }
  }
  let desc = WS_CLOSE_CODES[code] || '';
  if(!desc && code >= 3000 && code <= 3999) desc = QI18N.t('di.ws_lib_reserved');
  else if(!desc && code >= 4000 && code <= 4999) desc = QI18N.t('di.ws_app_custom');
  return { code, desc, reason };
}

function wsIsBinaryLike(m){
  return !!(m && (m.kind === 'binary' || m.opaque));
}

function wsBinModeOf(m){
  if(!wsPanel || !m) return 'hex';
  const k = wsMsgKey(m, -1);
  if(wsPanel.binModes && wsPanel.binModes.has(k)) return wsPanel.binModes.get(k);
  const pm = wsPanel.pbMatch;
  if(pm){
    const isUp = m.dir === 'up';
    if((isUp && pm.matchedReq) || (!isUp && pm.matchedResp)) return 'pb';
  }
  return 'hex';
}

function wsCheckProtoMatch(panel){
  if(!panel || !panel.host) return;
  const url = '/api/proto/match?host=' + encodeURIComponent(panel.host) + '&path=' + encodeURIComponent(panel.path || '');
  coreFetch(url, { cache: 'no-store' })
    .then(r => r.ok ? r.json() : null)
    .then(d => {
      if(!d || wsPanel !== panel) return;
      const prev = panel.pbMatch;
      panel.pbMatch = d;
      if((d.matchedReq || d.matchedResp) || (prev && (prev.matchedReq || prev.matchedResp))){
        if(panel.pbCache) panel.pbCache.clear();
        wsRenderList();
      }
    })
    .catch(() => {});
}

const _wsPbQueue = [];
let _wsPbActive = 0;
function _wsPbPump(){
  while(_wsPbActive < 4 && _wsPbQueue.length){
    const task = _wsPbQueue.shift();
    if(!task) continue;
    _wsPbActive++;
    Promise.resolve().then(task).finally(() => {
      _wsPbActive--;
      _wsPbPump();
    });
  }
}

function wsDecodeProtoMsg(m, key){
  if(!wsPanel || !m) return { loading: false, ok: false, text: '', err: '' };
  if(!wsPanel.pbCache) wsPanel.pbCache = new Map();
  const cached = wsPanel.pbCache.get(key);
  if(cached) return cached;
  const panel = wsPanel;
  const rec = { loading: true, ok: false, text: '', messageType: '', matchedBy: '', err: '' };
  panel.pbCache.set(key, rec);
  _wsPbQueue.push(() => {
    if(wsPanel !== panel) return;
    const loadB64 = (m.trunc && m.fileLen > 0 && typeof wsFullBytes === 'function')
      ? wsFullBytes(m).then(u8 => (u8 && u8.length && typeof bytesToBase64 === 'function') ? bytesToBase64(u8) : wsMsgBase64(m))
      : Promise.resolve(wsMsgBase64(m));
    return loadB64.then(b64 => {
      if(wsPanel !== panel) return;
      const side = m.dir === 'up' ? 'req' : 'resp';
      return coreFetch('/api/proto/decode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawB64: b64 || '',
          format: 'raw',
          host: panel.host || '',
          path: panel.path || '',
          side: side,
          omitMessages: true,
        }),
      }).then(r => r.json()).then(d => {
        if(wsPanel !== panel) return;
        const fr = (d && Array.isArray(d.frames) && d.frames.length) ? d.frames[0] : null;
        const obj = fr ? ((fr.json !== undefined && fr.json !== null) ? fr.json : fr.wire) : null;
        const next = {
          loading: false,
          ok: !!(d && d.ok && obj !== null && obj !== undefined),
          text: (obj !== null && obj !== undefined) ? JSON.stringify(obj, null, 2) : '',
          compact: (obj !== null && obj !== undefined) ? JSON.stringify(obj) : '',
          messageType: (fr && fr.messageType) || '',
          matchedBy: (d && d.matchedBy) || '',
          err: (d && !d.ok ? d.error : '') || (fr && fr.error) || '',
        };
        panel.pbCache.set(key, next);
        if(!(typeof wsPatchMsgItem === 'function' && wsPatchMsgItem(key))) wsRenderList();
      });
    }).catch(e => {
      if(wsPanel !== panel) return;
      panel.pbCache.set(key, { loading: false, ok: false, text: '', compact: '', messageType: '', matchedBy: '', err: String(e && e.message || e) });
      if(!(typeof wsPatchMsgItem === 'function' && wsPatchMsgItem(key))) wsRenderList();
    });
  });
  _wsPbPump();
  return rec;
}

function wsProtoHTML(rec, expanded){
  if(!rec || rec.loading){
    return `<span class="ws-pb-meta">${esc(QI18N.t('dw.ws_pb_decoding'))}</span>`;
  }
  const tag = rec.messageType || QI18N.t('dw.ws_pb_wire');
  const badge = `<span class="ws-pb-tag">${esc(tag)}</span>`;
  if(!rec.text){
    return `${badge}<span class="ws-pb-err">${esc(rec.err || QI18N.t('dw.decode_failed'))}</span>`;
  }
  const txt = expanded ? rec.text : (rec.compact || rec.text);
  const hl = (window.QHLCore && typeof QHLCore.qhl === 'function')
    ? QHLCore.qhl(txt, 'json')
    : esc(txt);
  return `${badge}${hl}`;
}

function wsSyncFilterBtn(){
  const btn = document.getElementById('wsFilterBtn');
  if(!btn || !wsPanel) return;
  const kind = wsPanel.kindFilter || 'all';
  const showHb = !wsPanel.hideHeartbeat;
  const active = kind !== 'all' || showHb;
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-expanded', wsPanel.filterPopOpen ? 'true' : 'false');
  const parts = [];
  if(kind === 'text') parts.push(QI18N.t('di.ws_kind_text'));
  else if(kind === 'binary') parts.push(QI18N.t('di.ws_kind_binary'));
  else if(kind === 'ctl') parts.push(QI18N.t('di.ws_kind_ctl'));
  parts.push(showHb ? QI18N.t('di.ws_hb_shown') : QI18N.t('di.ws_hb_hidden'));
  btn.setAttribute('data-tip', parts.join(' · '));
}

function wsSyncActionButtons(){
  if(!wsPanel) return;
  const sendBtn = document.getElementById('wsSend');
  const holdBtn = document.getElementById('wsHold');
  const modeBtn = document.getElementById('wsMode');
  const hbBtn = document.getElementById('wsHeartbeat');
  const isChat = wsPanel.viewMode === 'chat';
  if(modeBtn){
    modeBtn.classList.toggle('on', isChat);
    const tip = isChat ? QI18N.t('di.ws_view_chat') : QI18N.t('di.ws_view_table');
    modeBtn.setAttribute('data-tip', tip);
    modeBtn.setAttribute('aria-label', tip);
    if(typeof qSetIcon === 'function') qSetIcon(modeBtn, isChat ? 'ic_state_list_table' : 'ic_editor_chat');
  }
  if(hbBtn){
    hbBtn.checked = !wsPanel.hideHeartbeat;
  }
  wsSyncFilterBtn();
  const batch = isBatchTab();
  const closed = wsPanel.loaded && !wsPanel.open;
  const apply = (btn, baseTip, reason) => {
    if(!btn) return;
    if(reason){
      btn.setAttribute('data-tip', reason);
      if(typeof setBtnDisabled === 'function') setBtnDisabled(btn, true, reason);
      else btn.disabled = true;
      btn.removeAttribute('title');
    } else {
      if(typeof setBtnDisabled === 'function') setBtnDisabled(btn, false);
      else btn.disabled = false;
      btn.removeAttribute('title');
      btn.setAttribute('data-tip', baseTip);
    }
  };
  apply(sendBtn, QI18N.t('di.ws_send_tip'),
    batch ? QI18N.t('di.ws_batch_no_send')
    : (closed ? QI18N.t('di.ws_closed_no_send') : ''));
  apply(holdBtn, QI18N.t('di.ws_hold_tip'),
    batch ? QI18N.t('di.ws_batch_no_hold')
    : (closed ? QI18N.t('di.ws_closed_no_hold') : ''));
}

function wsEnsurePanelState(f){
  const src = flowSource(f);
  if(!wsPanel || wsPanel.id !== f.id || wsPanel.source !== src){
    if(wsPanel && wsPanel._ro){
      try{ wsPanel._ro.disconnect(); }catch(e){}
      wsPanel._ro = null;
    }
    wsStopPolling();
    const prefs = wsLoadPrefs();
    wsPanel = {
      id: f.id, source: src, host: f.host || '', path: String(f.path || '').split('?')[0],
      timer: 0, liveWs: null, count: 0, msgs: [], open: !f.wsClosed,
      dropped: 0, loaded: false, loadErr: '',
      filter: '', searchOpen: false, dirFilter: 'all', kindFilter: 'all',
      viewMode: prefs.viewMode, hideHeartbeat: prefs.hideHeartbeat,
      filterPopOpen: false, _ro: null, _roRaf: 0, _savedListScroll: 0,
      autoScroll: true, expanded: new Set(), prettyJson: new Set(), binModes: new Map(),
      selectedSeq: null, inspectorOpen: false,
      inspViews: new Map(), inspWrap: true,
      inspFindOpen: false, inspFindQ: '', inspFindCs: false, inspFindRe: false, inspFindCur: 0,
      pbMatch: null, pbCache: new Map(),
      holds: [], state: null, editorOpen: false, holdOpen: false,
      editMode: 'send', editHoldId: 0, editSeq: -1, editDir: 'up', editKind: 'text', editText: '',
      pending: false,
      _vMsgs: [], _vStart: -1, _vEnd: -1, _vMode: '', _vRaf: 0, _vRowH: WS_LIST_ROW_H,
      _chatHeights: new Map(),
    };
    wsCheckProtoMatch(wsPanel);
    if(!window.__wsProtoSubBound && typeof window.subscribeConfigChanges === 'function'){
      window.__wsProtoSubBound = true;
      window.subscribeConfigChanges('proto', () => {
        if(wsPanel){
          if(wsPanel.pbCache) wsPanel.pbCache.clear();
          wsRenderList();
          wsCheckProtoMatch(wsPanel);
        }
      });
    }
  }
  return wsPanel;
}

function isWsInspectorVisible(){
  return !!(wsPanel && wsPanel.viewMode !== 'chat' && wsPanel.inspectorOpen && wsPanel.selectedSeq !== null);
}

function wsSyncSplitClasses(){
  const view = document.getElementById('wsView');
  const mainSplit = document.getElementById('wsMainSplit');
  const listPane = document.getElementById('wsListPane');
  if(!mainSplit || !wsPanel) return;
  const isChat = wsPanel.viewMode === 'chat';
  const inspVisible = isWsInspectorVisible();
  if(view) view.classList.toggle('is-inspecting', inspVisible);
  mainSplit.classList.toggle('chat-mode', isChat);
  if(listPane) listPane.classList.toggle('chat-mode', isChat);
  const searchBar = document.getElementById('wsSearchBar');
  const searchOpen = !!(wsPanel.searchOpen || wsPanel.filter);
  if(searchBar) searchBar.hidden = !searchOpen;
  const searchBtn = document.getElementById('wsSearchBtn');
  if(searchBtn){
    searchBtn.classList.toggle('on', searchOpen);
    searchBtn.setAttribute('aria-expanded', searchOpen ? 'true' : 'false');
  }
}

function wsEnsureResizeObserver(){
  if(!wsPanel) return;
  const view = document.getElementById('wsView');
  const list = document.getElementById('wsList');
  if(!view) return;
  if(wsPanel._ro){
    try{ wsPanel._ro.disconnect(); }catch(e){}
    wsPanel._ro = null;
  }
  if(wsPanel._roRaf){
    cancelAnimationFrame(wsPanel._roRaf);
    wsPanel._roRaf = 0;
  }
  const syncSize = () => {
    if(!wsPanel) return;
    if(wsPanel._roRaf) return;
    wsPanel._roRaf = requestAnimationFrame(() => {
      if(!wsPanel) return;
      wsPanel._roRaf = 0;
      const listEl = document.getElementById('wsList');
      if(wsPanel.viewMode === 'chat'){
        if(wsPanel._chatHeights) wsPanel._chatHeights.clear();
        if(listEl && wsPanel._vMsgs && wsPanel._vMsgs.length > WS_CHAT_VIRT_THRESHOLD){
          wsPaintChatVirtWindow(listEl, true);
        } else {
          wsSyncChatOverflow();
        }
      } else if(listEl && wsPanel._vMsgs && wsPanel._vMsgs.length){
        wsPaintListVirtWindow(listEl, true);
      }
    });
  };
  if(typeof ResizeObserver === 'function'){
    const ro = new ResizeObserver(syncSize);
    ro.observe(view);
    if(list) ro.observe(list);
    wsPanel._ro = ro;
  }
}

function wsSyncHeldBanner(){
  const bar = document.getElementById('wsHeldBanner');
  if(!bar || !wsPanel) return;
  const holds = wsPanel.holds || [];
  if(!holds.length){
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const txt = QI18N.t('di.ws_held_banner', { n: holds.length });
  bar.hidden = false;
  bar.innerHTML = `<span class="ws-held-banner-txt"><span class="ws-held-dot" aria-hidden="true"></span><span>${esc(txt)}</span></span>`
    + `<button type="button" class="btn sm" id="wsHeldNextBtn" data-tip="${esc(QI18N.t('di.ws_held_banner_act', { text: txt }))}">${esc(QI18N.t('di.ws_held_next'))}</button>`;
  const btn = document.getElementById('wsHeldNextBtn');
  if(btn){
    btn.onclick = () => {
      if(!wsPanel || !wsPanel.holds || !wsPanel.holds.length) return;
      const hs = wsPanel.holds;
      let idx = hs.findIndex(h => h.seq === wsPanel.selectedSeq);
      const next = hs[(idx + 1) % hs.length];
      if(!next) return;
      wsSelectFrame(next.seq, { openInspector: true, scrollIntoView: true });
    };
  }
}

// 统一建立 WS 实时推送通道：优先走 /api/flow/{id}/live?kind=ws，失败或批次回放时透明回落 GET 轮询。
function wsEnsureLive(){
  if(!wsPanel) return;
  const panel = wsPanel;
  if(isBatchTab()){
    wsStopPolling();
    if(!panel.loaded) wsFetch();
    return;
  }
  if(panel.liveWs && panel.liveWs.isOpen()) return;
  if(!panel.open && panel.loaded && !(panel.holds && panel.holds.length)){
    wsStopPolling();
    return;
  }
  const conn = openFlowLiveWS(panel.id, panel.source, 'ws', panel.count, {
    onData(data){
      if(wsPanel !== panel) return;
      wsApplyFetchPayload(panel, data);
    },
    onFallback(){
      if(wsPanel !== panel) return;
      panel.liveWs = null;
      wsFetch();
      if(panel.open && !panel.timer){
        panel.timer = setInterval(wsFetch, 1000);
      }
    },
    onDone(){
      if(wsPanel !== panel) return;
      panel.liveWs = null;
    }
  });
  if(conn){
    if(panel.timer){ clearInterval(panel.timer); panel.timer = 0; }
    panel.liveWs = conn;
    return;
  }
  wsFetch();
  if(panel.open && !panel.timer) panel.timer = setInterval(wsFetch, 1000);
}

function renderWSPanel(f){
  wsEnsurePanelState(f);
  wsEnsureLive();
  if(wsPanel.loaded || wsPanel.msgs.length){
    setTimeout(() => {
      wsSyncSplitClasses();
      wsSyncHeldBanner();
      wsRenderList();
      wsRenderInspector();
      wsUpdateStat();
      wsSyncActionButtons();
    }, 0);
  }
  const isChat = wsPanel.viewMode === 'chat';
  const showHb = !wsPanel.hideHeartbeat;
  const dir = wsPanel.dirFilter || 'all';
  const kind = wsPanel.kindFilter || 'all';
  const filterActive = kind !== 'all' || showHb;
  const searchOpen = !!(wsPanel.searchOpen || wsPanel.filter);
  const inspecting = isWsInspectorVisible();

  return `
    <div class="ws-view${inspecting ? ' is-inspecting' : ''}" id="wsView">
      <div class="ws-bar ws-bar-v3">
        <div class="ws-bar-stat" id="wsBarStat"></div>
        <div class="ws-bar-right">
          <button type="button" class="tb${searchOpen ? ' on' : ''}" id="wsSearchBtn" aria-expanded="${searchOpen ? 'true' : 'false'}" data-tip="${esc(QI18N.t('common.search'))}" data-tip-k="Ctrl+F" aria-label="${esc(QI18N.t('common.search'))}">${qSvg('ui_search')}</button>
          <button type="button" class="tb ws-filter-btn${filterActive ? ' active' : ''}" id="wsFilterBtn" aria-haspopup="dialog" aria-expanded="${wsPanel.filterPopOpen ? 'true' : 'false'}" data-tip="${esc(QI18N.t('di.ws_filter_pop_title'))}" aria-label="${esc(QI18N.t('di.ws_filter_pop_title'))}">
            ${qSvg('ic_action_settings')}
            <span class="ws-filter-dot" aria-hidden="true"></span>
          </button>
          <button type="button" class="tb ws-dir-btn up${dir === 'up' ? ' on' : ''}" id="wsDirUpBtn" data-wsdir="up" aria-pressed="${dir === 'up' ? 'true' : 'false'}" data-tip="${esc(QI18N.t('di.ws_menu_only_up'))}" aria-label="${esc(QI18N.t('di.ws_menu_only_up'))}">${qSvg('ic_action_sort_up')}</button>
          <button type="button" class="tb ws-dir-btn down${dir === 'down' ? ' on' : ''}" id="wsDirDownBtn" data-wsdir="down" aria-pressed="${dir === 'down' ? 'true' : 'false'}" data-tip="${esc(QI18N.t('di.ws_menu_only_down'))}" aria-label="${esc(QI18N.t('di.ws_menu_only_down'))}">${qSvg('ic_action_sort_down')}</button>
          <span class="ws-bar-sep" aria-hidden="true"></span>
          <button type="button" class="tb ${wsPanel.autoScroll ? 'on' : ''}" id="wsAuto" data-tip="${esc(QI18N.t('di.ws_auto_tip'))}" aria-label="${esc(QI18N.t('di.ws_auto_aria'))}">${qSvg('ui_auto_scroll')}</button>
          <button type="button" class="tb" id="wsClear" data-tip="${esc(QI18N.t('di.ws_clear_tip'))}" aria-label="${esc(QI18N.t('di.ws_clear_aria'))}">${qSvg('ic_action_clean')}</button>
          <button type="button" class="tb ${isChat ? 'on' : ''}" id="wsMode" data-tip="${esc(isChat ? QI18N.t('di.ws_view_chat') : QI18N.t('di.ws_view_table'))}" aria-label="${esc(QI18N.t('di.ws_mode_aria'))}">${qSvg(isChat ? 'ic_state_list_table' : 'ic_editor_chat')}</button>
        </div>
      </div>
      <div class="ws-search-bar" id="wsSearchBar"${searchOpen ? '' : ' hidden'}>
        ${QFINDBAR.inlineHTML({ id: 'wsFilter', placeholder: QI18N.t('di.ws_filter_ph'), value: wsPanel.filter, cs: !!wsPanel.filterCs, re: !!wsPanel.filterRe })}
        <button type="button" class="tb ws-search-close" id="wsSearchClose" data-tip="${esc(QI18N.t('common.close'))}" aria-label="${esc(QI18N.t('common.close'))}">${qSvg('ic_close')}</button>
      </div>
      <div class="ws-held-banner" id="wsHeldBanner" hidden></div>
      <div class="ws-main-split${isChat ? ' chat-mode' : ''}" id="wsMainSplit">
        <div class="ws-list-pane${isChat ? ' chat-mode' : ''}" id="wsListPane">
          <div class="ws-list-scroll ws-list${isChat ? ' chat' : ''}" id="wsList" tabindex="0"><div class="empty-hdr">${esc(QI18N.t('dp.loading_ell'))}</div></div>
        </div>
        <div class="ws-inspector" id="wsInspector"></div>
      </div>
      <div class="ws-send-drawer" id="wsSendDrawer" hidden></div>
      <div class="ws-foot" id="wsFoot">
        <span class="ws-stat" id="wsStat"></span>
        <div class="ws-foot-acts">
          <button type="button" class="ws-foot-btn" id="wsHold" data-tip="${esc(QI18N.t('di.ws_hold_tip'))}" aria-label="${esc(QI18N.t('dw.hold_msg'))}">${qSvg('ic_action_suspend_request')}<span>${esc(QI18N.t('di.ws_btn_hold'))}</span></button>
          <button type="button" class="ws-foot-btn" id="wsSend" data-tip="${esc(QI18N.t('di.ws_send_tip'))}" aria-label="${esc(QI18N.t('di.ws_send_aria'))}">${qSvg('ic_action_send')}<span>${esc(QI18N.t('di.ws_btn_send'))}</span></button>
        </div>
      </div>
    </div>`;
}

function wsApplyFetchPayload(panel, data){
  if(wsPanel !== panel || panel.clearing || panel.reloading) return;
  const firstLoad = !panel.loaded;
  panel.loaded = true;
  panel.loadErr = '';
  if(typeof data.dropped === 'number') panel.dropped = data.dropped;
  let needRender = firstLoad;
  if(isBatchTab()){
    panel.msgs = (data.messages || []).slice();
    panel.count = (typeof data.total === 'number') ? data.total : panel.msgs.length;
    needRender = true;
  } else {
    if(data.messages && data.messages.length){
      const seen = new Set();
      panel.msgs.forEach(x => { if(typeof x.seq === 'number') seen.add(x.seq); });
      const added = data.messages.filter(x => typeof x.seq !== 'number' || !seen.has(x.seq));
      if(added.length){
        panel.msgs = panel.msgs.concat(added);
        if(panel.msgs.length > WS_MAX_KEEP){
          panel.msgs = panel.msgs.slice(panel.msgs.length - WS_MAX_KEEP);
        }
        needRender = true;
      }
    }
    if(typeof data.total === 'number' && data.total > panel.count){
      panel.count = data.total;
    } else if(panel.msgs.length){
      const last = panel.msgs[panel.msgs.length - 1];
      if(typeof last.seq === 'number' && last.seq + 1 > panel.count){
        panel.count = last.seq + 1;
      }
    }
  }
  if(typeof data.open === 'boolean') panel.open = data.open;
  if(needRender){
    wsRenderList();
    if(isWsInspectorVisible()) wsSyncInspNavBtns();
  }
  if(firstLoad){
    wsSyncHeldBanner();
    wsRenderInspector();
  }
  wsApplyState(data);
  wsUpdateStat();
  wsSyncActionButtons();
  if(!panel.open && !(panel.holds && panel.holds.length)) wsStopPolling();
}

function wsFetch(){
  if(!wsPanel || wsPanel.pending || wsPanel.clearing || wsPanel.reloading) return;   // 校正/重取期间不拉，避免回填
  const panel = wsPanel;
  wsPanel.pending = true;
  coreFetch(flowApiBase(wsPanel.id, wsPanel.source) + '/ws' + (isBatchTab() ? '' : '?after=' + wsPanel.count))
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(data => {
      if(wsPanel !== panel) return;
      wsPanel.pending = false;
      wsApplyFetchPayload(panel, data);
    })
    .catch(err => {
      if(wsPanel !== panel) return;
      wsPanel.pending = false;
      if(!wsPanel.loaded){
        wsPanel.loaded = true;
        wsPanel.loadErr = (typeof err === 'number') ? ('HTTP ' + err) : QI18N.t('di.ws_conn_err');
        wsRenderList();
        wsUpdateStat();
        wsSyncActionButtons();
      }
    });
}

function wsStopPolling(){
  if(wsPanel){
    if(wsPanel.timer){ clearInterval(wsPanel.timer); wsPanel.timer = 0; }
    if(wsPanel.liveWs){ wsPanel.liveWs.close(); wsPanel.liveWs = null; }
    if(wsPanel._vRaf){ cancelAnimationFrame(wsPanel._vRaf); wsPanel._vRaf = 0; }
  }
  if(window.QDetailCM && typeof QDetailCM.release === 'function'){
    QDetailCM.release('ws-insp');
  }
}

function wsUpdateStat(){
  const barEl = document.getElementById('wsBarStat');
  const footEl = document.getElementById('wsStat');
  if(!wsPanel) return;
  if(!wsPanel.loaded){
    const loadingTxt = QI18N.t('dp.loading_ell');
    if(barEl){ barEl.textContent = loadingTxt; barEl.removeAttribute('data-tip'); }
    if(footEl){ footEl.textContent = loadingTxt; footEl.removeAttribute('data-tip'); }
    return;
  }
  let validUp = 0, validDown = 0, hbN = 0, closeN = 0, dropN = 0;
  for(const m of wsPanel.msgs){
    if(wsIsHeartbeat(m)){ hbN++; continue; }
    if(m.kind === 'close'){ closeN++; continue; }
    if(m.dropped){ dropN++; continue; }
    if(m.dir === 'up') validUp++;
    else validDown++;
  }
  const live = !!(wsPanel.open && !isBatchTab());
  const heldN = (wsPanel.holds || []).length;
  const evictedN = Number(wsPanel.dropped || 0);
  const dotCls = live ? 'open' : 'closed';
  const connText = live ? QI18N.t('di.ws_connected') : QI18N.t('di.tcp_closed');
  const heldHtml = heldN ? `<span class="ws-stat-held">${esc(QI18N.t('di.ws_held_part', { n: heldN }))}</span>` : '';
  const parts = [QI18N.t('di.ws_stat_data', { up: validUp, down: validDown })];
  if(hbN) parts.push(QI18N.t('di.ws_stat_hb', { n: hbN, state: wsPanel.hideHeartbeat ? QI18N.t('di.ws_hb_hid_st') : QI18N.t('di.ws_hb_vis_st') }));
  if(closeN) parts.push(QI18N.t('di.ws_stat_close', { n: closeN }));
  if(dropN) parts.push(QI18N.t('di.ws_stat_drop', { n: dropN }));
  if(evictedN) parts.push(QI18N.t('di.ws_stat_evict', { n: evictedN }));
  const tipText = parts.join('；');

  if(barEl){
    barEl.innerHTML = `<span class="ws-stat-pair"><span class="ws-stat-lbl">${esc(QI18N.t('di.ws_dir_up_short'))}</span><span class="ws-stat-num">${validUp}</span></span>`
      + `<span class="ws-stat-pair"><span class="ws-stat-lbl">${esc(QI18N.t('di.ws_dir_down_short'))}</span><span class="ws-stat-num">${validDown}</span></span>`;
    barEl.setAttribute('data-tip', tipText);
  }
  if(footEl){
    footEl.innerHTML = `<span class="ws-conn-dot ${dotCls}" aria-hidden="true"></span>`
      + `<span class="ws-conn-lbl ${dotCls}">${esc(connText)}</span>`
      + heldHtml;
    footEl.setAttribute('data-tip', tipText);
  }
}

function wsVisibleMsgs(){
  if(!wsPanel) return [];
  const built = QFINDBAR.buildRx(wsPanel.filter || '', !!wsPanel.filterCs, !!wsPanel.filterRe);
  wsPanel._filterRx = built.rx;
  wsPanel._filterErr = built.err;
  const rx = built.err ? null : built.rx;
  const hideHb = !!wsPanel.hideHeartbeat;
  const dirF = wsPanel.dirFilter || 'all';
  const kindF = wsPanel.kindFilter || 'all';
  if(!rx && !hideHb && dirF === 'all' && kindF === 'all') return wsPanel.msgs;
  return wsPanel.msgs.filter(m => {
    if(hideHb && wsIsHeartbeat(m)) return false;
    if(dirF === 'up' && m.dir !== 'up') return false;
    if(dirF === 'down' && m.dir !== 'down') return false;
    if(kindF === 'text' && (WS_OP_LABEL[m.kind] || wsIsBinaryLike(m))) return false;
    if(kindF === 'binary' && !wsIsBinaryLike(m)) return false;
    if(kindF === 'ctl' && !WS_OP_LABEL[m.kind]) return false;
    if(!rx) return true;
    if(m.kind === 'close'){
      const cl = wsParseClose(m);
      const hay = `close ${cl.code || ''} ${cl.desc} ${cl.reason}`;
      return QFINDBAR.matchText(hay, rx);
    }
    if(WS_OP_LABEL[m.kind]) return QFINDBAR.matchText(WS_OP_LABEL[m.kind], rx) || QFINDBAR.matchText(m.text || '', rx);
    if(wsIsBinaryLike(m)){
      const u8 = wsMsgBytes(m);
      const hex = wsBytesToHexInline(u8, 128);
      return QFINDBAR.matchText(m.kind, rx) || QFINDBAR.matchText(hex, rx) || QFINDBAR.matchText(m.rawB64 || '', rx) || QFINDBAR.matchText(m.text || '', rx);
    }
    return QFINDBAR.matchText(m.text || '', rx) || QFINDBAR.matchText(m.kind, rx);
  });
}

function wsEnsureListScrollBound(list){
  if(!list || list._wsVirtScrollBound) return;
  list._wsVirtScrollBound = true;
  list.addEventListener('scroll', () => {
    if(!wsPanel || !wsPanel._vMsgs || !wsPanel._vMsgs.length) return;
    if(wsPanel._vRaf) return;
    wsPanel._vRaf = requestAnimationFrame(() => {
      if(!wsPanel) return;
      wsPanel._vRaf = 0;
      const el = document.getElementById('wsList');
      if(!el) return;
      if(wsPanel.viewMode === 'chat'){
        if(wsPanel._vMsgs.length > WS_CHAT_VIRT_THRESHOLD) wsPaintChatVirtWindow(el, false);
      } else {
        wsPaintListVirtWindow(el, false);
      }
    });
  }, { passive: true });
}

function wsEnsureVirtShell(list, isChat){
  const wantMode = isChat ? 'chat' : 'list';
  let topEl = list.querySelector(':scope > .qd-vs-pad[data-vpad="top"]');
  let bodyEl = list.querySelector(':scope > .qd-vs-body');
  let botEl = list.querySelector(':scope > .qd-vs-pad[data-vpad="bot"]');
  if(!topEl || !bodyEl || !botEl || list.dataset.wsVmode !== wantMode){
    list.dataset.wsVmode = wantMode;
    list.innerHTML = `<div class="qd-vs-pad" data-vpad="top"></div><div class="qd-vs-body${isChat ? ' qd-vs-chat-body' : ''}"></div><div class="qd-vs-pad" data-vpad="bot"></div>`;
    topEl = list.querySelector(':scope > .qd-vs-pad[data-vpad="top"]');
    bodyEl = list.querySelector(':scope > .qd-vs-body');
    botEl = list.querySelector(':scope > .qd-vs-pad[data-vpad="bot"]');
  }
  return { topEl, bodyEl, botEl };
}

function wsPaintListVirtWindow(list, force){
  if(!wsPanel || !list) return;
  const msgs = wsPanel._vMsgs || [];
  const n = msgs.length;
  if(!n) return;
  const { topEl, bodyEl, botEl } = wsEnsureVirtShell(list, false);
  const rowH = wsPanel._vRowH || WS_LIST_ROW_H;
  const scrollTop = list.scrollTop;
  const vh = list.clientHeight || 420;
  const start = Math.max(0, Math.floor(scrollTop / rowH) - WS_LIST_OVERSCAN);
  const end = Math.min(n, Math.ceil((scrollTop + vh) / rowH) + WS_LIST_OVERSCAN);
  const topPx = start * rowH;
  const botPx = Math.max(0, (n - end) * rowH);
  topEl.style.height = topPx + 'px';
  botEl.style.height = botPx + 'px';
  if(!force && start === wsPanel._vStart && end === wsPanel._vEnd && wsPanel._vMode === 'list') return;
  wsPanel._vStart = start;
  wsPanel._vEnd = end;
  wsPanel._vMode = 'list';

  const parts = new Array(end - start);
  for(let i = start; i < end; i++){
    parts[i - start] = wsMsgHTML(msgs[i], i);
  }
  bodyEl.innerHTML = parts.join('');
  const sample = bodyEl.querySelector('.ws-tbl-row');
  if(sample && sample.offsetHeight > 0 && sample.offsetHeight !== rowH){
    wsPanel._vRowH = sample.offsetHeight;
  }
  if(wsPanel._filterRx){
    QFINDBAR.highlightDom(bodyEl, wsPanel._filterRx);
    const curRow = bodyEl.querySelector(`.ws-item[data-wsidx="${wsPanel.filterCur || 0}"]`);
    const mk = curRow && curRow.querySelector('mark.search-mark');
    if(mk) mk.classList.add('cur');
  }
}

function wsEstimateChatItemH(m, i){
  const key = wsMsgKey(m, i);
  if(wsPanel && wsPanel._chatHeights && wsPanel._chatHeights.has(key)){
    return wsPanel._chatHeights.get(key);
  }
  if(WS_OP_LABEL[m.kind]) return 34 + WS_CHAT_GAP;
  const txt = m._fullText !== undefined ? m._fullText : (m.text || '');
  if(wsPanel && wsPanel.expanded && wsPanel.expanded.has(key)){
    return Math.min(480, 110 + Math.ceil(txt.length / 40) * 18) + WS_CHAT_GAP;
  }
  if(txt.length > 180) return 152 + WS_CHAT_GAP;
  if(txt.length > 60) return 108 + WS_CHAT_GAP;
  return 82 + WS_CHAT_GAP;
}

function wsPaintChatVirtWindow(list, force){
  if(!wsPanel || !list) return;
  const msgs = wsPanel._vMsgs || [];
  const n = msgs.length;
  if(!n) return;
  const { topEl, bodyEl, botEl } = wsEnsureVirtShell(list, true);
  const scrollTop = list.scrollTop;
  const vh = list.clientHeight || 420;

  let acc = 0, start = 0;
  while(start < n){
    const h = wsEstimateChatItemH(msgs[start], start);
    if(acc + h >= scrollTop) break;
    acc += h;
    start++;
  }
  const winStart = Math.max(0, start - WS_CHAT_OVERSCAN);
  let topPx = 0;
  for(let i = 0; i < winStart; i++) topPx += wsEstimateChatItemH(msgs[i], i);

  let end = start, visAcc = acc;
  while(end < n && visAcc < scrollTop + vh){
    visAcc += wsEstimateChatItemH(msgs[end], end);
    end++;
  }
  const winEnd = Math.min(n, end + WS_CHAT_OVERSCAN);
  let botPx = 0;
  for(let i = winEnd; i < n; i++) botPx += wsEstimateChatItemH(msgs[i], i);

  if(!force && winStart === wsPanel._vStart && winEnd === wsPanel._vEnd && wsPanel._vMode === 'chat') return;
  wsPanel._vStart = winStart;
  wsPanel._vEnd = winEnd;
  wsPanel._vMode = 'chat';

  topEl.style.height = topPx + 'px';
  topEl.hidden = topPx <= 0;
  botEl.style.height = botPx + 'px';
  botEl.hidden = botPx <= 0;

  const parts = new Array(winEnd - winStart);
  for(let i = winStart; i < winEnd; i++){
    parts[i - winStart] = wsChatMsgHTML(msgs[i], i);
  }
  bodyEl.innerHTML = parts.join('');
  wsSyncChatOverflow(bodyEl);

  // 回写当前视窗真实气泡高度，持续收敛估算误差
  const items = bodyEl.children;
  for(let i = 0; i < items.length; i++){
    const seq = parseInt(items[i].dataset.seq, 10);
    const h = items[i].offsetHeight;
    if(!Number.isNaN(seq) && h > 0){
      wsPanel._chatHeights.set(seq, h + WS_CHAT_GAP);
    }
  }
  if(wsPanel._filterRx){
    QFINDBAR.highlightDom(bodyEl, wsPanel._filterRx);
    const curRow = bodyEl.querySelector(`.ws-item[data-wsidx="${wsPanel.filterCur || 0}"]`);
    const mk = curRow && curRow.querySelector('mark.search-mark');
    if(mk) mk.classList.add('cur');
  }
}

function wsScrollListToIndex(idx, align){
  const list = document.getElementById('wsList');
  if(!list || !wsPanel || !wsPanel._vMsgs || !wsPanel._vMsgs.length) return;
  const msgs = wsPanel._vMsgs;
  const clamped = Math.max(0, Math.min(msgs.length - 1, idx));
  const vh = list.clientHeight || 420;
  let y = 0;
  if(wsPanel.viewMode === 'chat'){
    for(let i = 0; i < clamped; i++) y += wsEstimateChatItemH(msgs[i], i);
  } else {
    y = clamped * (wsPanel._vRowH || WS_LIST_ROW_H);
  }
  if(align === 'center') list.scrollTop = Math.max(0, y - Math.floor(vh / 2));
  else list.scrollTop = Math.max(0, y - 34);
  if(wsPanel.viewMode === 'chat'){
    if(msgs.length > WS_CHAT_VIRT_THRESHOLD) wsPaintChatVirtWindow(list, true);
  } else {
    wsPaintListVirtWindow(list, true);
  }
}

function wsStepListFind(delta){
  const list = document.getElementById('wsList');
  if(!wsPanel || !list || !wsPanel._filterRx) return;
  const msgs = wsPanel._vMsgs || [];
  if(!msgs.length) return;
  const isChatDirect = wsPanel.viewMode === 'chat' && msgs.length <= WS_CHAT_VIRT_THRESHOLD;
  if(isChatDirect){
    const hits = list.querySelectorAll('mark.search-mark');
    if(!hits.length) return;
    wsPanel.filterCur = QFINDBAR.setCurrentHit(hits, (wsPanel.filterCur || 0) + delta, true);
    if(wsPanel.findCtrl){
      wsPanel.findCtrl.updateStatus({
        q: wsPanel.filter || '', cur: wsPanel.filterCur, hits: hits.length,
        rowMatched: wsPanel._lastMatched, rowTotal: wsPanel.msgs.length, err: false
      });
    }
    return;
  }
  const n = msgs.length;
  wsPanel.filterCur = (((wsPanel.filterCur || 0) + delta) % n + n) % n;
  wsScrollListToIndex(wsPanel.filterCur, 'center');
  if(wsPanel.findCtrl){
    wsPanel.findCtrl.updateStatus({
      q: wsPanel.filter || '', cur: wsPanel.filterCur, hits: n,
      rowMatched: n, rowTotal: wsPanel.msgs.length, err: false
    });
  }
}

function wsRenderList(opts){
  const list = document.getElementById('wsList');
  if(!list || !wsPanel) return;
  const isChat = wsPanel.viewMode === 'chat';
  list.classList.toggle('chat', isChat);
  wsSyncSplitClasses();
  if(!wsPanel.loaded && !wsPanel.msgs.length){
    wsPanel._vMsgs = [];
    list.removeAttribute('data-ws-vmode');
    list.innerHTML = '<div class="empty-hdr">' + esc(QI18N.t('dp.loading_ell')) + '</div>';
    return;
  }
  if(wsPanel.loadErr && !wsPanel.msgs.length){
    wsPanel._vMsgs = [];
    list.removeAttribute('data-ws-vmode');
    list.innerHTML = `<div class="empty-hdr">${esc(QI18N.t('di.ws_load_fail', { err: wsPanel.loadErr }))}</div>`;
    return;
  }
  const msgs = wsVisibleMsgs();
  wsPanel._lastMatched = msgs.length;
  wsPanel._vMsgs = msgs;
  const keep = list.scrollTop;
  const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 8;
  const filterChanged = !!(opts && opts.filterChanged);

  if(!msgs.length){
    list.removeAttribute('data-ws-vmode');
    list.classList.remove('qd-vs-scroll');
    const hiddenHb = wsPanel.hideHeartbeat ? wsPanel.msgs.filter(wsIsHeartbeat).length : 0;
    const hasExtraFilter = !!(wsPanel.filter || wsPanel.dirFilter !== 'all' || wsPanel.kindFilter !== 'all');
    let emptyTxt = QI18N.t('di.ws_no_msg');
    if(hasExtraFilter) emptyTxt = QI18N.t('di.ws_no_match');
    else if(hiddenHb > 0) emptyTxt = QI18N.t('di.ws_only_hb', { n: hiddenHb });
    list.innerHTML = `<div class="empty-hdr">${emptyTxt}</div>`;
    if(wsPanel.findCtrl){
      wsPanel.findCtrl.updateStatus({
        q: wsPanel.filter || '', cur: 0, hits: 0,
        rowMatched: 0, rowTotal: wsPanel.msgs.length, err: !!wsPanel._filterErr
      });
    }
    return;
  }

  wsEnsureListScrollBound(list);

  // 对话模式在消息量 <= 60 时直接渲染全量，零高度估算误差；超过阈值自动切动态高度虚拟滚动。
  if(isChat && msgs.length <= WS_CHAT_VIRT_THRESHOLD){
    list.removeAttribute('data-ws-vmode');
    list.classList.remove('qd-vs-scroll');
    list.innerHTML = msgs.map((m, i) => wsChatMsgHTML(m, i)).join('');
    wsSyncChatOverflow(list);
    const hits = wsPanel._filterRx ? QFINDBAR.highlightDom(list, wsPanel._filterRx) : [];
    if(hits.length) wsPanel.filterCur = QFINDBAR.setCurrentHit(hits, wsPanel.filterCur || 0, filterChanged);
    else wsPanel.filterCur = 0;
    if(wsPanel.findCtrl){
      wsPanel.findCtrl.updateStatus({
        q: wsPanel.filter || '', cur: wsPanel.filterCur, hits: hits.length,
        rowMatched: msgs.length, rowTotal: wsPanel.msgs.length, err: !!wsPanel._filterErr
      });
    }
    if(wsPanel.autoScroll && (atBottom || filterChanged)) list.scrollTop = list.scrollHeight;
    else list.scrollTop = keep;
    return;
  }

  // 虚拟渲染分支（表格模式全量虚拟化 + 大量对话气泡动态高度虚拟化）
  list.classList.add('qd-vs-scroll');
  if(filterChanged) wsPanel.filterCur = 0;
  if(wsPanel.filterCur >= msgs.length) wsPanel.filterCur = 0;

  if(isChat) wsPaintChatVirtWindow(list, true);
  else wsPaintListVirtWindow(list, true);

  if(wsPanel.autoScroll && (atBottom || filterChanged)){
    list.scrollTop = list.scrollHeight;
    if(isChat) wsPaintChatVirtWindow(list, true);
    else wsPaintListVirtWindow(list, true);
  } else {
    list.scrollTop = keep;
    if(isChat) wsPaintChatVirtWindow(list, true);
    else wsPaintListVirtWindow(list, true);
  }

  if(wsPanel.findCtrl){
    wsPanel.findCtrl.updateStatus({
      q: wsPanel.filter || '',
      cur: wsPanel._filterRx ? (wsPanel.filterCur || 0) : 0,
      hits: wsPanel._filterRx ? msgs.length : 0,
      rowMatched: msgs.length,
      rowTotal: wsPanel.msgs.length,
      err: !!wsPanel._filterErr
    });
  }
}

// WS 消息体做代码着色（与「原始/Raw」同一套 token 色）。
// 判定严格（JSON.parse 成功）—— 被截断的消息天然解析失败 ⇒ 保持纯文本。
function wsTextHTML(m){
  if(m._hl !== undefined) return m._hl;
  const text = m.text || '';
  let html;
  if(m.trunc || text.length > VIEW_MAX){
    html = esc(text);
  } else {
    try{ JSON.parse(text); html = text.split('\n').map(syntaxLine).join('\n'); }
    catch(e){ html = esc(text); }
  }
  m._hl = html;
  return html;
}

// 按需拉取 ws 消息完整原始字节（超过预览的部分在消息日志里）。
async function wsFullBytes(m){
  if(!m) return new Uint8Array(0);
  if(!m.trunc || !(m.fileLen > 0)) return wsMsgBytes(m);
  if(m._fullBytes instanceof Uint8Array) return m._fullBytes;
  const sz = Number(m.size || m.fileLen || 0);
  if(sz > 32 * 1024 * 1024){ toast(QI18N.t('di.ws_too_big_toast', { size: fmtSize(sz) })); return wsMsgBytes(m); }
  try{
    const r = await coreFetch(flowApiBase(wsPanel.id, wsPanel.source) + '/wsmsg?seq=' + encodeURIComponent(m.seq));
    if(!r.ok){ const d = await r.json().catch(() => ({})); toast(QI18N.t('di.ws_full_fail', { msg: (d && d.error) || ('HTTP ' + r.status) })); return wsMsgBytes(m); }
    const u8 = new Uint8Array(await r.arrayBuffer());
    m._fullBytes = u8;
    m._rawBytes = u8;
    m._fullText = new TextDecoder('utf-8', { fatal: false }).decode(u8);
    if(wsIsBinaryLike(m)) m._fullB64 = bytesToBase64(u8);
    return u8;
  }catch(e){ toast(QI18N.t('di.ws_full_fail', { msg: e && e.message || e })); return wsMsgBytes(m); }
}

// 按需拉取 ws 消息完整正文（文本消息返回 UTF-8，二进制消息优先给 Base64 或 UTF-8）。
async function wsFullText(m){
  if(!m) return '';
  if(!m.trunc || !(m.fileLen > 0)) return m.text || '';
  if(m._fullText !== undefined) return m._fullText;
  await wsFullBytes(m);
  return m._fullText !== undefined ? m._fullText : (m.text || '');
}

async function wsFullEditPayload(m){
  if(!m) return '';
  if(m.kind === 'binary'){
    if(m.trunc && m.fileLen > 0){
      const u8 = await wsFullBytes(m);
      return u8.length ? bytesToBase64(u8) : wsMsgBase64(m);
    }
    return wsMsgBase64(m);
  }
  return wsFullText(m);
}

// 列表模式单条消息正文列 HTML（全量渲染与原地局部更新共用）
function wsListBodyColHTML(m, i){
  const key = wsMsgKey(m, i);
  const opq = m.opaque ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_opq_tip')) + '">' + esc(QI18N.t('di.ws_badge_opq')) + '</span>' : '';
  const streamBadge = m.streamed ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_stream_tip')) + '">' + esc(QI18N.t('di.ws_badge_stream')) + '</span>' : '';
  const capBadge = m.capped ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_cap_tip')) + '">' + esc(QI18N.t('di.ws_badge_cap')) + '</span>' : '';
  const expanded = wsPanel.expanded.has(key);
  const truncHint = m.trunc ? '<span class="ws-trunc">' + (m.capped ? QI18N.t('di.ws_pv_cap', { size: fmtSize(Number(m.fileLen || 0)) }) : QI18N.t('di.ws_pv_full', { size: fmtSize(Number(m.fileLen || m.size || 0)) })) + '</span>' : '';
  if(wsIsBinaryLike(m)){
    const mode = wsBinModeOf(m);
    const u8 = wsMsgBytes(m);
    let contentHtml = '';
    let extraCls = '';
    if(mode === 'hex'){
      if(expanded){
        contentHtml = esc(wsBytesToHexDump(u8, 16384));
        extraCls = ' ws-hex';
      } else {
        contentHtml = esc(wsBytesToHexInline(u8, 64));
      }
    } else if(mode === 'b64'){
      const b64 = wsMsgBase64(m);
      contentHtml = esc(expanded ? b64 : b64.slice(0, 256) + (b64.length > 256 ? '…' : ''));
    } else if(mode === 'pb'){
      const rec = wsDecodeProtoMsg(m, key);
      contentHtml = wsProtoHTML(rec, expanded);
      if(expanded) extraCls = ' ws-pb';
    } else {
      contentHtml = esc(m._fullText !== undefined ? m._fullText : (m.text || utf8FromBytes(u8)));
    }
    const modePill = !expanded
      ? `<button type="button" class="ws-fmt-pill" data-wsfmt="${key}" data-tip="${esc(QI18N.t('di.ws_fmt_bin_tip'))}">${WS_BIN_LABELS[mode]}</button>`
      : '';
    const modeBar = expanded
      ? `<div class="ws-fmt-bar" data-wsfmt-bar="${key}">${WS_BIN_MODES.map(md => `<button type="button" class="ws-fmt-btn${md === mode ? ' on' : ''}" data-wsfmt-set="${md}" data-wsfmt-seq="${key}">${WS_BIN_LABELS[md]}</button>`).join('')}</div>`
      : '';
    return `<div class="ws-body-col">${modeBar}<div class="ws-body-line">${opq}${streamBadge}${capBadge}${modePill}<span class="ws-text${wsPanel.wrap ? ' wrap' : ''}${expanded ? ' expanded' : ''}${extraCls}">${contentHtml}${truncHint}</span></div></div>`;
  }
  return `<div class="ws-body-col"><div class="ws-body-line">${opq}${streamBadge}${capBadge}<span class="ws-text${wsPanel.wrap ? ' wrap' : ''}${expanded ? ' expanded' : ''}">${wsTextHTML(m)}${truncHint}</span></div></div>`;
}

// 对话模式单个气泡内部 HTML（溢出与展开按钮统一由 wsSyncChatOverflow 基于真实 DOM 高度精确控制）
function wsChatBubbleInnerHTML(m, i){
  const key = wsMsgKey(m, i);
  const expanded = wsPanel.expanded.has(key);
  const isPretty = !!(wsPanel.prettyJson && wsPanel.prettyJson.has(key));
  const isBin = wsIsBinaryLike(m);

  let headHtml = '';
  let contentHtml = '';
  let textCls = 'ws-text ws-chat-text';
  let hexMoreAttr = '';
  if(isBin){
    const mode = wsBinModeOf(m);
    const u8 = wsMsgBytes(m);
    headHtml = `<div class="ws-bubble-head"><div class="ws-fmt-bar" data-wsfmt-bar="${key}">${WS_BIN_MODES.map(md => `<button type="button" class="ws-fmt-btn${md === mode ? ' on' : ''}" data-wsfmt-set="${md}" data-wsfmt-seq="${key}">${WS_BIN_LABELS[md]}</button>`).join('')}</div></div>`;
    if(mode === 'hex'){
      if(u8.length > 32) hexMoreAttr = ' data-ws-hex-more="1"';
      if(expanded){
        contentHtml = esc(wsBytesToHexDump(u8, 16384));
        textCls += ' ws-hex';
      } else {
        contentHtml = esc(wsBytesToHexInline(u8, 96));
        textCls += ' clamped';
      }
    } else if(mode === 'b64'){
      contentHtml = esc(wsMsgBase64(m));
      if(!expanded) textCls += ' clamped';
    } else if(mode === 'pb'){
      const rec = wsDecodeProtoMsg(m, key);
      contentHtml = wsProtoHTML(rec, true);
      textCls += ' ws-pb';
      if(!expanded) textCls += ' clamped';
    } else {
      const utf8Txt = m._fullText !== undefined ? m._fullText : (m.text || utf8FromBytes(u8));
      contentHtml = esc(utf8Txt);
      if(!expanded) textCls += ' clamped';
    }
  } else {
    contentHtml = isPretty ? wsPrettyJsonHTML(m) : wsTextHTML(m);
    if(!expanded) textCls += ' clamped';
  }

  const truncHint = m.trunc
    ? (m.capped ? QI18N.t('di.ws_pv_cap', { size: fmtSize(Number(m.fileLen || 0)) }) : QI18N.t('di.ws_pv_full', { size: fmtSize(Number(m.fileLen || m.size || 0)) }))
    : '';
  const hasTrunc = !!truncHint;
  const footLbl = truncHint || (expanded ? QI18N.t('di.ws_expanded') : QI18N.t('di.ws_pv_6'));
  const footHidden = (!expanded && !hasTrunc) ? ' hidden' : '';
  const btnHidden = !expanded ? ' hidden' : '';
  const btnTxt = expanded ? QI18N.t('fa.collapse') : QI18N.t('di.ws_expand_full');
  const footHtml = `<div class="ws-bubble-foot" data-ws-trunc="${hasTrunc ? '1' : '0'}"${footHidden}><span class="ws-foot-lbl">${esc(footLbl)}</span><button type="button" class="ws-chat-toggle" data-wstoggle="${key}"${btnHidden}>${esc(btnTxt)}</button></div>`;

  return `${headHtml}<div class="ws-bubble-body"><span class="${textCls}"${hexMoreAttr}>${contentHtml}</span></div>${footHtml}`;
}

// 基于真实渲染高度精确同步对话模式「展开全文 / 收起」按钮显隐，避免不超过 6 行的消息误现展开入口
function wsSyncChatOverflow(scopeEl){
  if(!wsPanel || wsPanel.viewMode !== 'chat') return;
  const list = document.getElementById('wsList');
  if(!list || list.clientWidth <= 0) return;
  const rows = (scopeEl && scopeEl.classList && scopeEl.classList.contains('ws-chat-row'))
    ? [scopeEl]
    : (scopeEl || list).querySelectorAll('.ws-chat-row');
  rows.forEach(row => {
    const textEl = row.querySelector('.ws-chat-text');
    const foot = row.querySelector('.ws-bubble-foot');
    const toggleBtn = row.querySelector('[data-wstoggle]');
    if(!textEl || !foot || !toggleBtn) return;
    const lblEl = foot.querySelector('.ws-foot-lbl');
    const key = parseInt(row.dataset.seq, 10);
    const hasTrunc = foot.dataset.wsTrunc === '1';
    const hexMore = textEl.dataset.wsHexMore === '1';
    const expanded = !Number.isNaN(key) && wsPanel.expanded.has(key);

    if(!expanded){
      const overflow = hexMore || (textEl.scrollHeight > textEl.clientHeight + 1);
      toggleBtn.hidden = !overflow;
      toggleBtn.textContent = QI18N.t('di.ws_expand_full');
      foot.hidden = !(overflow || hasTrunc);
      if(lblEl && !hasTrunc) lblEl.textContent = QI18N.t('di.ws_pv_6');
    } else {
      const cs = getComputedStyle(textEl);
      const lh = parseFloat(cs.lineHeight) || 19;
      const canFold = hexMore || (textEl.scrollHeight > lh * 6 + 2);
      if(!canFold){
        if(!Number.isNaN(key)) wsPanel.expanded.delete(key);
        textEl.classList.add('clamped');
        toggleBtn.hidden = true;
        foot.hidden = !hasTrunc;
        if(lblEl && !hasTrunc) lblEl.textContent = QI18N.t('di.ws_pv_6');
      } else {
        toggleBtn.hidden = false;
        toggleBtn.textContent = QI18N.t('fa.collapse');
        foot.hidden = false;
        if(lblEl && !hasTrunc) lblEl.textContent = QI18N.t('di.ws_expanded');
      }
    }
  });
}

// 原地更新单条消息（展开/收起、JSON 格式化、二进制视图切换时保留外层节点与右上角操作栏，避免 hover 重算闪烁）
function wsPatchMsgItem(seqKey){
  const list = document.getElementById('wsList');
  if(!list || !wsPanel) return false;
  const item = list.querySelector(`.ws-item[data-seq="${seqKey}"]`);
  if(!item){
    // 虚拟滚动窗口外的消息无需立刻动 DOM，但若该帧正在单帧检视器内打开则需同步刷新检视器。
    if(wsPanel.selectedSeq === seqKey && wsPanel.viewMode !== 'chat') wsRenderInspector();
    return true;
  }
  const idx = parseInt(item.dataset.wsidx, 10);
  const msgs = wsPanel._vMsgs && wsPanel._vMsgs.length ? wsPanel._vMsgs : wsVisibleMsgs();
  const m = msgs.find((x, i) => wsMsgKey(x, i) === seqKey) || msgs[idx];
  if(!m || WS_OP_LABEL[m.kind]) return false;
  const keepScroll = list.scrollTop;
  if(wsPanel.viewMode === 'chat'){
    const bubble = item.querySelector('.ws-bubble');
    if(!bubble) return false;
    bubble.innerHTML = wsChatBubbleInnerHTML(m, idx);
    const jsonBtn = item.querySelector('[data-wsfmt-json]');
    if(jsonBtn){
      const isPretty = !!(wsPanel.prettyJson && wsPanel.prettyJson.has(seqKey));
      jsonBtn.classList.toggle('on', isPretty);
      jsonBtn.setAttribute('data-tip', isPretty ? QI18N.t('di.ws_json_compact') : QI18N.t('di.ws_json_pretty'));
    }
    wsSyncChatOverflow(item);
    if(wsPanel._chatHeights && item.offsetHeight > 0){
      wsPanel._chatHeights.set(seqKey, item.offsetHeight + WS_CHAT_GAP);
    }
  } else {
    item.outerHTML = wsMsgHTML(m, idx);
    if(wsPanel.selectedSeq === seqKey) wsRenderInspector();
  }
  list.scrollTop = keepScroll;
  return true;
}

function wsMsgHTML(m, i){
  const label = WS_OP_LABEL[m.kind];
  const key = wsMsgKey(m, i);
  const seqNum = (typeof m.seq === 'number') ? (m.seq + 1) : (i + 1);
  const isUp = m.dir === 'up';
  const dirLabel = isUp ? QI18N.t('di.ws_dir_up_short') : QI18N.t('di.ws_dir_down_short');
  const timeFull = wsFmtDateTimeFull(m.ts);
  const rowTip = `${QI18N.t('di.ws_dir_tip_row', { seq: seqNum, dir: dirLabel, time: timeFull })} · ${fmtSize(m.size || 0)}`;
  const held = (wsPanel.holds || []).find(h => h.seq === m.seq && m.seq !== undefined);
  const sel = wsPanel.selectedSeq === key;

  const badges = [
    m.injected ? '<span class="ws-badge ws-badge-inj" data-tip="' + esc(QI18N.t('di.ws_badge_inj_tip')) + '">' + esc(QI18N.t('di.ws_badge_inj')) + '</span>' : '',
    m.zipped ? '<span class="ws-badge ws-badge-zip" data-tip="' + esc(QI18N.t('di.ws_badge_zip_tip')) + '">' + esc(QI18N.t('di.ws_badge_zip')) + '</span>' : '',
    m.opaque ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_opq_tip')) + '">' + esc(QI18N.t('di.ws_badge_opq')) + '</span>' : '',
    m.streamed ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_stream_tip')) + '">' + esc(QI18N.t('di.ws_badge_stream')) + '</span>' : '',
    m.capped ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_cap_tip')) + '">' + esc(QI18N.t('di.ws_badge_cap')) + '</span>' : '',
    m.dropped ? '<span class="ws-badge ws-badge-drop" data-tip="' + esc(QI18N.t('di.ws_badge_drop_tip')) + '">' + esc(QI18N.t('di.ws_badge_drop')) + '</span>' : '',
  ].filter(Boolean).join('');

  let mainHtml = '';
  if(label){
    if(m.kind === 'close'){
      const cl = wsParseClose(m);
      const codeCls = cl.code === 1000 ? ' ok' : (cl.code >= 1002 && cl.code !== 1001 ? ' err' : '');
      const codeHtml = cl.code ? `<span class="ws-close-code${codeCls}">${cl.code}${cl.desc ? ' · ' + esc(cl.desc) : ''}</span>` : '';
      mainHtml = `<span class="ws-ctl ws-ctl-close">${label}</span>${codeHtml}${cl.reason ? `<span class="ws-row-preview">${esc(cl.reason)}</span>` : ''}`;
    } else {
      const pTxt = m.size ? (m.text ? m.text : wsBytesToHexInline(wsMsgBytes(m), 32)) : '';
      mainHtml = `<span class="ws-ctl ws-ctl-${m.kind}">${label}</span>${pTxt ? `<span class="ws-row-preview">${esc(pTxt)}</span>` : ''}`;
    }
  } else if(wsIsBinaryLike(m)){
    const mode = wsBinModeOf(m);
    const pill = `<span class="ws-fmt-pill">${WS_BIN_LABELS[mode]}</span>`;
    let preview = '';
    if(mode === 'pb'){
      const rec = wsPanel.pbCache ? wsPanel.pbCache.get(key) : null;
      preview = (rec && rec.compact) ? rec.compact : ((rec && rec.messageType) ? rec.messageType : wsBytesToHexInline(wsMsgBytes(m), 48));
    } else if(mode === 'b64'){
      preview = wsMsgBase64(m).slice(0, 140);
    } else if(mode === 'utf8'){
      preview = (m._fullText !== undefined ? m._fullText : (m.text || utf8FromBytes(wsMsgBytes(m)))).replace(/\s+/g, ' ').slice(0, 180);
    } else {
      preview = wsBytesToHexInline(wsMsgBytes(m), 48);
    }
    mainHtml = `${badges}${pill}<span class="ws-row-preview">${esc(preview)}</span>`;
  } else {
    const raw = (m._fullText !== undefined ? m._fullText : (m.text || '')).replace(/\s+/g, ' ').slice(0, 220);
    mainHtml = `${badges}<span class="ws-row-preview">${esc(raw)}</span>`;
  }

  return `<div class="ws-tbl-row ws-item ${m.dir} ${m.kind}${m.dropped ? ' dropped' : ''}${held ? ' held' : ''}${sel ? ' sel' : ''}" data-wsidx="${i}" data-seq="${key}" data-tip="${esc(rowTip)}" role="option" aria-selected="${sel ? 'true' : 'false'}">
    ${wsDirArrowHTML(m)}
    <span class="ws-row-main">${mainHtml}</span>
  </div>`;
}

// ==================== Master-Detail 单帧检视器与 WS 专属全宽容器 ====================
function wsFindMsgBySeq(seq){
  if(!wsPanel || seq === null || seq === undefined) return null;
  const hit = wsPanel.msgs.find((x, i) => wsMsgKey(x, i) === seq);
  return hit || null;
}

function wsInspAvailableViews(m){
  if(!m || WS_OP_LABEL[m.kind]) return [];
  if(wsIsBinaryLike(m)) return ['hex', 'b64', 'utf8', 'pb'];
  if(wsIsJsonText(m)) return ['json', 'tree', 'text', 'hex'];
  return ['text', 'hex'];
}

function wsInspViewOf(m){
  if(!wsPanel || !m) return 'text';
  const views = wsInspAvailableViews(m);
  if(!views.length) return 'ctl';
  const key = wsMsgKey(m, -1);
  if(wsPanel.inspViews && wsPanel.inspViews.has(key)){
    const saved = wsPanel.inspViews.get(key);
    if(views.includes(saved)) return saved;
  }
  if(wsIsBinaryLike(m)) return wsBinModeOf(m);
  return wsIsJsonText(m) ? 'json' : 'text';
}

function wsSyncInspNavBtns(){
  if(!wsPanel) return;
  const prevBtn = document.getElementById('wsInspPrevBtn');
  const nextBtn = document.getElementById('wsInspNextBtn');
  if(!prevBtn && !nextBtn) return;
  const msgs = wsVisibleMsgs();
  const idx = msgs.findIndex((x, i) => wsMsgKey(x, i) === wsPanel.selectedSeq);
  if(prevBtn) prevBtn.disabled = !(idx > 0);
  if(nextBtn) nextBtn.disabled = !(idx >= 0 && idx < msgs.length - 1);
}

function wsStepInspector(delta){
  if(!wsPanel) return;
  const msgs = wsVisibleMsgs();
  if(!msgs.length) return;
  const idx = msgs.findIndex((x, i) => wsMsgKey(x, i) === wsPanel.selectedSeq);
  if(idx < 0) return;
  const nextIdx = idx + delta;
  if(nextIdx < 0 || nextIdx >= msgs.length) return;
  const target = msgs[nextIdx];
  wsSelectFrame(wsMsgKey(target, nextIdx), { openInspector: true, scrollIntoView: true });
}

function wsCloseInspector(){
  if(!wsPanel) return;
  wsPanel.inspectorOpen = false;
  wsPanel.inspFindOpen = false;
  if(window.QDetailCM) QDetailCM.release('ws-insp');
  wsSyncSplitClasses();
  const list = document.getElementById('wsList');
  if(list){
    list.scrollTop = wsPanel._savedListScroll || 0;
    if(wsPanel.viewMode !== 'chat') wsPaintListVirtWindow(list, true);
  }
}

function wsSelectFrame(seq, opts){
  if(!wsPanel) return;
  opts = opts || {};
  const list = document.getElementById('wsList');
  const alreadyOpen = isWsInspectorVisible();
  if(!alreadyOpen && opts.openInspector){
    wsPanel._savedListScroll = list ? list.scrollTop : 0;
    // 打开整片详情时自动收起普通发送抽屉，避免挤占详情高度；保留挂起改写抽屉
    if(wsPanel.editorOpen && wsPanel.editMode === 'send'){
      wsPanel.editorOpen = false;
      if(typeof wsSyncPanels === 'function') wsSyncPanels();
    }
  }
  wsPanel.selectedSeq = seq;
  if(opts.openInspector){
    wsPanel.inspectorOpen = true;
  }
  wsSyncSplitClasses();
  if(opts.scrollIntoView && wsPanel._vMsgs && wsPanel._vMsgs.length){
    const idx = wsPanel._vMsgs.findIndex((x, i) => wsMsgKey(x, i) === seq);
    if(idx >= 0) wsScrollListToIndex(idx, 'center');
  }
  if(list){
    list.querySelectorAll('.ws-tbl-row.sel').forEach(el => {
      el.classList.remove('sel');
      el.setAttribute('aria-selected', 'false');
    });
    const row = list.querySelector(`.ws-item[data-seq="${seq}"]`);
    if(row && row.classList.contains('ws-tbl-row')){
      row.classList.add('sel');
      row.setAttribute('aria-selected', 'true');
    }
  }
  wsRenderInspector();
}

function wsExportMsgFrame(m){
  if(!m) return;
  const seqNum = (typeof m.seq === 'number') ? (m.seq + 1) : 1;
  const dirTag = m.dir === 'up' ? 'sent' : 'recv';
  if(wsIsBinaryLike(m)){
    const load = (m.trunc && m.fileLen > 0) ? wsFullBytes(m) : Promise.resolve(wsMsgBytes(m));
    load.then(u8 => {
      const blob = new Blob([u8], { type: 'application/octet-stream' });
      const fname = `ws-frame-${seqNum}-${dirTag}.bin`;
      if(typeof qingDownload === 'function'){
        qingDownload(fname, blob, { okMsg: QI18N.t('di.ws_exported') });
      }else{
        toast(t('io.export_desktop_only'));
      }
    });
    return;
  }
  const load = (m.trunc && m.fileLen > 0) ? wsFullText(m) : Promise.resolve(m.text || '');
  load.then(t => {
    const ext = wsIsJsonText(m) ? 'json' : 'txt';
    const blob = new Blob([t], { type: 'text/plain;charset=utf-8' });
    const fname = `ws-frame-${seqNum}-${dirTag}.${ext}`;
    if(typeof qingDownload === 'function'){
      qingDownload(fname, blob, { okMsg: QI18N.t('di.ws_exported') });
    }else{
      toast(t('io.export_desktop_only'));
    }
  });
}

function wsCopyMsgFrame(m, formatJson){
  if(!m) return;
  const key = wsMsgKey(m, -1);
  const doCopy = (txt) => { if(typeof copyText === 'function') copyText(txt, QI18N.t('dw.copied_msg')); };
  if(wsIsBinaryLike(m)){
    const mode = wsInspViewOf(m);
    if(mode === 'pb' && wsPanel && wsPanel.pbCache){
      const cached = wsPanel.pbCache.get(key);
      if(cached && cached.text){ doCopy(cached.text); return; }
    }
    const load = (m.trunc && m.fileLen > 0) ? wsFullBytes(m) : Promise.resolve(wsMsgBytes(m));
    load.then(u8 => {
      if(mode === 'b64') doCopy(u8.length ? bytesToBase64(u8) : wsMsgBase64(m));
      else if(mode === 'utf8') doCopy(m._fullText !== undefined ? m._fullText : utf8FromBytes(u8));
      else doCopy(wsBytesToHexDump(u8, u8.length || 16384));
    });
    return;
  }
  const load = (m.trunc && m.fileLen > 0) ? wsFullText(m) : Promise.resolve(m.text || '');
  load.then(t => {
    if(formatJson){
      try{ doCopy(JSON.stringify(JSON.parse(t), null, 2)); return; }catch(e){}
    }
    doCopy(t);
  });
}

function wsClearInspMarks(root){
  if(!root) return;
  const marks = root.querySelectorAll('mark.search-mark');
  if(!marks.length) return;
  const parents = new Set();
  marks.forEach(mk => {
    const p = mk.parentNode;
    if(p){ p.replaceChild(document.createTextNode(mk.textContent), mk); parents.add(p); }
  });
  parents.forEach(p => p.normalize());
}

function wsApplyInspFind(scrollCur){
  const body = document.getElementById('wsInspBody');
  const bar = document.getElementById('wsInspFindBar');
  const cnt = document.getElementById('wsInspFindCount');
  if(!body || !wsPanel) return;
  const hexWrap = body.querySelector('.qd-hex-wrap');
  const hexCtrl = (hexWrap && hexWrap._qdHexFind) ? hexWrap._qdHexFind : null;
  const cmCtrl = (window.QDetailCM && typeof QDetailCM.ctrlOf === 'function') ? QDetailCM.ctrlOf(body) : null;
  const hexBtn = document.getElementById('wsInspFindHex');
  const aaBtn = document.getElementById('wsInspFindAa');
  const reBtn = document.getElementById('wsInspFindRe');
  if(hexBtn){ hexBtn.hidden = !hexCtrl; hexBtn.classList.toggle('on', !!wsPanel.inspFindHex); }
  const hideTextOpts = !!(hexCtrl && wsPanel.inspFindHex);
  if(aaBtn) aaBtn.hidden = hideTextOpts;
  if(reBtn) reBtn.hidden = hideTextOpts;

  const q = wsPanel.inspFindOpen ? (wsPanel.inspFindQ || '') : '';
  if(hexCtrl){
    if(!q){
      hexCtrl.clear();
      if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: '', bad: false, hasHits: false, boxBad: false });
      return;
    }
    const res = hexCtrl.search(q, { hexMode: !!wsPanel.inspFindHex, cs: !!wsPanel.inspFindCs, re: !!wsPanel.inspFindRe });
    if(res.err){
      const msg = res.err === 'hex' ? QI18N.t('detail.find_hex_invalid') : QI18N.t('ex.regex_invalid');
      if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: msg, bad: true, hasHits: false, boxBad: true });
      return;
    }
    if(!res.hits){
      wsPanel.inspFindCur = 0;
      if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: QI18N.t('common.no_results'), bad: true, hasHits: false, boxBad: false });
      return;
    }
    wsPanel.inspFindCur = res.cur;
    if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: `${res.cur + 1}/${res.hits}${res.capped ? '+' : ''}`, bad: false, hasHits: true, boxBad: false });
    return;
  }

  if(cmCtrl){
    if(!q){
      cmCtrl.clear();
      if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: '', bad: false, hasHits: false, boxBad: false });
      else if(cnt){ cnt.textContent = ''; cnt.classList.remove('err', 'bad'); }
      return;
    }
    const res = cmCtrl.search(q, { cs: !!wsPanel.inspFindCs, re: !!wsPanel.inspFindRe, scroll: !!scrollCur });
    if(res.err){
      if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: QI18N.t('ex.regex_invalid'), bad: true, hasHits: false, boxBad: true });
      else if(cnt){ cnt.textContent = QI18N.t('ex.regex_invalid'); cnt.classList.add('err', 'bad'); }
      return;
    }
    if(!res.hits){
      wsPanel.inspFindCur = 0;
      if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: QI18N.t('common.no_results'), bad: true, hasHits: false, boxBad: false });
      else if(cnt){ cnt.textContent = QI18N.t('common.no_results'); cnt.classList.add('err', 'bad'); }
      return;
    }
    wsPanel.inspFindCur = res.cur;
    const txt = `${res.cur + 1}/${res.hits}${res.capped ? '+' : ''}`;
    if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: txt, bad: false, hasHits: true, boxBad: false });
    else if(cnt){ cnt.textContent = txt; cnt.classList.remove('err', 'bad'); }
    return;
  }

  wsClearInspMarks(body);
  if(!q){
    if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: '', bad: false, hasHits: false, boxBad: false });
    else if(cnt){ cnt.textContent = ''; cnt.classList.remove('err', 'bad'); }
    return;
  }
  const built = QFINDBAR.buildRx(q, !!wsPanel.inspFindCs, !!wsPanel.inspFindRe);
  if(built.err){
    if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: QI18N.t('ex.regex_invalid'), bad: true, hasHits: false, boxBad: true });
    else if(cnt){ cnt.textContent = QI18N.t('ex.regex_invalid'); cnt.classList.add('err', 'bad'); }
    return;
  }
  const hits = QFINDBAR.highlightDom(body, built.rx);
  if(!hits.length){
    wsPanel.inspFindCur = 0;
    if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: QI18N.t('common.no_results'), bad: true, hasHits: false, boxBad: false });
    else if(cnt){ cnt.textContent = QI18N.t('common.no_results'); cnt.classList.add('err', 'bad'); }
    return;
  }
  wsPanel.inspFindCur = QFINDBAR.setCurrentHit(hits, wsPanel.inspFindCur || 0, !!scrollCur);
  const txt = `${wsPanel.inspFindCur + 1}/${hits.length}${hits.length >= 2000 ? '+' : ''}`;
  if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: txt, bad: false, hasHits: true, boxBad: false });
  else if(cnt){ cnt.textContent = txt; cnt.classList.remove('err', 'bad'); }
}

function wsToggleInspFind(forceOpen){
  if(!wsPanel) return;
  const bar = document.getElementById('wsInspFindBar');
  const btn = document.getElementById('wsInspFindBtn');
  if(!bar) return false;
  const next = typeof forceOpen === 'boolean' ? forceOpen : !wsPanel.inspFindOpen;
  wsPanel.inspFindOpen = next;
  bar.classList.toggle('show', next);
  if(btn) btn.classList.toggle('on', next);
  if(next){
    const inp = document.getElementById('wsInspFindInput');
    if(inp){
      inp.value = wsPanel.inspFindQ || '';
      if(window.QFINDBAR && typeof QFINDBAR.focusSelect === 'function') QFINDBAR.focusSelect(inp);
      else { inp.focus(); try{ inp.select(); }catch(e){} }
    }
    wsApplyInspFind(true);
  } else {
    wsApplyInspFind(false);
  }
  return true;
}

function wsRenderInspector(){
  const host = document.getElementById('wsInspector');
  if(!host || !wsPanel) return;
  if(window.QDetailCM) QDetailCM.release('ws-insp');
  const m = wsFindMsgBySeq(wsPanel.selectedSeq);
  if(!m){
    host.innerHTML = `<div class="ws-insp-empty">
      <div>${esc(QI18N.t('di.ws_insp_empty'))}</div>
      <div class="ws-insp-empty-sub">${esc(QI18N.t('di.ws_insp_empty_sub'))}</div>
    </div>`;
    return;
  }
  const key = wsMsgKey(m, -1);
  const seqNum = (typeof m.seq === 'number') ? (m.seq + 1) : 1;
  const isUp = m.dir === 'up';
  const dirLabel = isUp ? ('↑ ' + QI18N.t('di.ws_sender_up')) : ('↓ ' + QI18N.t('di.ws_sender_down'));
  const kindLabel = m.kind === 'close' ? 'CLOSE'
    : (m.kind === 'ping' ? 'PING'
    : (m.kind === 'pong' ? 'PONG'
    : (wsIsBinaryLike(m) ? QI18N.t('di.ws_kind_binary') : QI18N.t('di.ws_kind_text'))));
  const held = (wsPanel.holds || []).find(h => h.seq === m.seq && m.seq !== undefined);
  const views = wsInspAvailableViews(m);
  const curView = wsInspViewOf(m);
  const isCtl = !!WS_OP_LABEL[m.kind];
  const canEdit = !isCtl && !held && m.editable && !isBatchTab() && wsPanel.open;
  const canFind = !isCtl && curView !== 'tree';
  const viewLbls = {
    json: QI18N.t('di.ws_insp_json'),
    tree: QI18N.t('di.ws_insp_tree'),
    text: QI18N.t('di.ws_insp_text'),
    hex: QI18N.t('di.ws_insp_hex'),
    b64: QI18N.t('di.ws_insp_b64'),
    utf8: QI18N.t('di.ws_insp_utf8'),
    pb: QI18N.t('di.ws_insp_pb'),
  };

  const badges = [
    m.injected ? '<span class="ws-badge ws-badge-inj">' + esc(QI18N.t('di.ws_badge_inj')) + '</span>' : '',
    m.zipped ? '<span class="ws-badge ws-badge-zip">' + esc(QI18N.t('di.ws_badge_zip')) + '</span>' : '',
    m.opaque ? '<span class="ws-badge ws-badge-opq">' + esc(QI18N.t('di.ws_badge_opq')) + '</span>' : '',
    m.dropped ? '<span class="ws-badge ws-badge-drop">' + esc(QI18N.t('di.ws_badge_drop')) + '</span>' : '',
  ].filter(Boolean).join('');

  const timeFull = wsFmtDateTimeFull(m.ts);
  const metaFullTip = `${dirLabel} · #${seqNum} · ${kindLabel} · ${fmtSize(m.size || 0)} · ${timeFull}`;

  const holdBarHtml = held ? `<div class="ws-insp-holdbar">
    <span>${esc(QI18N.t('dw.hold_msg'))} · #${seqNum}</span>
    <span class="ws-insp-holdbar-acts">
      <button type="button" class="btn sm" data-wsact="allow" data-hold="${held.id}">${esc(QI18N.t('di.ws_act_allow'))}</button>
      <button type="button" class="btn sm ws-live" data-wsact="modify" data-hold="${held.id}">${esc(QI18N.t('dw.modify_forward'))}</button>
      <button type="button" class="btn sm danger" data-wsact="drop" data-hold="${held.id}">${esc(QI18N.t('di.ws_act_drop'))}</button>
    </span>
  </div>` : '';

  const segHtml = views.length
    ? `<div class="qseg qseg-subtle ws-insp-seg" role="tablist">${views.map(v =>
        `<button type="button" class="qseg-btn${curView === v ? ' on' : ''}" data-wsiv="${v}" role="tab" aria-selected="${curView === v ? 'true' : 'false'}">${esc(viewLbls[v] || v)}</button>`
      ).join('')}</div>`
    : `<span class="ws-ctl ws-ctl-${m.kind}">${esc(kindLabel)}</span>`;

  const fullBtnHtml = (m.trunc && m.fileLen > 0)
    ? `<button type="button" class="btn sm ws-insp-full-btn" id="wsInspLoadFull" data-tip="${esc(QI18N.t('di.ws_act_full_tip'))}">${esc(QI18N.t('di.ws_act_full'))}</button>`
    : '';

  const findBarHtml = `<div class="qd-find qfind qfind-dock codefind ws-insp-find${(wsPanel.inspFindOpen && canFind) ? ' show' : ''}" id="wsInspFindBar">
    <div class="qfind-row">
      <div class="qfind-box">
        <span class="qfind-ico" aria-hidden="true">${qSvg('ui_search')}</span>
        <input data-qsearch id="wsInspFindInput" placeholder="${esc(QI18N.t('common.find_placeholder'))}" spellcheck="false" value="${esc(wsPanel.inspFindQ || '')}">
        <button type="button" class="qfind-opt cf-btn${wsPanel.inspFindCs ? ' on' : ''}" id="wsInspFindAa" data-tip="${esc(QI18N.t('common.case_sensitive'))}">Aa</button>
        <button type="button" class="qfind-opt cf-btn${wsPanel.inspFindRe ? ' on' : ''}" id="wsInspFindRe" data-tip="${esc(QI18N.t('common.regex'))}">.*</button>
        <button type="button" class="qfind-opt qfind-mode${wsPanel.inspFindHex ? ' on' : ''}" id="wsInspFindHex"${curView === 'hex' ? '' : ' hidden'} data-tip="${esc(QI18N.t('detail.find_hex_tip'))}">Hex</button>
      </div>
      <span class="qfind-count cf-count" id="wsInspFindCount"></span>
      <div class="qfind-nav">
        <button type="button" class="qicon sm qfind-btn cf-btn" id="wsInspFindPrev" data-tip="${esc(QI18N.t('detail.prev_tip'))}">${qSvg('ui_arrow_up')}</button>
        <button type="button" class="qicon sm qfind-btn cf-btn" id="wsInspFindNext" data-tip="${esc(QI18N.t('detail.next_tip'))}">${qSvg('ui_arrow_down')}</button>
        <button type="button" class="qicon sm qfind-btn cf-btn" id="wsInspFindClose" data-tip="${esc(QI18N.t('common.close'))}">${qSvg('ic_close')}</button>
      </div>
    </div>
  </div>`;

  host.innerHTML = `${holdBarHtml}
    <div class="ws-insp-head">
      <div class="ws-insp-head-left" data-tip="${esc(metaFullTip)}">
        ${wsDirArrowHTML(m)}
        <span class="ws-insp-seq">#${seqNum}</span>
        <span class="ws-insp-time">${esc(timeFull)}</span>
        ${badges}
        ${fullBtnHtml}
      </div>
      <div class="ws-insp-acts">
        ${segHtml}
        <span class="ws-bar-sep" aria-hidden="true"></span>
        ${canFind ? `<button type="button" class="tb${wsPanel.inspFindOpen ? ' on' : ''}" id="wsInspFindBtn" data-tip="${esc(QI18N.t('di.ws_insp_find'))}" data-tip-k="Ctrl+F">${qSvg('ui_search')}</button>` : ''}
        ${(!isCtl && curView !== 'tree' && curView !== 'hex') ? `<button type="button" class="tb${wsPanel.inspWrap ? ' on' : ''}" id="wsInspWrapBtn" data-tip="${esc(QI18N.t('di.ws_insp_wrap'))}">${qSvg('ic_action_word_wrap')}</button>` : ''}
        <button type="button" class="tb" id="wsInspCopyBtn" data-tip="${esc(QI18N.t('common.copy'))}">${qSvg('ic_action_copy')}</button>
        <button type="button" class="tb" id="wsInspPrevBtn" data-tip="${esc(QI18N.t('detail.prev_tip'))}" aria-label="${esc(QI18N.t('detail.prev_tip'))}">${qSvg('ic_action_sort_up')}</button>
        <button type="button" class="tb" id="wsInspNextBtn" data-tip="${esc(QI18N.t('detail.next_tip'))}" aria-label="${esc(QI18N.t('detail.next_tip'))}">${qSvg('ic_action_sort_down')}</button>
        ${!isCtl ? `<button type="button" class="tb" id="wsInspMoreBtn" aria-haspopup="menu" data-tip="${esc(QI18N.t('di.ws_insp_more'))}">${qSvg('ic_action_more')}</button>` : ''}
        <button type="button" class="tb" id="wsInspCloseBtn" data-tip="${esc(QI18N.t('common.close'))}" aria-label="${esc(QI18N.t('common.close'))}">${qSvg('ic_close')}</button>
      </div>
    </div>
    ${findBarHtml}
    <div class="ws-insp-body" id="wsInspBody" data-sel-scope="ws-inspector"></div>`;

  // 绑定挂起条动作
  host.querySelectorAll('[data-wsact]').forEach(btn => {
    btn.onclick = () => wsHoldAct(parseInt(btn.dataset.hold, 10), btn.dataset.wsact);
  });
  // 绑定子视图切换
  host.querySelectorAll('[data-wsiv]').forEach(btn => {
    btn.onclick = () => {
      if(!wsPanel) return;
      const next = btn.dataset.wsiv;
      if(!wsPanel.inspViews) wsPanel.inspViews = new Map();
      wsPanel.inspViews.set(key, next);
      if(wsIsBinaryLike(m)) wsPanel.binModes.set(key, next);
      wsRenderInspector();
    };
  });
  const fullBtn = document.getElementById('wsInspLoadFull');
  if(fullBtn){
    fullBtn.onclick = () => {
      wsFullBytes(m).then(() => {
        if(m._fullText !== undefined) m.text = m._fullText;
        if(m._fullB64 !== undefined) m.rawB64 = m._fullB64;
        m.trunc = false;
        m._hl = undefined;
        m._isJson = undefined;
        m._prettyText = undefined;
        m._hlPretty = undefined;
        wsRenderInspector();
        wsRenderList();
      });
    };
  }
  const fBtn = document.getElementById('wsInspFindBtn');
  if(fBtn) fBtn.onclick = () => wsToggleInspFind();
  const wBtn = document.getElementById('wsInspWrapBtn');
  if(wBtn) wBtn.onclick = () => {
    wsPanel.inspWrap = !wsPanel.inspWrap;
    wBtn.classList.toggle('on', wsPanel.inspWrap);
    const bodyEl = document.getElementById('wsInspBody');
    const cmCtrl = (window.QDetailCM && bodyEl) ? QDetailCM.ctrlOf(bodyEl) : null;
    if(cmCtrl){
      cmCtrl.setWrap(!!wsPanel.inspWrap);
      return;
    }
    wsRenderInspector();
  };
  const cBtn = document.getElementById('wsInspCopyBtn');
  if(cBtn) cBtn.onclick = () => wsCopyMsgFrame(m, curView === 'json');
  const moreBtn = document.getElementById('wsInspMoreBtn');
  if(moreBtn && typeof wsOpenInspMoreMenu === 'function'){
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      wsOpenInspMoreMenu(moreBtn, m, canEdit);
    };
  }
  const prevBtn = document.getElementById('wsInspPrevBtn');
  if(prevBtn) prevBtn.onclick = () => wsStepInspector(-1);
  const nextBtn = document.getElementById('wsInspNextBtn');
  if(nextBtn) nextBtn.onclick = () => wsStepInspector(1);
  const clBtn = document.getElementById('wsInspCloseBtn');
  if(clBtn) clBtn.onclick = () => wsCloseInspector();
  wsSyncInspNavBtns();

  // 绑定检视器查找条
  const fi = document.getElementById('wsInspFindInput');
  if(fi){
    let ft = 0;
    fi.oninput = () => {
      wsPanel.inspFindQ = fi.value;
      wsPanel.inspFindCur = 0;
      clearTimeout(ft);
      ft = setTimeout(() => wsApplyInspFind(true), 100);
    };
    fi.onkeydown = (e) => {
      if(e.key === 'Enter'){
        e.preventDefault();
        wsStepInsp(e.shiftKey ? -1 : 1);
      }
    };
  }
  const faa = document.getElementById('wsInspFindAa');
  if(faa) faa.onclick = () => { wsPanel.inspFindCs = !wsPanel.inspFindCs; faa.classList.toggle('on', wsPanel.inspFindCs); wsPanel.inspFindCur = 0; wsApplyInspFind(true); };
  const fre = document.getElementById('wsInspFindRe');
  if(fre) fre.onclick = () => { wsPanel.inspFindRe = !wsPanel.inspFindRe; fre.classList.toggle('on', wsPanel.inspFindRe); wsPanel.inspFindCur = 0; wsApplyInspFind(true); };
  const fhex = document.getElementById('wsInspFindHex');
  if(fhex) fhex.onclick = () => { wsPanel.inspFindHex = !wsPanel.inspFindHex; fhex.classList.toggle('on', wsPanel.inspFindHex); wsPanel.inspFindCur = 0; wsApplyInspFind(true); };
  const wsStepInsp = (delta) => {
    const body = document.getElementById('wsInspBody');
    const hexWrap = body && body.querySelector('.qd-hex-wrap');
    if(hexWrap && hexWrap._qdHexFind){
      const res = hexWrap._qdHexFind.step(delta);
      if(res.hits){
        wsPanel.inspFindCur = res.cur;
        const bar = document.getElementById('wsInspFindBar');
        if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: `${res.cur + 1}/${res.hits}`, bad: false, hasHits: true, boxBad: false });
      }
      return;
    }
    const cmCtrl = (window.QDetailCM && body) ? QDetailCM.ctrlOf(body) : null;
    if(cmCtrl){
      const res = cmCtrl.step(delta);
      if(res.hits){
        wsPanel.inspFindCur = res.cur;
        const bar = document.getElementById('wsInspFindBar');
        if(bar && window.QFINDBAR) QFINDBAR.setStatus(bar, { text: `${res.cur + 1}/${res.hits}${res.capped ? '+' : ''}`, bad: false, hasHits: true, boxBad: false });
      }
      return;
    }
    wsPanel.inspFindCur += delta;
    wsApplyInspFind(true);
  };
  const fprev = document.getElementById('wsInspFindPrev');
  if(fprev) fprev.onclick = () => wsStepInsp(-1);
  const fnext = document.getElementById('wsInspFindNext');
  if(fnext) fnext.onclick = () => wsStepInsp(1);
  const fclose = document.getElementById('wsInspFindClose');
  if(fclose) fclose.onclick = () => wsToggleInspFind(false);

  // 挂载内容区
  const bodyEl = document.getElementById('wsInspBody');
  if(!bodyEl) return;
  const wrapCls = wsPanel.inspWrap ? ' wrap' : '';
  if(isCtl){
    if(m.kind === 'close'){
      const cl = wsParseClose(m);
      const codeCls = cl.code === 1000 ? ' ok' : (cl.code >= 1002 && cl.code !== 1001 ? ' err' : '');
      bodyEl.innerHTML = `<div class="ws-insp-ctl">
        <div class="ws-insp-ctl-row"><span class="ws-ctl ws-ctl-close">CLOSE</span>${cl.code ? `<span class="ws-close-code${codeCls}">${cl.code}${cl.desc ? ' · ' + esc(cl.desc) : ''}</span>` : ''}</div>
        <div>${esc(cl.reason || QI18N.t('di.ws_ctl_no_payload'))}</div>
      </div>`;
    } else {
      const pTxt = m.size ? (m.text || wsBytesToHexInline(wsMsgBytes(m), 128)) : QI18N.t('di.ws_ctl_no_payload');
      bodyEl.innerHTML = `<div class="ws-insp-ctl"><div class="ws-insp-ctl-row"><span class="ws-ctl ws-ctl-${m.kind}">${labelOfCtl(m.kind)}</span></div><pre class="ws-insp-b64">${esc(pTxt)}</pre></div>`;
    }
    return;
  }
  function labelOfCtl(k){ return WS_OP_LABEL[k] || String(k || '').toUpperCase(); }

  const textVal = m._fullText !== undefined ? m._fullText : (m.text || '');
  if(curView === 'tree' && window._QDetail && typeof window._QDetail.mountJsonTree === 'function'){
    window._QDetail.mountJsonTree(bodyEl, textVal);
    return;
  }
  if(curView === 'hex' && window._QDetail && typeof window._QDetail.mountHexViewer === 'function'){
    window._QDetail.mountHexViewer(bodyEl, wsMsgBytes(m));
    return;
  }
  if(curView === 'json'){
    bodyEl.innerHTML = `<div class="det-scroll${wrapCls}">${renderJSONView(textVal, { wrap: !!wsPanel.inspWrap, slot: 'ws-insp', cm: true })}</div>`;
    if(window.QDetailCM) QDetailCM.mountAll(bodyEl, 'ws-insp');
    if(wsPanel.inspFindOpen && wsPanel.inspFindQ) wsApplyInspFind(false);
    return;
  }
  if(curView === 'b64'){
    bodyEl.innerHTML = `<div class="det-scroll${wrapCls}"><pre class="ws-insp-b64">${esc(wsMsgBase64(m))}</pre></div>`;
    if(wsPanel.inspFindOpen && wsPanel.inspFindQ) wsApplyInspFind(false);
    return;
  }
  if(curView === 'utf8'){
    const u8 = wsMsgBytes(m);
    const uText = m._fullText !== undefined ? m._fullText : (m.text || utf8FromBytes(u8));
    const uLang = typeof pickLang === 'function' ? pickLang('', uText, '') : 'auto';
    bodyEl.innerHTML = `<div class="det-scroll${wrapCls}">${typeof renderRawView === 'function' ? renderRawView(uText, uLang, { wrap: !!wsPanel.inspWrap, slot: 'ws-insp', cm: true }) : `<div class="raw-view">${esc(uText)}</div>`}</div>`;
    if(window.QDetailCM) QDetailCM.mountAll(bodyEl, 'ws-insp');
    if(wsPanel.inspFindOpen && wsPanel.inspFindQ) wsApplyInspFind(false);
    return;
  }
  if(curView === 'pb'){
    const rec = wsDecodeProtoMsg(m, key);
    bodyEl.innerHTML = `<div class="det-scroll${wrapCls}"><div class="json-view ws-pb">${wsProtoHTML(rec, true)}</div></div>`;
    if(wsPanel.inspFindOpen && wsPanel.inspFindQ) wsApplyInspFind(false);
    return;
  }
  const textLang = typeof pickLang === 'function' ? pickLang('', textVal, '') : 'auto';
  bodyEl.innerHTML = `<div class="det-scroll${wrapCls}">${typeof renderRawView === 'function' ? renderRawView(textVal, textLang, { wrap: !!wsPanel.inspWrap, slot: 'ws-insp', cm: true }) : `<pre class="ws-insp-b64">${esc(textVal)}</pre>`}</div>`;
  if(window.QDetailCM) QDetailCM.mountAll(bodyEl, 'ws-insp');
  if(wsPanel.inspFindOpen && wsPanel.inspFindQ) wsApplyInspFind(false);
}

// 对话模式：居中系统提示条（PING/PONG/CLOSE）+ 左右中性底气泡（发送与接收拉开一档灰度）
function wsChatMsgHTML(m, i){
  const label = WS_OP_LABEL[m.kind];
  const key = wsMsgKey(m, i);
  const seqNum = (typeof m.seq === 'number') ? (m.seq + 1) : (i + 1);
  const arrow = m.dir === 'up' ? '\u2191' : '\u2193';
  const t = new Date(m.ts || Date.now());
  const hh = String(t.getHours()).padStart(2,'0') + ':' + String(t.getMinutes()).padStart(2,'0') + ':' + String(t.getSeconds()).padStart(2,'0');

  if(label){
    if(m.kind === 'close'){
      const cl = wsParseClose(m);
      const codeCls = cl.code === 1000 ? ' ok' : (cl.code >= 1002 && cl.code !== 1001 ? ' err' : '');
      const codeHtml = cl.code
        ? `<span class="ws-close-code${codeCls}" data-tip="${esc(QI18N.t('di.ws_rfc_code', { code: cl.code }))}${cl.desc ? ' · ' + esc(cl.desc) : ''}">${cl.code}${cl.desc ? ' · ' + esc(cl.desc) : ''}</span>`
        : '';
      const reasonHtml = cl.reason ? `<span class="ws-sys-reason">${esc(cl.reason)}</span>` : '';
      return `<div class="ws-chat-sys ws-item ${m.dir} close" data-wsidx="${i}" data-seq="${key}">
        <span class="ws-sys-pill close">${arrow} ${esc(QI18N.t('di.ws_sys_close'))}${codeHtml}${reasonHtml}<span>#${seqNum} · ${hh}</span></span>
      </div>`;
    }
    const pTxt = m.size ? (m.text ? esc(m.text) : esc(wsBytesToHexInline(wsMsgBytes(m), 24))) : '';
    return `<div class="ws-chat-sys ws-item ${m.dir} ${m.kind}" data-wsidx="${i}" data-seq="${key}">
      <span class="ws-sys-pill">${arrow} ${esc(QI18N.t('di.ws_sys_hb'))}${label}${pTxt ? `<span class="ws-sys-reason">${pTxt}</span>` : ''}<span>#${seqNum} · ${fmtSize(m.size || 0)} · ${hh}</span></span>
    </div>`;
  }

  const held = (wsPanel.holds || []).find(h => h.seq === m.seq && m.seq !== undefined);
  const isPretty = !!(wsPanel.prettyJson && wsPanel.prettyJson.has(key));
  const isJson = wsIsJsonText(m);
  const sender = m.dir === 'up' ? QI18N.t('di.ws_sender_up') : QI18N.t('di.ws_sender_down');

  const badges = [
    m.injected ? '<span class="ws-badge ws-badge-inj" data-tip="' + esc(QI18N.t('di.ws_badge_inj_tip')) + '">' + esc(QI18N.t('di.ws_badge_inj')) + '</span>' : '',
    m.zipped ? '<span class="ws-badge ws-badge-zip" data-tip="' + esc(QI18N.t('di.ws_badge_zip_tip')) + '">' + esc(QI18N.t('di.ws_badge_zip')) + '</span>' : '',
    m.opaque ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_opq_tip')) + '">' + esc(QI18N.t('di.ws_badge_opq')) + '</span>' : '',
    m.streamed ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_stream_tip')) + '">' + esc(QI18N.t('di.ws_badge_stream')) + '</span>' : '',
    m.capped ? '<span class="ws-badge ws-badge-opq" data-tip="' + esc(QI18N.t('di.ws_badge_cap_tip')) + '">' + esc(QI18N.t('di.ws_badge_cap')) + '</span>' : '',
    m.dropped ? '<span class="ws-badge ws-badge-drop" data-tip="' + esc(QI18N.t('di.ws_badge_drop_tip')) + '">' + esc(QI18N.t('di.ws_badge_drop')) + '</span>' : '',
  ].filter(Boolean).join('');

  const acts = [];
  if(held){
    acts.push(`<button type="button" class="btn sm" data-wsact="allow" data-hold="${held.id}" data-tip="${esc(QI18N.t('di.ws_act_allow_tip'))}">${esc(QI18N.t('di.ws_act_allow'))}</button>`);
    acts.push(`<button type="button" class="btn sm ws-live" data-wsact="modify" data-hold="${held.id}" data-tip="${esc(QI18N.t('di.ws_act_modify_tip'))}">${esc(QI18N.t('dw.modify_forward'))}</button>`);
    acts.push(`<button type="button" class="btn sm danger" data-wsact="drop" data-hold="${held.id}" data-tip="${esc(QI18N.t('di.ws_act_drop_tip'))}">${esc(QI18N.t('di.ws_act_drop'))}</button>`);
  }
  acts.push(`<button type="button" class="btn sm" data-wscopy="${key}" data-tip="${esc(QI18N.t('di.ws_copy_tip'))}">${esc(QI18N.t('common.copy'))}</button>`);
  if(isJson){
    acts.push(`<button type="button" class="btn sm${isPretty ? ' on' : ''}" data-wsfmt-json="${key}" data-tip="${esc(isPretty ? QI18N.t('di.ws_json_compact') : QI18N.t('di.ws_json_pretty'))}">${esc(QI18N.t('di.ws_json_fmt_btn'))}</button>`);
  }
  if(!held && m.editable && !isBatchTab() && wsPanel.open){
    acts.push(`<button type="button" class="btn sm" data-wsedit="1" data-tip="${esc(QI18N.t('di.ws_act_edit_tip'))}">${esc(QI18N.t('di.ws_act_edit'))}</button>`);
  }
  if(m.trunc && m.fileLen > 0){
    acts.push(`<button type="button" class="btn sm" data-wsfull="${key}" data-tip="${esc(QI18N.t('di.ws_act_full_tip'))}">${esc(QI18N.t('di.ws_act_full'))}</button>`);
  }

  return `<div class="ws-chat-row ws-item ${m.dir} ${m.kind}${m.dropped ? ' dropped' : ''}${held ? ' held' : ''}" data-wsidx="${i}" data-seq="${key}">
    <div class="ws-chat-meta">
      <span class="ws-chat-sender">${sender}</span>
      <span>#${seqNum}</span>
      <span>${fmtSize(m.size || 0)}</span>
      <span>${hh}</span>
      ${badges}
      <span class="ws-chat-acts">${acts.join('')}</span>
    </div>
    <div class="ws-bubble" data-sel-scope="ws-msg-${key}">
      ${wsChatBubbleInnerHTML(m, i)}
    </div>
  </div>`;
}
