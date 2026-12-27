// ============================================================
// 独立工具页注册表、公共原语与 F6 启动台（window.QTOOLS）
// ============================================================
window.QTOOLS = (() => {
  'use strict';

  const LARGE_TEXT_BYTES = 200 * 1024; // >200KB 自动切换为手动运行
  const PREF_PREFIX = 'qing.tool.pref.';
  const PRESET_PREFIX = 'qing.tool.preset.';

  const t = (k, p) => (window.QI18N && QI18N.t) ? QI18N.t(k, p) : k;
  const esc = (s) => qEsc(s);
  const copy = (text, msg) => {
    if (typeof qCopyText === 'function') return qCopyText(text, { msg: msg || t('tp.copied') });
    if (typeof copyText === 'function') return copyText(text, msg || t('tp.copied'));
  };

  function byteLen(str) {
    try { return new TextEncoder().encode(String(str || '')).length; }
    catch (e) { return String(str || '').length; }
  }

  function fmtStat(str) {
    const s = String(str || '');
    const b = byteLen(s);
    const bTxt = (typeof qFmtBytes === 'function') ? qFmtBytes(b) : (b + ' B');
    return `${s.length} ch · ${bTxt}`;
  }

  // 全部 15 个独立工具 + 4 个相邻调试工具（供启动台展示）
  const TOOL_REGISTRY = [
    { id: 'base64', cat: 'codec', icon: 'ic_editor_raw', kind: 'page', size: 'light', kw: 'base64 b64 urlsafe datauri' },
    { id: 'url', cat: 'codec', icon: 'ic_state_link_on', kind: 'page', size: 'light', kw: 'url uri encodeuri decodeuri encodeuricomponent' },
    { id: 'hex', cat: 'codec', icon: 'ic_editor_binary', kind: 'page', size: 'light', kw: 'hex hexadecimal binary' },
    { id: 'html', cat: 'codec', icon: 'ic_editor_web', kind: 'page', size: 'light', kw: 'html entity escape' },
    { id: 'unicode', cat: 'codec', icon: 'ic_editor_text', kind: 'page', size: 'light', kw: 'unicode utf escape' },

    { id: 'jwt', cat: 'crypto', icon: 'ic_editor_certificate', kind: 'page', size: 'rich', kw: 'jwt token hs256 hs384 hs512 claims' },
    { id: 'hash', cat: 'crypto', icon: 'ic_indicator_security', kind: 'page', size: 'rich', kw: 'hash md5 sha1 sha224 sha256 sha384 sha512 checksum file' },
    { id: 'hmac', cat: 'crypto', icon: 'ic_capture_ssl_proxying', kind: 'page', size: 'rich', kw: 'hmac signature md5 sha256 sha512 key' },
    { id: 'cipher', cat: 'crypto', icon: 'ic_editor_locked', kind: 'page', size: 'rich', kw: 'aes des 3des encrypt decrypt cbc ecb gcm ctr' },

    { id: 'json', cat: 'format', icon: 'ic_editor_json', kind: 'page', size: 'rich', kw: 'json format minify escape sort' },
    { id: 'xml', cat: 'format', icon: 'ic_editor_xml', kind: 'page', size: 'rich', kw: 'xml format minify validate' },
    { id: 'qr', cat: 'format', icon: 'ic_capture_device_qrcode', kind: 'qr', size: 'light', kw: 'qr qrcode barcode decode scan' },
    { id: 'timestamp', cat: 'format', icon: 'ic_tool_timestamp', kind: 'page', size: 'light', kw: 'timestamp unix time date iso' },
    { id: 'uuid', cat: 'format', icon: 'ic_tab_variable', kind: 'page', size: 'light', kw: 'uuid guid v4 v7' },
    { id: 'regex', cat: 'format', icon: 'ic_tool_regex', kind: 'page', size: 'rich', kw: 'regex regexp match group replace' },

    { id: 'terminal', cat: 'net', icon: 'ic_bar_console', kind: 'legacy', win: 'terminal', kw: 'terminal curl proxy' },
    { id: 'grpc', cat: 'net', icon: 'ic_tab_grpc', kind: 'legacy', win: 'grpc', kw: 'grpc proto rpc' },
    { id: 'protobuf', cat: 'net', icon: 'ic_file_protobuf', kind: 'legacy', win: 'protobuf', kw: 'protobuf pb wire decode' },
    { id: 'ipquery', cat: 'net', icon: 'ic_state_network_on', kind: 'legacy', win: 'ipquery', kw: 'ip dns geo nic' },
  ];

  const CAT_ORDER = ['codec', 'crypto', 'format', 'net'];
  const CAT_LABEL = {
    codec: () => t('tp.cat_codec'),
    crypto: () => t('tp.cat_crypto'),
    format: () => t('tp.cat_format'),
    net: () => t('tp.cat_net'),
  };

  const LEGACY_TITLE = {
    terminal: () => t('win.title.terminalwin'),
    grpc: () => t('win.title.grpcwin'),
    protobuf: () => t('win.title.protobufwin'),
    ipquery: () => t('win.title.ipquerywin'),
  };

  const TOOL_NAME_KEY = {
    base64: 'tp.name.base64',
    url: 'tp.name.url',
    hex: 'tp.name.hex',
    html: 'tp.name.html',
    unicode: 'tp.name.unicode',
    jwt: 'tp.name.jwt',
    hash: 'tp.name.hash',
    hmac: 'tp.name.hmac',
    cipher: 'tp.name.cipher',
    json: 'tp.name.json',
    xml: 'tp.name.xml',
    qr: 'tp.name.qr',
    timestamp: 'tp.name.timestamp',
    uuid: 'tp.name.uuid',
    regex: 'tp.name.regex',
  };

  const TOOL_DESC_KEY = {
    base64: 'tp.desc.base64',
    url: 'tp.desc.url',
    hex: 'tp.desc.hex',
    html: 'tp.desc.html',
    unicode: 'tp.desc.unicode',
    jwt: 'tp.desc.jwt',
    hash: 'tp.desc.hash',
    hmac: 'tp.desc.hmac',
    cipher: 'tp.desc.cipher',
    json: 'tp.desc.json',
    xml: 'tp.desc.xml',
    qr: 'tp.desc.qr',
    timestamp: 'tp.desc.timestamp',
    uuid: 'tp.desc.uuid',
    regex: 'tp.desc.regex',
    terminal: 'tp.desc.terminal',
    grpc: 'tp.desc.grpc',
    protobuf: 'tp.desc.protobuf',
    ipquery: 'tp.desc.ipquery',
  };

  function getMeta(toolId) {
    return TOOL_REGISTRY.find(x => x.id === toolId) || null;
  }

  function toolName(toolId) {
    if (LEGACY_TITLE[toolId]) return LEGACY_TITLE[toolId]();
    const k = TOOL_NAME_KEY[toolId];
    return k ? t(k) : toolId;
  }

  function toolDesc(toolId) {
    const k = TOOL_DESC_KEY[toolId];
    return k ? t(k) : '';
  }

  function parsePageID() {
    let raw = '';
    try { raw = new URLSearchParams(location.search).get('id') || ''; } catch (e) {}
    if (!raw) return { base: 'base64', dup: '' };
    const idx = raw.indexOf('#');
    if (idx >= 0) {
      return { base: (raw.slice(0, idx) || 'base64').toLowerCase(), dup: raw.slice(idx + 1) };
    }
    return { base: raw.toLowerCase(), dup: '' };
  }

  function prefLoad(toolId, defaults) {
    const base = Object.assign({}, defaults || {});
    try {
      const raw = localStorage.getItem(PREF_PREFIX + toolId);
      if (!raw) return base;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') return Object.assign(base, obj);
    } catch (e) {}
    return base;
  }

  function prefSave(toolId, patch) {
    try {
      const cur = prefLoad(toolId, {});
      localStorage.setItem(PREF_PREFIX + toolId, JSON.stringify(Object.assign(cur, patch || {})));
    } catch (e) {}
  }

  function writePreset(toolId, preset) {
    if (!preset) return;
    try {
      localStorage.setItem(PRESET_PREFIX + toolId, JSON.stringify(Object.assign({ _ts: Date.now() }, preset)));
    } catch (e) {}
  }

  function consumePreset(toolId, onPreset) {
    const readOnce = () => {
      try {
        const key = PRESET_PREFIX + toolId;
        const raw = localStorage.getItem(key);
        if (!raw) return false;
        localStorage.removeItem(key);
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object' && typeof onPreset === 'function') {
          onPreset(obj);
          return true;
        }
      } catch (e) {}
      return false;
    };
    window.addEventListener('storage', (ev) => {
      if (ev && ev.key === PRESET_PREFIX + toolId && ev.newValue) readOnce();
    });
    return readOnce();
  }

  // 打开独立工具页：常规默认单实例激活置前；opts.duplicate=true 开新副本
  function openToolPage(toolId, preset, opts) {
    const meta = getMeta(toolId);
    if (meta && meta.kind === 'qr') {
      if (preset) writePreset('qr', preset);
      if (typeof window.openQRWindow === 'function') return window.openQRWindow();
      window.open('/qr', '_blank');
      return true;
    }
    if (meta && meta.kind === 'legacy') {
      if (typeof openToolWindow === 'function') return openToolWindow(meta.win);
      return false;
    }
    const base = String(toolId || 'base64').toLowerCase();
    const isDup = !!(opts && opts.duplicate);
    const id = isDup ? `${base}#${(Date.now() % 10000)}` : base;
    if (preset) writePreset(base, preset);

    const fn = window.openToolPageWindow;
    if (typeof fn !== 'function') {
      window.open('/tool?id=' + encodeURIComponent(id), '_blank');
      return true;
    }
    try {
      const ok = !!fn(id);
      if (!ok && typeof toast === 'function') toast(t('win.no_standalone'));
      return ok;
    } catch (e) {
      if (typeof toast === 'function') toast(t('win.open_failed_msg', { label: toolName(base), msg: e.message || e }));
      return false;
    }
  }

  // 防抖自动计算器：大文本 (>200KB) 自动切换为手动运行
  function createDebouncedRunner(fn, opts) {
    const delay = (opts && opts.delay) || 120;
    const noticeEl = opts && opts.noticeEl;
    const getText = (opts && opts.getText) || (() => '');
    let timer = 0;

    const checkLarge = () => {
      const big = byteLen(getText()) > LARGE_TEXT_BYTES;
      if (noticeEl) noticeEl.hidden = !big;
      return big;
    };

    const runNow = () => {
      clearTimeout(timer);
      checkLarge();
      fn();
    };

    const schedule = () => {
      clearTimeout(timer);
      if (checkLarge()) return;
      timer = setTimeout(() => fn(), delay);
    };

    return { runNow, schedule, checkLarge };
  }

  function mountTitlebarDupBtn(toolId) {
    const bar = document.getElementById('childTitleBar');
    if (!bar || bar.querySelector('.ctb-dup-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ctb-dup-btn';
    btn.setAttribute('data-tip', t('tp.open_dup'));
    btn.innerHTML = `${qSvg('ic_action_add', 'qi')}<span>${esc(t('tp.open_dup'))}</span>`;
    btn.onclick = () => openToolPage(toolId, null, { duplicate: true });
    // 优先插入 #childTitleBar 右侧控制按钮组 .ctb-win 之前，避免落到关闭按钮右侧
    const ctrls = bar.querySelector('.ctb-win, .ctb-ctrls, .winctrl, .win-ctrls');
    if (ctrls) bar.insertBefore(btn, ctrls);
    else bar.appendChild(btn);
  }

  // 给整个输入面板绑定文件拖放（counter 防止子元素 dragenter/dragleave 闪烁）
  function bindDropPane(paneEl, onFile) {
    if (!paneEl || typeof onFile !== 'function') return;
    let depth = 0;
    const clear = () => { depth = 0; paneEl.classList.remove('drag-over'); };
    paneEl.addEventListener('dragenter', (e) => {
      e.preventDefault();
      depth++;
      paneEl.classList.add('drag-over');
    });
    paneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!paneEl.classList.contains('drag-over')) paneEl.classList.add('drag-over');
    });
    paneEl.addEventListener('dragleave', (e) => {
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) paneEl.classList.remove('drag-over');
    });
    paneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      clear();
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) onFile(f);
    });
  }

  function bindSplits(root) {
    if (!root || !window.QUI || typeof window.QUI.bindSplit !== 'function') return;
    root.querySelectorAll('[data-tp-split]').forEach(el => {
      window.QUI.bindSplit(el, { axis: el.getAttribute('data-tp-split') === 'h' ? 'h' : 'v' });
    });
  }

  function syncSeg(segEl, activeKey, attr, animate) {
    if (!segEl) return;
    segEl.querySelectorAll('.qseg-btn').forEach(b => {
      b.classList.toggle('on', b.getAttribute(attr) === activeKey);
    });
    if (typeof syncTabIndicator === 'function') {
      syncTabIndicator(segEl, { variant: 'seg', activeSel: '.qseg-btn.on', keyAttr: attr, animate: !!animate });
    }
  }

  function bindSeg(segEl, attr, initKey, onChange) {
    if (!segEl) return;
    syncSeg(segEl, initKey, attr, false);
    if (typeof scheduleTabIndicator === 'function') {
      scheduleTabIndicator(segEl, { variant: 'seg', activeSel: '.qseg-btn.on', keyAttr: attr, animate: false });
    }
    segEl.querySelectorAll('.qseg-btn').forEach(btn => {
      btn.onclick = () => {
        const val = btn.getAttribute(attr);
        syncSeg(segEl, val, attr, true);
        if (typeof onChange === 'function') onChange(val);
      };
    });
  }

  function enhanceAll(root) {
    if (typeof qsEnhance === 'function') {
      try { qsEnhance(root || document); } catch (e) {}
    }
  }

  async function pasteInto(el, afterFn) {
    try {
      const txt = await navigator.clipboard.readText();
      if (el) {
        el.value = txt;
        if (typeof afterFn === 'function') afterFn();
      }
    } catch (e) {
      if (typeof toast === 'function') toast(t('tw2.fail_prefix', { msg: e.message || e }));
    }
  }

  // 懒加载 /editor.bundle.js（仅 JSON/XML 独立工具页需要，避免拖慢轻量工具首屏）
  let _editorPromise = null;
  function ensureEditorBundle() {
    if (window.QCM && window.QCM.EditorView) return Promise.resolve(window.QCM);
    if (_editorPromise) return _editorPromise;
    _editorPromise = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = (typeof CORE === 'string' ? CORE : '') + '/editor.bundle.js';
      s.async = true;
      s.onload = () => resolve(window.QCM || null);
      s.onerror = () => { _editorPromise = null; resolve(null); };
      document.head.appendChild(s);
    });
    return _editorPromise;
  }

  // 后端 /api/codec 统一调用助手
  async function callCodecAPI(payload) {
    const r = await coreFetch(CORE + '/api/codec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({}));
    if (!j || !j.ok) throw new Error((j && j.error) || t('tw2.unknown_err'));
    return j;
  }

  // 工具页面注册器（由 tool_pages_codec.js / tool_pages_format.js 注册）
  const HANDLERS = {};
  function register(toolId, fn) {
    HANDLERS[toolId] = fn;
  }

  // 初始化 /tool?id=<key>
  function initToolPage() {
    document.body.classList.add('toolpagewin');
    const host = document.getElementById('toolPage');
    if (!host) return;
    const { base, dup } = parsePageID();
    const title = toolName(base) + (dup ? ` #${dup}` : '');
    document.title = title;
    const ctbTitle = document.querySelector('#childTitleBar .ctb-title');
    if (ctbTitle) ctbTitle.textContent = title;
    mountTitlebarDupBtn(base);

    const fn = HANDLERS[base] || HANDLERS.base64;
    host.innerHTML = '';
    if (typeof fn === 'function') fn(host, base);
  }

  // 初始化 F6 /codec 卡片式启动台
  function initToolboxLauncher() {
    document.body.classList.add('codecwin');
    const host = document.getElementById('codecPage');
    if (!host) return;
    host.innerHTML = `
      <div class="tp-launcher">
        <div class="tp-launch-top">
          <div class="tp-launch-search-wrap">
            ${qSvg('ic_action_search', 'tp-launch-search-ico')}
            <input class="finput tp-launch-search" id="tpLaunchSearch" type="text" data-qsearch spellcheck="false"
              placeholder="${esc(t('tp.search_ph'))}">
          </div>
        </div>
        <div class="tp-launch-body" id="tpLaunchBody"></div>
      </div>`;
    const searchEl = document.getElementById('tpLaunchSearch');
    const bodyEl = document.getElementById('tpLaunchBody');
    let kbIdx = 0;

    const getVisibleCards = () => Array.from(bodyEl.querySelectorAll('.tp-card'));

    const updateKb = () => {
      const cards = getVisibleCards();
      if (!cards.length) return;
      kbIdx = Math.max(0, Math.min(cards.length - 1, kbIdx));
      cards.forEach((c, i) => c.classList.toggle('kb-on', i === kbIdx));
      const cur = cards[kbIdx];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
    };

    const render = () => {
      const q = (searchEl.value || '').trim().toLowerCase();
      const html = [];
      let total = 0;
      for (const cat of CAT_ORDER) {
        const items = TOOL_REGISTRY.filter(item => {
          if (item.cat !== cat) return false;
          if (!q) return true;
          const nm = toolName(item.id).toLowerCase();
          const ds = toolDesc(item.id).toLowerCase();
          return nm.includes(q) || ds.includes(q) || item.id.includes(q) || (item.kw || '').includes(q);
        });
        if (!items.length) continue;
        total += items.length;
        html.push(`<section><div class="tp-cat-title">${esc(CAT_LABEL[cat]())}</div><div class="tp-card-grid">`);
        for (const it of items) {
          const canDup = it.kind === 'page';
          html.push(`<div class="tp-card" role="button" tabindex="0" data-tp-id="${esc(it.id)}">
            <div class="tp-card-top">
              <span class="tp-card-ico">${qSvg(it.icon, 'qi')}</span>
              <span class="tp-card-name">${esc(toolName(it.id))}</span>
              ${canDup ? `<button class="qicon sm" type="button" data-tp-dup="${esc(it.id)}" data-tip="${esc(t('tp.open_dup'))}">${qSvg('ic_action_add', 'qi')}</button>` : ''}
            </div>
            <div class="tp-card-desc">${esc(toolDesc(it.id))}</div>
          </div>`);
        }
        html.push('</div></section>');
      }
      bodyEl.innerHTML = total ? html.join('') : `<div class="tp-empty">${esc(t('tp.no_result'))}</div>`;
      kbIdx = 0;
      if (q) updateKb();
    };

    bodyEl.addEventListener('click', (e) => {
      const dupBtn = e.target.closest('[data-tp-dup]');
      if (dupBtn) {
        e.stopPropagation();
        openToolPage(dupBtn.getAttribute('data-tp-dup'), null, { duplicate: true });
        return;
      }
      const card = e.target.closest('[data-tp-id]');
      if (card) openToolPage(card.getAttribute('data-tp-id'));
    });

    searchEl.oninput = render;
    searchEl.addEventListener('keydown', (e) => {
      const cards = getVisibleCards();
      if (!cards.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault(); kbIdx = (kbIdx + 1) % cards.length; updateKb();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault(); kbIdx = (kbIdx - 1 + cards.length) % cards.length; updateKb();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const cur = cards[kbIdx] || cards[0];
        if (cur) openToolPage(cur.getAttribute('data-tp-id'));
      }
    });

    render();
    searchEl.focus();
  }

  return {
    t, esc, copy, byteLen, fmtStat,
    TOOL_REGISTRY, getMeta, toolName, toolDesc,
    prefLoad, prefSave, writePreset, consumePreset,
    openToolPage, createDebouncedRunner, mountTitlebarDupBtn, bindDropPane, bindSplits,
    bindSeg, syncSeg, enhanceAll, pasteInto,
    ensureEditorBundle, callCodecAPI,
    register, initToolPage, initToolboxLauncher,
  };
})();
