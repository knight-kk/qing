// ============================================================
// 独立工具页：编解码 / Hash / HMAC / 对称加解密 / JWT
// ============================================================
(() => {
  'use strict';
  const Q = window.QTOOLS;
  if (!Q) return;
  const { t, esc, copy, fmtStat, prefLoad, prefSave, consumePreset,
          createDebouncedRunner, bindSeg, syncSeg, enhanceAll, pasteInto,
          callCodecAPI, bindDropPane, bindSplits, register } = Q;

  const HASH_ALGOS = [
    ['md5', 'MD5'],
    ['sha1', 'SHA-1'],
    ['sha224', 'SHA-224'],
    ['sha256', 'SHA-256'],
    ['sha384', 'SHA-384'],
    ['sha512', 'SHA-512'],
    ['sha512_224', 'SHA-512/224'],
    ['sha512_256', 'SHA-512/256'],
  ];

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve({ b64: idx >= 0 ? res.slice(idx + 1) : res, dataUrl: res });
      };
      reader.onerror = () => reject(new Error('read file failed'));
      reader.readAsDataURL(file);
    });
  }

  function decodeKeyByteLen(val, enc) {
    if (!val) return 0;
    try {
      if (enc === 'hex') {
        const s = val.replace(/[\s:-]|0[xX]/g, '');
        return s.length % 2 === 0 ? s.length / 2 : -1;
      }
      if (enc === 'base64') {
        let s = val.replace(/[\r\n\t ]/g, '').replace(/-/g, '+').replace(/_/g, '/');
        if (s.length % 4) s += '='.repeat(4 - (s.length % 4));
        return atob(s).length;
      }
      return new TextEncoder().encode(val).length;
    } catch (e) {
      return -1;
    }
  }

  function fmtByteBadge(el, len, wants) {
    if (!el) return;
    if (len < 0) {
      el.className = 'tp-badge err';
      el.textContent = 'ERR';
      return;
    }
    const ok = wants.length ? wants.indexOf(len) >= 0 : true;
    el.className = 'tp-badge ' + (len === 0 ? '' : (ok ? 'ok' : 'warn'));
    el.textContent = `${len} B`;
  }

  // ---------------- 通用双向文本编解码骨架 ----------------
  function mountDualCodecPage(host, toolId, cfg) {
    const prefs = prefLoad(toolId, cfg.defaults);
    let mode = prefs.dir || 'encode';

    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-bar">
          <div class="qseg" id="tpDirSeg">
            <button class="qseg-btn" type="button" data-dir="encode">${esc(t('tp.encode'))}</button>
            <button class="qseg-btn" type="button" data-dir="decode">${esc(t('tp.decode'))}</button>
          </div>
          ${cfg.extraBarHTML ? `<span class="tp-bar-sep"></span>${cfg.extraBarHTML(prefs)}` : ''}
          <span class="tp-spacer"></span>
          <button class="btn sm ghost" id="tpSwap" type="button">${esc(t('tp.swap'))}</button>
          <button class="btn sm" id="tpRun" type="button">${esc(t('tp.run'))}</button>
        </div>
        <div class="tp-notice" id="tpLargeNote" hidden>${esc(t('tp.large_manual'))}</div>
        <div class="tp-notice err" id="tpErrNote" hidden></div>
        <div class="tp-split">
          <div class="tp-pane" id="tpInPane">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${esc(t('tp.input'))}</span>
              <span class="tp-stat" id="tpInStat">0 ch · 0 B</span>
              <span class="tp-spacer"></span>
              ${cfg.inHeadExtraHTML ? cfg.inHeadExtraHTML() : ''}
              <button class="btn sm ghost" id="tpPaste" type="button">${esc(t('tp.paste'))}</button>
              <button class="btn sm ghost" id="tpClear" type="button">${esc(t('tp.clear'))}</button>
            </div>
            <textarea class="tp-ta" id="tpIn" spellcheck="false"></textarea>
            ${cfg.hasFileDrop ? `<div class="tp-drop-overlay">${esc(t('tp.drop_file'))}</div>` : ''}
          </div>
          <div class="tp-split-v" data-tp-split="v"></div>
          <div class="tp-pane">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${esc(t('tp.output'))}</span>
              <span class="tp-stat" id="tpOutStat">0 ch · 0 B</span>
              <span class="tp-spacer"></span>
              <button class="btn sm primary" id="tpCopyOut" type="button">${esc(t('tp.copy'))}</button>
            </div>
            <textarea class="tp-ta" id="tpOut" readonly spellcheck="false"></textarea>
          </div>
        </div>
      </div>`;

    enhanceAll(host);
    bindSplits(host);
    const inEl = document.getElementById('tpIn');
    const outEl = document.getElementById('tpOut');
    const inStat = document.getElementById('tpInStat');
    const outStat = document.getElementById('tpOutStat');
    const errNote = document.getElementById('tpErrNote');
    const largeNote = document.getElementById('tpLargeNote');
    const dirSeg = document.getElementById('tpDirSeg');

    const execute = async () => {
      const val = inEl.value || '';
      inStat.textContent = fmtStat(val);
      if (!val) {
        outEl.value = '';
        outStat.textContent = fmtStat('');
        errNote.hidden = true;
        return;
      }
      try {
        const res = await cfg.run(mode, val, prefs);
        outEl.value = res;
        outStat.textContent = fmtStat(res);
        errNote.hidden = true;
      } catch (e) {
        errNote.textContent = e.message || String(e);
        errNote.hidden = false;
      }
    };

    const runner = createDebouncedRunner(execute, { noticeEl: largeNote, getText: () => inEl.value });
    bindSeg(dirSeg, 'data-dir', mode, (v) => {
      mode = v;
      prefSave(toolId, { dir: v });
      runner.runNow();
    });

    if (cfg.bindExtra) cfg.bindExtra(host, prefs, (patch) => {
      Object.assign(prefs, patch);
      prefSave(toolId, patch);
      runner.runNow();
    }, { inEl, outEl, inStat, outStat, runner, setErr: (m) => { errNote.textContent = m; errNote.hidden = !m; } });

    inEl.oninput = () => {
      inStat.textContent = fmtStat(inEl.value);
      runner.schedule();
    };
    document.getElementById('tpRun').onclick = () => runner.runNow();
    document.getElementById('tpPaste').onclick = () => pasteInto(inEl, () => runner.runNow());
    document.getElementById('tpClear').onclick = () => { inEl.value = ''; outEl.value = ''; runner.runNow(); inEl.focus(); };
    document.getElementById('tpCopyOut').onclick = () => copy(outEl.value || '');
    document.getElementById('tpSwap').onclick = () => {
      const prevOut = outEl.value || '';
      mode = mode === 'encode' ? 'decode' : 'encode';
      prefSave(toolId, { dir: mode });
      syncSeg(dirSeg, mode, 'data-dir', true);
      inEl.value = prevOut;
      runner.runNow();
    };

    consumePreset(toolId, (p) => {
      if (p.dir === 'encode' || p.dir === 'decode') {
        mode = p.dir;
        prefSave(toolId, { dir: mode });
        syncSeg(dirSeg, mode, 'data-dir', false);
        runner.runNow();
      }
    });

    inEl.focus();
  }

  // ---------------- 1. Base64 ----------------
  register('base64', (host) => {
    mountDualCodecPage(host, 'base64', {
      defaults: { dir: 'encode', urlSafe: false, noPad: false, dataUri: false, charset: 'utf-8' },
      extraBarHTML: (p) => `
        <div class="tp-bar-group">
          <label class="tp-check"><input type="checkbox" id="b64UrlSafe" ${p.urlSafe ? 'checked' : ''}><span>${esc(t('tp.url_safe'))}</span></label>
          <label class="tp-check"><input type="checkbox" id="b64NoPad" ${p.noPad ? 'checked' : ''}><span>${esc(t('tp.no_pad'))}</span></label>
          <label class="tp-check"><input type="checkbox" id="b64DataUri" ${p.dataUri ? 'checked' : ''}><span>${esc(t('tp.data_uri'))}</span></label>
          <select class="finput tp-sel-sm" id="b64Charset" data-qsel data-qsel-sm>
            <option value="utf-8" ${p.charset === 'utf-8' ? 'selected' : ''}>UTF-8</option>
            <option value="ascii" ${p.charset === 'ascii' ? 'selected' : ''}>ASCII</option>
            <option value="iso-8859-1" ${p.charset === 'iso-8859-1' ? 'selected' : ''}>ISO-8859-1</option>
            <option value="utf-16le" ${p.charset === 'utf-16le' ? 'selected' : ''}>UTF-16LE</option>
            <option value="utf-16be" ${p.charset === 'utf-16be' ? 'selected' : ''}>UTF-16BE</option>
          </select>
        </div>`,
      hasFileDrop: true,
      inHeadExtraHTML: () => `
        <input type="file" id="b64File" hidden>
        <button class="btn sm ghost" id="b64Pick" type="button" data-tip="${esc(t('tp.drop_file'))}">${esc(t('tp.pick_file'))}</button>`,
      bindExtra: (_h, _p, update, ctx) => {
        const bindChk = (id, key) => {
          const el = document.getElementById(id);
          if (el) el.onchange = () => update({ [key]: !!el.checked });
        };
        bindChk('b64UrlSafe', 'urlSafe');
        bindChk('b64NoPad', 'noPad');
        bindChk('b64DataUri', 'dataUri');
        const cs = document.getElementById('b64Charset');
        if (cs) cs.onchange = () => update({ charset: cs.value });

        const inPane = document.getElementById('tpInPane');
        const fileInp = document.getElementById('b64File');
        document.getElementById('b64Pick').onclick = () => fileInp.click();
        const handleFile = async (f) => {
          if (!f) return;
          try {
            const { b64, dataUrl } = await fileToBase64(f);
            let out = document.getElementById('b64DataUri').checked ? dataUrl : b64;
            if (!document.getElementById('b64DataUri').checked) {
              if (document.getElementById('b64UrlSafe').checked) out = out.replace(/\+/g, '-').replace(/\//g, '_');
              if (document.getElementById('b64NoPad').checked) out = out.replace(/=+$/g, '');
            }
            ctx.outEl.value = out;
            ctx.outStat.textContent = fmtStat(out);
            ctx.inStat.textContent = `${f.name} · ${f.size} B`;
          } catch (e) { ctx.setErr(e.message || String(e)); }
        };
        fileInp.onchange = () => handleFile(fileInp.files && fileInp.files[0]);
        bindDropPane(inPane, handleFile);
      },
      run: async (mode, input, prefs) => {
        if (mode === 'decode') {
          let s = input.trim();
          const di = s.indexOf(',');
          if (s.startsWith('data:') && di >= 0) s = s.slice(di + 1);
          const j = await callCodecAPI({ op: 'decode', algo: 'base64', input: s, charset: prefs.charset });
          return String(j.output || '');
        }
        const j = await callCodecAPI({ op: 'encode', algo: 'base64', input, charset: prefs.charset });
        let out = String(j.output || '');
        if (prefs.urlSafe) out = out.replace(/\+/g, '-').replace(/\//g, '_');
        if (prefs.noPad) out = out.replace(/=+$/g, '');
        if (prefs.dataUri) out = 'data:text/plain;charset=' + prefs.charset + ';base64,' + out;
        return out;
      },
    });
  });

  // ---------------- 2. URL 编解码 ----------------
  register('url', (host) => {
    mountDualCodecPage(host, 'url', {
      defaults: { dir: 'encode', fullUri: false },
      extraBarHTML: (p) => `
        <div class="tp-bar-group">
          <label class="tp-check"><input type="checkbox" id="urlFull" ${p.fullUri ? 'checked' : ''}><span>encodeURI</span></label>
        </div>`,
      bindExtra: (_h, _p, update) => {
        const fullChk = document.getElementById('urlFull');
        if (fullChk) fullChk.onchange = () => update({ fullUri: !!fullChk.checked });
      },
      run: (mode, input, prefs) => (
        mode === 'encode'
          ? (prefs.fullUri ? encodeURI(input) : encodeURIComponent(input))
          : (prefs.fullUri ? decodeURI(input) : decodeURIComponent(input.replace(/\+/g, '%20')))
      ),
    });
  });

  // ---------------- 3. Hex ----------------
  register('hex', (host) => {
    mountDualCodecPage(host, 'hex', {
      defaults: { dir: 'encode', upper: false, sep: 'none', charset: 'utf-8' },
      extraBarHTML: (p) => `
        <div class="tp-bar-group">
          <label class="tp-check"><input type="checkbox" id="hexUpper" ${p.upper ? 'checked' : ''}><span>${esc(t('tp.upper'))}</span></label>
          <span class="tp-bar-label">${esc(t('tp.sep_label'))}</span>
          <select class="finput tp-sel-xs" id="hexSep" data-qsel data-qsel-sm>
            <option value="none" ${p.sep === 'none' ? 'selected' : ''}>${esc(t('tp.sep_none'))}</option>
            <option value="space" ${p.sep === 'space' ? 'selected' : ''}>${esc(t('tp.sep_space'))}</option>
            <option value="0x" ${p.sep === '0x' ? 'selected' : ''}>${esc(t('tp.sep_0x'))}</option>
          </select>
          <select class="finput tp-sel-sm" id="hexCharset" data-qsel data-qsel-sm>
            <option value="utf-8" ${p.charset === 'utf-8' ? 'selected' : ''}>UTF-8</option>
            <option value="ascii" ${p.charset === 'ascii' ? 'selected' : ''}>ASCII</option>
            <option value="iso-8859-1" ${p.charset === 'iso-8859-1' ? 'selected' : ''}>ISO-8859-1</option>
            <option value="utf-16le" ${p.charset === 'utf-16le' ? 'selected' : ''}>UTF-16LE</option>
            <option value="utf-16be" ${p.charset === 'utf-16be' ? 'selected' : ''}>UTF-16BE</option>
          </select>
        </div>`,
      bindExtra: (_h, _p, update) => {
        const up = document.getElementById('hexUpper');
        const sep = document.getElementById('hexSep');
        const cs = document.getElementById('hexCharset');
        up.onchange = () => update({ upper: !!up.checked });
        sep.onchange = () => update({ sep: sep.value });
        cs.onchange = () => update({ charset: cs.value });
      },
      run: async (mode, input, prefs) => {
        if (mode === 'decode') {
          const clean = input.replace(/0[xX]/g, '').replace(/[\s,:-]/g, '');
          const j = await callCodecAPI({ op: 'decode', algo: 'hex', input: clean, charset: prefs.charset });
          return String(j.output || '');
        }
        const j = await callCodecAPI({ op: 'encode', algo: 'hex', input, charset: prefs.charset });
        let out = String(j.output || '');
        if (prefs.upper) out = out.toUpperCase();
        if (prefs.sep === 'space') out = out.match(/.{1,2}/g).join(' ');
        else if (prefs.sep === '0x') out = out.match(/.{1,2}/g).map(x => '0x' + x).join(' ');
        return out;
      },
    });
  });

  // ---------------- 4. HTML 实体 ----------------
  register('html', (host) => {
    mountDualCodecPage(host, 'html', {
      defaults: { dir: 'encode', mode: 'named' },
      extraBarHTML: (p) => `
        <select class="finput tp-sel-sm" id="htmlMode" data-qsel data-qsel-sm>
          <option value="named" ${p.mode === 'named' ? 'selected' : ''}>${esc(t('tp.entity_named'))}</option>
          <option value="numeric" ${p.mode === 'numeric' ? 'selected' : ''}>${esc(t('tp.entity_numeric'))}</option>
        </select>`,
      bindExtra: (_h, _p, update) => {
        const sel = document.getElementById('htmlMode');
        sel.onchange = () => update({ mode: sel.value });
      },
      run: async (mode, input, prefs) => {
        if (mode === 'encode') {
          if (prefs.mode === 'numeric') {
            return Array.from(input).map(ch => {
              const cp = ch.codePointAt(0);
              return (cp > 127 || '<>&"\''.indexOf(ch) >= 0) ? `&#${cp};` : ch;
            }).join('');
          }
          const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
          return input.replace(/[&<>"']/g, c => map[c]);
        }
        const el = document.createElement('textarea');
        el.innerHTML = input;
        return el.value;
      },
    });
  });

  // ---------------- 5. Unicode 转义 ----------------
  register('unicode', (host) => {
    mountDualCodecPage(host, 'unicode', {
      defaults: { dir: 'encode', escAscii: false, brace: false },
      extraBarHTML: (p) => `
        <label class="tp-check"><input type="checkbox" id="uniAscii" ${p.escAscii ? 'checked' : ''}><span>${esc(t('tp.uni_escape_ascii'))}</span></label>
        <label class="tp-check"><input type="checkbox" id="uniBrace" ${p.brace ? 'checked' : ''}><span>${esc(t('tp.uni_brace'))}</span></label>`,
      bindExtra: (_h, _p, update) => {
        const a = document.getElementById('uniAscii');
        const b = document.getElementById('uniBrace');
        a.onchange = () => update({ escAscii: !!a.checked });
        b.onchange = () => update({ brace: !!b.checked });
      },
      run: async (mode, input, prefs) => {
        if (mode === 'encode') {
          let out = '';
          for (const ch of input) {
            const cp = ch.codePointAt(0);
            if (cp < 128 && !prefs.escAscii) { out += ch; continue; }
            if (prefs.brace) { out += `\\u{${cp.toString(16).toUpperCase()}}`; continue; }
            if (cp > 0xFFFF) {
              const r = cp - 0x10000;
              out += `\\u${(0xD800 + (r >> 10)).toString(16).toUpperCase().padStart(4, '0')}`;
              out += `\\u${(0xDC00 + (r & 0x3FF)).toString(16).toUpperCase().padStart(4, '0')}`;
            } else {
              out += `\\u${cp.toString(16).toUpperCase().padStart(4, '0')}`;
            }
          }
          return out;
        }
        return input
          .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
          .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      },
    });
  });

  // ---------------- 6 & 7. Hash / HMAC ----------------
  function mountDigestPage(host, toolId, isHmac) {
    const prefs = prefLoad(toolId, { upper: false, keyEnc: 'utf-8', hlAlgo: '' });
    let hlAlgo = prefs.hlAlgo || '';
    let selectedFile = null;
    let fileB64 = '';
    let lastHashes = {};

    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-bar">
          ${isHmac ? `
            <span class="tp-bar-label">${esc(t('tp.key_label'))}</span>
            <input class="finput tp-inp-md" id="dgKey" type="text" spellcheck="false" placeholder="${esc(t('tp.key_label'))}">
            <select class="finput tp-sel-xs" id="dgKeyEnc" data-qsel data-qsel-sm>
              <option value="utf-8" ${prefs.keyEnc === 'utf-8' ? 'selected' : ''}>UTF-8</option>
              <option value="hex" ${prefs.keyEnc === 'hex' ? 'selected' : ''}>Hex</option>
              <option value="base64" ${prefs.keyEnc === 'base64' ? 'selected' : ''}>Base64</option>
            </select>
          ` : ''}
          <label class="tp-check"><input type="checkbox" id="dgUpper" ${prefs.upper ? 'checked' : ''}><span>${esc(t('tp.upper'))}</span></label>
          <span class="tp-spacer"></span>
          <input class="finput tp-inp-md" id="dgCompare" type="text" spellcheck="false" placeholder="${esc(t('tp.compare_ph'))}">
          <button class="btn sm" id="dgRun" type="button">${esc(t('tp.run'))}</button>
        </div>
        <div class="tp-notice err" id="dgErr" hidden></div>
        <div class="tp-split-col">
          <div class="tp-pane tp-pane-sm" id="dgInPane">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${esc(t('tp.input'))}</span>
              <span class="tp-stat" id="dgInStat">0 ch · 0 B</span>
              <span class="tp-spacer"></span>
              ${!isHmac ? `
                <input type="file" id="dgFile" hidden>
                <button class="btn sm ghost" id="dgPick" type="button" data-tip="${esc(t('tp.drop_file'))}">${esc(t('tp.pick_file'))}</button>
                <button class="btn sm ghost" id="dgRemoveFile" type="button" hidden>${esc(t('tp.remove_file'))}</button>
              ` : ''}
              <button class="btn sm ghost" id="dgPaste" type="button">${esc(t('tp.paste'))}</button>
              <button class="btn sm ghost" id="dgClear" type="button">${esc(t('tp.clear'))}</button>
            </div>
            <textarea class="tp-ta" id="dgIn" spellcheck="false"></textarea>
            ${!isHmac ? `<div class="tp-drop-overlay">${esc(t('tp.drop_file'))}</div>` : ''}
          </div>
          <div class="tp-split-h" data-tp-split="h"></div>
          <div class="tp-pane tp-pane-grow">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${isHmac ? 'HMAC' : 'Hash'}</span>
              <span class="tp-badge" id="dgCmpBadge" hidden></span>
            </div>
            <div class="tp-scroll tp-scroll-flush"><div class="tp-hash-list" id="dgList"></div></div>
          </div>
        </div>
      </div>`;

    enhanceAll(host);
    bindSplits(host);
    const inEl = document.getElementById('dgIn');
    const inStat = document.getElementById('dgInStat');
    const errEl = document.getElementById('dgErr');
    const listEl = document.getElementById('dgList');
    const cmpEl = document.getElementById('dgCompare');
    const cmpBadge = document.getElementById('dgCmpBadge');
    const upperChk = document.getElementById('dgUpper');
    const keyEl = isHmac ? document.getElementById('dgKey') : null;
    const keyEncEl = isHmac ? document.getElementById('dgKeyEnc') : null;

    const renderList = () => {
      const want = (cmpEl.value || '').trim().toLowerCase();
      let matchedAny = false;
      listEl.innerHTML = HASH_ALGOS.map(([k, label]) => {
        const raw = lastHashes[k] || '';
        const val = upperChk.checked ? raw.toUpperCase() : raw;
        const isMatch = !!(want && raw && raw.toLowerCase() === want);
        if (isMatch) matchedAny = true;
        const cls = 'tp-hash-row' + (isMatch ? ' matched' : (k === hlAlgo ? ' hl' : ''));
        return `<div class="${cls}">
          <span class="tp-hash-algo">${esc(label)}${isMatch ? `<span class="tp-badge ok">${esc(t('tp.matched'))}</span>` : ''}</span>
          <span class="tp-hash-val">${esc(val || '—')}</span>
          <button class="btn sm ghost dg-copy" type="button" data-val="${esc(val)}">${esc(t('tp.copy'))}</button>
        </div>`;
      }).join('');
      listEl.querySelectorAll('.dg-copy').forEach(b => {
        b.onclick = () => copy(b.getAttribute('data-val') || '');
      });
      if (want) {
        cmpBadge.hidden = false;
        cmpBadge.className = 'tp-badge ' + (matchedAny ? 'ok' : 'warn');
        cmpBadge.textContent = matchedAny ? t('tp.matched') : t('tp.no_match');
      } else {
        cmpBadge.hidden = true;
      }
    };

    const execute = async () => {
      inStat.textContent = selectedFile ? `${selectedFile.name} · ${selectedFile.size} B` : fmtStat(inEl.value);
      if (!selectedFile && !inEl.value) {
        lastHashes = {};
        errEl.hidden = true;
        renderList();
        return;
      }
      if (isHmac && !(keyEl.value || '')) {
        lastHashes = {};
        errEl.hidden = true;
        renderList();
        return;
      }
      try {
        const payload = isHmac
          ? { op: 'hmac_all', input: inEl.value, key: keyEl.value, keyEncoding: keyEncEl.value }
          : (selectedFile ? { op: 'hash_all', inputB64: fileB64 } : { op: 'hash_all', input: inEl.value });
        const j = await callCodecAPI(payload);
        lastHashes = j.hashes || {};
        errEl.hidden = true;
        renderList();
      } catch (e) {
        errEl.textContent = e.message || String(e);
        errEl.hidden = false;
      }
    };

    const runner = createDebouncedRunner(execute, { getText: () => inEl.value });
    inEl.oninput = () => { if (!selectedFile) runner.schedule(); };
    if (keyEl) keyEl.oninput = () => runner.schedule();
    if (keyEncEl) keyEncEl.onchange = () => { prefSave(toolId, { keyEnc: keyEncEl.value }); runner.runNow(); };
    upperChk.onchange = () => { prefSave(toolId, { upper: !!upperChk.checked }); renderList(); };
    cmpEl.oninput = renderList;
    document.getElementById('dgRun').onclick = () => runner.runNow();
    document.getElementById('dgPaste').onclick = () => pasteInto(inEl, () => { selectedFile = null; fileB64 = ''; runner.runNow(); });
    document.getElementById('dgClear').onclick = () => { selectedFile = null; fileB64 = ''; inEl.value = ''; runner.runNow(); };

    if (!isHmac) {
      const inPane = document.getElementById('dgInPane');
      const fileInp = document.getElementById('dgFile');
      const rmBtn = document.getElementById('dgRemoveFile');
      const pickFile = async (f) => {
        if (!f) return;
        try {
          const { b64 } = await fileToBase64(f);
          selectedFile = f;
          fileB64 = b64;
          rmBtn.hidden = false;
          runner.runNow();
        } catch (e) { errEl.textContent = e.message || String(e); errEl.hidden = false; }
      };
      document.getElementById('dgPick').onclick = () => fileInp.click();
      rmBtn.onclick = () => {
        selectedFile = null; fileB64 = ''; fileInp.value = '';
        rmBtn.hidden = true;
        runner.runNow();
      };
      fileInp.onchange = () => pickFile(fileInp.files && fileInp.files[0]);
      bindDropPane(inPane, pickFile);
    }

    consumePreset(toolId, (p) => {
      if (p.algo) {
        hlAlgo = String(p.algo);
        renderList();
      }
    });
    renderList();
    inEl.focus();
  }

  register('hash', (host) => mountDigestPage(host, 'hash', false));
  register('hmac', (host) => mountDigestPage(host, 'hmac', true));

  // ---------------- 8. 对称加解密 (AES / DES / 3DES) ----------------
  register('cipher', (host) => {
    const prefs = prefLoad('cipher', { algo: 'aes', dir: 'encrypt', mode: 'cbc', padding: 'pkcs7', keyEnc: 'utf-8', ivEnc: 'utf-8', outEnc: 'base64' });
    let algo = prefs.algo;
    let dir = prefs.dir;

    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-bar">
          <div class="qseg" id="cpAlgoSeg">
            <button class="qseg-btn" type="button" data-algo="aes">AES</button>
            <button class="qseg-btn" type="button" data-algo="des">DES</button>
            <button class="qseg-btn" type="button" data-algo="3des">3DES</button>
          </div>
          <div class="qseg" id="cpDirSeg">
            <button class="qseg-btn" type="button" data-dir="encrypt">${esc(t('tp.encrypt'))}</button>
            <button class="qseg-btn" type="button" data-dir="decrypt">${esc(t('tp.decrypt'))}</button>
          </div>
          <select class="finput tp-sel-xs" id="cpMode" data-qsel data-qsel-sm>
            <option value="cbc">CBC</option><option value="ecb">ECB</option>
            <option value="ctr">CTR</option><option value="gcm">GCM</option>
            <option value="cfb">CFB</option><option value="ofb">OFB</option>
          </select>
          <select class="finput tp-sel-xs" id="cpPad" data-qsel data-qsel-sm>
            <option value="pkcs7">PKCS7</option><option value="none">NoPadding</option>
          </select>
          <span class="tp-bar-label">${esc(t('tp.out_enc'))}</span>
          <select class="finput tp-sel-xs" id="cpOutEnc" data-qsel data-qsel-sm>
            <option value="base64">Base64</option><option value="hex">Hex</option>
          </select>
          <span class="tp-spacer"></span>
          <button class="btn sm ghost" id="cpSwap" type="button">${esc(t('tp.swap'))}</button>
          <button class="btn sm" id="cpRun" type="button">${esc(t('tp.run'))}</button>
        </div>
        <div class="tp-cipher-params">
          <div class="tp-cipher-field">
            <span class="tp-bar-label">${esc(t('tp.key_label'))}</span>
            <input class="finput" id="cpKey" type="text" spellcheck="false" placeholder="Key">
            <select class="finput tp-sel-xs" id="cpKeyEnc" data-qsel data-qsel-sm>
              <option value="utf-8">UTF-8</option><option value="hex">Hex</option><option value="base64">Base64</option>
            </select>
            <span class="tp-badge" id="cpKeyLen">0 B</span>
          </div>
          <div class="tp-cipher-field" id="cpIvWrap">
            <span class="tp-bar-label">${esc(t('tp.iv_label'))}</span>
            <input class="finput" id="cpIv" type="text" spellcheck="false" placeholder="IV / Nonce">
            <select class="finput tp-sel-xs" id="cpIvEnc" data-qsel data-qsel-sm>
              <option value="utf-8">UTF-8</option><option value="hex">Hex</option><option value="base64">Base64</option>
            </select>
            <span class="tp-badge" id="cpIvLen">0 B</span>
          </div>
        </div>
        <div class="tp-notice err" id="cpErr" hidden></div>
        <div class="tp-split">
          <div class="tp-pane">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${esc(t('tp.input'))}</span>
              <span class="tp-stat" id="cpInStat">0 ch · 0 B</span>
              <span class="tp-spacer"></span>
              <button class="btn sm ghost" id="cpPaste" type="button">${esc(t('tp.paste'))}</button>
              <button class="btn sm ghost" id="cpClear" type="button">${esc(t('tp.clear'))}</button>
            </div>
            <textarea class="tp-ta" id="cpIn" spellcheck="false"></textarea>
          </div>
          <div class="tp-split-v" data-tp-split="v"></div>
          <div class="tp-pane">
            <div class="tp-pane-head">
              <span class="tp-pane-title">${esc(t('tp.output'))}</span>
              <span class="tp-stat" id="cpOutStat">0 ch · 0 B</span>
              <span class="tp-spacer"></span>
              <button class="btn sm primary" id="cpCopyOut" type="button">${esc(t('tp.copy'))}</button>
            </div>
            <textarea class="tp-ta" id="cpOut" readonly spellcheck="false"></textarea>
          </div>
        </div>
      </div>`;

    document.getElementById('cpMode').value = prefs.mode;
    document.getElementById('cpPad').value = prefs.padding;
    document.getElementById('cpKeyEnc').value = prefs.keyEnc;
    document.getElementById('cpIvEnc').value = prefs.ivEnc;
    document.getElementById('cpOutEnc').value = prefs.outEnc;
    enhanceAll(host);
    bindSplits(host);

    const keyEl = document.getElementById('cpKey');
    const ivEl = document.getElementById('cpIv');
    const keyEncEl = document.getElementById('cpKeyEnc');
    const ivEncEl = document.getElementById('cpIvEnc');
    const modeEl = document.getElementById('cpMode');
    const padEl = document.getElementById('cpPad');
    const outEncEl = document.getElementById('cpOutEnc');
    const inEl = document.getElementById('cpIn');
    const outEl = document.getElementById('cpOut');
    const errEl = document.getElementById('cpErr');

    const syncBadges = () => {
      const m = modeEl.value;
      document.getElementById('cpIvWrap').hidden = m === 'ecb';
      const wantKey = algo === 'aes' ? [16, 24, 32] : (algo === 'des' ? [8] : [16, 24]);
      const wantIv = m === 'gcm' ? [12] : (algo === 'aes' ? [16] : [8]);
      fmtByteBadge(document.getElementById('cpKeyLen'), decodeKeyByteLen(keyEl.value, keyEncEl.value), wantKey);
      fmtByteBadge(document.getElementById('cpIvLen'), decodeKeyByteLen(ivEl.value, ivEncEl.value), wantIv);
    };

    const execute = async () => {
      syncBadges();
      document.getElementById('cpInStat').textContent = fmtStat(inEl.value);
      if (!inEl.value || !keyEl.value) { outEl.value = ''; errEl.hidden = true; return; }
      try {
        const req = {
          op: dir,
          algo,
          mode: modeEl.value,
          padding: padEl.value,
          key: keyEl.value,
          keyEncoding: keyEncEl.value,
          iv: ivEl.value,
          ivEncoding: ivEncEl.value,
          outputEncoding: outEncEl.value,
          input: inEl.value,
        };
        if (dir === 'decrypt') req.inputEncoding = outEncEl.value;
        const j = await callCodecAPI(req);
        outEl.value = String(j.output || '');
        document.getElementById('cpOutStat').textContent = fmtStat(outEl.value);
        errEl.hidden = true;
      } catch (e) {
        errEl.textContent = e.message || String(e);
        errEl.hidden = false;
      }
    };

    const runner = createDebouncedRunner(execute, { getText: () => inEl.value });
    bindSeg(document.getElementById('cpAlgoSeg'), 'data-algo', algo, (v) => { algo = v; prefSave('cipher', { algo: v }); runner.runNow(); });
    bindSeg(document.getElementById('cpDirSeg'), 'data-dir', dir, (v) => { dir = v; prefSave('cipher', { dir: v }); runner.runNow(); });
    [modeEl, padEl, keyEncEl, ivEncEl, outEncEl].forEach(el => {
      el.onchange = () => {
        prefSave('cipher', { mode: modeEl.value, padding: padEl.value, keyEnc: keyEncEl.value, ivEnc: ivEncEl.value, outEnc: outEncEl.value });
        runner.runNow();
      };
    });
    [keyEl, ivEl, inEl].forEach(el => { el.oninput = () => { syncBadges(); runner.schedule(); }; });
    document.getElementById('cpRun').onclick = () => runner.runNow();
    document.getElementById('cpPaste').onclick = () => pasteInto(inEl, () => runner.runNow());
    document.getElementById('cpClear').onclick = () => { inEl.value = ''; outEl.value = ''; runner.runNow(); };
    document.getElementById('cpCopyOut').onclick = () => copy(outEl.value || '');
    document.getElementById('cpSwap').onclick = () => {
      const prev = outEl.value || '';
      dir = dir === 'encrypt' ? 'decrypt' : 'encrypt';
      syncSeg(document.getElementById('cpDirSeg'), dir, 'data-dir', true);
      inEl.value = prev;
      runner.runNow();
    };

    consumePreset('cipher', (p) => {
      const patch = {};
      if (p.algo) {
        algo = p.algo;
        patch.algo = algo;
        syncSeg(document.getElementById('cpAlgoSeg'), algo, 'data-algo', false);
      }
      if (p.dir) {
        dir = p.dir;
        patch.dir = dir;
        syncSeg(document.getElementById('cpDirSeg'), dir, 'data-dir', false);
      }
      if (Object.keys(patch).length) prefSave('cipher', patch);
      syncBadges();
      runner.runNow();
    });
    syncBadges();
    inEl.focus();
  });

  // ---------------- 9. JWT 解析与验签 ----------------
  register('jwt', (host) => {
    const prefs = prefLoad('jwt', { keyEnc: 'utf-8' });
    host.innerHTML = `
      <div class="tp-shell">
        <div class="tp-split">
          <div class="tp-pane tp-pane-wide-left">
            <div class="tp-pane-head">
              <span class="tp-pane-title">Token</span>
              <span class="tp-stat" id="jwtStat">0 ch · 0 B</span>
              <span class="tp-spacer"></span>
              <button class="btn sm ghost" id="jwtPaste" type="button">${esc(t('tp.paste'))}</button>
              <button class="btn sm ghost" id="jwtClear" type="button">${esc(t('tp.clear'))}</button>
            </div>
            <textarea class="tp-ta" id="jwtIn" spellcheck="false" placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."></textarea>
            <div class="tp-jwt-preview" id="jwtColor" hidden></div>
          </div>
          <div class="tp-split-v" data-tp-split="v"></div>
          <div class="tp-jwt-cards">
            <div class="tp-jwt-card">
              <div class="tp-pane-head">
                <span class="tp-pane-title">Header</span>
                <span class="tp-badge info" id="jwtAlgBadge" hidden></span>
                <span class="tp-spacer"></span>
                <button class="btn sm ghost" id="jwtCopyHdr" type="button">${esc(t('tp.copy'))}</button>
              </div>
              <pre class="tp-jwt-pre" id="jwtHdr">—</pre>
            </div>
            <div class="tp-jwt-card">
              <div class="tp-pane-head">
                <span class="tp-pane-title">Payload</span>
                <span class="tp-badge" id="jwtExpBadge" hidden></span>
                <span class="tp-spacer"></span>
                <button class="btn sm ghost" id="jwtCopyPay" type="button">${esc(t('tp.copy'))}</button>
              </div>
              <pre class="tp-jwt-pre" id="jwtPay">—</pre>
              <div class="tp-jwt-claims" id="jwtClaims" hidden></div>
            </div>
            <div class="tp-jwt-card">
              <div class="tp-pane-head">
                <span class="tp-pane-title">${esc(t('tp.jwt_verify'))}</span>
                <span class="tp-badge" id="jwtSigBadge">${esc(t('tp.jwt_unverified'))}</span>
              </div>
              <div class="tp-jwt-verify-body">
                <div class="tp-bar-group">
                  <input class="finput tp-inp-flex" id="jwtSecret" type="text" spellcheck="false" placeholder="${esc(t('tp.jwt_secret_ph'))}">
                  <select class="finput tp-sel-xs" id="jwtKeyEnc" data-qsel data-qsel-sm>
                    <option value="utf-8" ${prefs.keyEnc === 'utf-8' ? 'selected' : ''}>UTF-8</option>
                    <option value="base64" ${prefs.keyEnc === 'base64' ? 'selected' : ''}>Base64</option>
                    <option value="hex" ${prefs.keyEnc === 'hex' ? 'selected' : ''}>Hex</option>
                  </select>
                </div>
                <div class="tp-notice err" id="jwtErr" hidden></div>
              </div>
            </div>
          </div>
        </div>
      </div>`;

    enhanceAll(host);
    bindSplits(host);
    const inEl = document.getElementById('jwtIn');
    const colorEl = document.getElementById('jwtColor');
    const hdrEl = document.getElementById('jwtHdr');
    const payEl = document.getElementById('jwtPay');
    const algBadge = document.getElementById('jwtAlgBadge');
    const expBadge = document.getElementById('jwtExpBadge');
    const claimsEl = document.getElementById('jwtClaims');
    const sigBadge = document.getElementById('jwtSigBadge');
    const secretEl = document.getElementById('jwtSecret');
    const keyEncEl = document.getElementById('jwtKeyEnc');
    const errEl = document.getElementById('jwtErr');

    const b64uDecode = (seg) => {
      let s = seg.replace(/-/g, '+').replace(/_/g, '/');
      if (s.length % 4) s += '='.repeat(4 - (s.length % 4));
      const bin = atob(s);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    };

    const verifySig = async (tok) => {
      const secret = secretEl.value || '';
      if (!secret || !tok) {
        sigBadge.className = 'tp-badge';
        sigBadge.textContent = t('tp.jwt_unverified');
        errEl.hidden = true;
        return;
      }
      try {
        const j = await callCodecAPI({ op: 'jwt_verify', input: tok, key: secret, keyEncoding: keyEncEl.value });
        sigBadge.className = 'tp-badge ' + (j.valid ? 'ok' : 'err');
        sigBadge.textContent = j.valid ? t('tp.jwt_valid') : t('tp.jwt_invalid');
        errEl.hidden = true;
      } catch (e) {
        sigBadge.className = 'tp-badge warn';
        sigBadge.textContent = t('tp.jwt_unverified');
        errEl.textContent = e.message || String(e);
        errEl.hidden = false;
      }
    };

    const parse = async () => {
      const tok = (inEl.value || '').trim();
      document.getElementById('jwtStat').textContent = fmtStat(tok);
      if (!tok) {
        colorEl.hidden = true; hdrEl.textContent = '—'; payEl.textContent = '—';
        algBadge.hidden = true; expBadge.hidden = true; claimsEl.hidden = true;
        sigBadge.className = 'tp-badge'; sigBadge.textContent = t('tp.jwt_unverified'); errEl.hidden = true;
        return;
      }
      const parts = tok.split('.');
      if (parts.length < 2) {
        colorEl.hidden = true;
        errEl.textContent = t('tw2.err_bad_jwt');
        errEl.hidden = false;
        return;
      }
      colorEl.hidden = false;
      colorEl.innerHTML = `<span class="tp-jwt-p0">${esc(parts[0])}</span><span class="tp-jwt-dot">.</span><span class="tp-jwt-p1">${esc(parts[1])}</span>` +
        (parts[2] !== undefined ? `<span class="tp-jwt-dot">.</span><span class="tp-jwt-p2">${esc(parts[2])}</span>` : '');
      try {
        const hdr = JSON.parse(b64uDecode(parts[0]));
        hdrEl.textContent = JSON.stringify(hdr, null, 2);
        algBadge.hidden = !hdr.alg;
        algBadge.textContent = hdr.alg || '';
      } catch (e) { hdrEl.textContent = t('tw2.parse_fail', { msg: e.message }); }

      try {
        const pay = JSON.parse(b64uDecode(parts[1]));
        payEl.textContent = JSON.stringify(pay, null, 2);
        const now = Math.floor(Date.now() / 1000);
        const pills = [];
        for (const k of ['iat', 'nbf', 'exp']) {
          if (typeof pay[k] === 'number') {
            pills.push(`<span class="tp-badge">${k}: ${esc(new Date(pay[k] * 1000).toLocaleString())}</span>`);
          }
        }
        claimsEl.hidden = !pills.length;
        claimsEl.innerHTML = pills.join('');
        if (typeof pay.exp === 'number' && pay.exp < now) {
          expBadge.hidden = false; expBadge.className = 'tp-badge err'; expBadge.textContent = t('tp.jwt_expired');
        } else if (typeof pay.nbf === 'number' && pay.nbf > now) {
          expBadge.hidden = false; expBadge.className = 'tp-badge warn'; expBadge.textContent = t('tp.jwt_not_before');
        } else if (typeof pay.exp === 'number') {
          expBadge.hidden = false; expBadge.className = 'tp-badge ok'; expBadge.textContent = t('tp.jwt_active');
        } else {
          expBadge.hidden = true;
        }
      } catch (e) { payEl.textContent = t('tw2.parse_fail', { msg: e.message }); claimsEl.hidden = true; expBadge.hidden = true; }

      await verifySig(tok);
    };

    const runner = createDebouncedRunner(parse, { getText: () => inEl.value });
    inEl.oninput = () => runner.schedule();
    secretEl.oninput = () => runner.schedule();
    keyEncEl.onchange = () => { prefSave('jwt', { keyEnc: keyEncEl.value }); runner.runNow(); };
    document.getElementById('jwtPaste').onclick = () => pasteInto(inEl, () => runner.runNow());
    document.getElementById('jwtClear').onclick = () => { inEl.value = ''; runner.runNow(); };
    document.getElementById('jwtCopyHdr').onclick = () => copy(hdrEl.textContent || '');
    document.getElementById('jwtCopyPay').onclick = () => copy(payEl.textContent || '');
    inEl.focus();
  });
})();
