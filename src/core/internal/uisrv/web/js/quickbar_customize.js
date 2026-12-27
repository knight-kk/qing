// 主窗口快捷操作栏自定义：三模式显示（auto/icon/text）、胶囊分组、排序、显隐、实时预览与持久化。
// 真源在后端 /api/listui (quickbar)，localStorage 仅作首屏同步缓存防闪烁。
(function(){
  'use strict';

  const QB_STORE_KEY = 'qing.quickbar';
  const VALID_MODES = new Set(['auto', 'icon', 'text']);

  const QUICKBAR_GROUPS = [
    ['tbAI', 'tbThrottle', 'tbQr'],
    ['tbGateway', 'tbRewrite', 'tbBreakpoint', 'tbMirror', 'tbScript'],
    ['tbMcp', 'tbUpstream', 'tbSysproxy', 'tbSsl'],
  ];

  const GROUP_OF = Object.create(null);
  QUICKBAR_GROUPS.forEach((ids, gIdx) => {
    ids.forEach(id => { GROUP_OF[id] = gIdx; });
  });

  const QUICKBAR_ITEMS = [
    { id:'tbAI',         kind:'action', get label(){ return t('qb.ai_lbl'); },               get desc(){ return t('qb.ai_desc'); },       icon:'ic_tool_ai' },
    { id:'tbThrottle',   kind:'toggle', get label(){ return t('qb.throttle_lbl'); },         get desc(){ return t('qb.throttle_desc'); }, icon:'ic_capture_network_throttling' },
    { id:'tbQr',         kind:'action', get label(){ return t('qb.qr_lbl'); },               get desc(){ return t('qb.qr_desc'); },       icon:'ic_capture_device_qrcode' },
    { id:'tbGateway',    kind:'toggle', get label(){ return t('rule.label.gateway'); },      get desc(){ return t('qb.gateway_desc'); },  icon:'ic_capture_gateway' },
    { id:'tbRewrite',    kind:'toggle', get label(){ return t('rule.label.rewrite'); },      get desc(){ return t('qb.rewrite_desc'); },  icon:'ic_capture_rewrite' },
    { id:'tbBreakpoint', kind:'toggle', get label(){ return t('rule.label.breakpoint'); },   get desc(){ return t('qb.bp_desc'); },       icon:'ic_capture_breakpoint' },
    { id:'tbMirror',     kind:'toggle', get label(){ return t('rule.label.mirror'); },       get desc(){ return t('qb.mirror_desc'); },   icon:'ic_capture_mirror' },
    { id:'tbScript',     kind:'toggle', get label(){ return t('rule.label.script'); },       get desc(){ return t('qb.script_desc'); },   icon:'ic_capture_script' },
    { id:'tbMcp',        kind:'toggle', label:'MCP',                                         get desc(){ return t('qb.mcp_desc'); },      icon:'ic_tool_mcp' },
    { id:'tbUpstream',   kind:'toggle', get label(){ return t('menu.proxy.upstream'); },     get desc(){ return t('qb.upstream_desc'); }, icon:'ic_upstream_plane_on' },
    { id:'tbSysproxy',   kind:'toggle', get label(){ return t('menu.proxy.system'); },       get desc(){ return t('qb.sysproxy_desc'); }, icon:'ic_state_network_on' },
    { id:'tbSsl',        kind:'toggle', get label(){ return t('menu.debug.ssl'); },          get desc(){ return t('qb.ssl_desc'); },      icon:'ic_capture_ssl_proxying' },
  ];

  const VALID_IDS = new Set(QUICKBAR_ITEMS.map(it => it.id));
  const DEFAULT_ORDER = QUICKBAR_ITEMS.map(it => it.id);
  const ITEM_BY_ID = Object.create(null);
  QUICKBAR_ITEMS.forEach(it => { ITEM_BY_ID[it.id] = it; });

  let qbState = {
    order: DEFAULT_ORDER.slice(),
    hidden: new Set(),
    displayMode: 'auto',
    grouped: true,
  };
  let qbCompact = false;
  let qbBound = false;
  let qbRO = null;
  let qbResizeRaf = 0;
  let qbMeasurePending = false;
  let qbTooltipTimer = 0;
  let qbTooltipTarget = null;
  let qbDragId = '';
  let qbSslObserver = null;
  let qbBarObserver = null;
  let qbObserverBusy = false;
  const qbBtnStateSig = Object.create(null);

  function qbReadStateSig(el){
    if(!el) return 0;
    return (el.classList.contains('on') ? 4 : 0)
      | (el.classList.contains('warn') ? 2 : 0)
      | (el.classList.contains('err') ? 1 : 0);
  }

  function qbSetClass(el, cls, on){
    if(!el) return;
    const want = !!on;
    if(el.classList.contains(cls) !== want){
      el.classList.toggle(cls, want);
    }
  }

  function qbSetAttr(el, name, val){
    if(!el) return;
    if(el.getAttribute(name) !== val) el.setAttribute(name, val);
  }

  function qbFlushObservers(){
    if(qbSslObserver && typeof qbSslObserver.takeRecords === 'function') qbSslObserver.takeRecords();
    if(qbBarObserver && typeof qbBarObserver.takeRecords === 'function') qbBarObserver.takeRecords();
  }

  function t(key, params){
    if(window.QI18N && typeof QI18N.t === 'function'){
      try{
        return params ? QI18N.t(key, params) : QI18N.t(key);
      }catch(e){}
    }
    return key;
  }

  function qbEsc(s){
    if(typeof esc === 'function') return esc(s);
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function qbIsMain(){
    const bar = document.getElementById('quickBar');
    if(!bar) return false;
    if(typeof isMainWinPage === 'function') return isMainWinPage();
    const p = location.pathname.replace(/\/+$/, '');
    return p === '' || p === '/index.html';
  }

  function qbNormalize(obj){
    const rawOrder = (obj && Array.isArray(obj.order)) ? obj.order : [];
    const rawHidden = (obj && Array.isArray(obj.hidden)) ? obj.hidden : [];
    const seen = new Set();
    const order = [];
    for(const id of rawOrder){
      if(VALID_IDS.has(id) && !seen.has(id)){
        seen.add(id);
        order.push(id);
      }
    }
    for(const id of DEFAULT_ORDER){
      if(!seen.has(id)){
        seen.add(id);
        order.push(id);
      }
    }
    const hidden = new Set();
    for(const id of rawHidden){
      if(VALID_IDS.has(id)) hidden.add(id);
    }
    const rawMode = (obj && typeof obj.displayMode === 'string') ? obj.displayMode.trim() : '';
    const displayMode = VALID_MODES.has(rawMode) ? rawMode : 'auto';
    const grouped = (obj && typeof obj.grouped === 'boolean') ? obj.grouped : true;
    return { order, hidden, displayMode, grouped };
  }

  function qbToDoc(){
    return {
      order: qbState.order.slice(),
      hidden: Array.from(qbState.hidden),
      displayMode: qbState.displayMode,
      grouped: qbState.grouped,
    };
  }

  function qbLoadLocal(){
    try{
      const raw = localStorage.getItem(QB_STORE_KEY);
      if(raw) qbState = qbNormalize(JSON.parse(raw));
    }catch(e){}
  }

  function qbSave(opts){
    const skipPush = !!(opts && opts.skipPush);
    const doc = qbToDoc();
    try{ localStorage.setItem(QB_STORE_KEY, JSON.stringify(doc)); }catch(e){}
    if(!skipPush && typeof listuiPush === 'function'){
      listuiPush({ quickbar: doc });
    }
  }

  function qbRuleCount(id){
    try{
      if(typeof state !== 'object' || !state) return 0;
      if(id === 'tbRewrite'){
        return Array.isArray(state.rules) ? state.rules.filter(r => r && r.enabled).length : 0;
      }
      if(id === 'tbBreakpoint'){
        return (state.bp && Array.isArray(state.bp.items)) ? state.bp.items.filter(r => r && r.enabled).length : 0;
      }
      if(id === 'tbGateway'){
        return Array.isArray(state.gwRules) ? state.gwRules.filter(r => r && r.enabled).length : 0;
      }
      if(id === 'tbMirror'){
        return Array.isArray(state.mirrorRules) ? state.mirrorRules.filter(r => r && r.enabled).length : 0;
      }
      if(id === 'tbScript'){
        return Array.isArray(state.scriptRules) ? state.scriptRules.filter(r => r && r.enabled).length : 0;
      }
      if(id === 'tbSsl'){
        const ab = document.getElementById('tbSslAbBadge');
        if(ab && !ab.hidden){
          const n = parseInt(ab.textContent || '0', 10);
          return Number.isFinite(n) && n > 0 ? n : 0;
        }
      }
    }catch(e){}
    return 0;
  }

  function qbBtnIsActive(el){
    if(!el) return false;
    return el.classList.contains('on') || el.classList.contains('warn') || el.classList.contains('err');
  }

  function qbEnsureButtonChrome(){
    const bar = document.getElementById('quickBar');
    if(!bar) return;
    const prevBusy = qbObserverBusy;
    qbObserverBusy = true;
    try{
      for(const it of QUICKBAR_ITEMS){
        const el = document.getElementById(it.id);
        if(!el) continue;
        qbSetClass(el, 'qb-tool-btn', true);
        qbSetAttr(el, 'data-qb-kind', it.kind);
        let lbl = el.querySelector('.qb-btn-label');
        if(!lbl){
          lbl = document.createElement('span');
          lbl.className = 'qb-btn-label';
          const badge = el.querySelector('.q-badge');
          if(badge) el.insertBefore(lbl, badge);
          else el.appendChild(lbl);
        }
        const nextText = it.label;
        if(lbl.textContent !== nextText) lbl.textContent = nextText;
        qbSetAttr(el, 'aria-label', nextText);

        // 活性指示点（紧凑模式下无数字徽标但已开启时显示）
        let dot = el.querySelector('.qb-active-dot');
        if(!dot){
          dot = document.createElement('span');
          dot.className = 'qb-active-dot';
          dot.setAttribute('aria-hidden', 'true');
          el.appendChild(dot);
        }

        // 动态规则数角标（tbSsl 使用既有 #tbSslAbBadge）
        if(it.id !== 'tbSsl'){
          const active = el.classList.contains('on');
          const cnt = active ? qbRuleCount(it.id) : 0;
          let cb = el.querySelector('.qb-count-badge');
          if(cnt > 0){
            if(!cb){
              cb = document.createElement('span');
              cb.className = 'qb-count-badge';
              cb.setAttribute('aria-hidden', 'true');
              el.insertBefore(cb, dot);
            }
            if(cb.hidden) cb.hidden = false;
            const badgeText = cnt > 99 ? '99+' : String(cnt);
            if(cb.textContent !== badgeText) cb.textContent = badgeText;
            qbSetClass(el, 'has-count-badge', true);
          }else{
            if(cb){
              if(!cb.hidden) cb.hidden = true;
              if(cb.textContent !== '') cb.textContent = '';
            }
            qbSetClass(el, 'has-count-badge', false);
          }
        }else{
          const ab = document.getElementById('tbSslAbBadge');
          qbSetClass(el, 'has-count-badge', !!(ab && !ab.hidden));
        }
      }
    }finally{
      qbFlushObservers();
      qbObserverBusy = prevBusy;
    }
  }

  function qbBuildGroups(){
    const bar = document.getElementById('quickBar');
    if(!bar) return;
    const bpPause = document.getElementById('bpPause');
    const prevBusy = qbObserverBusy;
    qbObserverBusy = true;
    try{
      // 先将现有节点安全暂存到 Fragment，避免销毁重建导致事件监听/ID 引用丢失
      const els = Object.create(null);
      for(const id of DEFAULT_ORDER){
        const el = document.getElementById(id);
        if(el) els[id] = el;
      }

      const frag = document.createDocumentFragment();
      if(qbState.grouped !== false){
        const buckets = QUICKBAR_GROUPS.map(() => []);
        for(const id of qbState.order){
          const el = els[id];
          if(!el) continue;
          const gIdx = (id in GROUP_OF) ? GROUP_OF[id] : 0;
          buckets[gIdx].push({ id, el });
        }
        buckets.forEach((items, gIdx) => {
          if(!items.length) return;
          const grp = document.createElement('div');
          grp.className = 'qb-pill-group';
          grp.setAttribute('data-qb-group', String(gIdx));
          let visInGroup = 0;
          for(const item of items){
            const isHidden = qbState.hidden.has(item.id);
            qbSetClass(item.el, 'qb-user-hidden', isHidden);
            if(!isHidden) visInGroup++;
            grp.appendChild(item.el);
            if(item.id === 'tbBreakpoint' && bpPause){
              qbSetClass(bpPause, 'qb-user-hidden', isHidden);
              grp.appendChild(bpPause);
            }
          }
          if(visInGroup === 0) grp.classList.add('qb-group-empty');
          frag.appendChild(grp);
        });
      }else{
        const grp = document.createElement('div');
        grp.className = 'qb-pill-group qb-pill-group-unified';
        grp.setAttribute('data-qb-group', 'all');
        let visCount = 0;
        for(const id of qbState.order){
          const el = els[id];
          if(!el) continue;
          const isHidden = qbState.hidden.has(id);
          qbSetClass(el, 'qb-user-hidden', isHidden);
          if(!isHidden) visCount++;
          grp.appendChild(el);
          if(id === 'tbBreakpoint' && bpPause){
            qbSetClass(bpPause, 'qb-user-hidden', isHidden);
            grp.appendChild(bpPause);
          }
        }
        if(visCount === 0) grp.classList.add('qb-group-empty');
        frag.appendChild(grp);
      }

      bar.innerHTML = '';
      bar.appendChild(frag);
      qbSetAttr(bar, 'data-display-mode', qbState.displayMode);
      qbSetAttr(bar, 'data-grouped', qbState.grouped !== false ? 'true' : 'false');
    }finally{
      qbFlushObservers();
      qbObserverBusy = prevBusy;
    }
  }

  function qbUpdateCompactState(){
    const bar = document.getElementById('quickBar');
    if(!bar) return;
    const mode = qbState.displayMode;
    let nextCompact = false;

    if(mode === 'icon'){
      nextCompact = true;
    }else if(mode === 'text'){
      nextCompact = false;
    }else{
      const topbar = bar.closest('.topbar');
      if(topbar && topbar.clientWidth > 0){
        const left = document.getElementById('tbGroupLeft');
        const right = document.getElementById('tbGroupRight');
        const custBtn = document.getElementById('btnQuickBarCustomize');
        const prevCompact = bar.classList.contains('is-compact');

        // 临时切换到展开态测量真实宽度（无闪烁，同帧还原）
        if(prevCompact){
          bar.setAttribute('data-qb-measuring', '1');
          bar.classList.remove('is-compact');
        }
        const style = getComputedStyle(topbar);
        const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
        const avail = topbar.clientWidth - padX;
        const leftW = left ? left.offsetWidth : 0;
        const rightW = right ? right.offsetWidth : 0;
        const groups = bar.querySelectorAll('.qb-pill-group:not(.qb-group-empty)');
        let barW = 0;
        if(groups.length > 0){
          const barStyle = getComputedStyle(bar);
          const barGap = parseFloat(barStyle.columnGap || barStyle.gap) || 6;
          groups.forEach((g, idx) => {
            barW += g.offsetWidth;
            if(idx > 0) barW += barGap;
          });
        }else{
          barW = bar.scrollWidth || bar.offsetWidth || 0;
        }
        const custW = custBtn ? custBtn.offsetWidth : 0;
        // 紧凑滞后带宽（16/24）防止临界点抖动，同时保证 1440px 下 12 工具稳定恢复展开
        const margin = prevCompact ? 24 : 16;
        const needed = leftW + rightW + barW + custW + margin;
        nextCompact = needed > avail;
        if(prevCompact){
          bar.classList.add('is-compact');
          bar.removeAttribute('data-qb-measuring');
        }
      }
    }

    qbCompact = nextCompact;
    bar.classList.toggle('is-compact', nextCompact);
    bar.setAttribute('data-display-mode', mode);
    bar.setAttribute('data-compact', nextCompact ? 'true' : 'false');
    qbSyncLiveHint();
  }

  function qbScheduleMeasure(){
    if(qbMeasurePending) return;
    qbMeasurePending = true;
    if(qbResizeRaf) cancelAnimationFrame(qbResizeRaf);
    qbResizeRaf = requestAnimationFrame(() => {
      qbMeasurePending = false;
      qbUpdateCompactState();
    });
  }

  function qbApplyDOM(){
    const bar = document.getElementById('quickBar');
    if(!bar) return;
    qbEnsureButtonChrome();
    qbBuildGroups();
    qbUpdateCompactState();
    qbSyncModeControls();
  }

  function qbApplyFromServer(doc){
    let hasLocal = false;
    try{ hasLocal = localStorage.getItem(QB_STORE_KEY) !== null; }catch(e){}
    const hasServer = doc && (
      Array.isArray(doc.order) ||
      Array.isArray(doc.hidden) ||
      typeof doc.displayMode === 'string' ||
      typeof doc.grouped === 'boolean'
    );
    if(hasServer){
      if(!hasLocal){
        qbState = qbNormalize(doc);
        qbSave({ skipPush: true });
        qbApplyDOM();
        qbRenderAllEditors();
      }
    }else if(hasLocal && typeof listuiPush === 'function'){
      listuiPush({ quickbar: qbToDoc() });
    }
  }

  function qbLiveHintText(){
    if(qbState.displayMode === 'icon') return t('qb.mode_icon');
    if(qbState.displayMode === 'text') return t('qb.hint_text');
    return qbCompact ? t('qb.hint_auto_compact') : t('qb.hint_auto_wide');
  }

  function qbSyncLiveHint(){
    const pill = document.getElementById('qbPopLiveHint');
    if(pill) pill.textContent = qbLiveHintText();
  }

  function qbSyncModeControls(){
    const seg = document.getElementById('qbModeSeg');
    if(seg){
      seg.querySelectorAll('[data-qb-mode]').forEach(btn => {
        const active = btn.getAttribute('data-qb-mode') === qbState.displayMode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    }
    const chk = document.getElementById('qbChkGroupPills');
    if(chk) chk.checked = qbState.grouped !== false;
    qbSyncLiveHint();
  }

  function qbGetDisplayMode(){
    return qbState.displayMode;
  }

  function qbSetDisplayMode(mode){
    if(!VALID_MODES.has(mode)) return false;
    qbState.displayMode = mode;
    qbUpdateCompactState();
    qbSyncModeControls();
    qbSave();
    return true;
  }

  function qbSetGrouped(grouped){
    qbState.grouped = !!grouped;
    qbApplyDOM();
    qbSave();
    return true;
  }

  function qbIconHTML(it){
    if(typeof qSvg === 'function') return qSvg(it.icon, '');
    return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><use href="/web/icons/sprite.svg#' + qbEsc(it.icon) + '"/></svg>';
  }

  function qbRenderPopoverList(){
    const list = document.getElementById('qbPopList');
    if(!list) return;
    const countEl = document.getElementById('qbPopCount');
    const visCount = qbState.order.filter(id => !qbState.hidden.has(id)).length;
    if(countEl){
      countEl.textContent = t('qb.shown_count', { vis: visCount, total: qbState.order.length });
    }

    const total = qbState.order.length;
    const tipDrag = qbEsc(t('qb.drag_tip'));
    const tipUp = qbEsc(t('rl.move_up'));
    const tipDown = qbEsc(t('rl.move_down'));
    list.innerHTML = qbState.order.map((id, idx) => {
      const it = ITEM_BY_ID[id];
      if(!it) return '';
      const on = !qbState.hidden.has(id);
      const btnEl = document.getElementById(id);
      const isAct = qbBtnIsActive(btnEl);
      let actCls = '';
      if(isAct){
        if(id === 'tbBreakpoint' || (btnEl && btnEl.classList.contains('err'))){
          actCls = 'is-err';
        }else if(id === 'tbThrottle' || (id !== 'tbSsl' && btnEl && btnEl.classList.contains('warn'))){
          actCls = 'is-warn';
        }else if(id === 'tbSsl' || id === 'tbSysproxy' || id === 'tbUpstream'){
          actCls = 'is-on';
        }else{
          actCls = 'is-primary';
        }
      }
      const disUp = idx === 0 ? ' disabled' : '';
      const disDown = idx === total - 1 ? ' disabled' : '';
      const lbl = it.label;
      return '<div class="qb-pop-row' + (on ? '' : ' is-hidden') + '" draggable="true" data-qbid="' + qbEsc(id) + '">'
        + '<span class="qb-pop-drag" data-tip="' + tipDrag + '" aria-hidden="true">'
        +   '<svg viewBox="0 0 24 24" fill="currentColor" width="15" height="15"><use href="/web/icons/sprite.svg#ui_drag_handle"/></svg>'
        + '</span>'
        + '<input type="checkbox" class="qb-pop-chk" data-qbtgl="' + qbEsc(id) + '"' + (on ? ' checked' : '')
        +   ' aria-label="' + qbEsc(t('qb.show_aria', { name: lbl })) + '">'
        + '<span class="qb-pop-ico">' + qbIconHTML(it) + '</span>'
        + '<span class="qb-pop-lbl">' + qbEsc(lbl) + '</span>'
        + (actCls ? '<span class="qb-pop-dot ' + actCls + '" aria-hidden="true"></span>' : '')
        + '<div class="qb-pop-moves">'
        +   '<button type="button" class="qb-mv-btn" data-qbmv="up" data-tip="' + tipUp + '"' + disUp + ' aria-label="' + tipUp + '">'
        +     '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use href="/web/icons/sprite.svg#ui_arrow_up"/></svg>'
        +   '</button>'
        +   '<button type="button" class="qb-mv-btn" data-qbmv="down" data-tip="' + tipDown + '"' + disDown + ' aria-label="' + tipDown + '">'
        +     '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use href="/web/icons/sprite.svg#ui_arrow_down"/></svg>'
        +   '</button>'
        + '</div>'
        + '</div>';
    }).join('');
    qbSyncModeControls();
  }

  function qbRenderList(){
    const list = document.getElementById('qbDlgList');
    if(!list) return;
    const countEl = document.getElementById('qbDlgCount');
    const visCount = qbState.order.filter(id => !qbState.hidden.has(id)).length;
    if(countEl){
      countEl.textContent = t('qb.shown_count', { vis: visCount, total: qbState.order.length });
    }

    const total = qbState.order.length;
    const tipDrag = qbEsc(t('qb.drag_tip'));
    const tipUp = qbEsc(t('rl.move_up'));
    const tipDown = qbEsc(t('rl.move_down'));
    const tipHide = qbEsc(t('qb.hide_icon'));
    const tipShow = qbEsc(t('qb.show_icon'));
    list.innerHTML = qbState.order.map((id, idx) => {
      const it = ITEM_BY_ID[id];
      if(!it) return '';
      const on = !qbState.hidden.has(id);
      const disUp = idx === 0 ? ' disabled' : '';
      const disDown = idx === total - 1 ? ' disabled' : '';
      const scText = (window.QSC && typeof QSC.quickBarHint === 'function') ? QSC.quickBarHint(id) : '';
      const lbl = it.label;
      return '<div class="qb-row' + (on ? '' : ' is-hidden') + '" data-qbid="' + qbEsc(id) + '">'
        + '<span class="qb-drag" data-tip="' + tipDrag + '" aria-hidden="true">'
        +   '<svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14"><use href="/web/icons/sprite.svg#ui_drag_handle"/></svg>'
        + '</span>'
        + '<span class="qb-ico">' + qbIconHTML(it) + '</span>'
        + '<div class="qb-info">'
        +   '<div class="qb-name">' + qbEsc(lbl) + (scText ? ' <span class="qb-sc">' + qbEsc(scText) + '</span>' : '') + '</div>'
        +   '<div class="qb-desc">' + qbEsc(it.desc) + '</div>'
        + '</div>'
        + '<div class="qb-moves" data-qdrag-ignore>'
        +   '<button type="button" class="qb-mv-btn" data-qbmv="up" data-tip="' + tipUp + '"' + disUp + ' aria-label="' + tipUp + '">'
        +     '<svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use href="/web/icons/sprite.svg#ui_arrow_up"/></svg>'
        +   '</button>'
        +   '<button type="button" class="qb-mv-btn" data-qbmv="down" data-tip="' + tipDown + '"' + disDown + ' aria-label="' + tipDown + '">'
        +     '<svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13"><use href="/web/icons/sprite.svg#ui_arrow_down"/></svg>'
        +   '</button>'
        + '</div>'
        + '<label class="sw qb-sw" data-qdrag-ignore data-tip="' + (on ? tipHide : tipShow) + '">'
        +   '<input type="checkbox" data-qbtgl="' + qbEsc(id) + '"' + (on ? ' checked' : '') + ' aria-label="' + qbEsc(t('qb.show_aria', { name: lbl })) + '">'
        +   '<i></i>'
        + '</label>'
        + '</div>';
    }).join('');
  }

  function qbRenderAllEditors(){
    const pop = document.getElementById('quickBarPopover');
    if(pop && !pop.hidden) qbRenderPopoverList();
    const dlg = document.getElementById('quickBarDlg');
    if(dlg && dlg.classList.contains('show')) qbRenderList();
  }

  function qbMove(id, delta){
    const i = qbState.order.indexOf(id);
    if(i < 0) return;
    const j = i + delta;
    if(j < 0 || j >= qbState.order.length) return;
    const arr = qbState.order.slice();
    arr.splice(i, 1);
    arr.splice(j, 0, id);
    qbState.order = arr;
    qbApplyDOM();
    qbSave();
    qbRenderAllEditors();
  }

  function qbResetAll(){
    qbState = {
      order: DEFAULT_ORDER.slice(),
      hidden: new Set(),
      displayMode: 'auto',
      grouped: true,
    };
    qbApplyDOM();
    qbSave();
    qbRenderAllEditors();
    if(typeof toast === 'function') toast(t('qb.reset_ok'));
  }

  function qbPlacePopover(pop, opts){
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const popW = Math.min(320, vw - margin * 2);
    pop.style.width = popW + 'px';
    const rect = pop.getBoundingClientRect();
    const popH = rect.height || 360;

    let left = margin;
    let top = 80;
    if(opts && typeof opts.x === 'number' && typeof opts.y === 'number'){
      left = opts.x;
      top = opts.y + 4;
    }else{
      const anchor = (opts && opts.anchor) || document.getElementById('btnQuickBarCustomize') || document.getElementById('quickBar');
      if(anchor && anchor.getBoundingClientRect){
        const ar = anchor.getBoundingClientRect();
        left = ar.right - popW;
        top = ar.bottom + 6;
      }
    }

    if(left + popW > vw - margin) left = vw - margin - popW;
    if(left < margin) left = margin;
    if(top + popH > vh - margin) top = Math.max(margin, vh - margin - popH);
    if(top < margin) top = margin;

    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  function qbClosePopover(){
    const pop = document.getElementById('quickBarPopover');
    const btn = document.getElementById('btnQuickBarCustomize');
    if(pop){
      pop.hidden = true;
      pop.classList.remove('is-open');
    }
    if(btn){
      btn.setAttribute('aria-expanded', 'false');
      btn.classList.remove('is-open');
    }
  }

  function qbOpenPopover(opts){
    if(!qbIsMain()){
      if(typeof toast === 'function') toast(t('qb.main_only'));
      return false;
    }
    const pop = document.getElementById('quickBarPopover');
    if(!pop) return false;
    qbHideTooltip();
    qbCloseMenu();
    if(window.LAYER && LAYER.closeAll){
      try{ LAYER.closeAll(); }catch(e){}
    }
    qbBindPopover();
    qbRenderPopoverList();
    pop.hidden = false;
    pop.classList.add('is-open');
    const btn = document.getElementById('btnQuickBarCustomize');
    if(btn){
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');
    }
    qbPlacePopover(pop, opts);
    return true;
  }

  function qbBindPopover(){
    const pop = document.getElementById('quickBarPopover');
    if(!pop || pop._qbBound) return;
    pop._qbBound = true;

    const closeBtn = document.getElementById('qbPopClose');
    const resetBtn = document.getElementById('qbPopReset');
    const modeSeg = document.getElementById('qbModeSeg');
    const chkGroup = document.getElementById('qbChkGroupPills');
    const list = document.getElementById('qbPopList');

    if(closeBtn) closeBtn.addEventListener('click', qbClosePopover);
    if(resetBtn) resetBtn.addEventListener('click', qbResetAll);

    if(modeSeg){
      modeSeg.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('[data-qb-mode]') : null;
        if(!b) return;
        qbSetDisplayMode(b.getAttribute('data-qb-mode'));
      });
    }

    if(chkGroup){
      chkGroup.addEventListener('change', () => {
        qbSetGrouped(chkGroup.checked);
        qbRenderPopoverList();
      });
    }

    if(list){
      list.addEventListener('change', (e) => {
        const inp = e.target && e.target.closest ? e.target.closest('input[data-qbtgl]') : null;
        if(!inp) return;
        const id = inp.getAttribute('data-qbtgl');
        if(!VALID_IDS.has(id)) return;
        if(inp.checked) qbState.hidden.delete(id);
        else qbState.hidden.add(id);
        qbApplyDOM();
        qbSave();
        const row = inp.closest('.qb-pop-row');
        if(row) row.classList.toggle('is-hidden', !inp.checked);
        const countEl = document.getElementById('qbPopCount');
        if(countEl){
          const vis = qbState.order.filter(k => !qbState.hidden.has(k)).length;
          countEl.textContent = t('qb.shown_count', { vis, total: qbState.order.length });
        }
      });

      list.addEventListener('click', (e) => {
        const mv = e.target && e.target.closest ? e.target.closest('[data-qbmv]') : null;
        if(!mv || mv.disabled) return;
        const row = mv.closest('.qb-pop-row');
        if(!row) return;
        qbMove(row.getAttribute('data-qbid'), mv.getAttribute('data-qbmv') === 'up' ? -1 : 1);
      });

      // HTML5 drag-and-drop reorder
      list.addEventListener('dragstart', (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.qb-pop-row') : null;
        if(!row) return;
        qbDragId = row.getAttribute('data-qbid') || '';
        row.classList.add('qb-dragging');
        if(e.dataTransfer){
          e.dataTransfer.effectAllowed = 'move';
          try{ e.dataTransfer.setData('text/plain', qbDragId); }catch(err){}
        }
      });

      list.addEventListener('dragover', (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.qb-pop-row') : null;
        if(!row || !qbDragId) return;
        e.preventDefault();
        if(e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const targetId = row.getAttribute('data-qbid') || '';
        list.querySelectorAll('.qb-drag-over').forEach(el => {
          if(el !== row) el.classList.remove('qb-drag-over');
        });
        if(targetId && targetId !== qbDragId) row.classList.add('qb-drag-over');
      });

      list.addEventListener('dragleave', (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.qb-pop-row') : null;
        if(row && (!e.relatedTarget || !row.contains(e.relatedTarget))){
          row.classList.remove('qb-drag-over');
        }
      });

      list.addEventListener('drop', (e) => {
        e.preventDefault();
        const row = e.target && e.target.closest ? e.target.closest('.qb-pop-row') : null;
        const targetId = row ? (row.getAttribute('data-qbid') || '') : '';
        list.querySelectorAll('.qb-drag-over,.qb-dragging').forEach(el => {
          el.classList.remove('qb-drag-over', 'qb-dragging');
        });
        const srcId = qbDragId;
        qbDragId = '';
        if(!srcId || !targetId || srcId === targetId) return;
        const fromIdx = qbState.order.indexOf(srcId);
        const toIdx = qbState.order.indexOf(targetId);
        if(fromIdx < 0 || toIdx < 0) return;
        const next = qbState.order.slice();
        next.splice(fromIdx, 1);
        next.splice(toIdx, 0, srcId);
        qbState.order = next;
        const scrollTop = list.parentElement ? list.parentElement.scrollTop : 0;
        qbApplyDOM();
        qbSave();
        qbRenderPopoverList();
        if(list.parentElement) list.parentElement.scrollTop = scrollTop;
      });

      list.addEventListener('dragend', () => {
        qbDragId = '';
        list.querySelectorAll('.qb-drag-over,.qb-dragging').forEach(el => {
          el.classList.remove('qb-drag-over', 'qb-dragging');
        });
      });
    }

    if(window.LAYER && LAYER.regEsc){
      LAYER.regEsc({
        id: 'quickBarPopover',
        priority: 93,
        isOpen: () => {
          const p = document.getElementById('quickBarPopover');
          return !!(p && !p.hidden);
        },
        onEscape: () => qbClosePopover(),
      });
    }
  }

  function qbCloseMenu(){
    const m = document.getElementById('quickBarMenu');
    if(m) m.classList.remove('show');
  }

  function qbOpenMenu(x, y){
    if(qbOpenPopover({ x, y })) return;
    const m = document.getElementById('quickBarMenu');
    if(!m) return;
    if(window.LAYER && LAYER.closeAll){
      try{ LAYER.closeAll(); }catch(e){}
    }
    const lblCust = t('qb.menu_customize');
    const html = (typeof menuRender === 'function')
      ? menuRender([{ label: lblCust, noTick:true, attr:{'data-qbact':'customize'}, always:true }], {}, { cls:'item' }).html
      : '<div class="item" data-qbact="customize"><span class="lbl">' + qbEsc(lblCust) + '</span></div>';
    m.innerHTML = html;
    m.classList.add('show');
    if(typeof ctxPlace === 'function') ctxPlace(m, x, y, 8);
    else {
      m.style.left = Math.max(4, Math.min(x, window.innerWidth - 180)) + 'px';
      m.style.top = Math.max(4, Math.min(y, window.innerHeight - 60)) + 'px';
    }
    const btn = m.querySelector('[data-qbact="customize"]');
    if(btn){
      btn.onclick = (ev) => {
        ev.stopPropagation();
        qbCloseMenu();
        openQuickBarDlg();
      };
    }
  }

  function qbBindDlg(){
    const dlg = document.getElementById('quickBarDlg');
    const ov = document.getElementById('quickBarDlgOverlay');
    const list = document.getElementById('qbDlgList');
    if(!dlg || dlg._qbBound) return;
    dlg._qbBound = true;

    const closeBtn = document.getElementById('qbDlgClose');
    const doneBtn = document.getElementById('qbDlgDone');
    const resetBtn = document.getElementById('qbDlgReset');
    if(closeBtn) closeBtn.onclick = closeQuickBarDlg;
    if(doneBtn) doneBtn.onclick = closeQuickBarDlg;
    if(ov) ov.onclick = closeQuickBarDlg;
    if(resetBtn) resetBtn.onclick = qbResetAll;

    if(list){
      list.addEventListener('change', (e) => {
        const inp = e.target.closest('input[data-qbtgl]');
        if(!inp) return;
        const id = inp.getAttribute('data-qbtgl');
        if(!VALID_IDS.has(id)) return;
        if(inp.checked) qbState.hidden.delete(id);
        else qbState.hidden.add(id);
        qbApplyDOM();
        qbSave();
        const row = inp.closest('.qb-row');
        if(row) row.classList.toggle('is-hidden', !inp.checked);
        const sw = inp.closest('.qb-sw');
        if(sw) sw.setAttribute('data-tip', t(inp.checked ? 'qb.hide_icon' : 'qb.show_icon'));
        const countEl = document.getElementById('qbDlgCount');
        if(countEl){
          const vis = qbState.order.filter(k => !qbState.hidden.has(k)).length;
          countEl.textContent = t('qb.shown_count', { vis, total: qbState.order.length });
        }
      });

      list.addEventListener('click', (e) => {
        const mv = e.target.closest('[data-qbmv]');
        if(!mv || mv.disabled) return;
        const row = mv.closest('.qb-row');
        if(!row) return;
        qbMove(row.getAttribute('data-qbid'), mv.getAttribute('data-qbmv') === 'up' ? -1 : 1);
      });

      if(window.QDRAGSORT && QDRAGSORT.bindLinear){
        QDRAGSORT.bindLinear({
          container: list,
          axis: 'y',
          itemSelector: '.qb-row',
          draggingClass: 'qb-dragging',
          scrollEl: () => dlg.querySelector('.rpd-body') || list,
          ignoreSelector: '[data-qdrag-ignore], button, input, .switch, .sw',
          onCommit: (ctx) => {
            if(!ctx.didMove) return;
            const body = dlg.querySelector('.rpd-body');
            const savedScroll = body ? body.scrollTop : 0;
            const nextOrder = Array.from(list.querySelectorAll('.qb-row'))
              .map(r => r.getAttribute('data-qbid') || '')
              .filter(id => VALID_IDS.has(id));
            if(nextOrder.length === qbState.order.length){
              qbState.order = nextOrder;
              qbApplyDOM();
              qbSave();
              qbRenderList();
              if(body) body.scrollTop = savedScroll;
            }
          },
        });
      }
    }

    if(window.LAYER && LAYER.regEsc){
      LAYER.regEsc({
        id: 'quickBarDlg',
        priority: 92,
        isOpen: () => {
          const d = document.getElementById('quickBarDlg');
          return !!(d && d.classList.contains('show'));
        },
        onEscape: () => closeQuickBarDlg(),
      });
    }
  }

  function openQuickBarDlg(opts){
    if(!qbIsMain()){
      if(typeof toast === 'function') toast(t('qb.main_only'));
      return;
    }
    if(document.getElementById('quickBarPopover')){
      qbOpenPopover(opts);
      return;
    }
    qbBindDlg();
    const dlg = document.getElementById('quickBarDlg');
    const ov = document.getElementById('quickBarDlgOverlay');
    if(!dlg || !ov) return;
    qbRenderList();
    dlg.classList.add('show');
    ov.classList.add('show');
    if(window.LAYER && LAYER.sync){
      try{ LAYER.sync(); }catch(e){}
    }
  }

  function closeQuickBarDlg(){
    qbClosePopover();
    const dlg = document.getElementById('quickBarDlg');
    const ov = document.getElementById('quickBarDlgOverlay');
    if(dlg) dlg.classList.remove('show');
    if(ov) ov.classList.remove('show');
  }

  // ---------- 富浮动工具提示（#qbTooltip） ----------
  function qbHideTooltip(){
    if(qbTooltipTimer){ clearTimeout(qbTooltipTimer); qbTooltipTimer = 0; }
    qbTooltipTarget = null;
    const tip = document.getElementById('qbTooltip');
    if(tip){
      tip.hidden = true;
      tip.classList.remove('show');
    }
    if(document.body) document.body.classList.remove('qb-tip-open');
  }

  function qbShowTooltipFor(btn){
    const tip = document.getElementById('qbTooltip');
    if(!tip || !btn) return;
    const id = btn.id;
    const it = ITEM_BY_ID[id];
    if(!it) return;

    const nameEl = document.getElementById('qbTtName');
    const keyEl = document.getElementById('qbTtKey');
    const stateEl = document.getElementById('qbTtState');
    if(!nameEl || !keyEl || !stateEl) return;

    nameEl.textContent = it.label;

    const kText = (window.QSC && typeof QSC.quickBarHint === 'function')
      ? QSC.quickBarHint(id)
      : (btn.getAttribute('data-tip-k') || '');
    if(kText){
      keyEl.textContent = kText;
      keyEl.hidden = false;
    }else{
      keyEl.textContent = '';
      keyEl.hidden = true;
    }

    const active = qbBtnIsActive(btn);
    const cnt = btn.classList.contains('on') ? qbRuleCount(id) : 0;
    let stLine = '';
    if(it.kind === 'action'){
      stLine = t('tb.tip_quick_tool');
    }else if(active && cnt > 0 && id !== 'tbSsl'){
      stLine = t('tb.tip_enabled_rules', { count: cnt });
    }else{
      stLine = t(active ? 'mr.enabled' : 'mr.disabled');
    }
    stateEl.textContent = stLine;

    if(document.body) document.body.classList.add('qb-tip-open');
    const rc = document.getElementById('rcTip');
    if(rc) rc.classList.remove('show');

    tip.hidden = false;
    tip.classList.add('show');

    const br = btn.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = br.left + br.width / 2 - tr.width / 2;
    let top = br.bottom + 8;
    if(top + tr.height > vh - 8) top = Math.max(8, br.top - tr.height - 8);
    left = Math.max(8, Math.min(left, vw - tr.width - 8));
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }

  function qbScheduleTooltip(btn){
    if(qbTooltipTimer){ clearTimeout(qbTooltipTimer); qbTooltipTimer = 0; }
    const pop = document.getElementById('quickBarPopover');
    if(pop && !pop.hidden) return;
    qbTooltipTarget = btn;
    qbTooltipTimer = setTimeout(() => {
      if(qbTooltipTarget === btn && btn.isConnected) qbShowTooltipFor(btn);
    }, 110);
  }

  // ---------- 底部状态栏 SSL 指示同步 ----------
  function qbSyncSslStatus(){
    const sslBtn = document.getElementById('tbSsl');
    const wrap = document.getElementById('stSslStatus');
    const txt = document.getElementById('stSslText');
    if(!wrap || !txt) return;
    const on = sslBtn ? qbBtnIsActive(sslBtn) : true;
    wrap.classList.toggle('is-on', on);
    wrap.classList.toggle('is-off', !on);
    txt.textContent = t(on ? 'status.ssl_on' : 'status.ssl_off');
  }

  // ---------- 顶栏版本指示 ----------
  function qbSyncCoreVersion(){
    const el = document.getElementById('mbCoreVer');
    if(!el) return;
    const ver = (typeof window.QING_VERSION === 'string') ? window.QING_VERSION.trim() : '';
    if(ver){
      el.textContent = 'MITM Core · ' + (ver.startsWith('v') ? ver : 'v' + ver);
      el.hidden = false;
    }else{
      el.hidden = true;
    }
  }

  function qbBindObservers(){
    const bar = document.getElementById('quickBar');
    if(!bar) return;
    const topbar = bar.closest('.topbar');

    if(topbar && typeof ResizeObserver === 'function' && !qbRO){
      qbRO = new ResizeObserver(() => qbScheduleMeasure());
      qbRO.observe(topbar);
    }else{
      window.addEventListener('resize', qbScheduleMeasure, { passive: true });
    }

    if(document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function'){
      document.fonts.ready.then(() => qbScheduleMeasure()).catch(() => {});
    }

    if(typeof MutationObserver === 'function' && !qbSslObserver){
      const sslBtn = document.getElementById('tbSsl');
      if(sslBtn){
        qbSslObserver = new MutationObserver(() => {
          if(qbObserverBusy) return;
          qbObserverBusy = true;
          try{
            qbSyncSslStatus();
            const ab = document.getElementById('tbSslAbBadge');
            qbSetClass(sslBtn, 'has-count-badge', !!(ab && !ab.hidden));
          }finally{
            qbFlushObservers();
            qbObserverBusy = false;
          }
        });
        qbSslObserver.observe(sslBtn, { attributes: true, attributeFilter: ['class', 'hidden'], subtree: true, childList: true });
      }
    }

    // 监听各工具按钮 active/warn/err 变化以同步数量角标与 popover 小圆点
    if(typeof MutationObserver === 'function' && !qbBarObserver){
      for(const id of DEFAULT_ORDER){
        const el = document.getElementById(id);
        if(el) qbBtnStateSig[id] = qbReadStateSig(el);
      }
      qbBarObserver = new MutationObserver((mutations) => {
        if(qbObserverBusy) return;
        let relevant = false;
        for(const m of mutations){
          if(m.type === 'attributes' && m.attributeName === 'class'){
            const t = m.target;
            if(t && t.id && VALID_IDS.has(t.id)){
              const sig = qbReadStateSig(t);
              if(qbBtnStateSig[t.id] !== sig){
                qbBtnStateSig[t.id] = sig;
                relevant = true;
              }
            }
          }
        }
        if(relevant){
          qbObserverBusy = true;
          try{
            qbEnsureButtonChrome();
            const pop = document.getElementById('quickBarPopover');
            if(pop && !pop.hidden) qbRenderPopoverList();
          }finally{
            qbFlushObservers();
            qbObserverBusy = false;
          }
        }
      });
      qbBarObserver.observe(bar, { attributes: true, attributeFilter: ['class'], subtree: true });
    }
  }

  function qbInit(){
    if(!qbIsMain()) return;
    qbLoadLocal();
    qbApplyDOM();
    qbSyncSslStatus();
    qbSyncCoreVersion();
    if(qbBound) return;
    qbBound = true;

    const bar = document.getElementById('quickBar');
    const topbar = document.querySelector('.topbar');
    const custBtn = document.getElementById('btnQuickBarCustomize');

    if(custBtn){
      custBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pop = document.getElementById('quickBarPopover');
        if(pop && !pop.hidden) qbClosePopover();
        else qbOpenPopover({ anchor: custBtn });
      });
    }

    if(topbar){
      topbar.addEventListener('contextmenu', (e) => {
        if(e.target && e.target.closest('button, .qicon, .btn, #capturePill, #captureAddr, #bpPause, a, input, select, textarea')){
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        qbOpenMenu(e.clientX, e.clientY);
      });
    }

    if(bar){
      bar.addEventListener('mouseover', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('.qb-tool-btn') : null;
        if(!btn || btn === qbTooltipTarget) return;
        qbScheduleTooltip(btn);
      });
      bar.addEventListener('mouseout', (e) => {
        if(!qbTooltipTarget) return;
        const related = e.relatedTarget;
        if(related && qbTooltipTarget.contains(related)) return;
        qbHideTooltip();
      });
      bar.addEventListener('focusin', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('.qb-tool-btn') : null;
        if(btn) qbScheduleTooltip(btn);
      });
      bar.addEventListener('focusout', () => qbHideTooltip());
      bar.addEventListener('mousedown', () => qbHideTooltip());
    }

    // 点击弹窗外部自动关闭
    document.addEventListener('mousedown', (e) => {
      const pop = document.getElementById('quickBarPopover');
      if(!pop || pop.hidden) return;
      const t = e.target;
      if(pop.contains(t)) return;
      const cb = document.getElementById('btnQuickBarCustomize');
      if(cb && cb.contains(t)) return;
      qbClosePopover();
    }, true);

    qbBindPopover();
    qbBindDlg();
    qbBindObservers();

    window.addEventListener('storage', (e) => {
      if(e.key !== QB_STORE_KEY) return;
      qbLoadLocal();
      qbApplyDOM();
      qbRenderAllEditors();
    });

    if(window.QI18N && typeof window.QI18N.onChange === 'function'){
      window.QI18N.onChange(() => {
        qbEnsureButtonChrome();
        qbUpdateCompactState();
        qbSyncSslStatus();
        qbRenderAllEditors();
      });
    }
  }

  function qbSetVisible(id, visible){
    if(!VALID_IDS.has(id)) return false;
    if(visible) qbState.hidden.delete(id);
    else qbState.hidden.add(id);
    qbApplyDOM();
    qbSave();
    qbRenderAllEditors();
    return true;
  }

  window.QUICKBAR_ITEMS = QUICKBAR_ITEMS;
  window.openQuickBarDlg = openQuickBarDlg;
  window.closeQuickBarDlg = closeQuickBarDlg;
  window.qbOpenPopover = qbOpenPopover;
  window.qbClosePopover = qbClosePopover;
  window.qbGetDisplayMode = qbGetDisplayMode;
  window.qbSetDisplayMode = qbSetDisplayMode;
  window.qbSetGrouped = qbSetGrouped;
  window.qbApplyDOM = qbApplyDOM;
  window.qbApplyFromServer = qbApplyFromServer;
  window.qbCloseMenu = qbCloseMenu;
  window.qbSetVisible = qbSetVisible;
  window.qbSyncSslStatus = qbSyncSslStatus;
  window.qbInit = qbInit;
})();
