// ============================================================
// 独立工具页：JSON / XML / 时间戳 / UUID / 正则测试
// ============================================================
(() => {
  'use strict';
  const Q = window.QTOOLS;
  if (!Q) return;
  const { t, esc, copy, fmtStat, prefLoad, prefSave, consumePreset,
          bindSeg, syncSeg, enhanceAll, pasteInto, ensureEditorBundle, bindSplits, register } = Q;

  function formatXmlString(xml, indentStr) {
    const cleaned = String(xml || '').replace(/>\s*</g, '><').trim();
    const lines = cleaned.replace(/></g, '>\n<').split('\n');
    let depth = 0;
    return lines.map(line => {
      if (/^<\//.test(line)) depth = Math.max(0, depth - 1);
      const pad = indentStr.repeat(depth);
      if (/^<[^/!?]/.test(line) && !/\/>$/.test(line) && !/<\/[^>]+>$/.test(line)) depth++;
      return pad + line;
    }).join('\n');
  }

  // 轻量封装 CodeMirror 6（复用 EDX.attach，加载失败时优雅回退 textarea）
  async function mountCodeSurface(hostEl, lang, onChange) {
    const ta = document.createElement('textarea');
    ta.className = 'tp-ta';
    ta.spellcheck = false;
    hostEl.innerHTML = '';
    hostEl.appendChild(ta);
    ta.addEventListener('input', () => { if (typeof onChange === 'function') onChange(ta.value); });

    const qcm = await ensureEditorBundle();
    if (qcm && qcm.EditorView && window.EDX && typeof window.EDX.attach === 'function') {
      try {
        window.EDX.attach(ta, { gutter: true, wrap: true, type: () => lang });
        if (ta._edx && ta._edx.h && ta._edx.h.wrap) {
          ta._edx.h.wrap.style.height = '';
        }
        return {
          getValue: () => (ta._edx && ta._edx.h ? ta._edx.h.get() : ta.value),
          setValue: (v) => { ta.value = v; if (ta._edx && ta._edx.h) ta._edx.h.set(v); },
          focus: () => { if (ta._edx && ta._edx.h) ta._edx.h.focus(); else ta.focus(); },
        };
      } catch (e) {}
    }
    return {
      getValue: () => ta.value,
      setValue: (v) => { ta.value = v; },
      focus: () => ta.focus(),
    };
  }

  // ---------------- 10. JSON 工具 ----------------
  register('json', (host) => {
    const prefs = prefLoad('json', { indent: '2' });
    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-bar">
          <button class="btn sm primary" id="jsFmt" type="button">${esc(t('tp.format'))}</button>
          <button class="btn sm" id="jsDeep" type="button" data-tip="${esc(t('df.kv_deep_fmt_tip'))}">${esc(t('df.kv_deep_fmt'))}</button>
          <button class="btn sm" id="jsMin" type="button">${esc(t('tp.minify'))}</button>
          <button class="btn sm" id="jsSort" type="button">${esc(t('tp.sort_keys'))}</button>
          <button class="btn sm" id="jsEsc" type="button">${esc(t('tp.escape'))}</button>
          <button class="btn sm" id="jsUnesc" type="button">${esc(t('tp.unescape'))}</button>
          <span class="tp-bar-label">${esc(t('tp.indent'))}</span>
          <select class="finput tp-sel-xs" id="jsIndent" data-qsel data-qsel-sm>
            <option value="2">2</option>
            <option value="4">4</option>
            <option value="tab">Tab</option>
          </select>
          <span class="tp-spacer"></span>
          <span class="tp-badge" id="jsStatus" hidden></span>
          <button class="btn sm ghost" id="jsPaste" type="button">${esc(t('tp.paste'))}</button>
          <button class="btn sm ghost" id="jsCopy" type="button">${esc(t('tp.copy'))}</button>
          <button class="btn sm ghost" id="jsClear" type="button">${esc(t('tp.clear'))}</button>
        </div>
        <div class="tp-notice err" id="jsErr" hidden></div>
        <div class="tp-pane tp-pane-grow">
          <div class="tp-pane-head">
            <span class="tp-pane-title">JSON</span>
            <span class="tp-stat" id="jsStat">0 ch · 0 B</span>
          </div>
          <div class="tp-cm-host" id="jsHost"></div>
        </div>
      </div>`;

    const indSel = document.getElementById('jsIndent');
    indSel.value = prefs.indent;
    enhanceAll(host);

    const statusEl = document.getElementById('jsStatus');
    const errEl = document.getElementById('jsErr');
    const statEl = document.getElementById('jsStat');
    let editor = null;

    const getIndent = () => indSel.value === 'tab' ? '\t' : Number(indSel.value || 2);
    const setStatus = (ok, msg, tone) => {
      if (!ok) {
        statusEl.hidden = true;
        errEl.textContent = msg;
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
        statusEl.hidden = !msg;
        statusEl.className = 'tp-badge ' + (tone || 'ok');
        statusEl.textContent = msg;
      }
    };

    const formatErr = (err) => {
      if (err && err.line > 0) {
        return t('df.kv_json_err', { line: err.line, col: err.column || 1, msg: err.msg || '' });
      }
      return (err && err.msg) ? String(err.msg) : String(err || '');
    };

    const updateLiveStatus = (val, extraNote) => {
      if (!val.trim()) { setStatus(true, ''); return; }
      const qj = window.QJSONCore;
      if (qj && typeof qj.validate === 'function') {
        const res = qj.validate(val, { stripPrefix: true });
        if (!res.ok) {
          setStatus(false, formatErr(res));
          return;
        }
        const notes = [t('tp.valid_ok')];
        if (extraNote) notes.push(extraNote);
        if (res.riskyNumbers && res.riskyNumbers.length) notes.push(t('df.kv_json_bigint'));
        setStatus(true, notes.join(' · '), (res.riskyNumbers && res.riskyNumbers.length) ? 'warn' : 'ok');
        return;
      }
      try { JSON.parse(val); setStatus(true, extraNote ? (t('tp.valid_ok') + ' · ' + extraNote) : t('tp.valid_ok')); }
      catch (e) { setStatus(false, e.message || String(e)); }
    };

    const doAct = (act) => {
      if (!editor) return;
      const raw = editor.getValue();
      statEl.textContent = fmtStat(raw);
      if (!raw.trim()) { setStatus(true, ''); return; }
      const qj = window.QJSONCore;
      try {
        let extraNote = '';
        if (act === 'fmt') {
          if (qj) {
            const r = qj.format(raw, { indent: getIndent(), stripPrefix: true });
            if (!r.ok) { setStatus(false, formatErr(r.error)); return; }
            editor.setValue(r.text);
          } else {
            editor.setValue(JSON.stringify(JSON.parse(raw), null, getIndent()));
          }
        } else if (act === 'deep') {
          if (!qj) return;
          const r = qj.deepFormat(raw, { indent: getIndent(), stripPrefix: true });
          if (!r.ok) { setStatus(false, formatErr(r.error)); return; }
          editor.setValue(r.text);
          if (r.expandedCount > 0) {
            const k = r.maxDepthHit ? 'df.kv_json_deep_capped' : 'df.kv_json_deep_ok';
            extraNote = t(k, { count: r.expandedCount, layers: r.expandedLayers });
          } else {
            extraNote = t('df.kv_json_deep_none');
          }
        } else if (act === 'min') {
          if (qj) {
            const r = qj.minify(raw, { stripPrefix: true });
            if (!r.ok) { setStatus(false, formatErr(r.error)); return; }
            editor.setValue(r.text);
          } else {
            editor.setValue(JSON.stringify(JSON.parse(raw)));
          }
        } else if (act === 'sort') {
          if (qj) {
            const r = qj.sortKeys(raw, { indent: getIndent(), stripPrefix: true });
            if (!r.ok) { setStatus(false, formatErr(r.error)); return; }
            editor.setValue(r.text);
          } else {
            editor.setValue(JSON.stringify(JSON.parse(raw), null, getIndent()));
          }
        } else if (act === 'esc') {
          editor.setValue(qj ? qj.escape(raw) : JSON.stringify(raw).slice(1, -1));
          statEl.textContent = fmtStat(editor.getValue());
          setStatus(true, t('tp.escape'));
          return;
        } else if (act === 'unesc') {
          if (qj) {
            const r = qj.unescape(raw);
            if (!r.changed) { setStatus(true, t('df.kv_no_escape')); return; }
            editor.setValue(r.text);
          } else {
            const v = raw.trim();
            editor.setValue(JSON.parse(v.startsWith('"') ? v : '"' + v.replace(/"/g, '\\"') + '"'));
          }
        }
        const nextVal = editor.getValue();
        statEl.textContent = fmtStat(nextVal);
        updateLiveStatus(nextVal, extraNote);
      } catch (e) {
        setStatus(false, e.message || String(e));
      }
    };

    mountCodeSurface(document.getElementById('jsHost'), 'json', (val) => {
      statEl.textContent = fmtStat(val);
      updateLiveStatus(val, '');
    }).then((ed) => {
      editor = ed;
      editor.focus();
      consumePreset('json', (p) => { if (p.act) doAct(p.act); });
    });

    indSel.onchange = () => { prefSave('json', { indent: indSel.value }); };
    document.getElementById('jsFmt').onclick = () => doAct('fmt');
    document.getElementById('jsDeep').onclick = () => doAct('deep');
    document.getElementById('jsMin').onclick = () => doAct('min');
    document.getElementById('jsSort').onclick = () => doAct('sort');
    document.getElementById('jsEsc').onclick = () => doAct('esc');
    document.getElementById('jsUnesc').onclick = () => doAct('unesc');
    document.getElementById('jsCopy').onclick = () => editor && copy(editor.getValue());
    document.getElementById('jsClear').onclick = () => { if (editor) { editor.setValue(''); statEl.textContent = fmtStat(''); setStatus(true, ''); } };
    document.getElementById('jsPaste').onclick = async () => {
      try {
        const txt = await navigator.clipboard.readText();
        if (editor) { editor.setValue(txt); statEl.textContent = fmtStat(txt); doAct('fmt'); }
      } catch (e) {}
    };
  });

  // ---------------- 11. XML 工具 ----------------
  register('xml', (host) => {
    const prefs = prefLoad('xml', { indent: '2' });
    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-bar">
          <button class="btn sm primary" id="xmFmt" type="button">${esc(t('tp.format'))}</button>
          <button class="btn sm" id="xmMin" type="button">${esc(t('tp.minify'))}</button>
          <span class="tp-bar-label">${esc(t('tp.indent'))}</span>
          <select class="finput tp-sel-xs" id="xmIndent" data-qsel data-qsel-sm>
            <option value="2">2</option>
            <option value="4">4</option>
            <option value="tab">Tab</option>
          </select>
          <span class="tp-spacer"></span>
          <span class="tp-badge" id="xmStatus" hidden></span>
          <button class="btn sm ghost" id="xmPaste" type="button">${esc(t('tp.paste'))}</button>
          <button class="btn sm ghost" id="xmCopy" type="button">${esc(t('tp.copy'))}</button>
          <button class="btn sm ghost" id="xmClear" type="button">${esc(t('tp.clear'))}</button>
        </div>
        <div class="tp-notice err" id="xmErr" hidden></div>
        <div class="tp-pane tp-pane-grow">
          <div class="tp-pane-head">
            <span class="tp-pane-title">XML</span>
            <span class="tp-stat" id="xmStat">0 ch · 0 B</span>
          </div>
          <div class="tp-cm-host" id="xmHost"></div>
        </div>
      </div>`;

    const indSel = document.getElementById('xmIndent');
    indSel.value = prefs.indent;
    enhanceAll(host);

    const statusEl = document.getElementById('xmStatus');
    const errEl = document.getElementById('xmErr');
    const statEl = document.getElementById('xmStat');
    let editor = null;

    const validateXml = (raw) => {
      if (!raw.trim()) { errEl.hidden = true; statusEl.hidden = true; return; }
      const doc = new DOMParser().parseFromString(raw, 'application/xml');
      const pe = doc.querySelector('parsererror');
      if (pe) {
        statusEl.hidden = true;
        errEl.textContent = (pe.textContent || 'Invalid XML').trim().split('\n')[0];
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
        statusEl.hidden = false;
        statusEl.className = 'tp-badge ok';
        statusEl.textContent = t('tp.valid_ok');
      }
    };

    mountCodeSurface(document.getElementById('xmHost'), 'xml', (val) => {
      statEl.textContent = fmtStat(val);
      validateXml(val);
    }).then((ed) => {
      editor = ed;
      editor.focus();
    });

    indSel.onchange = () => prefSave('xml', { indent: indSel.value });
    document.getElementById('xmFmt').onclick = () => {
      if (!editor) return;
      const indentStr = indSel.value === 'tab' ? '\t' : ' '.repeat(Number(indSel.value || 2));
      const out = formatXmlString(editor.getValue(), indentStr);
      editor.setValue(out);
      statEl.textContent = fmtStat(out);
      validateXml(out);
    };
    document.getElementById('xmMin').onclick = () => {
      if (!editor) return;
      const out = editor.getValue().replace(/>\s+</g, '><').trim();
      editor.setValue(out);
      statEl.textContent = fmtStat(out);
      validateXml(out);
    };
    document.getElementById('xmCopy').onclick = () => editor && copy(editor.getValue());
    document.getElementById('xmClear').onclick = () => { if (editor) { editor.setValue(''); statEl.textContent = fmtStat(''); validateXml(''); } };
    document.getElementById('xmPaste').onclick = async () => {
      try {
        const txt = await navigator.clipboard.readText();
        if (editor) { editor.setValue(txt); statEl.textContent = fmtStat(txt); validateXml(txt); }
      } catch (e) {}
    };
  });

  // ---------------- 12. 时间戳 ----------------
  register('timestamp', (host) => {
    let paused = false;
    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-ts-clock">
          <div>
            <div class="tp-bar-label">${esc(t('tp.ts_now_sec'))}</div>
            <div class="tp-ts-big" id="tsClockSec">—</div>
          </div>
          <span class="tp-spacer"></span>
          <button class="btn sm ghost" id="tsCopySec" type="button">${esc(t('tp.ts_now_sec'))}</button>
          <button class="btn sm ghost" id="tsCopyMs" type="button">${esc(t('tp.ts_now_ms'))}</button>
          <button class="btn sm" id="tsPause" type="button">${esc(t('tp.ts_pause'))}</button>
        </div>
        <div class="tp-bar">
          <input class="finput tp-inp-flex" id="tsIn" type="text" spellcheck="false" placeholder="${esc(t('dt.ts_ph'))}">
          <button class="btn sm ghost" id="tsUseNow" type="button">${esc(t('dt.now'))}</button>
          <button class="btn sm ghost" id="tsPaste" type="button">${esc(t('tp.paste'))}</button>
        </div>
        <div class="tp-notice err" id="tsErr" hidden></div>
        <div class="tp-ts-grid" id="tsGrid"></div>
      </div>`;

    const secEl = document.getElementById('tsClockSec');
    const inEl = document.getElementById('tsIn');
    const errEl = document.getElementById('tsErr');
    const gridEl = document.getElementById('tsGrid');

    const tick = () => {
      if (paused) return;
      secEl.textContent = String(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = setInterval(tick, 1000);
    window.addEventListener('beforeunload', () => clearInterval(timer), { once: true });

    const fmtRel = (ms) => {
      const diff = Math.round((ms - Date.now()) / 1000);
      const abs = Math.abs(diff);
      const suffix = diff >= 0 ? ' later' : ' ago';
      if (abs < 60) return `${abs}s${suffix}`;
      if (abs < 3600) return `${Math.floor(abs / 60)}m${suffix}`;
      if (abs < 86400) return `${Math.floor(abs / 3600)}h${suffix}`;
      return `${Math.floor(abs / 86400)}d${suffix}`;
    };

    const convert = () => {
      const s = (inEl.value || '').trim();
      if (!s) { errEl.hidden = true; gridEl.innerHTML = ''; return; }
      let ms = NaN;
      if (/^-?\d{9,13}$/.test(s)) {
        ms = s.replace('-', '').length <= 10 ? Number(s) * 1000 : Number(s);
      } else {
        ms = Date.parse(s);
      }
      if (!Number.isFinite(ms)) {
        errEl.textContent = t('tw2.unparseable', { val: s });
        errEl.hidden = false;
        gridEl.innerHTML = '';
        return;
      }
      errEl.hidden = true;
      const d = new Date(ms);
      const rows = [
        [t('tp.ts_local'), d.toLocaleString()],
        [t('tp.ts_iso'), d.toISOString()],
        [t('tp.ts_utc'), d.toUTCString()],
        ['Unix (s)', String(Math.floor(ms / 1000))],
        ['Unix (ms)', String(ms)],
        [t('tp.ts_rel'), fmtRel(ms)],
      ];
      gridEl.innerHTML = rows.map(([k, v]) => `
        <div class="tp-ts-cell">
          <div class="tp-ts-cell-head"><span>${esc(k)}</span><button class="btn sm ghost ts-cp" type="button" data-val="${esc(v)}">${esc(t('tp.copy'))}</button></div>
          <div class="tp-ts-cell-val">${esc(v)}</div>
        </div>`).join('');
      gridEl.querySelectorAll('.ts-cp').forEach(b => { b.onclick = () => copy(b.getAttribute('data-val') || ''); });
    };

    document.getElementById('tsCopySec').onclick = () => copy(String(Math.floor(Date.now() / 1000)));
    document.getElementById('tsCopyMs').onclick = () => copy(String(Date.now()));
    document.getElementById('tsPause').onclick = (e) => {
      paused = !paused;
      e.currentTarget.textContent = paused ? t('tp.ts_resume') : t('tp.ts_pause');
      if (!paused) tick();
    };
    document.getElementById('tsUseNow').onclick = () => { inEl.value = String(Math.floor(Date.now() / 1000)); convert(); };
    document.getElementById('tsPaste').onclick = () => pasteInto(inEl, convert);
    inEl.oninput = convert;
    inEl.value = String(Math.floor(Date.now() / 1000));
    convert();
  });

  // ---------------- 13. UUID 生成 ----------------
  function genUuidV4() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function genUuidV7() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    const ts = BigInt(Date.now());
    b[0] = Number((ts >> 40n) & 0xffn);
    b[1] = Number((ts >> 32n) & 0xffn);
    b[2] = Number((ts >> 24n) & 0xffn);
    b[3] = Number((ts >> 16n) & 0xffn);
    b[4] = Number((ts >> 8n) & 0xffn);
    b[5] = Number(ts & 0xffn);
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  register('uuid', (host) => {
    const prefs = prefLoad('uuid', { ver: 'v4', count: 5, upper: false, hyphens: true, braces: false });
    let ver = prefs.ver;
    let items = [];

    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-bar">
          <div class="qseg" id="uuVerSeg">
            <button class="qseg-btn" type="button" data-ver="v4">UUID v4</button>
            <button class="qseg-btn" type="button" data-ver="v7">UUID v7</button>
          </div>
          <span class="tp-bar-label">${esc(t('tp.uuid_count'))}</span>
          <input class="finput tp-inp-xs" id="uuCount" type="number" min="1" max="100" value="${Number(prefs.count) || 5}">
          <label class="tp-check"><input type="checkbox" id="uuUpper" ${prefs.upper ? 'checked' : ''}><span>${esc(t('tp.upper'))}</span></label>
          <label class="tp-check"><input type="checkbox" id="uuHyphens" ${prefs.hyphens ? 'checked' : ''}><span>${esc(t('tp.uuid_hyphens'))}</span></label>
          <label class="tp-check"><input type="checkbox" id="uuBraces" ${prefs.braces ? 'checked' : ''}><span>${esc(t('tp.uuid_braces'))}</span></label>
          <span class="tp-spacer"></span>
          <button class="btn sm ghost" id="uuCopyAll" type="button">${esc(t('tp.uuid_copy_all'))}</button>
          <button class="btn sm primary" id="uuGen" type="button">${esc(t('tp.uuid_gen'))}</button>
        </div>
        <div class="tp-pane tp-pane-grow">
          <div class="tp-scroll tp-scroll-flush"><div class="tp-uuid-list" id="uuList"></div></div>
        </div>
      </div>`;

    const countEl = document.getElementById('uuCount');
    const upperEl = document.getElementById('uuUpper');
    const hyEl = document.getElementById('uuHyphens');
    const brEl = document.getElementById('uuBraces');
    const listEl = document.getElementById('uuList');

    const format = (u) => {
      let s = hyEl.checked ? u : u.replace(/-/g, '');
      if (upperEl.checked) s = s.toUpperCase();
      if (brEl.checked) s = '{' + s + '}';
      return s;
    };

    const render = () => {
      const out = items.map(format);
      listEl.innerHTML = out.map((v, i) => `
        <div class="tp-uuid-row">
          <span class="tp-uuid-idx">${i + 1}</span>
          <span class="tp-uuid-val">${esc(v)}</span>
          <button class="btn sm ghost uu-cp" type="button" data-val="${esc(v)}">${esc(t('tp.copy'))}</button>
        </div>`).join('');
      listEl.querySelectorAll('.uu-cp').forEach(b => { b.onclick = () => copy(b.getAttribute('data-val') || ''); });
    };

    const generate = () => {
      const n = Math.max(1, Math.min(100, parseInt(countEl.value, 10) || 1));
      countEl.value = String(n);
      prefSave('uuid', { ver, count: n, upper: !!upperEl.checked, hyphens: !!hyEl.checked, braces: !!brEl.checked });
      items = [];
      for (let i = 0; i < n; i++) items.push(ver === 'v7' ? genUuidV7() : genUuidV4());
      render();
    };

    bindSeg(document.getElementById('uuVerSeg'), 'data-ver', ver, (v) => { ver = v; generate(); });
    [upperEl, hyEl, brEl].forEach(el => { el.onchange = () => { prefSave('uuid', { upper: !!upperEl.checked, hyphens: !!hyEl.checked, braces: !!brEl.checked }); render(); }; });
    countEl.onchange = generate;
    document.getElementById('uuGen').onclick = generate;
    document.getElementById('uuCopyAll').onclick = () => copy(items.map(format).join('\n'));
    generate();
  });

  // ---------------- 14. 正则测试 ----------------
  const RE_PRESETS = [
    ['', '—'],
    ['[\\w.+-]+@[\\w-]+\\.[\\w.-]+', 'Email'],
    ['https?://[\\w\\-._~:/?#[\\]@!$&\'()*+,;=%]+', 'URL'],
    ['\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', 'IPv4'],
    ['\\b1[3-9]\\d{9}\\b', 'CN Mobile'],
    ['\\d{4}-\\d{2}-\\d{2}', 'YYYY-MM-DD'],
  ];

  register('regex', (host) => {
    let flags = { g: true, i: false, m: false, s: false, u: false };
    let tab = 'matches';

    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-re-bar">
          <div class="tp-re-input-wrap">
            <span class="tp-re-slash">/</span>
            <input class="tp-re-pat" id="rePat" type="text" spellcheck="false" placeholder="${esc(t('common.regex'))}">
            <span class="tp-re-slash">/</span>
            <span class="tp-re-flags-ro" id="reFlagsRo">g</span>
          </div>
          ${['g', 'i', 'm', 's', 'u'].map(f => `<button class="tp-flag-btn ${flags[f] ? 'on' : ''}" type="button" data-flag="${f}">${f}</button>`).join('')}
          <select class="finput tp-sel-sm" id="rePreset" data-qsel data-qsel-sm>
            ${RE_PRESETS.map(([p, name]) => `<option value="${esc(p)}">${esc(p ? name : t('tp.re_presets'))}</option>`).join('')}
          </select>
        </div>
        <div class="tp-notice err" id="reErr" hidden></div>
        <div class="tp-split">
          <div class="tp-pane">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${esc(t('tp.input'))}</span>
              <span class="tp-badge info" id="reCount">0</span>
              <span class="tp-spacer"></span>
              <button class="btn sm ghost" id="reClear" type="button">${esc(t('tp.clear'))}</button>
            </div>
            <div class="tp-re-editor-wrap">
              <div class="tp-re-hl" id="reHl"></div>
              <textarea class="tp-re-ta" id="reText" spellcheck="false"></textarea>
            </div>
          </div>
          <div class="tp-split-v" data-tp-split="v"></div>
          <div class="tp-pane">
            <div class="tp-pane-head">
              <div class="qseg" id="reTabSeg">
                <button class="qseg-btn" type="button" data-tab="matches">${esc(t('tp.re_matches'))}</button>
                <button class="qseg-btn" type="button" data-tab="replace">${esc(t('tp.re_replace'))}</button>
              </div>
              <span class="tp-spacer"></span>
              <button class="btn sm ghost" id="reCopyOut" type="button">${esc(t('tp.copy'))}</button>
            </div>
            <div class="tp-scroll tp-scroll-flush" id="reMatchesPane"></div>
            <div class="tp-stack" id="reReplacePane" hidden>
              <div class="tp-scroll">
                <input class="finput tp-inp-flex" id="reTpl" type="text" spellcheck="false" placeholder="${esc(t('tp.re_replace_ph'))}">
              </div>
              <textarea class="tp-ta" id="reRepOut" readonly spellcheck="false"></textarea>
            </div>
          </div>
        </div>
      </div>`;

    enhanceAll(host);
    bindSplits(host);
    const patEl = document.getElementById('rePat');
    const flagsRo = document.getElementById('reFlagsRo');
    const errEl = document.getElementById('reErr');
    const hlEl = document.getElementById('reHl');
    const textEl = document.getElementById('reText');
    const countEl = document.getElementById('reCount');
    const matchesPane = document.getElementById('reMatchesPane');
    const replacePane = document.getElementById('reReplacePane');
    const tplEl = document.getElementById('reTpl');
    const repOutEl = document.getElementById('reRepOut');

    textEl.addEventListener('scroll', () => {
      hlEl.scrollTop = textEl.scrollTop;
      hlEl.scrollLeft = textEl.scrollLeft;
    });

    const flagStr = () => ['g', 'i', 'm', 's', 'u'].filter(f => flags[f]).join('');

    const run = () => {
      const fs = flagStr();
      flagsRo.textContent = fs || '—';
      const pat = patEl.value || '';
      const src = textEl.value || '';
      if (!pat) {
        errEl.hidden = true;
        hlEl.textContent = src;
        countEl.textContent = '0';
        matchesPane.innerHTML = '';
        repOutEl.value = src;
        return;
      }
      let re;
      try { re = new RegExp(pat, fs); errEl.hidden = true; }
      catch (e) {
        errEl.textContent = e.message || String(e);
        errEl.hidden = false;
        hlEl.textContent = src;
        return;
      }

      const hits = [];
      let m, guard = 0;
      if (flags.g) {
        while ((m = re.exec(src)) !== null) {
          hits.push({ match: m[0], index: m.index, len: m[0].length, groups: m.slice(1) });
          if (m[0] === '') re.lastIndex++;
          if (++guard > 500) break;
        }
      } else if ((m = re.exec(src)) !== null) {
        hits.push({ match: m[0], index: m.index, len: m[0].length, groups: m.slice(1) });
      }
      countEl.textContent = String(hits.length);

      let cursor = 0;
      const parts = [];
      hits.forEach((h, i) => {
        if (h.index > cursor) parts.push(esc(src.slice(cursor, h.index)));
        parts.push(`<mark${i % 2 ? ' class="alt"' : ''}>${esc(h.match || '')}</mark>`);
        cursor = h.index + h.len;
      });
      parts.push(esc(src.slice(cursor)));
      if (src.endsWith('\n')) parts.push('\n');
      hlEl.innerHTML = parts.join('');

      matchesPane.innerHTML = hits.length
        ? hits.map((h, i) => `
          <div class="tp-re-match-item">
            <div class="tp-re-match-head"><span>#${i + 1}</span><span>[${h.index}, ${h.index + h.len}]</span></div>
            <div class="tp-re-match-val">${esc(h.match)}</div>
            ${h.groups.length ? `<div class="tp-re-groups">${h.groups.map((g, gi) => `<div>${esc(t('tp.re_group'))} $${gi + 1}: ${esc(g == null ? '' : g)}</div>`).join('')}</div>` : ''}
          </div>`).join('')
        : `<div class="tp-empty">${esc(t('tw2.regex_no_hit'))}</div>`;

      try {
        repOutEl.value = src.replace(new RegExp(pat, fs), tplEl.value || '');
      } catch (e) { repOutEl.value = ''; }
    };

    bindSeg(document.getElementById('reTabSeg'), 'data-tab', tab, (v) => {
      tab = v;
      matchesPane.hidden = v !== 'matches';
      replacePane.hidden = v !== 'replace';
    });
    host.querySelectorAll('.tp-flag-btn').forEach(btn => {
      btn.onclick = () => {
        const f = btn.getAttribute('data-flag');
        flags[f] = !flags[f];
        btn.classList.toggle('on', flags[f]);
        run();
      };
    });
    document.getElementById('rePreset').onchange = (e) => {
      if (e.target.value) { patEl.value = e.target.value; run(); }
    };
    patEl.oninput = run;
    textEl.oninput = run;
    tplEl.oninput = run;
    document.getElementById('reClear').onclick = () => { textEl.value = ''; run(); };
    document.getElementById('reCopyOut').onclick = () => copy(tab === 'replace' ? repOutEl.value : matchesPane.innerText);
    patEl.focus();
  });
})();
