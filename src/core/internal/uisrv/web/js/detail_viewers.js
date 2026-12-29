(function(){
  'use strict';
  const _QD = window._QDetail;
  const { ICONS, $id, clickCopy, copyText, fmtBytesCompact, isDisplayUrl, renderHighlightUrlHtml, detectSmartDecodes, renderSmartChipsHTML, toggleSmartDecodeBox } = _QD;
  const fmtUrlOrEsc = (v) => (typeof isDisplayUrl === 'function' && isDisplayUrl(String(v || '')) && typeof renderHighlightUrlHtml === 'function')
    ? renderHighlightUrlHtml(v) : esc(v);
  // ==================== 5. 统一结构化表格（头 / 参数 / Cookie / Set-Cookie） ====================
  const _tblState = {
    reqHeaders: { q: '', cs: false, re: false, cur: 0, sortDir: 'none', mode: 'table', wrap: false },
    respHeaders: { q: '', cs: false, re: false, cur: 0, sortDir: 'none', mode: 'table', wrap: false },
    reqQuery: { q: '', cs: false, re: false, cur: 0, sortDir: 'none' },
    reqCookies: { q: '', cs: false, re: false, cur: 0, sortDir: 'none' },
    respSetCookie: { q: '', cs: false, re: false, cur: 0, sortDir: 'none' },
  };

  function resetStructuredFilters(){
    Object.keys(_tblState).forEach(k => {
      if(_tblState[k]){
        _tblState[k].q = '';
        _tblState[k].cur = 0;
      }
    });
  }

  function sortIconOf(dir){
    if(dir === 'asc') return ICONS.sortAsc;
    if(dir === 'desc') return ICONS.sortDesc;
    return ICONS.sortNone;
  }

  function sortTipOf(dir){
    if(dir === 'asc') return QI18N.t('df.sort_asc');
    if(dir === 'desc') return QI18N.t('df.sort_desc');
    return QI18N.t('df.sort_default');
  }

  function nextSortDir(dir){
    if(dir === 'none') return 'asc';
    if(dir === 'asc') return 'desc';
    return 'none';
  }

  function parseSetCookieMeta(raw){
    const parts = String(raw || '').split(';').map(s => s.trim()).filter(Boolean);
    if(!parts.length) return { name: '', value: '', attrs: [] };
    const first = parts[0];
    const eq = first.indexOf('=');
    const name = eq >= 0 ? first.slice(0, eq).trim() : first;
    const value = eq >= 0 ? first.slice(eq + 1).trim() : '';
    const attrs = parts.slice(1).map(p => {
      const idx = p.indexOf('=');
      const k = idx >= 0 ? p.slice(0, idx).trim() : p;
      const v = idx >= 0 ? p.slice(idx + 1).trim() : '';
      const low = k.toLowerCase();
      const sec = low === 'httponly' || low === 'secure' || low === 'samesite';
      return { text: v ? `${k}=${v}` : k, sec };
    });
    return { name, value, attrs };
  }

  function buildStructuredHits(filtered, rx){
    if(!rx) return { hits: [], capped: false, cellMatches: null };
    const limit = QFINDBAR.DEFAULT_MARK_CAP || 2000;
    const cellMatches = new Map();
    const hits = [];
    let capped = false;
    for(let i = 0; i < filtered.length; i++){
      const r = filtered[i];
      if(hits.length >= limit){ capped = true; break; }
      const kRes = QFINDBAR.findMatches(r.k, rx, limit - hits.length);
      if(kRes.matches.length){
        cellMatches.set(i + ':k', kRes.matches);
        for(let mi = 0; mi < kRes.matches.length; mi++) hits.push({ rowIdx: i, col: 'k', localIdx: mi });
      }
      if(kRes.capped || hits.length >= limit){ capped = true; break; }
      const vRes = QFINDBAR.findMatches(r.v, rx, limit - hits.length);
      if(vRes.matches.length){
        cellMatches.set(i + ':v', vRes.matches);
        for(let mi = 0; mi < vRes.matches.length; mi++) hits.push({ rowIdx: i, col: 'v', localIdx: mi });
      }
      if(vRes.capped || hits.length >= limit){ capped = true; break; }
      if(r.attrs && r.attrs.length){
        for(let ai = 0; ai < r.attrs.length; ai++){
          if(hits.length >= limit){ capped = true; break; }
          const aRes = QFINDBAR.findMatches(r.attrs[ai].text, rx, limit - hits.length);
          if(aRes.matches.length){
            cellMatches.set(i + ':a:' + ai, aRes.matches);
            for(let mi = 0; mi < aRes.matches.length; mi++) hits.push({ rowIdx: i, col: 'attr', attrIdx: ai, localIdx: mi });
          }
          if(aRes.capped){ capped = true; break; }
        }
        if(capped) break;
      }
    }
    return { hits, capped, cellMatches };
  }

  function structuredSnippetOpts(col){
    return col === 'k' ? { leadChars: 12, leadTrigger: 16 } : { leadChars: 20, leadTrigger: 24 };
  }

  function computeStructuredRows(cfg, st){
    const rows = (cfg.pairs || []).map((p, idx) => ({
      k: String(p[0] == null ? '' : p[0]),
      v: String(p[1] == null ? '' : p[1]),
      attrs: p[2] || null,
      idx,
    }));
    if(st.sortDir === 'asc'){
      rows.sort((a, b) => a.k.toLowerCase().localeCompare(b.k.toLowerCase()) || (a.idx - b.idx));
    } else if(st.sortDir === 'desc'){
      rows.sort((a, b) => b.k.toLowerCase().localeCompare(a.k.toLowerCase()) || (a.idx - b.idx));
    }
    const total = rows.length;
    const built = QFINDBAR.buildRx(st.q || '', !!st.cs, !!st.re);
    const filtered = (built.err || !built.rx)
      ? rows
      : rows.filter(r => {
          if(QFINDBAR.matchText(r.k, built.rx) || QFINDBAR.matchText(r.v, built.rx)) return true;
          if(r.attrs && r.attrs.length){
            return r.attrs.some(a => QFINDBAR.matchText(a.text, built.rx));
          }
          return false;
        });
    const isText = !!cfg.allowTextMode && st.mode === 'text';
    const hitPlan = (!isText && built.rx) ? buildStructuredHits(filtered, built.rx) : { hits: [], capped: false, cellMatches: null };
    return { rows, filtered, total, rx: built.rx, rxErr: built.err, hitPlan };
  }

  function renderStructuredTools(cfg, st){
    const isText = !!cfg.allowTextMode && st.mode === 'text';
    const tools = [];
    if(isText){
      tools.push(`<button type="button" class="tb${st.wrap ? ' on' : ''}" data-qt="wrap" data-tip="${esc(QI18N.t('dv.wrap'))}">${ICONS.wrap}</button>`);
      tools.push(`<button type="button" class="tb" data-qt="copy" data-tip="${esc(QI18N.t('bc.copy_all'))}">${ICONS.copy}</button>`);
      tools.push(`<button type="button" class="tb" data-qt="table" data-tip="${esc(QI18N.t('dv.table_mode'))}">${ICONS.table}</button>`);
    } else {
      tools.push(`<button type="button" class="tb" data-qt="json" data-tip="${esc(QI18N.t('df.copy_as_json'))}">${ICONS.json}</button>`);
      tools.push(`<button type="button" class="tb${st.sortDir !== 'none' ? ' on' : ' is-muted'}" data-qt="sort" data-tip="${sortTipOf(st.sortDir)}">${sortIconOf(st.sortDir)}</button>`);
      tools.push(`<button type="button" class="tb" data-qt="copy" data-tip="${esc(QI18N.t('bc.copy_all'))}">${ICONS.copy}</button>`);
      if(cfg.allowTextMode){
        tools.push(`<button type="button" class="tb" data-qt="text" data-tip="${esc(QI18N.t('dv.text_mode'))}">${ICONS.text}</button>`);
      }
    }
    return tools.join('');
  }

  function renderStructuredBody(cfg, st, filtered, total, rx, hitPlan, activeHit){
    const isText = !!cfg.allowTextMode && st.mode === 'text';
    if(!total){
      return `<div class="qd-empty empty-hdr">${esc(cfg.emptyText || QI18N.t('dv.no_data'))}</div>`;
    }
    if(!filtered.length){
      return `<div class="qd-empty">${esc(QI18N.t('df.no_match_total', { total: total }))}</div>`;
    }
    if(isText){
      return `<div class="reqhdr-text${st.wrap ? ' wrap' : ''}">` +
        filtered.map((r, i) =>
          `<div class="rh-ln"><span class="rh-no">${i + 1}</span><span><span class="rh-k">${esc(r.k)}</span><span class="rh-c">: </span><span class="rh-v">${fmtUrlOrEsc(r.v)}</span></span></div>`
        ).join('') + `</div>`;
    }
    const cellMatches = hitPlan ? hitPlan.cellMatches : null;
    const kOpt = structuredSnippetOpts('k');
    const vOpt = structuredSnippetOpts('v');
    return `<table class="qd-table reqhdr-table hdr-table kv-table" data-qd-tbl="${cfg.key}"><tbody>` +
      filtered.map((r, i) => {
        const decs = detectSmartDecodes(r.v);
        const chips = renderSmartChipsHTML(decs);
        const attrsHtml = (r.attrs && r.attrs.length)
          ? `<span class="qd-sc-flags">${r.attrs.map((a, ai) => {
              const aAct = !!(activeHit && activeHit.rowIdx === i && activeHit.col === 'attr' && activeHit.attrIdx === ai);
              const aHtml = rx
                ? QFINDBAR.highlightSnippet(a.text, (cellMatches ? cellMatches.get(i + ':a:' + ai) : null) || rx, {
                    focusIdx: aAct ? activeHit.localIdx : 0,
                    activeIdx: aAct ? activeHit.localIdx : -1,
                    leadChars: 16,
                    leadTrigger: 20
                  })
                : esc(a.text);
              return `<span class="qd-sc-badge${a.sec ? ' sec' : ''}" data-qd-aidx="${ai}">${aHtml}</span>`;
            }).join('')}</span>`
          : '';
        const kAct = !!(activeHit && activeHit.rowIdx === i && activeHit.col === 'k');
        const vAct = !!(activeHit && activeHit.rowIdx === i && activeHit.col === 'v');
        const kHtml = rx
          ? QFINDBAR.highlightSnippet(r.k, (cellMatches ? cellMatches.get(i + ':k') : null) || rx, {
              focusIdx: kAct ? activeHit.localIdx : 0,
              activeIdx: kAct ? activeHit.localIdx : -1,
              leadChars: kOpt.leadChars,
              leadTrigger: kOpt.leadTrigger
            })
          : esc(r.k);
        const vHtml = rx
          ? QFINDBAR.highlightSnippet(r.v, (cellMatches ? cellMatches.get(i + ':v') : null) || rx, {
              focusIdx: vAct ? activeHit.localIdx : 0,
              activeIdx: vAct ? activeHit.localIdx : -1,
              leadChars: vOpt.leadChars,
              leadTrigger: vOpt.leadTrigger
            })
          : esc(r.v);
        return `<tr data-qd-ridx="${i}">` +
          `<td class="qd-k rhk hk rh-cell" data-qd-col="k"><span class="qd-k-txt">${kHtml}</span></td>` +
          `<td class="qd-v rhv hv rh-cell" data-qd-col="v">` +
            `<div class="qd-v-line"><span class="qd-v-txt">${vHtml}</span>${chips}${attrsHtml}</div>` +
            `<span class="qd-row-acts">` +
              `<button type="button" class="qd-mini-btn" data-qd-cpv="${i}" data-tip="${esc(QI18N.t('bc.copy_value'))}">${ICONS.copy}</button>` +
              `<button type="button" class="qd-mini-btn" data-qd-cpl="${i}" data-tip="${esc(QI18N.t('df.copy_line'))}">${ICONS.text}</button>` +
            `</span>` +
          `</td></tr>`;
      }).join('') + `</tbody></table>`;
  }

  function renderStructuredTable(cfg){
    // cfg: { key, title, emptyText, pairs: [[k, v, extra?]], allowTextMode, side }
    const st = _tblState[cfg.key] || (_tblState[cfg.key] = { q: '', cs: false, re: false, cur: 0, sortDir: 'none', mode: 'table', wrap: false });
    if(!st.sortDir) st.sortDir = 'none';
    const { filtered, total, rx, hitPlan } = computeStructuredRows(cfg, st);
    const activeHit = (hitPlan && hitPlan.hits.length)
      ? hitPlan.hits[((Number(st.cur) || 0) % hitPlan.hits.length + hitPlan.hits.length) % hitPlan.hits.length]
      : null;
    const toolsHtml = renderStructuredTools(cfg, st);
    const filterHtml = total > 0
      ? QFINDBAR.inlineHTML({
          attr: 'data-qt-filter="1"',
          placeholder: QI18N.t('df.filter_kv_ph'),
          value: st.q || '',
          cs: !!st.cs,
          re: !!st.re
        })
      : '';
    const bodyHtml = renderStructuredBody(cfg, st, filtered, total, rx, hitPlan, activeHit);
    return {
      html: `<div class="reqhdr qd-tbl-wrap" data-qd-tkey="${cfg.key}">` +
        `<div class="reqhdr-bar"><span class="reqhdr-title qd-tbl-title">${esc(cfg.title)}</span>` +
        `<div class="qd-bar-right">${filterHtml}<div class="reqhdr-tools qd-tbl-tools">${toolsHtml}</div></div></div>` +
        `<div class="qd-tbl-scroll">${bodyHtml}</div></div>`,
      filtered,
    };
  }

  function bindStructuredTable(container, cfg, filtered, rerenderSide){
    const wrap = container.querySelector('.qd-tbl-wrap[data-qd-tkey="' + cfg.key + '"]');
    if(!wrap) return;
    const st = _tblState[cfg.key];
    const decCache = new WeakMap();
    const scrollEl = wrap.querySelector('.qd-tbl-scroll');
    const toolsEl = wrap.querySelector('.qd-tbl-tools');
    let curFiltered = filtered;
    let curTotal = (cfg.pairs || []).length;
    let curRx = null;
    let curRxErr = false;
    let curHitPlan = { hits: [], capped: false, cellMatches: null };
    let curActiveHit = null;
    let findCtrl = null;

    const updateStructuredCell = (hit, isActive) => {
      if(!scrollEl || !hit) return null;
      const tr = scrollEl.querySelector(`tr[data-qd-ridx="${hit.rowIdx}"]`);
      if(!tr) return null;
      const r = curFiltered[hit.rowIdx];
      if(!r) return null;
      let box = null, raw = '', matches = [], base = structuredSnippetOpts(hit.col);
      if(hit.col === 'k'){
        box = tr.querySelector('.qd-k-txt');
        raw = r.k;
        matches = (curHitPlan.cellMatches && curHitPlan.cellMatches.get(hit.rowIdx + ':k')) || [];
      } else if(hit.col === 'v'){
        box = tr.querySelector('.qd-v-txt');
        raw = r.v;
        matches = (curHitPlan.cellMatches && curHitPlan.cellMatches.get(hit.rowIdx + ':v')) || [];
      } else if(hit.col === 'attr'){
        box = tr.querySelector(`.qd-sc-badge[data-qd-aidx="${hit.attrIdx}"]`);
        raw = (r.attrs && r.attrs[hit.attrIdx]) ? r.attrs[hit.attrIdx].text : '';
        matches = (curHitPlan.cellMatches && curHitPlan.cellMatches.get(hit.rowIdx + ':a:' + hit.attrIdx)) || [];
        base = { leadChars: 16, leadTrigger: 20 };
      }
      if(!box) return null;
      box.innerHTML = QFINDBAR.highlightSnippet(raw, matches, {
        focusIdx: hit.localIdx,
        activeIdx: isActive ? hit.localIdx : -1,
        leadChars: base.leadChars,
        leadTrigger: base.leadTrigger
      });
      box.scrollLeft = 0;
      if(isActive){
        QFINDBAR.ensureSnippetMarkVisible(box, raw, matches, hit.localIdx, hit.localIdx, base);
      }
      return box.querySelector('mark.search-mark.cur') || tr;
    };

    const activateStructuredHit = (nextIdx, scrollCur) => {
      if(!scrollEl) return;
      const hits = curHitPlan.hits || [];
      if(!hits.length){
        st.cur = 0;
        curActiveHit = null;
      } else {
        const n = hits.length;
        const norm = ((Number(nextIdx) || 0) % n + n) % n;
        const prev = curActiveHit;
        const next = hits[norm];
        st.cur = norm;
        curActiveHit = next;
        if(prev && (prev.rowIdx !== next.rowIdx || prev.col !== next.col || prev.attrIdx !== next.attrIdx)){
          updateStructuredCell(prev, false);
        }
        const target = updateStructuredCell(next, true);
        if(scrollCur && target){
          QFINDBAR.scrollHitIntoView(target);
        }
      }
      if(findCtrl){
        findCtrl.updateStatus({
          q: st.q || '',
          cur: st.cur,
          hits: hits.length,
          capped: !!curHitPlan.capped,
          rowMatched: curFiltered.length,
          rowTotal: curTotal,
          err: curRxErr
        });
      }
    };

    const syncTableHits = (scrollCur) => {
      if(!scrollEl) return;
      const isText = !!cfg.allowTextMode && st.mode === 'text';
      if(!isText){
        activateStructuredHit(st.cur || 0, !!scrollCur);
        return;
      }
      const hits = curRx ? QFINDBAR.highlightDom(scrollEl, curRx) : [];
      if(hits.length){
        st.cur = QFINDBAR.setCurrentHit(hits, st.cur || 0, scrollCur);
      } else {
        st.cur = 0;
      }
      if(findCtrl){
        findCtrl.updateStatus({
          q: st.q || '',
          cur: st.cur,
          hits: hits.length,
          rowMatched: curFiltered.length,
          rowTotal: curTotal,
          err: curRxErr
        });
      }
    };

    const patchTable = (updateTools, scrollCur) => {
      if(!scrollEl || !scrollEl.isConnected){
        if(typeof rerenderSide === 'function') rerenderSide();
        return;
      }
      if(window.QKVOverlay){
        const kvAnchor = typeof window.QKVOverlay.anchor === 'function' ? window.QKVOverlay.anchor() : null;
        if(kvAnchor && scrollEl.contains(kvAnchor)) window.QKVOverlay.close(true);
      }
      const next = computeStructuredRows(cfg, st);
      curFiltered = next.filtered;
      curTotal = next.total;
      curRx = next.rx;
      curRxErr = next.rxErr;
      curHitPlan = next.hitPlan;
      curActiveHit = (curHitPlan.hits.length)
        ? curHitPlan.hits[((Number(st.cur) || 0) % curHitPlan.hits.length + curHitPlan.hits.length) % curHitPlan.hits.length]
        : null;
      scrollEl.innerHTML = renderStructuredBody(cfg, st, next.filtered, next.total, next.rx, curHitPlan, curActiveHit);
      if(updateTools && toolsEl){
        toolsEl.innerHTML = renderStructuredTools(cfg, st);
        bindTools();
      }
      syncTableHits(!!scrollCur);
    };

    findCtrl = QFINDBAR.bindInline(wrap, {
      debounceMs: 90,
      onChange(nextSt){
        st.q = nextSt.q;
        st.cs = nextSt.cs;
        st.re = nextSt.re;
        st.cur = 0;
        patchTable(false, true);
      },
      onStep(delta){
        if(!scrollEl || !curRx) return;
        const isText = !!cfg.allowTextMode && st.mode === 'text';
        if(!isText){
          if(!curHitPlan.hits.length) return;
          activateStructuredHit((st.cur || 0) + delta, true);
          return;
        }
        const hits = scrollEl.querySelectorAll('mark.search-mark');
        if(!hits.length) return;
        st.cur = QFINDBAR.setCurrentHit(hits, (st.cur || 0) + delta, true);
        if(findCtrl){
          findCtrl.updateStatus({
            q: st.q || '', cur: st.cur, hits: hits.length,
            rowMatched: curFiltered.length, rowTotal: curTotal, err: false
          });
        }
      }
    });
    const initBuilt = computeStructuredRows(cfg, st);
    curFiltered = initBuilt.filtered;
    curTotal = initBuilt.total;
    curRx = initBuilt.rx;
    curRxErr = initBuilt.rxErr;
    curHitPlan = initBuilt.hitPlan;
    curActiveHit = (curHitPlan.hits.length)
      ? curHitPlan.hits[((Number(st.cur) || 0) % curHitPlan.hits.length + curHitPlan.hits.length) % curHitPlan.hits.length]
      : null;
    syncTableHits(false);

    const bindTools = () => {
      if(!toolsEl) return;
      toolsEl.querySelectorAll('[data-qt]').forEach(btn => {
        btn.onclick = () => {
          const act = btn.getAttribute('data-qt');
          if(act === 'sort'){
            st.sortDir = nextSortDir(st.sortDir || 'none');
            if(cfg.key === 'reqHeaders') state.reqHdrSorted = st.sortDir !== 'none';
            if(cfg.key === 'respHeaders') state.respHdrSorted = st.sortDir !== 'none';
            patchTable(true);
          } else if(act === 'text'){
            st.mode = 'text';
            if(cfg.key === 'reqHeaders') state.reqHdrView = 'text';
            if(cfg.key === 'respHeaders') state.respHdrView = 'text';
            patchTable(true);
          } else if(act === 'table'){
            st.mode = 'table';
            if(cfg.key === 'reqHeaders') state.reqHdrView = 'table';
            if(cfg.key === 'respHeaders') state.respHdrView = 'table';
            patchTable(true);
          } else if(act === 'wrap'){
            st.wrap = !st.wrap;
            if(cfg.key === 'reqHeaders') state.reqHdrWrap = st.wrap;
            if(cfg.key === 'respHeaders') state.respHdrWrap = st.wrap;
            patchTable(true);
          } else if(act === 'copy'){
            const text = curFiltered.map(r => `${r.k}: ${r.v}`).join('\n');
            clickCopy(btn, text, QI18N.t('dv.copied_n_items', { n: curFiltered.length }));
          } else if(act === 'json'){
            const obj = {};
            curFiltered.forEach(r => {
              if(Object.prototype.hasOwnProperty.call(obj, r.k)){
                obj[r.k] = Array.isArray(obj[r.k]) ? obj[r.k].concat(r.v) : [obj[r.k], r.v];
              } else {
                obj[r.k] = r.v;
              }
            });
            clickCopy(btn, JSON.stringify(obj, null, 2), QI18N.t('df.copied_json'));
          }
        };
      });
    };
    bindTools();

    if(scrollEl){
      scrollEl.addEventListener('click', (e) => {
        const cpv = e.target.closest('[data-qd-cpv]');
        if(cpv){
          e.stopPropagation();
          const r = curFiltered[Number(cpv.getAttribute('data-qd-cpv'))];
          if(r) clickCopy(cpv, r.v, QI18N.t('df.copied_value'));
          return;
        }
        const cpl = e.target.closest('[data-qd-cpl]');
        if(cpl){
          e.stopPropagation();
          const r = curFiltered[Number(cpl.getAttribute('data-qd-cpl'))];
          if(r) clickCopy(cpl, `${r.k}: ${r.v}`, QI18N.t('df.copied_line'));
          return;
        }
        const decBtn = e.target.closest('.qd-dec-chip');
        if(decBtn){
          e.stopPropagation();
          const tr = decBtn.closest('tr');
          const r = tr ? curFiltered[Number(tr.getAttribute('data-qd-ridx'))] : null;
          if(!r) return;
          let decs = decCache.get(tr);
          if(!decs){ decs = detectSmartDecodes(r.v); decCache.set(tr, decs); }
          toggleSmartDecodeBox(decBtn, decs);
          return;
        }
        if(e.target.closest('.qd-mini-btn, .qd-dec-box')) return;
        const tbl = e.target.closest('table.qd-table');
        if(!tbl || !window.QKVOverlay) return;
        const td = e.target.closest('td.rh-cell');
        if(!td) return;
        if(window.QKVOverlay.isOpen && window.QKVOverlay.isOpen() && window.QKVOverlay.anchor && window.QKVOverlay.anchor() === td) return;
        const tr = td.closest('tr');
        const r = tr ? curFiltered[Number(tr.getAttribute('data-qd-ridx'))] : null;
        if(!r) return;
        const isKey = td.getAttribute('data-qd-col') === 'k';
        const flagsHtml = (!isKey && r.attrs && r.attrs.length)
          ? r.attrs.map(a => `<span class="qd-sc-badge${a.sec ? ' sec' : ''}">${esc(a.text)}</span>`).join('')
          : '';
        window.QKVOverlay.openReadonly(td, isKey ? r.k : r.v, { title: r.k, isKey, flagsHtml });
      });
    }
  }

  // ==================== 6. 真正的交互式 JSON 树形查看器 ====================
  const JTREE_PAGE_SIZE = 100;
  let _jtreeCtxNode = null;
  let _jtreeMenuInit = false;

  function ensureJsonTreeMenu(){
    if(_jtreeMenuInit) return;
    _jtreeMenuInit = true;
    let m = $id('qdJsonMenu');
    if(!m){
      m = document.createElement('div');
      m.id = 'qdJsonMenu';
      m.className = 'colmenu';
      document.body.appendChild(m);
    }
    if(window.LAYER && typeof LAYER.reg === 'function'){
      LAYER.reg({
        id: 'qdJsonMenu',
        els: [() => $id('qdJsonMenu')],
        anchors: [],
        close: () => { const cur = $id('qdJsonMenu'); if(cur) cur.classList.remove('show'); _jtreeCtxNode = null; },
      });
    }
  }

  function openJsonTreeMenu(x, y, info){
    ensureJsonTreeMenu();
    const m = $id('qdJsonMenu');
    if(!m) return;
    _jtreeCtxNode = info;
    const decs = typeof info.value === 'string' ? detectSmartDecodes(info.value) : [];
    const items = [
      { id: 'path', label: QI18N.t('dv.copy_jsonpath') },
      info.key != null ? { id: 'key', label: QI18N.t('dv.copy_key') } : null,
      { id: 'val', label: QI18N.t('bc.copy_value') },
      { id: 'json', label: QI18N.t('dv.copy_fmt_json') },
      decs.length ? { sep: true } : null,
      decs.length ? { id: 'decode', label: QI18N.t('dv.copy_decode_res', { title: decs[0].title }) } : null,
      info.isContainer ? { sep: true } : null,
      info.isContainer ? { id: 'expandSub', label: QI18N.t('dv.expand_sub') } : null,
      info.isContainer ? { id: 'collapseSub', label: QI18N.t('dv.collapse_sub') } : null,
    ].filter(Boolean);

    m.innerHTML = items.map(it =>
      it.sep ? '<div class="sep"></div>' : `<div class="item mi" data-jt-act="${it.id}">${esc(it.label)}</div>`
    ).join('');

    m.querySelectorAll('.mi[data-jt-act]').forEach(el => {
      el.onclick = (e) => {
        e.stopPropagation();
        const act = el.getAttribute('data-jt-act');
        const cur = _jtreeCtxNode;
        m.classList.remove('show');
        if(window.LAYER && typeof LAYER.sync === 'function') LAYER.sync();
        if(!cur) return;
        if(act === 'path') copyText(cur.path, QI18N.t('dv.copied_jsonpath'));
        else if(act === 'key') copyText(String(cur.key), QI18N.t('dv.copied_key'));
        else if(act === 'val'){
          const s = (cur.value !== null && typeof cur.value === 'object') ? JSON.stringify(cur.value) : String(cur.value);
          copyText(s, QI18N.t('df.copied_value'));
        } else if(act === 'json'){
          copyText(JSON.stringify(cur.value, null, 2), QI18N.t('dv.copied_fmt_json'));
        } else if(act === 'decode' && decs.length){
          copyText(decs[0].text, QI18N.t('dv.copied_decode_res', { title: decs[0].title }));
        } else if(act === 'expandSub' && cur.onSub){
          cur.onSub(true);
        } else if(act === 'collapseSub' && cur.onSub){
          cur.onSub(false);
        }
      };
    });

    m.classList.add('show');
    const vw = window.innerWidth, vh = window.innerHeight;
    const rect = m.getBoundingClientRect();
    const lx = Math.max(8, Math.min(x, vw - rect.width - 8));
    const ly = Math.max(8, Math.min(y, vh - rect.height - 8));
    m.style.left = lx + 'px';
    m.style.top = ly + 'px';
    if(window.LAYER && typeof LAYER.sync === 'function') LAYER.sync();
  }

  function formatJsonPath(parentPath, key, isArrayItem){
    if(parentPath === '$'){
      if(isArrayItem) return `$[${key}]`;
      return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `$.${key}` : `$[${JSON.stringify(key)}]`;
    }
    if(isArrayItem) return `${parentPath}[${key}]`;
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${parentPath}.${key}` : `${parentPath}[${JSON.stringify(key)}]`;
  }

  const JTREE_STR_PREVIEW = 512;
  const JTREE_STR_HL_MAX = 32768;
  const JTREE_PARSE_CACHE = new Map();
  const JTREE_PARSE_MAX_ITEMS = 8;
  const JTREE_PARSE_MAX_CHARS = 12 * 1024 * 1024;
  let _jtreeParseChars = 0;

  function jtreeCacheKey(str){
    const n = str.length;
    if(n <= 192) return n + ':' + str;
    const mid = (n >> 1) - 32;
    return n + ':' + str.slice(0, 64) + '\u0000' + str.slice(mid, mid + 64) + '\u0000' + str.slice(-64);
  }

  function jtreeFormatSize(len){
    const n = Number(len) || 0;
    if(typeof fmtSize === 'function') return fmtSize(n);
    if(n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    if(n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function countJsonNodes(root, limit){
    let n = 0;
    const stack = [root];
    while(stack.length && n < limit){
      const cur = stack.pop();
      n++;
      if(cur && typeof cur === 'object'){
        if(Array.isArray(cur)){
          for(let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
        } else {
          for(const k in cur){
            if(Object.prototype.hasOwnProperty.call(cur, k)) stack.push(cur[k]);
          }
        }
      }
    }
    return n > limit ? limit : n;
  }

  function getParsedJsonTree(rawStr){
    const key = jtreeCacheKey(rawStr);
    const hit = JTREE_PARSE_CACHE.get(key);
    if(hit && hit.raw === rawStr){
      JTREE_PARSE_CACHE.delete(key);
      JTREE_PARSE_CACHE.set(key, hit);
      return hit;
    }
    const parsed = JSON.parse(rawStr);
    const totalEst = countJsonNodes(parsed, 10000);
    const entry = { raw: rawStr, parsed, totalEst };
    if(rawStr.length <= JTREE_PARSE_MAX_CHARS){
      JTREE_PARSE_CACHE.set(key, entry);
      _jtreeParseChars += rawStr.length;
      while(JTREE_PARSE_CACHE.size > 1 && (JTREE_PARSE_CACHE.size > JTREE_PARSE_MAX_ITEMS || _jtreeParseChars > JTREE_PARSE_MAX_CHARS)){
        const k0 = JTREE_PARSE_CACHE.keys().next().value;
        const old = JTREE_PARSE_CACHE.get(k0);
        if(old) _jtreeParseChars -= old.raw.length;
        JTREE_PARSE_CACHE.delete(k0);
      }
    }
    return entry;
  }

  // 单次 O(N) 后序遍历标记所有包含命中后代的容器，消除逐层展开时的重复子树递归。
  function buildJsonFilterIndex(root, rx){
    const containerHit = new WeakMap();
    if(!rx || !root || typeof root !== 'object') return containerHit;
    const stack = [{ val: root, key: null, visited: false }];
    while(stack.length){
      const frame = stack.pop();
      const val = frame.val;
      if(!val || typeof val !== 'object') continue;
      if(!frame.visited){
        frame.visited = true;
        stack.push(frame);
        if(Array.isArray(val)){
          for(let i = val.length - 1; i >= 0; i--){
            const cv = val[i];
            if(cv && typeof cv === 'object') stack.push({ val: cv, key: i, visited: false });
          }
        } else {
          const keys = Object.keys(val);
          for(let i = keys.length - 1; i >= 0; i--){
            const ck = keys[i];
            const cv = val[ck];
            if(cv && typeof cv === 'object') stack.push({ val: cv, key: ck, visited: false });
          }
        }
      } else {
        let any = false;
        if(Array.isArray(val)){
          for(let i = 0; i < val.length; i++){
            const cv = val[i];
            if(QFINDBAR.matchText(String(i), rx)){ any = true; break; }
            if(cv && typeof cv === 'object'){
              if(containerHit.get(cv)){ any = true; break; }
            } else {
              const vs = typeof cv === 'string' ? JSON.stringify(cv) : String(cv);
              if(QFINDBAR.matchText(vs, rx)){ any = true; break; }
            }
          }
        } else {
          const keys = Object.keys(val);
          for(let i = 0; i < keys.length; i++){
            const ck = keys[i];
            if(QFINDBAR.matchText(ck, rx)){ any = true; break; }
            const cv = val[ck];
            if(cv && typeof cv === 'object'){
              if(containerHit.get(cv)){ any = true; break; }
            } else {
              const vs = typeof cv === 'string' ? JSON.stringify(cv) : String(cv);
              if(QFINDBAR.matchText(vs, rx)){ any = true; break; }
            }
          }
        }
        if(any) containerHit.set(val, true);
      }
    }
    return containerHit;
  }

  function findFirstMatchIdx(text, rx){
    if(!rx) return -1;
    try{
      const flags = rx.flags.replace(/g/g, '');
      const single = new RegExp(rx.source, flags);
      const m = single.exec(text);
      return m ? m.index : -1;
    }catch(_e){ return -1; }
  }

  function formatTreeStrSnippet(fullText, rx, isQuoted){
    if(fullText.length <= JTREE_STR_PREVIEW) return fullText;
    const hitIdx = rx ? findFirstMatchIdx(fullText, rx) : -1;
    if(hitIdx >= JTREE_STR_PREVIEW - 32){
      const half = Math.floor(JTREE_STR_PREVIEW / 2);
      const start = Math.max(0, hitIdx - half);
      const end = Math.min(fullText.length, start + JTREE_STR_PREVIEW);
      const pre = start > 0 ? (isQuoted ? '"…' : '…') : '';
      const suf = end < fullText.length ? (isQuoted ? '…"' : '…') : '';
      return pre + fullText.slice(start, end) + suf;
    }
    return fullText.slice(0, JTREE_STR_PREVIEW) + (isQuoted ? '…"' : '…');
  }

  function mountJsonTree(host, rawText){
    if(window.QDetailVTree && typeof window.QDetailVTree.mountJsonTree === 'function'){
      window.QDetailVTree.mountJsonTree(host, rawText, {
        ICONS,
        clickCopy,
        detectSmartDecodes,
        renderSmartChipsHTML,
        toggleSmartDecodeBox,
        openJsonTreeMenu,
      });
      return;
    }
    const rawStr = String(rawText || '');
    const JTREE_ASYNC_BYTES = 512 * 1024;
    const JTREE_DEFER_BYTES = 4 * 1024 * 1024;
    const JTREE_COMPACT_BYTES = 1024 * 1024;
    const JTREE_EXPAND_ALL_MAX = 2500;
    const myGen = (host._jtGen || 0) + 1;
    host._jtGen = myGen;
    if(typeof _QD.cancelAreaLoading === 'function') _QD.cancelAreaLoading(host);

    function buildAndRender(loadingCtrl){
      if(loadingCtrl && typeof loadingCtrl.cancel === 'function') loadingCtrl.cancel();
      if(typeof _QD.cancelAreaLoading === 'function') _QD.cancelAreaLoading(host);
      let entry = null;
      try{
        entry = getParsedJsonTree(rawStr);
      }catch(e){
        host.innerHTML = `<div class="qd-empty">${esc(QI18N.t('dv.invalid_json_tree'))}</div>`;
        return;
      }
      const parsed = entry.parsed;
      const totalEst = entry.totalEst;
      const countText = totalEst >= 10000 ? QI18N.t('dv.nodes_10k_plus') : QI18N.t('dv.n_nodes', { n: totalEst });
      let filterQ = '';
      let filterCs = false;
      let filterRe = false;
      let filterCur = 0;
      let curRx = null;
      let curRxErr = false;
      let containerHitMap = null;
      let matchedNodes = 0;
      let maxAutoDepth = rawStr.length > JTREE_COMPACT_BYTES ? 1 : 2;
      let renderBudget = Infinity;
      let budgetHit = false;

      host.innerHTML =
        `<div class="qd-jtree-wrap">` +
          `<div class="qd-jtree-bar">` +
            QFINDBAR.inlineHTML({ attr: 'data-jt-filter="1"', placeholder: QI18N.t('dv.filter_key_val_ph') }) +
            `<button type="button" class="btn sm" data-jt-act="expand2">${esc(QI18N.t('dv.expand_2'))}</button>` +
            `<button type="button" class="btn sm" data-jt-act="expandAll">${esc(QI18N.t('dp.expand_all'))}</button>` +
            `<button type="button" class="btn sm" data-jt-act="collapseAll">${esc(QI18N.t('dp.collapse_all'))}</button>` +
            `<span class="qd-jtree-meta">${countText}</span>` +
          `</div>` +
          `<div class="qd-jtree-scroll"></div>` +
        `</div>`;

      const scrollEl = host.querySelector('.qd-jtree-scroll');
      let findCtrl = null;
      const rowMeta = new WeakMap();
      let selectedRowEl = null;

      function selectTreeRow(rowEl){
        if(selectedRowEl === rowEl) return;
        if(selectedRowEl && selectedRowEl.isConnected) selectedRowEl.classList.remove('sel');
        selectedRowEl = rowEl || null;
        if(selectedRowEl) selectedRowEl.classList.add('sel');
      }

      scrollEl.addEventListener('click', (e) => {
        const strBtn = e.target.closest('.qd-jn-str-more[data-act="toggleStr"]');
        if(strBtn){
          e.stopPropagation();
          const r = strBtn.closest('.qd-jn-row');
          const meta = r ? rowMeta.get(r) : null;
          if(meta && meta.toggleStr) meta.toggleStr();
          return;
        }
        const actBtn = e.target.closest('.qd-mini-btn[data-act]');
        if(actBtn){
          e.stopPropagation();
          const r = actBtn.closest('.qd-jn-row');
          const meta = r ? rowMeta.get(r) : null;
          if(!meta) return;
          const act = actBtn.getAttribute('data-act');
          if(act === 'path') clickCopy(actBtn, meta.path, QI18N.t('dv.copied_jsonpath'));
          else if(act === 'val') clickCopy(actBtn, meta.isObj ? JSON.stringify(meta.val, null, 2) : String(meta.val), QI18N.t('df.copied_value'));
          return;
        }
        const decBtn = e.target.closest('.qd-dec-chip');
        if(decBtn){
          e.stopPropagation();
          const r = decBtn.closest('.qd-jn-row');
          const meta = r ? rowMeta.get(r) : null;
          if(meta && meta.decs && meta.decs.length) toggleSmartDecodeBox(decBtn, meta.decs);
          return;
        }
        const tog = e.target.closest('.qd-jn-toggle');
        if(tog){
          e.stopPropagation();
          const r = tog.closest('.qd-jn-row');
          const meta = r ? rowMeta.get(r) : null;
          if(meta && meta.toggle) meta.toggle();
          return;
        }
        if(e.target.closest('button')) return;
        const r = e.target.closest('.qd-jn-row');
        if(r) selectTreeRow(r);
      });

      scrollEl.addEventListener('dblclick', (e) => {
        if(e.target.closest('button')) return;
        const r = e.target.closest('.qd-jn-row');
        const meta = r ? rowMeta.get(r) : null;
        if(meta && meta.isContainer && meta.toggle) meta.toggle();
      });

      scrollEl.addEventListener('contextmenu', (e) => {
        const r = e.target.closest('.qd-jn-row');
        if(!r) return;
        const meta = rowMeta.get(r);
        if(!meta) return;
        e.preventDefault();
        e.stopPropagation();
        selectTreeRow(r);
        openJsonTreeMenu(e.clientX, e.clientY, {
          key: meta.key,
          value: meta.val,
          path: meta.path,
          isContainer: meta.isContainer,
          onSub: meta.onSub,
        });
      });

      function nodeMatchFast(key, val, rx){
        if(!rx) return { self: false, any: true };
        const kHit = key != null && QFINDBAR.matchText(String(key), rx);
        if(val === null || typeof val !== 'object'){
          const vHit = QFINDBAR.matchText(typeof val === 'string' ? JSON.stringify(val) : String(val), rx);
          return { self: kHit || vHit, any: kHit || vHit };
        }
        if(kHit) return { self: true, any: true };
        return { self: false, any: !!(containerHitMap && containerHitMap.get(val)) };
      }

      function createNodeEl(key, val, path, depth, isArrItem, forceExpand){
        const match = curRx ? nodeMatchFast(key, val, curRx) : { self: false, any: true };
        if(!match.any) return null;
        if(curRx && match.self) matchedNodes++;

        const isObj = val !== null && typeof val === 'object';
        const isArr = Array.isArray(val);
        const entriesLen = isObj ? (isArr ? val.length : Object.keys(val).length) : 0;
        let expandedInit = isObj && (forceExpand !== undefined ? forceExpand : (curRx ? true : depth < maxAutoDepth));
        if(renderBudget !== Infinity){
          if(renderBudget <= 0){
            budgetHit = true;
            expandedInit = false;
          } else {
            renderBudget--;
          }
        }

        const nodeWrap = document.createElement('div');
        nodeWrap.className = 'qd-jn-wrap';

        const row = document.createElement('div');
        row.className = 'qd-jn-row' + (match.self ? ' hit' : '');
        row.dataset.path = path;

        const toggle = document.createElement('span');
        toggle.className = 'qd-jn-toggle' + (!isObj || !entriesLen ? ' leaf' : (expandedInit ? '' : ' collapsed'));
        toggle.innerHTML = ICONS.chevronDown;
        row.appendChild(toggle);

        if(key !== null){
          const kEl = document.createElement('span');
          kEl.className = 'qd-jn-key';
          const kText = isArrItem ? `[${key}]` : `"${key}"`;
          if(curRx && match.self) kEl.innerHTML = QFINDBAR.highlightText(kText, curRx);
          else kEl.textContent = kText;
          row.appendChild(kEl);
          const col = document.createElement('span');
          col.className = 'qd-jn-colon';
          col.textContent = ':';
          row.appendChild(col);
        }

        let decs = null;
        let toggleStrFn = null;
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
          const vEl = document.createElement('span');
          vEl.className = 'qd-jn-val ' + (
            val === null ? 't-null' :
            typeof val === 'string' ? 't-str' :
            typeof val === 'number' ? 't-num' : 't-bool'
          );
          const isStr = typeof val === 'string';
          const vFull = isStr ? JSON.stringify(val) : String(val);
          const isLongStr = isStr && vFull.length > JTREE_STR_PREVIEW;
          let strExpanded = false;
          const paintVal = () => {
            const shown = (!isLongStr || strExpanded) ? vFull : formatTreeStrSnippet(vFull, curRx, true);
            if(curRx && match.self && shown.length <= JTREE_STR_HL_MAX) vEl.innerHTML = QFINDBAR.highlightText(shown, curRx);
            else vEl.textContent = shown;
          };
          paintVal();
          row.appendChild(vEl);
          if(isLongStr){
            const sizeLbl = jtreeFormatSize(val.length);
            const moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.className = 'qd-jn-str-more';
            moreBtn.dataset.act = 'toggleStr';
            moreBtn.textContent = QI18N.t('dv.str_expand_all', { size: sizeLbl });
            row.appendChild(moreBtn);
            toggleStrFn = () => {
              strExpanded = !strExpanded;
              paintVal();
              moreBtn.textContent = strExpanded ? QI18N.t('dv.str_collapse') : QI18N.t('dv.str_expand_all', { size: sizeLbl });
            };
          }
          if(isStr && val.length <= 32768){
            decs = detectSmartDecodes(val);
            if(decs.length){
              const span = document.createElement('span');
              span.innerHTML = renderSmartChipsHTML(decs);
              row.appendChild(span);
            }
          }
        }

        // 悬停快捷复制动作（由 scrollEl 事件委托统一分发，消除每节点 5 个闭包监听）
        const acts = document.createElement('span');
        acts.className = 'qd-jn-acts';
        acts.innerHTML =
          `<button type="button" class="qd-mini-btn" data-act="path" data-tip="${esc(QI18N.t('dv.copy_jsonpath'))} (${esc(path)})">${ICONS.path}</button>` +
          `<button type="button" class="qd-mini-btn" data-act="val" data-tip="${esc(QI18N.t('bc.copy_value'))}">${ICONS.copy}</button>`;
        row.appendChild(acts);

        let childrenBox = null;
        let childrenRendered = false;
        let expanded = expandedInit;

        function populateChildren(subForce){
          if(!childrenBox){
            childrenBox = document.createElement('div');
            childrenBox.className = 'qd-jn-children';
            nodeWrap.appendChild(childrenBox);
          }
          childrenBox.innerHTML = '';
          childrenRendered = true;
          const keys = isArr ? null : Object.keys(val);
          const total = isArr ? val.length : keys.length;
          let cursor = 0;

          function appendChunk(limit){
            const frag = document.createDocumentFragment();
            const end = Math.min(total, cursor + limit);
            for(let i = cursor; i < end; i++){
              const ck = isArr ? i : keys[i];
              const cv = isArr ? val[i] : val[ck];
              const cPath = formatJsonPath(path, ck, isArr);
              const childEl = createNodeEl(ck, cv, cPath, depth + 1, isArr, subForce);
              if(childEl) frag.appendChild(childEl);
            }
            cursor = end;
            const oldMore = childrenBox.querySelector(':scope > .qd-jn-more');
            if(oldMore) oldMore.remove();
            childrenBox.appendChild(frag);
            if(cursor < total){
              const more = document.createElement('button');
              more.type = 'button';
              more.className = 'qd-jn-more';
              more.textContent = QI18N.t('dv.show_more_left', { n: total - cursor });
              more.onclick = () => appendChunk(JTREE_PAGE_SIZE);
              childrenBox.appendChild(more);
            }
          }
          appendChunk(JTREE_PAGE_SIZE);
        }

        function setExpanded(want, subForce){
          if(!isObj || !entriesLen) return;
          expanded = want;
          toggle.classList.toggle('collapsed', !expanded);
          const anim = (subForce === undefined) && !!window.QMOTION;
          if(expanded){
            if(!childrenRendered || subForce !== undefined) populateChildren(subForce);
            if(childrenBox){
              if(anim) QMOTION.animateHeight(childrenBox, true, { itemCount: entriesLen, maxItems: 40 });
              else childrenBox.style.display = '';
            }
          } else if(childrenBox){
            if(anim) QMOTION.animateHeight(childrenBox, false, { itemCount: entriesLen, maxItems: 40 });
            else childrenBox.style.display = 'none';
          }
        }

        rowMeta.set(row, {
          key,
          val,
          path,
          isObj,
          isContainer: isObj && entriesLen > 0,
          decs,
          toggle: () => setExpanded(!expanded),
          toggleStr: toggleStrFn,
          onSub: (exp) => {
            renderBudget = exp ? JTREE_EXPAND_ALL_MAX : Infinity;
            budgetHit = false;
            setExpanded(exp, exp);
            renderBudget = Infinity;
            if(budgetHit && typeof toast === 'function'){
              toast(QI18N.t('dv.expand_capped', { max: JTREE_EXPAND_ALL_MAX }));
            }
          },
        });

        nodeWrap.appendChild(row);
        if(isObj && entriesLen && expanded){
          populateChildren(forceExpand);
        }
        return nodeWrap;
      }

      function syncTreeHits(scrollCur){
        const hits = curRx ? Array.from(scrollEl.querySelectorAll('mark.search-mark')) : [];
        if(hits.length){
          filterCur = QFINDBAR.setCurrentHit(hits, filterCur, scrollCur);
        } else {
          filterCur = 0;
        }
        if(findCtrl){
          findCtrl.updateStatus({
            q: filterQ,
            cur: filterCur,
            hits: hits.length,
            rowMatched: matchedNodes,
            rowTotal: totalEst,
            err: curRxErr
          });
        }
      }

      function renderTree(forceExpand, scrollCur){
        selectedRowEl = null;
        scrollEl.innerHTML = '';
        const built = QFINDBAR.buildRx(filterQ, filterCs, filterRe);
        curRx = built.rx;
        curRxErr = built.err;
        containerHitMap = curRx ? buildJsonFilterIndex(parsed, curRx) : null;
        matchedNodes = 0;
        renderBudget = forceExpand === true ? JTREE_EXPAND_ALL_MAX : Infinity;
        budgetHit = false;
        const rootNode = createNodeEl(null, parsed, '$', 0, false, forceExpand);
        renderBudget = Infinity;
        if(!rootNode){
          scrollEl.innerHTML = `<div class="qd-empty">${esc(QI18N.t('dp.no_match_node'))}</div>`;
        } else {
          scrollEl.appendChild(rootNode);
          if(budgetHit && typeof toast === 'function'){
            toast(QI18N.t('dv.expand_capped', { max: JTREE_EXPAND_ALL_MAX }));
          }
        }
        syncTreeHits(!!scrollCur);
      }

      findCtrl = QFINDBAR.bindInline(host, {
        debounceMs: 120,
        onChange(st){
          filterQ = st.q;
          filterCs = st.cs;
          filterRe = st.re;
          filterCur = 0;
          renderTree(undefined, true);
        },
        onStep(delta){
          if(!curRx) return;
          const hits = scrollEl.querySelectorAll('mark.search-mark');
          if(!hits.length) return;
          filterCur = QFINDBAR.setCurrentHit(hits, filterCur + delta, true);
          if(findCtrl){
            findCtrl.updateStatus({
              q: filterQ, cur: filterCur, hits: hits.length,
              rowMatched: matchedNodes, rowTotal: totalEst, err: false
            });
          }
        }
      });

      host.querySelector('[data-jt-act="expand2"]').onclick = () => { maxAutoDepth = 2; renderTree(undefined, false); };
      host.querySelector('[data-jt-act="expandAll"]').onclick = () => { maxAutoDepth = 32; renderTree(true, false); };
      host.querySelector('[data-jt-act="collapseAll"]').onclick = () => { maxAutoDepth = 0; renderTree(false, false); };

      renderTree(undefined, false);
    }

    if(rawStr.length > JTREE_DEFER_BYTES){
      const mb = (rawStr.length / (1024 * 1024)).toFixed(2);
      host.innerHTML =
        `<div class="qd-empty">` +
          `<div>${esc(QI18N.t('dv.big_json_tree', { mb: mb }))}</div>` +
          `<button type="button" class="btn sm primary" data-jt-build="1">${esc(QI18N.t('dv.build_json_tree'))}</button>` +
        `</div>`;
      const btn = host.querySelector('[data-jt-build="1"]');
      if(btn) btn.onclick = () => {
        const clickGen = (host._jtGen || 0) + 1;
        host._jtGen = clickGen;
        const loadingCtrl = typeof _QD.mountAreaLoading === 'function'
          ? _QD.mountAreaLoading(host, { kind: 'parse', sizeBytes: rawStr.length, immediate: true })
          : null;
        requestAnimationFrame(() => setTimeout(() => {
          if(host._jtGen !== clickGen || !host.isConnected){
            if(loadingCtrl) loadingCtrl.cancel();
            return;
          }
          buildAndRender(loadingCtrl);
        }, 0));
      };
      return;
    }

    if(rawStr.length > JTREE_ASYNC_BYTES && typeof requestAnimationFrame === 'function'){
      const loadingCtrl = typeof _QD.mountAreaLoading === 'function'
        ? _QD.mountAreaLoading(host, { kind: 'parse', sizeBytes: rawStr.length })
        : null;
      requestAnimationFrame(() => setTimeout(() => {
        if(host._jtGen !== myGen || !host.isConnected){
          if(loadingCtrl) loadingCtrl.cancel();
          return;
        }
        buildAndRender(loadingCtrl);
      }, 0));
      return;
    }

    buildAndRender(null);
  }

  // ==================== 7. 虚拟滚动交互式 Hex 查看器 ====================
  const HEX_ROW_H = 22;
  const HEX_BUFFER = 20;
  // 预建 256 字节大写十六进制与 ASCII 查找表，避免虚拟滚动逐帧重复 toString/padStart/esc。
  const _HEX_BYTE_UP = Array.from({ length: 256 }, (_, b) => b.toString(16).toUpperCase().padStart(2, '0'));
  const _HEX_ASCII_PLAIN = Array.from({ length: 256 }, (_, b) => (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : '.');
  const _HEX_ASCII_ESC = Array.from({ length: 256 }, (_, b) => {
    if(b < 0x20 || b > 0x7e) return '.';
    if(b === 0x26) return '&amp;';
    if(b === 0x3c) return '&lt;';
    if(b === 0x3e) return '&gt;';
    if(b === 0x22) return '&quot;';
    return String.fromCharCode(b);
  });

  function base64ToBytes(b64){
    if(!b64) return new Uint8Array(0);
    if(typeof bytesFromBase64 === 'function') return bytesFromBase64(b64);
    try{
      const bin = atob(String(b64));
      const arr = new Uint8Array(bin.length);
      for(let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return arr;
    }catch(_e){
      return new Uint8Array(0);
    }
  }

  function toByteArray(input){
    if(input instanceof Uint8Array) return input;
    const text = String(input || '');
    try{ return new TextEncoder().encode(text); }
    catch(_e){ return Uint8Array.from(Array.from(text).map(c => c.charCodeAt(0) & 0xff)); }
  }

  function mountHexViewer(host, input){
    const bytes = toByteArray(input);
    const total = bytes.length;
    if(!total){
      host.innerHTML = `<div class="qd-empty empty-hdr">${esc(QI18N.t('dv.no_bytes'))}</div>`;
      return;
    }

    const totalRows = Math.ceil(total / 16);
    const HEX_COPY_CAP = 1024 * 1024;
    let selStart = 0;
    let selEnd = 0;
    let selCol = 'bytes'; // 'bytes' | 'ascii'：记录拖选/点击起手列，决定 Ctrl+C 复制哪一侧
    let hasUserSel = false;
    let hovIdx = -1;

    host.innerHTML =
      `<div class="qd-hex-wrap" data-hx-active-col="bytes">` +
        `<div class="qd-hex-bar">` +
          `<span>${QI18N.t('dv.hex_summary_html', { bytes: total.toLocaleString(), compact: esc(fmtBytesCompact(total)), rows: totalRows.toLocaleString() })}</span>` +
          `<div class="qd-hex-goto"><span>${esc(QI18N.t('dv.goto_offset'))}</span>` +
            `<input type="text" data-hx-goto="1" placeholder="${esc(QI18N.t('dv.offset_ph'))}" spellcheck="false">` +
          `</div>` +
          `<button type="button" class="btn sm u-mla" data-hx-copy="sel">${esc(QI18N.t('dv.copy_sel_hex'))}</button>` +
          `<button type="button" class="btn sm" data-hx-copy="all">${esc(QI18N.t('dv.copy_all_hex'))}</button>` +
        `</div>` +
        `<div class="qd-hex-colhead"><span>${esc(QI18N.t('dv.offset'))}</span><span>00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F</span><span>ASCII</span></div>` +
        `<div class="qd-hex-scroll" tabindex="-1"><div class="qd-hex-spacer" style="height:${totalRows * HEX_ROW_H}px"><div class="qd-hex-window hex-view-inner"></div></div></div>` + // ssot-allow: 虚拟滚动动态占位高
        `<div class="qd-hex-inspector"></div>` +
      `</div>`;

    const scrollEl = host.querySelector('.qd-hex-scroll');
    const winEl = host.querySelector('.qd-hex-window');
    const insEl = host.querySelector('.qd-hex-inspector');
    const gotoInp = host.querySelector('[data-hx-goto]');

    function selRange(){
      return selStart <= selEnd ? [selStart, selEnd] : [selEnd, selStart];
    }

    function updateInspector(){
      const [a, b] = selRange();
      const len = b - a + 1;
      const b0 = bytes[a];
      const int8 = b0 > 127 ? b0 - 256 : b0;
      const bin = b0.toString(2).padStart(8, '0');
      const u16 = a + 1 < total ? ((bytes[a] << 8) | bytes[a + 1]) : null;
      const slice = bytes.subarray(a, Math.min(b + 1, a + 64));
      let utf8 = '';
      try{ utf8 = new TextDecoder('utf-8', { fatal: true }).decode(slice).replace(/[\r\n\t\x00-\x1f]/g, ' ').trim(); }catch(_e){}
      insEl.innerHTML =
        `<span class="qd-hex-ins-item">${QI18N.t('dv.offset_lbl_html', { hex: '0x' + a.toString(16).toUpperCase().padStart(8, '0'), dec: a })}</span>` +
        `<span class="qd-hex-ins-item">${QI18N.t('dv.sel_lbl_html', { len: len })}</span>` +
        `<span class="qd-hex-ins-item">Hex <b>0x${b0.toString(16).toUpperCase().padStart(2, '0')}</b></span>` +
        `<span class="qd-hex-ins-item">UInt8 <b>${b0}</b></span>` +
        `<span class="qd-hex-ins-item">Int8 <b>${int8}</b></span>` +
        `<span class="qd-hex-ins-item">Bin <b>${bin}</b></span>` +
        (u16 !== null ? `<span class="qd-hex-ins-item">UInt16(BE) <b>${u16}</b></span>` : '') +
        (utf8 ? `<span class="qd-hex-ins-item">UTF-8 <b>${esc(utf8.slice(0, 32))}</b></span>` : '');
    }

    function applyHoverDelta(prevIdx, nextIdx){
      if(prevIdx >= 0){
        winEl.querySelectorAll(`[data-bi="${prevIdx}"]`).forEach(el => el.classList.remove('hov'));
      }
      if(nextIdx >= 0){
        winEl.querySelectorAll(`[data-bi="${nextIdx}"]`).forEach(el => el.classList.add('hov'));
      }
    }

    function applyHighlightClasses(){
      const [a, b] = selRange();
      winEl.querySelectorAll('[data-bi]').forEach(el => {
        const idx = Number(el.getAttribute('data-bi'));
        el.classList.toggle('sel', idx >= a && idx <= b);
        el.classList.toggle('hov', idx === hovIdx);
      });
    }

    let lastStart = -1, lastEnd = -1;
    let findMatches = [];
    let findCur = -1;
    const HEX_FIND_CAP = 5000;

    function parseHexBytesQuery(q){
      const cleaned = String(q || '').replace(/0x|\\x/gi, '').replace(/[\s,:\-]/g, '');
      if(!cleaned || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) return null;
      const out = new Uint8Array(cleaned.length / 2);
      for(let i = 0; i < out.length; i++) out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
      return out;
    }

    function findPatternBytes(pat){
      const res = [];
      const plen = pat.length;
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

    function findTextBytes(q, cs, isRe){
      const built = QFINDBAR.buildRx(q, cs, isRe);
      if(built.err) return { matches: [], capped: false, err: 'regex' };
      if(!built.rx) return { matches: [], capped: false, err: '' };
      if(!isRe && cs){
        return Object.assign(findPatternBytes(toByteArray(q)), { err: '' });
      }
      if(total <= 2 * 1024 * 1024){
        const dec = new TextDecoder('utf-8', { fatal: false });
        const txt = dec.decode(bytes);
        const enc = new TextEncoder();
        const charToByte = new Int32Array(txt.length + 1);
        let bOff = 0;
        for(let ci = 0; ci < txt.length; ){
          const cp = txt.codePointAt(ci);
          const step = cp > 0xffff ? 2 : 1;
          const ch = txt.slice(ci, ci + step);
          const bLen = enc.encode(ch).length;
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
      // 超大缓冲区（>2MB）按 Latin-1 1:1 映射避免构建巨型字符偏移表
      let latin = '';
      for(let i = 0; i < total; i += 32768){
        latin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(total, i + 32768)));
      }
      const rx = built.rx;
      rx.lastIndex = 0;
      const res = [];
      let m, capped = false;
      while((m = rx.exec(latin))){
        if(!m[0].length){ rx.lastIndex++; continue; }
        res.push({ start: m.index, len: m[0].length });
        if(res.length >= HEX_FIND_CAP){ capped = true; break; }
      }
      return { matches: res, capped, err: '' };
    }

    function hitStateAt(idx){
      if(!findMatches.length) return 0;
      let lo = 0, hi = findMatches.length - 1;
      while(lo <= hi){
        const mid = (lo + hi) >> 1;
        const mt = findMatches[mid];
        if(idx < mt.start) hi = mid - 1;
        else if(idx >= mt.start + mt.len) lo = mid + 1;
        else return mid === findCur ? 2 : 1;
      }
      return 0;
    }

    function scrollToMatch(mt){
      if(!mt) return;
      const row = Math.floor(mt.start / 16);
      const vh = scrollEl.clientHeight || 360;
      const top = row * HEX_ROW_H;
      if(top < scrollEl.scrollTop || top + HEX_ROW_H > scrollEl.scrollTop + vh){
        scrollEl.scrollTop = Math.max(0, top - Math.floor(vh / 3));
      }
      selStart = mt.start;
      selEnd = Math.min(total - 1, mt.start + mt.len - 1);
      renderWindow(true);
      updateInspector();
    }

    function renderWindow(force, initH){
      const st = initH != null ? 0 : scrollEl.scrollTop;
      const vh = initH != null ? initH : (scrollEl.clientHeight || 360);
      const startRow = Math.max(0, Math.floor(st / HEX_ROW_H) - HEX_BUFFER);
      const endRow = Math.min(totalRows, Math.ceil((st + vh) / HEX_ROW_H) + HEX_BUFFER);
      if(!force && startRow === lastStart && endRow === lastEnd) return;
      lastStart = startRow;
      lastEnd = endRow;

      const [a, b] = selRange();
      const rowParts = [];
      for(let r = startRow; r < endRow; r++){
        const off = r * 16;
        const end = Math.min(total, off + 16);
        let hexHtml = '';
        let ascHtml = '';
        for(let i = 0; i < 16; i++){
          const idx = off + i;
          if(idx < end){
            const v = bytes[idx];
            const inSel = idx >= a && idx <= b;
            const isHov = idx === hovIdx;
            const hs = hitStateAt(idx);
            const hCls = hs === 2 ? ' hit hit-cur' : (hs === 1 ? ' hit' : '');
            const cls = (i === 7 ? ' gap' : '') + (v === 0 ? ' zero' : '') + hCls + (inSel ? ' sel' : '') + (isHov ? ' hov' : '');
            hexHtml += `<span class="qd-hxb${cls}" data-bi="${idx}">${_HEX_BYTE_UP[v]}</span>`;
            const printable = v >= 0x20 && v <= 0x7e;
            const aCls = (printable ? '' : ' np') + hCls + (inSel ? ' sel' : '') + (isHov ? ' hov' : '');
            ascHtml += `<span class="qd-hxa${aCls}" data-bi="${idx}">${_HEX_ASCII_ESC[v]}</span>`;
          } else {
            hexHtml += `<span class="qd-hxb${i === 7 ? ' gap' : ''} u-vhide">00</span>`;
          }
        }
        rowParts.push(`<div class="qd-hxrow hxrow"><span class="qd-hxoff hxoff">${off.toString(16).toUpperCase().padStart(8, '0')}</span>` +
          `<span class="qd-hxbytes hxbytes">${hexHtml}</span><span class="qd-hxascii hxascii">${ascHtml}</span></div>`);
      }
      winEl.style.transform = `translateY(${startRow * HEX_ROW_H}px)`;
      winEl.innerHTML = rowParts.join('');
    }

    const wrapEl = host.querySelector('.qd-hex-wrap');
    if(wrapEl){
      wrapEl._qdHexFind = {
        search(q, opts){
          const o = opts || {};
          const rawQ = String(q == null ? '' : q);
          if(!rawQ){
            findMatches = []; findCur = -1; renderWindow(true);
            return { hits: 0, cur: 0, capped: false, err: '' };
          }
          let res;
          if(o.hexMode){
            const pat = parseHexBytesQuery(rawQ);
            if(!pat){
              findMatches = []; findCur = -1; renderWindow(true);
              return { hits: 0, cur: 0, capped: false, err: 'hex' };
            }
            res = Object.assign(findPatternBytes(pat), { err: '' });
          } else {
            res = findTextBytes(rawQ, !!o.cs, !!o.re);
          }
          if(res.err){
            findMatches = []; findCur = -1; renderWindow(true);
            return { hits: 0, cur: 0, capped: false, err: res.err };
          }
          findMatches = res.matches;
          findCur = findMatches.length ? 0 : -1;
          if(findCur >= 0) scrollToMatch(findMatches[findCur]);
          else renderWindow(true);
          return { hits: findMatches.length, cur: findCur >= 0 ? findCur : 0, capped: !!res.capped, err: '' };
        },
        step(delta){
          if(!findMatches.length) return { hits: 0, cur: 0 };
          findCur = (findCur + delta + findMatches.length) % findMatches.length;
          scrollToMatch(findMatches[findCur]);
          return { hits: findMatches.length, cur: findCur };
        },
        clear(){
          if(!findMatches.length && findCur === -1) return;
          findMatches = []; findCur = -1; renderWindow(true);
        }
      };
    }

    let raf = 0;
    scrollEl.addEventListener('scroll', () => {
      if(raf) return;
      raf = requestAnimationFrame(() => { raf = 0; renderWindow(false); });
    });
    if(typeof ResizeObserver === 'function'){
      let lastH = 460;
      const hexRO = new ResizeObserver(() => {
        if(!scrollEl.isConnected){ hexRO.disconnect(); return; }
        const nh = scrollEl.clientHeight;
        if(nh > 0 && nh !== lastH){ lastH = nh; renderWindow(false); }
      });
      hexRO.observe(scrollEl);
    }

    winEl.addEventListener('mouseover', (e) => {
      const cell = e.target.closest('[data-bi]');
      const idx = cell ? Number(cell.getAttribute('data-bi')) : -1;
      if(idx !== hovIdx){
        const prev = hovIdx;
        hovIdx = idx;
        applyHoverDelta(prev, hovIdx);
      }
    });
    winEl.addEventListener('mouseleave', () => {
      if(hovIdx !== -1){
        const prev = hovIdx;
        hovIdx = -1;
        applyHoverDelta(prev, -1);
      }
    });

    function setActiveCol(col){
      if(col !== 'bytes' && col !== 'ascii') return;
      selCol = col;
      if(wrapEl) wrapEl.dataset.hxActiveCol = col;
    }

    function formatRangeHex(a, b){
      const end = Math.min(b, a + HEX_COPY_CAP - 1);
      const out = new Array(end - a + 1);
      for(let i = a; i <= end; i++) out[i - a] = _HEX_BYTE_UP[bytes[i]];
      return { text: out.join(' '), count: out.length, clipped: end < b };
    }

    function formatRangeAscii(a, b){
      const end = Math.min(b, a + HEX_COPY_CAP - 1);
      const out = new Array(end - a + 1);
      for(let i = a; i <= end; i++) out[i - a] = _HEX_ASCII_PLAIN[bytes[i]];
      return { text: out.join(''), count: out.length, clipped: end < b };
    }

    function getActiveCopyPayload(){
      const [a, b] = selRange();
      const res = selCol === 'ascii' ? formatRangeAscii(a, b) : formatRangeHex(a, b);
      return Object.assign(res, { col: selCol });
    }

    // 根据指针坐标与起手列几何反算字节索引：锁定在起手列内，拖出对侧列或跨虚拟滚动页均不串区、不断裂。
    function hitByteIndexAtPoint(clientX, clientY, col){
      const sRect = scrollEl.getBoundingClientRect();
      const relY = clientY - sRect.top + scrollEl.scrollTop;
      const row = Math.max(0, Math.min(totalRows - 1, Math.floor(relY / HEX_ROW_H)));
      const rowStart = row * 16;
      const rowMaxCol = Math.min(15, total - 1 - rowStart);
      let byteCol = 0;

      const sampleRow = winEl.querySelector('.qd-hxrow');
      if(col === 'ascii'){
        const ascEl = sampleRow && sampleRow.querySelector('.qd-hxascii');
        if(ascEl){
          const aRect = ascEl.getBoundingClientRect();
          const firstCell = ascEl.querySelector('.qd-hxa');
          const cellW = (firstCell && firstCell.getBoundingClientRect().width) || 8.5;
          byteCol = Math.floor((clientX - aRect.left) / cellW);
        }
      } else {
        const bytesEl = sampleRow && sampleRow.querySelector('.qd-hxbytes');
        if(bytesEl){
          const cells = bytesEl.querySelectorAll('.qd-hxb');
          if(cells.length){
            let best = 0;
            let bestDist = Infinity;
            for(let i = 0; i < cells.length; i++){
              const r = cells[i].getBoundingClientRect();
              if(clientX >= r.left && clientX <= r.right){ best = i; break; }
              const cx = (r.left + r.right) * 0.5;
              const d = Math.abs(clientX - cx);
              if(d < bestDist){ bestDist = d; best = i; }
            }
            byteCol = best;
          }
        }
      }
      byteCol = Math.max(0, Math.min(rowMaxCol, byteCol));
      return Math.max(0, Math.min(total - 1, rowStart + byteCol));
    }

    let dragging = false;
    let dragCol = '';
    let dragAutoRaf = 0;
    let lastPtrX = 0;
    let lastPtrY = 0;

    function stopAutoScroll(){
      if(dragAutoRaf){
        cancelAnimationFrame(dragAutoRaf);
        dragAutoRaf = 0;
      }
    }

    function updateDragTarget(){
      if(!dragging) return;
      const idx = hitByteIndexAtPoint(lastPtrX, lastPtrY, dragCol);
      if(idx !== selEnd){
        selEnd = idx;
        hasUserSel = true;
        applyHighlightClasses();
        updateInspector();
      }
    }

    function stepAutoScroll(){
      if(!dragging || !scrollEl.isConnected){
        stopAutoScroll();
        return;
      }
      const sRect = scrollEl.getBoundingClientRect();
      const edge = 22;
      let delta = 0;
      if(lastPtrY < sRect.top + edge){
        delta = -Math.min(28, Math.max(6, Math.round((sRect.top + edge - lastPtrY) * 0.45)));
      } else if(lastPtrY > sRect.bottom - edge){
        delta = Math.min(28, Math.max(6, Math.round((lastPtrY - (sRect.bottom - edge)) * 0.45)));
      }
      if(delta !== 0){
        const prev = scrollEl.scrollTop;
        scrollEl.scrollTop = Math.max(0, prev + delta);
        if(scrollEl.scrollTop !== prev){
          renderWindow(false);
          updateDragTarget();
        }
        dragAutoRaf = requestAnimationFrame(stepAutoScroll);
      } else {
        dragAutoRaf = 0;
      }
    }

    function onDragMove(e){
      if(!dragging) return;
      if(!scrollEl.isConnected){ endDrag(); return; }
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
      updateDragTarget();
      const sRect = scrollEl.getBoundingClientRect();
      if(lastPtrY < sRect.top + 22 || lastPtrY > sRect.bottom - 22){
        if(!dragAutoRaf) dragAutoRaf = requestAnimationFrame(stepAutoScroll);
      } else {
        stopAutoScroll();
      }
    }

    function endDrag(){
      if(!dragging) return;
      dragging = false;
      dragCol = '';
      stopAutoScroll();
      if(wrapEl) delete wrapEl.dataset.hxDragging;
      window.removeEventListener('pointermove', onDragMove, true);
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
      window.removeEventListener('blur', endDrag, true);
    }

    winEl.addEventListener('pointerdown', (e) => {
      if(e.button !== 0) return;
      const inAscii = !!e.target.closest('.qd-hxascii');
      const inBytes = !inAscii && !!e.target.closest('.qd-hxbytes');
      if(!inAscii && !inBytes) return;
      const col = inAscii ? 'ascii' : 'bytes';
      // 阻止浏览器启动跨列线性文本拖选，改由字节级拖拽统一接管。
      e.preventDefault();
      try{
        const s = window.getSelection();
        if(s && !s.isCollapsed) s.removeAllRanges();
      }catch(_e){}
      try{ scrollEl.focus({ preventScroll: true }); }catch(_e){}

      const cell = e.target.closest('[data-bi]');
      const idx = cell ? Number(cell.getAttribute('data-bi')) : hitByteIndexAtPoint(e.clientX, e.clientY, col);
      setActiveCol(col);

      if(e.shiftKey){
        selEnd = idx;
        hasUserSel = true;
        applyHighlightClasses();
        updateInspector();
        return;
      }
      selStart = idx;
      selEnd = idx;
      hasUserSel = false;
      dragging = true;
      dragCol = col;
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
      if(wrapEl) wrapEl.dataset.hxDragging = '1';
      applyHighlightClasses();
      updateInspector();
      window.addEventListener('pointermove', onDragMove, true);
      window.addEventListener('pointerup', endDrag, true);
      window.addEventListener('pointercancel', endDrag, true);
      window.addEventListener('blur', endDrag, true);
    });

    function hasNativeInspectorSelection(){
      try{
        const s = window.getSelection();
        if(!s || s.isCollapsed || s.rangeCount === 0) return false;
        const r = s.getRangeAt(0);
        return !!(insEl && insEl.contains(r.startContainer) && insEl.contains(r.endContainer));
      }catch(_e){
        return false;
      }
    }

    if(wrapEl){
      wrapEl._qdHexSel = {
        selectAll(){
          selStart = 0;
          selEnd = total - 1;
          hasUserSel = true;
          applyHighlightClasses();
          updateInspector();
          try{ scrollEl.focus({ preventScroll: true }); }catch(_e){}
        },
        hasSelection(){ return !!hasUserSel; },
        isByteSelected(idx){
          const [a, b] = selRange();
          return idx >= a && idx <= b;
        },
        getSelectionText(){ return getActiveCopyPayload().text; },
        getSelectionCol(){ return selCol; },
      };

      wrapEl.addEventListener('keydown', (e) => {
        if(!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
        const k = String(e.key || '').toLowerCase();
        if(k !== 'c') return;
        if(e.target === gotoInp || (e.target && e.target.closest && e.target.closest('input,textarea'))) return;
        if(hasNativeInspectorSelection()) return;
        const payload = getActiveCopyPayload();
        if(!payload.text) return;
        e.preventDefault();
        e.stopPropagation();
        const msg = payload.col === 'ascii'
          ? QI18N.t('bc.copied_sel')
          : QI18N.t('dv.copied_hex_bytes', { n: payload.count });
        copyText(payload.text, msg);
      });

      wrapEl.addEventListener('copy', (e) => {
        if(e.target === gotoInp || (e.target && e.target.closest && e.target.closest('input,textarea'))) return;
        if(hasNativeInspectorSelection()) return;
        if(!e.clipboardData) return;
        const payload = getActiveCopyPayload();
        if(!payload.text) return;
        e.clipboardData.setData('text/plain', payload.text);
        e.preventDefault();
      });
    }

    gotoInp.addEventListener('keydown', (e) => {
      if(e.key !== 'Enter') return;
      const raw = gotoInp.value.trim();
      const target = /^0x/i.test(raw) ? parseInt(raw, 16) : parseInt(raw, 10);
      if(!isFinite(target) || target < 0 || target >= total){
        if(typeof toast === 'function') toast(QI18N.t('dv.offset_oor', { max: '0x' + (total - 1).toString(16).toUpperCase() }));
        return;
      }
      selStart = target; selEnd = target;
      const row = Math.floor(target / 16);
      scrollEl.scrollTop = Math.max(0, row * HEX_ROW_H - 60);
      renderWindow(true);
      updateInspector();
    });

    host.querySelector('[data-hx-copy="sel"]').onclick = (e) => {
      const [a, b] = selRange();
      const out = [];
      for(let i = a; i <= b; i++) out.push(bytes[i].toString(16).toUpperCase().padStart(2, '0'));
      clickCopy(e.currentTarget, out.join(' '), QI18N.t('dv.copied_hex_bytes', { n: out.length }));
    };
    host.querySelector('[data-hx-copy="all"]').onclick = (e) => {
      const cap = Math.min(total, 256 * 1024);
      const out = [];
      for(let i = 0; i < cap; i++) out.push(bytes[i].toString(16).toUpperCase().padStart(2, '0'));
      clickCopy(e.currentTarget, out.join(' '), cap < total ? QI18N.t('dv.copied_hex_first', { size: fmtBytesCompact(cap) }) : QI18N.t('dv.copied_hex_all', { n: total }));
    };

    // 首次挂载按默认可视高渲染首屏，避免紧跟 host.innerHTML 后同步读 scrollEl.clientHeight 触发强制布局。
    renderWindow(true, 460);
    updateInspector();
  }

  Object.assign(_QD, {
    parseSetCookieMeta, renderStructuredTable, bindStructuredTable, resetStructuredFilters,
    mountJsonTree, base64ToBytes, toByteArray, mountHexViewer
  });
})();
