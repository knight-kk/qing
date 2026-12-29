/* 一键导出 / 导入配置数据弹窗（方案 A · 澎湃精致分区，标准 .rpd 壳内布局，纯令牌） */
window.QDATATRANSFER = (() => {
  const DLG_ID = 'dataTransferDlg';
  const OVL_ID = 'dataTransferOverlay';

  const HIST_MODULES = ['captureHistory', 'restHistory', 'grpcHistory', 'aiHistory'];
  const LARGE_HISTORY_WARN_BYTES = 500 * 1024 * 1024;
  const WARM_POLL_INTERVAL_MS = 1200;
  const WARM_POLL_MAX_ATTEMPTS = 6;
  const CHEV_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

  // 全部字面量 t(...) 供 i18n 静态扫描器识别。
  const CONFIG_GROUPS = [
    {
      key: 'coreConfig',
      label: () => t('datatransfer.grp_core'),
      items: [
        { id: 'core.config', label: () => t('datatransfer.item_core_config') },
        { id: 'core.listui', label: () => t('datatransfer.item_core_listui') },
        { id: 'core.sslproxying', label: () => t('datatransfer.item_core_sslproxying') },
        { id: 'core.tun', label: () => t('datatransfer.item_core_tun') },
        { id: 'core.proto', label: () => t('datatransfer.item_core_proto') },
        { id: 'core.grpc_presets', label: () => t('datatransfer.item_core_grpc_presets') },
      ],
    },
    {
      key: 'rules',
      label: () => t('datatransfer.grp_rules'),
      items: [
        { id: 'rules.rules', label: () => t('datatransfer.item_rules_rules') },
        { id: 'rules.rewrite', label: () => t('datatransfer.item_rules_rewrite') },
        { id: 'rules.breakpoints', label: () => t('datatransfer.item_rules_breakpoints') },
        { id: 'rules.gateway', label: () => t('datatransfer.item_rules_gateway') },
        { id: 'rules.hosts', label: () => t('datatransfer.item_rules_hosts') },
        { id: 'rules.throttle', label: () => t('datatransfer.item_rules_throttle') },
        { id: 'rules.interceptors', label: () => t('datatransfer.item_rules_interceptors') },
        { id: 'rules.reverse_proxy', label: () => t('datatransfer.item_rules_reverse_proxy') },
        { id: 'rules.autohighlight', label: () => t('datatransfer.item_rules_autohighlight') },
        { id: 'rules.ai_rules', label: () => t('datatransfer.item_rules_ai_rules') },
      ],
    },
    {
      key: 'scripts',
      label: () => t('datatransfer.grp_scripts'),
      items: [
        { id: 'scripts.files', label: () => t('datatransfer.item_scripts_files'), showCount: true },
        { id: 'scripts.templates', label: () => t('datatransfer.item_scripts_templates') },
      ],
    },
    {
      key: 'rest',
      label: () => t('datatransfer.grp_rest'),
      items: [
        { id: 'rest.collections', label: () => t('datatransfer.item_rest_collections') },
        { id: 'rest.environments', label: () => t('datatransfer.item_rest_environments') },
        { id: 'rest.workspace', label: () => t('datatransfer.item_rest_workspace') },
        { id: 'rest.cookies', label: () => t('datatransfer.item_rest_cookies'), secret: true },
      ],
    },
    {
      key: 'ai',
      label: () => t('datatransfer.grp_ai'),
      items: [
        { id: 'ai.config', label: () => t('datatransfer.item_ai_config') },
        { id: 'ai.skills', label: () => t('datatransfer.item_ai_skills'), showCount: true },
      ],
    },
  ];

  let mode = 'export'; // 'export' | 'import'
  let busy = false;
  let overview = null;
  let exportSelectedItems = new Set();
  let exportExpandedGroups = new Set();
  let exportSelectedBatches = new Set();
  let exportBatchDrawerOpen = false;
  let exportTargetDir = '';
  let exportTargetDirValid = null; // null | true | false
  let exportActive = false;
  let exportDoneView = false;
  let exportLastSavedPath = '';
  let exportCanceling = false;
  let exportTaskId = '';
  let exportEventSource = null;
  let exportElapsedTimer = null;
  let exportStartTs = 0;
  let exportLastSnap = null;
  let warmPollTimer = null;
  let warmPollAttempts = 0;
  let importPath = '';
  let importZipSize = 0;
  let importMode = 'incremental'; // 'incremental' | 'replace'
  let importActive = false;
  let importCanceling = false;
  let importTaskId = '';
  let importEventSource = null;
  let importElapsedTimer = null;
  let importStartTs = 0;
  let importLastSnap = null;
  let importManifest = null;
  let importAvailMap = {};
  let importSelectedItems = new Set();
  let importExpandedGroups = new Set();
  let importSelectedBatches = new Set();
  let importBatchDrawerOpen = false;
  let importHistSelected = { restHistory: false, grpcHistory: false, aiHistory: false };
  let escUnreg = null;
  let exportLoadTimer = null;
  let conflictEscUnreg = null;
  let conflictActiveResolve = null;

  const $ = (id) => document.getElementById(id);

  function fmtTime(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (_) {
      return '';
    }
  }

  function moduleDisplayName(mod) {
    switch (mod) {
      case 'coreConfig': return t('datatransfer.grp_core');
      case 'rules': return t('datatransfer.grp_rules');
      case 'scripts': return t('datatransfer.grp_scripts');
      case 'rest': return t('datatransfer.grp_rest');
      case 'ai': return t('datatransfer.grp_ai');
      case 'captureHistory': return t('datatransfer.mod_name_cap_hist');
      case 'restHistory': return t('datatransfer.mod_name_rest_hist');
      case 'grpcHistory': return t('datatransfer.mod_name_grpc_hist');
      case 'aiHistory': return t('datatransfer.mod_name_ai_hist');
      case 'manifest': return t('datatransfer.mod_name_manifest');
      default: return '';
    }
  }

  function setHeadBadge(text, isWarn) {
    const el = $('dtHeadBadge');
    if (!el) return;
    if (text) {
      el.textContent = text;
      el.classList.toggle('is-warn', !!isWarn);
      el.hidden = false;
    } else {
      el.textContent = '';
      el.classList.remove('is-warn');
      el.hidden = true;
    }
  }

  function isOpen() {
    const d = $(DLG_ID);
    return !!(d && d.classList.contains('show'));
  }

  function stopWarmPoll() {
    if (warmPollTimer) {
      clearTimeout(warmPollTimer);
      warmPollTimer = null;
    }
    warmPollAttempts = 0;
  }

  function stopExportStream() {
    if (exportEventSource) {
      try { exportEventSource.close(); } catch (_) {}
      exportEventSource = null;
    }
    if (exportElapsedTimer) {
      clearInterval(exportElapsedTimer);
      exportElapsedTimer = null;
    }
  }

  function stopImportStream() {
    if (importEventSource) {
      try { importEventSource.close(); } catch (_) {}
      importEventSource = null;
    }
    if (importElapsedTimer) {
      clearInterval(importElapsedTimer);
      importElapsedTimer = null;
    }
  }

  function closeConflictDlg(result) {
    const ovl = $('dtConflictOverlay');
    const dlg = $('dtConflictDlg');
    if (ovl) ovl.classList.remove('show');
    if (dlg) dlg.classList.remove('show');
    if (conflictEscUnreg) {
      try { conflictEscUnreg(); } catch (_) {}
      conflictEscUnreg = null;
    }
    const r = conflictActiveResolve;
    conflictActiveResolve = null;
    if (r) r(result);
  }

  function closeDlg() {
    stopWarmPoll();
    stopExportStream();
    stopImportStream();
    if (conflictActiveResolve) closeConflictDlg({ canceled: true });
    if (exportLoadTimer) {
      clearTimeout(exportLoadTimer);
      exportLoadTimer = null;
    }
    exportDoneView = false;
    const ovl = $(OVL_ID);
    const dlg = $(DLG_ID);
    if (ovl) ovl.classList.remove('show');
    if (dlg) dlg.classList.remove('show');
    if (escUnreg) {
      try { escUnreg(); } catch (_) {}
      escUnreg = null;
    }
  }

  function showDlg() {
    const ovl = $(OVL_ID);
    const dlg = $(DLG_ID);
    if (ovl) ovl.classList.add('show');
    if (dlg) dlg.classList.add('show');
    if (window.LAYER && typeof window.LAYER.sync === 'function') {
      try { window.LAYER.sync(); } catch (_) {}
    }
    if (window.LAYER && typeof window.LAYER.regEsc === 'function' && !escUnreg) {
      escUnreg = window.LAYER.regEsc(DLG_ID, () => {
        if (!isOpen()) return false;
        if (exportActive) {
          cancelActiveExport();
          return true;
        }
        if (importActive) {
          cancelActiveImport();
          return true;
        }
        if (!busy) {
          closeDlg();
          return true;
        }
        return false;
      }, 65);
    }
  }

  function setBusy(flag, label) {
    busy = flag;
    const okBtn = $('dtOkBtn');
    const cancelBtn = $('dtCancelBtn');
    if (okBtn) {
      setBtnDisabled(okBtn, flag);
      if (label) okBtn.textContent = label;
    }
    if (cancelBtn) setBtnDisabled(cancelBtn, flag);
  }

  function isSecretsIncluded() {
    return !!($('dtExpSecrets') && $('dtExpSecrets').checked);
  }

  function getItemStatus(availMap, id) {
    const st = availMap && availMap[id];
    if (!st) return { available: false, count: 0 };
    return { available: !!st.available, count: st.count || 0 };
  }

  function isItemExcludedBySecret(it, secretGate) {
    return !!(secretGate && it && it.secret && !isSecretsIncluded());
  }

  function isItemSelectable(availMap, it, secretGate) {
    return getItemStatus(availMap, it.id).available && !isItemExcludedBySecret(it, secretGate);
  }

  function countEffectiveAvailItems(availMap, secretGate) {
    let total = 0;
    for (const grp of CONFIG_GROUPS) {
      for (const it of grp.items) {
        if (isItemSelectable(availMap, it, secretGate)) total++;
      }
    }
    return total;
  }

  function getEffectiveExportItems() {
    const availMap = (overview && overview.items) || {};
    const out = [];
    for (const grp of CONFIG_GROUPS) {
      for (const it of grp.items) {
        if (exportSelectedItems.has(it.id) && isItemSelectable(availMap, it, true)) {
          out.push(it.id);
        }
      }
    }
    return out;
  }

  function getExportOtherHistSelectedCount() {
    let n = 0;
    ['dtExpRestHist', 'dtExpGrpcHist', 'dtExpAiHist'].forEach((id) => {
      const el = $(id);
      if (el && !el.disabled && el.checked) n++;
    });
    return n;
  }

  function buildSelectionParts(cfgCount, capBatchCount, otherHistCount) {
    const parts = [];
    if (cfgCount > 0) parts.push(t('datatransfer.summary_cfg', { n: cfgCount }));
    if (capBatchCount > 0) parts.push(t('datatransfer.summary_batches', { n: capBatchCount }));
    if (otherHistCount > 0) parts.push(t('datatransfer.summary_other_hist', { n: otherHistCount }));
    return parts;
  }

  function setFootSummary(text) {
    const el = $('dtFootSummary');
    if (el) el.textContent = text || '';
  }

  function resetFootButtonsForEdit(isExport) {
    const okBtn = $('dtOkBtn');
    const cancelBtn = $('dtCancelBtn');
    const copyBtn = $('dtCopyPathBtn');
    const revealBtn = $('dtRevealBtn');
    if (copyBtn) copyBtn.hidden = true;
    if (revealBtn) revealBtn.hidden = true;
    if (okBtn) {
      okBtn.hidden = false;
      okBtn.textContent = isExport ? t('datatransfer.btn_export') : t('datatransfer.btn_import_start');
    }
    if (cancelBtn) {
      setBtnDisabled(cancelBtn, false);
      cancelBtn.textContent = t('common.cancel');
    }
  }

  function syncGroupHeader(grpEl, grp, availMap, selectedSet, unavailText, secretGate) {
    const grpChk = grpEl.querySelector('.dt-grp-chk');
    const metaEl = grpEl.querySelector('.dt-group-meta');
    const lblEl = grpEl.querySelector('.dt-group-lbl');
    let availCount = 0;
    let selCount = 0;
    for (const it of grp.items) {
      if (!isItemSelectable(availMap, it, secretGate)) continue;
      availCount++;
      if (selectedSet.has(it.id)) selCount++;
    }
    if (grpChk) {
      grpChk.disabled = availCount === 0;
      grpChk.checked = availCount > 0 && selCount === availCount;
      grpChk.indeterminate = selCount > 0 && selCount < availCount;
    }
    if (lblEl) lblEl.classList.toggle('is-disabled', availCount === 0);
    if (metaEl) metaEl.textContent = availCount === 0 ? unavailText : `${selCount}/${availCount}`;
  }

  function renderConfigTree(hostEl, availMap, selectedSet, expandedSet, unavailText, onChange, secretGate) {
    if (!hostEl) return;
    const secExcludedText = secretGate ? t('datatransfer.secrets_excluded') : '';
    const expAria = t('datatransfer.expand_toggle');
    hostEl.innerHTML = CONFIG_GROUPS.map((grp) => {
      const open = expandedSet.has(grp.key);
      const childrenHtml = grp.items.map((it) => {
        const st = getItemStatus(availMap, it.id);
        const secOff = st.available && isItemExcludedBySecret(it, secretGate);
        const selectable = st.available && !secOff;
        const checked = selectable && selectedSet.has(it.id) ? ' checked' : '';
        const dis = selectable ? '' : ' disabled';
        const cntText = it.showCount && st.available && st.count > 0 ? ` (${st.count})` : '';
        let note = '';
        if (!st.available) note = ` <span class="dt-muted">(${qEsc(unavailText)})</span>`;
        else if (secOff) note = ` <span class="dt-muted">(${qEsc(secExcludedText)})</span>`;
        return `<label class="dt-child-row${selectable ? '' : ' is-disabled'}">
          <input type="checkbox" class="dt-item-chk" data-grp="${qEsc(grp.key)}" data-item="${qEsc(it.id)}"${checked}${dis}>
          <span>${qEsc(it.label())}${qEsc(cntText)}${note}</span>
        </label>`;
      }).join('');
      return `<div class="dt-group${open ? ' is-open' : ''}" data-grp="${qEsc(grp.key)}">
        <div class="dt-group-head">
          <button type="button" class="dt-exp-btn" data-grp="${qEsc(grp.key)}" aria-expanded="${open ? 'true' : 'false'}" aria-label="${qEsc(expAria)}">${CHEV_SVG}</button>
          <label class="dt-group-lbl">
            <input type="checkbox" class="dt-grp-chk" data-grp="${qEsc(grp.key)}">
            <span>${qEsc(grp.label())}</span>
          </label>
          <span class="dt-group-meta"></span>
        </div>
        <div class="dt-group-children"${open ? '' : ' hidden'}>${childrenHtml}</div>
      </div>`;
    }).join('');

    CONFIG_GROUPS.forEach((grp) => {
      const grpEl = hostEl.querySelector(`.dt-group[data-grp="${grp.key}"]`);
      if (!grpEl) return;
      syncGroupHeader(grpEl, grp, availMap, selectedSet, unavailText, secretGate);

      const expBtn = grpEl.querySelector('.dt-exp-btn');
      const childWrap = grpEl.querySelector('.dt-group-children');
      if (expBtn && childWrap) {
        expBtn.addEventListener('click', (e) => {
          e.preventDefault();
          const nowOpen = !expandedSet.has(grp.key);
          if (nowOpen) expandedSet.add(grp.key);
          else expandedSet.delete(grp.key);
          grpEl.classList.toggle('is-open', nowOpen);
          expBtn.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
          childWrap.hidden = !nowOpen;
        });
      }

      const grpChk = grpEl.querySelector('.dt-grp-chk');
      if (grpChk) {
        grpChk.addEventListener('change', () => {
          const check = !!grpChk.checked;
          grp.items.forEach((it) => {
            if (!isItemSelectable(availMap, it, secretGate)) return;
            if (check) selectedSet.add(it.id);
            else selectedSet.delete(it.id);
            const itemChk = grpEl.querySelector(`.dt-item-chk[data-item="${it.id}"]`);
            if (itemChk && !itemChk.disabled) itemChk.checked = check;
          });
          syncGroupHeader(grpEl, grp, availMap, selectedSet, unavailText, secretGate);
          onChange();
        });
      }

      grpEl.querySelectorAll('.dt-item-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const id = chk.dataset.item;
          if (chk.checked) selectedSet.add(id);
          else selectedSet.delete(id);
          syncGroupHeader(grpEl, grp, availMap, selectedSet, unavailText, secretGate);
          onChange();
        });
      });
    });
  }

  function renderExportDirUI() {
    const pathEl = $('dtExportDirPath');
    const warnEl = $('dtExportDirWarn');
    if (pathEl) {
      if (exportTargetDir) {
        pathEl.textContent = exportTargetDir;
        pathEl.title = exportTargetDir;
        pathEl.classList.remove('is-empty');
      } else {
        pathEl.textContent = t('datatransfer.save_dir_unset');
        pathEl.removeAttribute('title');
        pathEl.classList.add('is-empty');
      }
    }
    if (warnEl) {
      warnEl.hidden = !(exportTargetDir && exportTargetDirValid === false);
    }
  }

  async function pickExportDir() {
    const chgBtn = $('dtExportChangeDir');
    if (chgBtn) setBtnDisabled(chgBtn, true);
    try {
      const pickRes = await coreFetch('/api/pickdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: t('datatransfer.pick_export_dir'),
          initial: exportTargetDir || (typeof qingSavedir === 'function' ? qingSavedir() : ''),
        }),
      });
      if (pickRes.status === 501) {
        toast(t('io.export_desktop_only'));
        return '';
      }
      let pickData = null;
      try { pickData = await pickRes.json(); } catch (_) {}
      if (!pickRes.ok) {
        throw new Error((pickData && pickData.error) || pickRes.statusText);
      }
      if (!pickData || pickData.canceled || !pickData.path) {
        return '';
      }
      exportTargetDir = pickData.path;
      exportTargetDirValid = true;
      if (typeof qingSetSavedir === 'function') qingSetSavedir(exportTargetDir);
      renderExportDirUI();
      return exportTargetDir;
    } catch (err) {
      toastError(t('datatransfer.export_fail', { err: coreErrText(err) }), err);
      return '';
    } finally {
      if (chgBtn) setBtnDisabled(chgBtn, false);
    }
  }

  function updateExportCfgSummary() {
    const sumEl = $('dtExportCfgSummary');
    if (!sumEl) return;
    if (!overview) {
      sumEl.textContent = '';
      return;
    }
    const availMap = overview.items || {};
    sumEl.textContent = `${getEffectiveExportItems().length}/${countEffectiveAvailItems(availMap, true)}`;
  }

  function updateExportOkState() {
    if (mode !== 'export' || exportDoneView) return;
    const okBtn = $('dtOkBtn');
    const cfgCount = overview ? getEffectiveExportItems().length : 0;
    const capBatchCount = exportSelectedBatches.size;
    const otherHistCount = getExportOtherHistSelectedCount();

    let totalHistBytes = 0;
    const allBatches = (overview && overview.historyBatches) || [];
    for (const b of allBatches) {
      if (exportSelectedBatches.has(b.id)) totalHistBytes += (b.sizeBytes || 0);
    }
    const parts = buildSelectionParts(cfgCount, capBatchCount, otherHistCount);
    if (!overview) {
      setFootSummary('');
    } else if (!parts.length) {
      setFootSummary(t('datatransfer.empty_selection'));
    } else if (totalHistBytes > 0) {
      setFootSummary(t('datatransfer.summary_export_size', {
        items: parts.join(' · '),
        size: qFmtBytes(totalHistBytes),
      }));
    } else {
      setFootSummary(t('datatransfer.summary_export', {
        items: parts.join(' · '),
      }));
    }

    if (!okBtn) return;
    if (!overview || busy || exportActive) {
      setBtnDisabled(okBtn, true);
      return;
    }
    setBtnDisabled(okBtn, !(cfgCount > 0 || capBatchCount > 0 || otherHistCount > 0));
  }

  // 与历史记录面板 / 列表页签保持同一命名真源：优先用户自定义名，否则按 startedAt 格式化为 MM-DD HH:MM:SS。
  function batchDisplayName(b) {
    if (!b) return '';
    const custom = String(b.name || '').trim();
    if (custom) return custom;
    if (b.startedAt) {
      if (typeof histBatchName === 'function') return histBatchName(b);
      if (typeof fmtBatchLabel === 'function') return fmtBatchLabel(b);
      const d = new Date(b.startedAt);
      if (!Number.isNaN(d.getTime())) {
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      }
    }
    return String(b.id || '');
  }

  function getFilteredExportBatches() {
    const all = (overview && overview.historyBatches) || [];
    const q = (($('dtExportBatchSearch') && $('dtExportBatchSearch').value) || '').trim().toLowerCase();
    if (!q) return all;
    return all.filter((b) => (batchDisplayName(b) + ' ' + fmtTime(b.startedAt) + ' ' + (b.name || '') + ' ' + b.id).toLowerCase().includes(q));
  }

  function syncExportHistoryMeta() {
    const c = (overview && overview.counts) || {};
    const allBatches = (overview && overview.historyBatches) || [];
    const applyRow = (chkId, rowId, metaId, count, metaText) => {
      const chk = $(chkId);
      const row = $(rowId);
      const meta = $(metaId);
      const dis = !count || count <= 0;
      if (chk) {
        chk.disabled = dis;
        if (dis) chk.checked = false;
      }
      if (row) row.classList.toggle('is-disabled', dis);
      if (meta) meta.textContent = dis ? t('datatransfer.no_data') : metaText;
    };
    applyRow('dtExpCapHist', 'dtExpCapHistRow', 'dtExpCapHistMeta', allBatches.length, t('datatransfer.cap_hist_count', { n: allBatches.length }));
    applyRow('dtExpRestHist', 'dtExpRestHistRow', 'dtExpRestHistMeta', c.restHistory || 0, t('datatransfer.count_flows_unit', { n: c.restHistory || 0 }));
    applyRow('dtExpGrpcHist', 'dtExpGrpcHistRow', 'dtExpGrpcHistMeta', c.grpcHistory || 0, t('datatransfer.count_flows_unit', { n: c.grpcHistory || 0 }));
    applyRow('dtExpAiHist', 'dtExpAiHistRow', 'dtExpAiHistMeta', c.aiHistory || 0, t('datatransfer.count_items_unit', { n: c.aiHistory || 0 }));
  }

  function updateExportSummary() {
    const all = (overview && overview.historyBatches) || [];
    const capChk = $('dtExpCapHist');
    const capSub = $('dtExportCapSub');
    const listWrap = $('dtExportBatchList');
    const toggleBtn = $('dtExportToggleBatches');
    const countEl = $('dtExportBatchSummary');
    const histSumEl = $('dtExportHistSummary');
    const warnEl = $('dtExportSizeWarn');

    const selCount = exportSelectedBatches.size;
    if (capChk) {
      if (!all.length) {
        capChk.checked = false;
        capChk.indeterminate = false;
        capChk.disabled = true;
      } else {
        capChk.disabled = false;
        capChk.checked = selCount === all.length;
        capChk.indeterminate = selCount > 0 && selCount < all.length;
      }
    }

    if (capSub) capSub.hidden = !(selCount > 0 || exportBatchDrawerOpen);
    if (listWrap) listWrap.hidden = !exportBatchDrawerOpen;
    if (toggleBtn) {
      toggleBtn.textContent = exportBatchDrawerOpen
        ? t('datatransfer.btn_hide_batches')
        : t('datatransfer.btn_pick_batches');
    }

    let totalBytes = 0;
    for (const b of all) {
      if (exportSelectedBatches.has(b.id)) totalBytes += (b.sizeBytes || 0);
    }
    if (countEl) {
      countEl.textContent = totalBytes > 0
        ? t('datatransfer.batch_selected', { sel: selCount, total: all.length, size: qFmtBytes(totalBytes) })
        : t('datatransfer.batch_selected_plain', { sel: selCount, total: all.length });
    }
    if (histSumEl) {
      histSumEl.textContent = totalBytes > 0 ? qFmtBytes(totalBytes) : t('datatransfer.hist_optional');
    }
    if (warnEl) {
      if (totalBytes > LARGE_HISTORY_WARN_BYTES) {
        warnEl.textContent = t('datatransfer.size_warn_large', { size: qFmtBytes(totalBytes) });
        warnEl.hidden = false;
      } else {
        warnEl.hidden = true;
      }
    }
    updateExportOkState();
  }

  function renderExportBatchRows() {
    const host = $('dtExportBatchRows');
    if (!host) return;
    const all = (overview && overview.historyBatches) || [];
    const rows = getFilteredExportBatches();
    if (!all.length) {
      host.innerHTML = `<div class="dt-empty">${qEsc(t('datatransfer.empty_batches'))}</div>`;
      updateExportSummary();
      return;
    }
    if (!rows.length) {
      host.innerHTML = `<div class="dt-empty">${qEsc(t('datatransfer.no_match_batches'))}</div>`;
      updateExportSummary();
      return;
    }
    host.innerHTML = rows.map((b) => {
      const checked = exportSelectedBatches.has(b.id) ? ' checked' : '';
      const name = batchDisplayName(b);
      const sizePart = b.sizeBytes > 0 ? ` · ${qFmtBytes(b.sizeBytes)}` : '';
      const meta = `${fmtTime(b.startedAt)} · ${b.count || 0} ${t('datatransfer.unit_flows')}${sizePart}`;
      return `<label class="dt-batch-row">
        <input type="checkbox" class="dt-exp-batch-chk" data-bid="${qEsc(b.id)}"${checked}>
        <span class="dt-batch-main">
          <span class="dt-batch-name">${qEsc(name)}</span>
          <span class="dt-batch-meta">${qEsc(meta)}</span>
        </span>
      </label>`;
    }).join('');
    host.querySelectorAll('.dt-exp-batch-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.bid;
        if (chk.checked) exportSelectedBatches.add(id);
        else exportSelectedBatches.delete(id);
        updateExportSummary();
      });
    });
    updateExportSummary();
  }

  function scheduleWarmSizeRefresh() {
    stopWarmPoll();
    const tick = () => {
      if (!isOpen() || mode !== 'export' || exportActive || exportDoneView || !overview) {
        stopWarmPoll();
        return;
      }
      if (warmPollAttempts >= WARM_POLL_MAX_ATTEMPTS) {
        stopWarmPoll();
        return;
      }
      warmPollAttempts++;
      warmPollTimer = setTimeout(async () => {
        warmPollTimer = null;
        if (!isOpen() || mode !== 'export' || exportActive || exportDoneView || !overview) return;
        try {
          const res = await coreFetch('/api/data-transfer/overview');
          if (!res.ok) return;
          const data = await res.json();
          if (!isOpen() || mode !== 'export' || exportActive || exportDoneView || !overview) return;
          const fresh = data.historyBatches || [];
          const sizeById = new Map();
          for (const fb of fresh) {
            if (fb && fb.id && fb.sizeBytes > 0) sizeById.set(fb.id, fb.sizeBytes);
          }
          let changed = false;
          for (const b of (overview.historyBatches || [])) {
            const sz = sizeById.get(b.id);
            if (sz && b.sizeBytes !== sz) {
              b.sizeBytes = sz;
              changed = true;
            }
          }
          if (changed) renderExportBatchRows();
          if (data.warmingSizes) tick();
          else stopWarmPoll();
        } catch (_) {
          stopWarmPoll();
        }
      }, WARM_POLL_INTERVAL_MS);
    };
    tick();
  }

  function getImportSelectableBatches() {
    const all = (importManifest && importManifest.historyBatches) || [];
    if (importMode === 'replace') return all.slice();
    return all.filter((b) => !b.alreadyExists);
  }

  function syncImportModeUI() {
    const isReplace = importMode === 'replace';
    const seg = $('dtImportModeSeg');
    if (seg) {
      seg.querySelectorAll('.dt-mode-btn').forEach((btn) => {
        const active = btn.dataset.mode === importMode;
        btn.classList.toggle('is-active', active);
        btn.classList.toggle('is-warn', active && isReplace);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    const desc = $('dtImportModeDesc');
    if (desc) {
      desc.textContent = isReplace
        ? t('datatransfer.mode_desc_replace')
        : t('datatransfer.mode_desc_incremental');
      desc.classList.toggle('is-warn', isReplace);
    }
    const keepNote = $('dtImportKeepNote');
    if (keepNote) {
      keepNote.textContent = isReplace
        ? t('datatransfer.import_keep_note_replace')
        : t('datatransfer.import_keep_note');
    }
    if (mode === 'import' && !importActive) {
      setHeadBadge(
        isReplace ? t('datatransfer.badge_replace') : t('datatransfer.badge_merge'),
        isReplace,
      );
    }
  }

  function setImportMode(nextMode) {
    const normalized = nextMode === 'replace' ? 'replace' : 'incremental';
    if (importMode === normalized) {
      syncImportModeUI();
      return;
    }
    importMode = normalized;
    syncImportModeUI();
    if (importManifest) {
      const selectable = getImportSelectableBatches();
      const allowedIds = new Set(selectable.map((b) => b.id));
      if (importMode === 'replace') {
        importSelectedBatches = new Set(selectable.map((b) => b.id));
      } else {
        for (const id of Array.from(importSelectedBatches)) {
          if (!allowedIds.has(id)) importSelectedBatches.delete(id);
        }
      }
      renderImportHistSection();
    }
    updateImportOkState();
  }

  function updateImportCfgSummary() {
    const el = $('dtImportCfgSummary');
    if (!el) return;
    if (!importManifest) {
      el.textContent = '';
      return;
    }
    el.textContent = `${importSelectedItems.size}/${countEffectiveAvailItems(importAvailMap, false)}`;
  }

  function updateImportOkState() {
    if (mode !== 'import') return;
    updateImportCfgSummary();
    const okBtn = $('dtOkBtn');
    const cfgCount = importSelectedItems.size;
    const capBatchCount = importSelectedBatches.size;
    let otherHistCount = 0;
    let histBytes = 0;
    const selSet = new Set(importSelectedBatches);
    for (const b of ((importManifest && importManifest.historyBatches) || [])) {
      const eligible = importMode === 'replace' || !b.alreadyExists;
      if (eligible && selSet.has(b.id)) histBytes += (b.sizeBytes || 0);
    }
    ['restHistory', 'grpcHistory', 'aiHistory'].forEach((k) => {
      if (importManifest && importManifest.modules && importManifest.modules[k] && importHistSelected[k]) {
        otherHistCount++;
      }
    });
    const histSumEl = $('dtImportHistSummary');
    if (histSumEl) {
      histSumEl.textContent = histBytes > 0 ? qFmtBytes(histBytes) : t('datatransfer.hist_optional');
    }
    const parts = buildSelectionParts(cfgCount, capBatchCount, otherHistCount);
    if (!importManifest) {
      setFootSummary('');
    } else if (!parts.length) {
      setFootSummary(t('datatransfer.summary_import_empty'));
    } else if (importMode === 'replace') {
      setFootSummary(t('datatransfer.import_summary_replace_mode', { items: parts.join(' · ') }));
    } else {
      setFootSummary(t('datatransfer.summary_import', { items: parts.join(' · ') }));
    }
    if (!okBtn) return;
    if (!importManifest || busy || importActive) {
      setBtnDisabled(okBtn, true);
      return;
    }
    setBtnDisabled(okBtn, !(cfgCount > 0 || capBatchCount > 0 || otherHistCount > 0));
  }

  function buildImportAvailMap(manifest) {
    const map = {};
    const items = (manifest && manifest.items) || [];
    const set = new Set(items);
    const counts = (manifest && manifest.counts) || {};
    for (const grp of CONFIG_GROUPS) {
      for (const it of grp.items) {
        const avail = set.has(it.id);
        let cnt = avail ? 1 : 0;
        if (it.id === 'scripts.files') cnt = counts.scriptFiles || 0;
        else if (it.id === 'ai.skills') cnt = counts.skillFiles || 0;
        map[it.id] = { available: avail, count: cnt };
      }
    }
    return map;
  }

  function renderImportHistSection() {
    const host = $('dtImportHistModules');
    if (!host || !importManifest) return;
    const m = importManifest;
    const allBatches = m.historyBatches || [];
    const selectableBatches = getImportSelectableBatches();
    const capAvail = selectableBatches.length > 0;
    const capSelCount = importSelectedBatches.size;
    const capChecked = capAvail && capSelCount === selectableBatches.length;
    const capIndet = capSelCount > 0 && capSelCount < selectableBatches.length;
    let capBytes = 0;
    for (const b of selectableBatches) {
      if (importSelectedBatches.has(b.id)) capBytes += (b.sizeBytes || 0);
    }
    const capMeta = !allBatches.length
      ? t('datatransfer.no_data')
      : (!capAvail ? t('datatransfer.all_exists') : t('datatransfer.cap_hist_count', { n: selectableBatches.length }));

    const batchSummaryText = capBytes > 0
      ? t('datatransfer.batch_selected', { sel: capSelCount, total: selectableBatches.length, size: qFmtBytes(capBytes) })
      : t('datatransfer.batch_selected_plain', { sel: capSelCount, total: selectableBatches.length });

    const batchRowsHtml = allBatches.map((b) => {
      const exists = !!b.alreadyExists;
      const locked = exists && importMode !== 'replace';
      const checked = !locked && importSelectedBatches.has(b.id) ? ' checked' : '';
      const dis = locked ? ' disabled' : '';
      const name = batchDisplayName(b);
      const sizePart = b.sizeBytes > 0 ? ` · ${qFmtBytes(b.sizeBytes)}` : '';
      const suffix = exists
        ? ` · ${importMode === 'replace' ? t('datatransfer.batch_exists_replace') : t('datatransfer.batch_exists')}`
        : '';
      const meta = `${fmtTime(b.startedAt)} · ${b.count || 0} ${t('datatransfer.unit_flows')}${sizePart}${suffix}`;
      return `<label class="dt-batch-row${locked ? ' is-disabled' : ''}">
        <input type="checkbox" class="dt-imp-batch-chk" data-bid="${qEsc(b.id)}"${checked}${dis}>
        <span class="dt-batch-main">
          <span class="dt-batch-name">${qEsc(name)}</span>
          <span class="dt-batch-meta">${qEsc(meta)}</span>
        </span>
      </label>`;
    }).join('');

    const capSubHtml = (capSelCount > 0 || importBatchDrawerOpen) && allBatches.length > 0
      ? `<div class="dt-cap-sub">
          <span class="dt-batch-summary">${qEsc(batchSummaryText)}</span>
          <button class="btn ghost sm dt-link-btn" id="dtImportToggleBatches" type="button">${qEsc(importBatchDrawerOpen ? t('datatransfer.btn_hide_batches') : t('datatransfer.btn_pick_batches'))}</button>
        </div>`
      : '';

    const capDrawerHtml = importBatchDrawerOpen && allBatches.length > 0
      ? `<div class="dt-cap-drawer"><div class="dt-batch-rows">${batchRowsHtml}</div></div>`
      : '';

    const otherSpecs = [
      { key: 'restHistory', title: t('datatransfer.rest_hist_title'), count: (m.counts && m.counts.restHistory) || 0, unitKey: 'datatransfer.count_flows_unit' },
      { key: 'grpcHistory', title: t('datatransfer.grpc_hist_title'), count: (m.counts && m.counts.grpcHistory) || 0, unitKey: 'datatransfer.count_flows_unit' },
      { key: 'aiHistory', title: t('datatransfer.ai_hist_title'), count: (m.counts && m.counts.aiHistory) || 0, unitKey: 'datatransfer.count_items_unit' },
    ];
    const otherHtml = otherSpecs.map((sp) => {
      const avail = !!(m.modules && m.modules[sp.key]) && sp.count > 0;
      const dis = avail ? '' : ' disabled';
      const chk = avail && importHistSelected[sp.key] ? ' checked' : '';
      const meta = avail ? t(sp.unitKey, { n: sp.count }) : t('datatransfer.not_in_bundle');
      return `<div class="dt-hist-item">
        <label class="dt-hist-main${avail ? '' : ' is-disabled'}">
          <input type="checkbox" class="dt-imp-other-chk" data-mod="${sp.key}"${chk}${dis}>
          <span class="dt-hist-name">${qEsc(sp.title)}</span>
          <span class="dt-hist-meta">${qEsc(meta)}</span>
        </label>
      </div>`;
    }).join('');

    host.innerHTML = `<div class="dt-hist-item">
        <label class="dt-hist-main${capAvail ? '' : ' is-disabled'}">
          <input type="checkbox" id="dtImpCapParent"${capChecked ? ' checked' : ''}${capAvail ? '' : ' disabled'}>
          <span class="dt-hist-name">${qEsc(t('datatransfer.cap_hist_title'))}</span>
          <span class="dt-hist-meta">${qEsc(capMeta)}</span>
        </label>
        ${capSubHtml}
        ${capDrawerHtml}
      </div>
      ${otherHtml}`;

    const capParent = $('dtImpCapParent');
    if (capParent) {
      capParent.indeterminate = capIndet;
      capParent.addEventListener('change', () => {
        if (capParent.checked) {
          importSelectedBatches = new Set(selectableBatches.map((b) => b.id));
          importBatchDrawerOpen = false;
        } else {
          importSelectedBatches.clear();
          importBatchDrawerOpen = false;
        }
        renderImportHistSection();
        updateImportOkState();
      });
    }
    const toggleBtn = $('dtImportToggleBatches');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        importBatchDrawerOpen = !importBatchDrawerOpen;
        renderImportHistSection();
      });
    }
    host.querySelectorAll('.dt-imp-batch-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.bid;
        if (chk.checked) importSelectedBatches.add(id);
        else importSelectedBatches.delete(id);
        renderImportHistSection();
        updateImportOkState();
      });
    });
    host.querySelectorAll('.dt-imp-other-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        importHistSelected[chk.dataset.mod] = !!chk.checked;
        updateImportOkState();
      });
    });
  }

  function renderImportManifest() {
    const area = $('dtImportPreview');
    const metaEl = $('dtImportMeta');
    if (!area) return;
    if (!importManifest) {
      area.hidden = true;
      if (metaEl) {
        metaEl.textContent = '';
        metaEl.hidden = true;
      }
      updateImportOkState();
      return;
    }
    area.hidden = false;
    const m = importManifest;
    if (metaEl) {
      const parts = [];
      if (m.exportedAt) parts.push(fmtTime(Date.parse(m.exportedAt)) || m.exportedAt);
      if (m.appVersion) parts.push(`v${m.appVersion}`);
      if (m.platform) parts.push(m.platform);
      parts.push(m.includeSecrets ? t('datatransfer.secrets_yes') : t('datatransfer.secrets_no'));
      metaEl.textContent = parts.join(' · ');
      metaEl.hidden = false;
    }

    importAvailMap = buildImportAvailMap(m);
    importSelectedItems = new Set();
    importExpandedGroups.clear();
    importBatchDrawerOpen = false;
    for (const grp of CONFIG_GROUPS) {
      for (const it of grp.items) {
        if (getItemStatus(importAvailMap, it.id).available) importSelectedItems.add(it.id);
      }
    }
    renderConfigTree(
      $('dtImportTree'),
      importAvailMap,
      importSelectedItems,
      importExpandedGroups,
      t('datatransfer.not_in_bundle'),
      updateImportOkState,
      false,
    );

    importHistSelected = {
      restHistory: !!(m.modules && m.modules.restHistory && m.counts && m.counts.restHistory > 0),
      grpcHistory: !!(m.modules && m.modules.grpcHistory && m.counts && m.counts.grpcHistory > 0),
      aiHistory: !!(m.modules && m.modules.aiHistory && m.counts && m.counts.aiHistory > 0),
    };
    importSelectedBatches = new Set();
    for (const b of getImportSelectableBatches()) {
      importSelectedBatches.add(b.id);
    }
    renderImportHistSection();
    updateImportOkState();
  }

  async function pickImportZipFile() {
    if (busy || importActive) return;
    try {
      const pickRes = await coreFetch('/api/pickfile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: t('datatransfer.pick_import_file'),
          initial: typeof qingSavedir === 'function' ? qingSavedir() : '',
          exts: ['zip'],
        }),
      });
      if (pickRes.status === 501) {
        toast(t('datatransfer.import_desktop_only'));
        return;
      }
      let pickData = null;
      try { pickData = await pickRes.json(); } catch (_) {}
      if (!pickRes.ok) {
        throw new Error((pickData && pickData.error) || pickRes.statusText);
      }
      if (!pickData || pickData.canceled || !pickData.path) return;
      await inspectLocalPath(pickData.path, 0);
    } catch (err) {
      toastError(t('datatransfer.inspect_fail', { err: coreErrText(err) }), err);
    }
  }

  async function inspectLocalPath(localPath, hintSize) {
    importPath = String(localPath || '').trim();
    importZipSize = hintSize || 0;
    importManifest = null;
    const baseName = importPath ? importPath.split(/[\\/]/).pop() : '';
    const nameEl = $('dtImportFileName');
    if (nameEl) {
      nameEl.textContent = baseName
        ? (importZipSize > 0 ? `${baseName} (${qFmtBytes(importZipSize)})` : baseName)
        : t('datatransfer.pick_hint');
    }
    renderImportManifest();
    if (!importPath) return;
    setBusy(true, t('datatransfer.inspecting'));
    try {
      const res = await coreFetch('/api/data-transfer/import/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: importPath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      importPath = data.path || importPath;
      importZipSize = data.zipSize || importZipSize;
      if (nameEl) {
        const shownName = data.filename || baseName;
        nameEl.textContent = importZipSize > 0 ? `${shownName} (${qFmtBytes(importZipSize)})` : shownName;
      }
      importManifest = data.manifest || null;
      renderImportManifest();
    } catch (err) {
      importPath = '';
      importZipSize = 0;
      importManifest = null;
      if (nameEl) nameEl.textContent = t('datatransfer.pick_hint');
      renderImportManifest();
      toastError(t('datatransfer.inspect_fail', { err: coreErrText(err) }), err);
    } finally {
      setBusy(false, t('datatransfer.btn_import_start'));
      updateImportOkState();
    }
  }

  async function handleImportDropFiles(files) {
    if (busy || importActive) return;
    const list = Array.from(files || []);
    if (!list.length) return;
    const f = list[0];
    const name = String((f && f.name) || '');
    if (!name.toLowerCase().endsWith('.zip')) {
      toast(t('datatransfer.drop_zip_only', { name }));
      return;
    }
    if (typeof resolveDroppedFilePaths === 'function') {
      const paths = await resolveDroppedFilePaths([f]);
      if (Array.isArray(paths) && paths.length && paths[0]) {
        await inspectLocalPath(paths[0], f.size || 0);
        return;
      }
    }
    toast(window.__nativeDialogs ? t('datatransfer.drop_path_unavailable') : t('datatransfer.import_desktop_only'));
  }

  function renderExportProgress(ev) {
    exportLastSnap = ev;
    const stageEl = $('dtProgStage');
    const pctEl = $('dtProgPct');
    const barEl = $('dtProgBar');
    const filesEl = $('dtProgFiles');
    const bytesEl = $('dtProgBytes');
    const speedEl = $('dtProgSpeed');
    const elapsedEl = $('dtProgElapsed');
    const modEl = $('dtProgModule');
    const destEl = $('dtProgDest');

    if (stageEl) {
      if (exportCanceling) stageEl.textContent = t('datatransfer.canceling');
      else if (ev.status === 'packing') stageEl.textContent = t('datatransfer.stage_packing');
      else if (ev.status === 'finalizing' || ev.status === 'done') stageEl.textContent = t('datatransfer.stage_finalizing');
      else stageEl.textContent = t('datatransfer.stage_scanning');
    }

    const isIndet = typeof ev.percent !== 'number' || ev.percent < 0;
    if (barEl) {
      if (isIndet) {
        barEl.removeAttribute('value');
        barEl.classList.add('is-indet');
      } else {
        barEl.classList.remove('is-indet');
        barEl.value = Math.max(0, Math.min(100, Math.round(ev.percent)));
      }
    }
    if (pctEl) {
      pctEl.textContent = isIndet ? '' : `${Math.max(0, Math.min(100, Math.round(ev.percent)))}%`;
    }

    if (ev.status === 'scanning' || isIndet) {
      if (filesEl) {
        filesEl.textContent = t('datatransfer.prog_scan_found', {
          files: ev.totalFiles || 0,
          size: qFmtBytes(ev.totalBytes || 0),
        });
      }
      if (bytesEl) bytesEl.textContent = '';
      if (speedEl) speedEl.textContent = '';
    } else {
      if (filesEl) {
        filesEl.textContent = t('datatransfer.prog_files', {
          done: ev.doneFiles || 0,
          total: ev.totalFiles || 0,
        });
      }
      if (bytesEl) {
        bytesEl.textContent = ev.totalBytes > 0
          ? `${qFmtBytes(ev.doneBytes || 0)} / ${qFmtBytes(ev.totalBytes)}`
          : '';
      }
      if (speedEl) {
        speedEl.textContent = ev.bytesPerSec > 0
          ? t('datatransfer.prog_speed', { speed: qFmtBytes(ev.bytesPerSec) })
          : '';
      }
    }

    const elapsedMs = Math.max(ev.elapsedMs || 0, exportStartTs ? (Date.now() - exportStartTs) : 0);
    if (elapsedEl) {
      elapsedEl.textContent = t('datatransfer.prog_elapsed', { time: qFmtDuration(elapsedMs) });
    }
    if (modEl) {
      const mname = moduleDisplayName(ev.module);
      modEl.textContent = mname ? t('datatransfer.prog_current', { mod: mname }) : '';
    }
    if (destEl) {
      destEl.textContent = ev.dir || exportTargetDir || '';
    }
  }

  function enterExportProgressView(taskId, dir) {
    stopWarmPoll();
    exportActive = true;
    exportDoneView = false;
    exportCanceling = false;
    exportTaskId = taskId;
    exportStartTs = Date.now();
    exportLastSnap = null;
    setHeadBadge(t('datatransfer.badge_in_progress'));
    if ($('dtExportPane')) $('dtExportPane').hidden = true;
    if ($('dtExportDonePane')) $('dtExportDonePane').hidden = true;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = false;
    const okBtn = $('dtOkBtn');
    const cancelBtn = $('dtCancelBtn');
    const copyBtn = $('dtCopyPathBtn');
    const revealBtn = $('dtRevealBtn');
    const closeBtn = $('dtCloseBtn');
    if (okBtn) okBtn.hidden = true;
    if (copyBtn) copyBtn.hidden = true;
    if (revealBtn) revealBtn.hidden = true;
    if (cancelBtn) {
      setBtnDisabled(cancelBtn, false);
      cancelBtn.textContent = t('datatransfer.btn_cancel_export');
    }
    if (closeBtn) setBtnDisabled(closeBtn, false);
    setFootSummary('');

    renderExportProgress({
      taskId,
      status: 'scanning',
      percent: -1,
      totalFiles: 0,
      totalBytes: 0,
      elapsedMs: 0,
      dir,
    });

    exportElapsedTimer = setInterval(() => {
      if (!exportActive || !exportStartTs) return;
      const elapsedEl = $('dtProgElapsed');
      if (elapsedEl) {
        const ms = Math.max((exportLastSnap && exportLastSnap.elapsedMs) || 0, Date.now() - exportStartTs);
        elapsedEl.textContent = t('datatransfer.prog_elapsed', { time: qFmtDuration(ms) });
      }
    }, 250);
  }

  function exitExportProgressView() {
    stopExportStream();
    exportActive = false;
    exportCanceling = false;
    exportTaskId = '';
    exportStartTs = 0;
    exportLastSnap = null;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = true;
    if (!exportDoneView) {
      setHeadBadge(mode === 'export' ? t('datatransfer.badge_no_ca') : t('datatransfer.badge_merge'));
      if (mode === 'export' && $('dtExportPane')) $('dtExportPane').hidden = false;
      resetFootButtonsForEdit(mode === 'export');
      if ($('dtCloseBtn')) setBtnDisabled($('dtCloseBtn'), false);
      updateExportOkState();
    }
  }

  async function cancelActiveExport() {
    if (!exportActive || exportCanceling) return;
    exportCanceling = true;
    const taskId = exportTaskId;
    const stageEl = $('dtProgStage');
    const cancelBtn = $('dtCancelBtn');
    const closeBtn = $('dtCloseBtn');
    if (stageEl) stageEl.textContent = t('datatransfer.canceling');
    if (cancelBtn) setBtnDisabled(cancelBtn, true);
    if (closeBtn) setBtnDisabled(closeBtn, true);
    stopExportStream();
    try {
      await coreFetch('/api/data-transfer/export/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
      });
    } catch (_) {}
    exitExportProgressView();
    toast(t('datatransfer.export_canceled'));
  }

  function finishExportDone(ev) {
    const savedPath = (ev && ev.path) || '';
    const savedDir = (ev && ev.dir) || exportTargetDir;
    const savedSize = (ev && ev.size) || 0;
    const elapsedMs = (ev && ev.elapsedMs) || (exportStartTs ? (Date.now() - exportStartTs) : 0);
    if (savedDir && typeof qingSetSavedir === 'function') {
      qingSetSavedir(savedDir);
    }
    exportLastSavedPath = savedPath;
    exportDoneView = true;
    exitExportProgressView();

    const parts = buildSelectionParts(
      overview ? getEffectiveExportItems().length : 0,
      exportSelectedBatches.size,
      getExportOtherHistSelectedCount(),
    );
    $('dtTitle').textContent = t('datatransfer.done_title');
    setHeadBadge('');
    if ($('dtExportPane')) $('dtExportPane').hidden = true;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = true;
    if ($('dtImportPane')) $('dtImportPane').hidden = true;
    if ($('dtExportDonePane')) $('dtExportDonePane').hidden = false;
    if ($('dtDoneSummary')) $('dtDoneSummary').textContent = parts.join(' · ');
    if ($('dtDonePath')) $('dtDonePath').textContent = savedPath;
    if ($('dtDoneSize')) {
      $('dtDoneSize').textContent = savedSize > 0
        ? t('datatransfer.done_size', { size: qFmtBytes(savedSize) })
        : '';
    }
    if ($('dtDoneElapsed')) {
      $('dtDoneElapsed').textContent = t('datatransfer.done_elapsed', { time: qFmtDuration(elapsedMs) });
    }
    setFootSummary(t('datatransfer.done_keep_open_tip'));

    const okBtn = $('dtOkBtn');
    const cancelBtn = $('dtCancelBtn');
    const copyBtn = $('dtCopyPathBtn');
    const revealBtn = $('dtRevealBtn');
    if (okBtn) okBtn.hidden = true;
    if (cancelBtn) {
      setBtnDisabled(cancelBtn, false);
      cancelBtn.textContent = t('datatransfer.btn_done');
    }
    if (copyBtn) {
      copyBtn.hidden = !savedPath;
      setBtnDisabled(copyBtn, !savedPath);
    }
    if (revealBtn) {
      revealBtn.textContent = t((window.QPLAT && QPLAT.isMac) ? 'io.reveal_finder' : 'io.open_folder');
      revealBtn.hidden = !savedPath;
      setBtnDisabled(revealBtn, !savedPath);
    }
    if ($('dtCloseBtn')) setBtnDisabled($('dtCloseBtn'), false);
  }

  function subscribeExportProgress(taskId) {
    const url = CORE + '/api/data-transfer/export/progress?id=' + encodeURIComponent(taskId);
    const es = new EventSource(url);
    exportEventSource = es;

    es.onmessage = (evt) => {
      if (!exportActive || exportCanceling) return;
      let data = null;
      try { data = JSON.parse(evt.data); } catch (_) { return; }
      if (!data) return;
      if (data.status === 'done') {
        finishExportDone(data);
        return;
      }
      if (data.status === 'canceled') {
        exitExportProgressView();
        toast(t('datatransfer.export_canceled'));
        return;
      }
      if (data.status === 'error') {
        const msg = data.error || '';
        exitExportProgressView();
        toast(t('datatransfer.export_fail', { err: msg }));
        return;
      }
      renderExportProgress(data);
    };

    es.onerror = () => {
      if (!exportActive || exportCanceling) return;
      if (es.readyState === EventSource.CLOSED) {
        exitExportProgressView();
        toast(t('datatransfer.export_fail', { err: 'connection closed' }));
      }
    };
  }

  async function doExport() {
    const effectiveItems = getEffectiveExportItems();
    const incCap = exportSelectedBatches.size > 0;
    const incRest = !!($('dtExpRestHist') && !$('dtExpRestHist').disabled && $('dtExpRestHist').checked);
    const incGrpc = !!($('dtExpGrpcHist') && !$('dtExpGrpcHist').disabled && $('dtExpGrpcHist').checked);
    const incAi = !!($('dtExpAiHist') && !$('dtExpAiHist').disabled && $('dtExpAiHist').checked);
    if (effectiveItems.length === 0 && !incCap && !incRest && !incGrpc && !incAi) {
      toast(t('datatransfer.empty_selection'));
      return;
    }

    const okBtn = $('dtOkBtn');
    if (okBtn && okBtn.disabled) return;
    if (okBtn) setBtnDisabled(okBtn, true);

    if (!exportTargetDir || exportTargetDirValid === false) {
      const picked = await pickExportDir();
      if (!picked) {
        updateExportOkState();
        return;
      }
    }

    const startPayload = () => ({
      targetDir: exportTargetDir,
      includeSecrets: isSecretsIncluded(),
      items: effectiveItems,
      includeCaptureHistory: incCap,
      historyBatchIds: incCap ? Array.from(exportSelectedBatches) : [],
      includeRestHistory: incRest,
      includeGrpcHistory: incGrpc,
      includeAiHistory: incAi,
    });

    try {
      let res = await coreFetch('/api/data-transfer/export/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(startPayload()),
      });
      let data = null;
      try { data = await res.json(); } catch (_) {}

      if (!res.ok && data && (data.code === 'dir_not_found' || data.code === 'dir_invalid' || data.code === 'dir_required')) {
        exportTargetDirValid = false;
        renderExportDirUI();
        toast(t('datatransfer.save_dir_invalid'));
        const picked = await pickExportDir();
        if (!picked) {
          updateExportOkState();
          return;
        }
        res = await coreFetch('/api/data-transfer/export/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(startPayload()),
        });
        data = null;
        try { data = await res.json(); } catch (_) {}
      }

      if (!res.ok || !data || !data.taskId) {
        throw new Error((data && data.error) || res.statusText);
      }

      enterExportProgressView(data.taskId, exportTargetDir);
      subscribeExportProgress(data.taskId);
    } catch (err) {
      toastError(t('datatransfer.export_fail', { err: coreErrText(err) }), err);
      updateExportOkState();
    }
  }

  function renderImportProgress(ev) {
    importLastSnap = ev;
    const stageEl = $('dtProgStage');
    const pctEl = $('dtProgPct');
    const barEl = $('dtProgBar');
    const filesEl = $('dtProgFiles');
    const bytesEl = $('dtProgBytes');
    const speedEl = $('dtProgSpeed');
    const elapsedEl = $('dtProgElapsed');
    const modEl = $('dtProgModule');
    const destEl = $('dtProgDest');

    if (stageEl) {
      if (importCanceling) stageEl.textContent = t('datatransfer.import_canceling');
      else if (ev.status === 'backing_up') stageEl.textContent = t('datatransfer.import_stage_backing_up');
      else if (ev.status === 'applying') stageEl.textContent = t('datatransfer.import_stage_applying');
      else if (ev.status === 'reloading' || ev.status === 'done') stageEl.textContent = t('datatransfer.import_stage_reloading');
      else stageEl.textContent = t('datatransfer.import_stage_preparing');
    }

    const isIndet = typeof ev.percent !== 'number' || ev.percent < 0;
    if (barEl) {
      if (isIndet) {
        barEl.removeAttribute('value');
        barEl.classList.add('is-indet');
      } else {
        barEl.classList.remove('is-indet');
        barEl.value = Math.max(0, Math.min(100, Math.round(ev.percent)));
      }
    }
    if (pctEl) {
      pctEl.textContent = isIndet ? '' : `${Math.max(0, Math.min(100, Math.round(ev.percent)))}%`;
    }
    if (ev.status === 'applying' && !isIndet) {
      if (filesEl) {
        filesEl.textContent = t('datatransfer.prog_files', {
          done: ev.doneFiles || 0,
          total: ev.totalFiles || 0,
        });
      }
      if (bytesEl) {
        bytesEl.textContent = ev.totalBytes > 0
          ? `${qFmtBytes(ev.doneBytes || 0)} / ${qFmtBytes(ev.totalBytes)}`
          : '';
      }
      if (speedEl) {
        speedEl.textContent = ev.bytesPerSec > 0
          ? t('datatransfer.prog_speed', { speed: qFmtBytes(ev.bytesPerSec) })
          : '';
      }
    } else {
      if (filesEl) filesEl.textContent = '';
      if (bytesEl) bytesEl.textContent = '';
      if (speedEl) speedEl.textContent = '';
    }
    const elapsedMs = Math.max(ev.elapsedMs || 0, importStartTs ? (Date.now() - importStartTs) : 0);
    if (elapsedEl) {
      elapsedEl.textContent = t('datatransfer.prog_elapsed', { time: qFmtDuration(elapsedMs) });
    }
    if (modEl) {
      const mname = moduleDisplayName(ev.module);
      modEl.textContent = mname ? t('datatransfer.prog_current', { mod: mname }) : '';
    }
    if (destEl) destEl.textContent = importPath || '';
  }

  function enterImportProgressView(taskId) {
    importActive = true;
    importCanceling = false;
    importTaskId = taskId;
    importStartTs = Date.now();
    importLastSnap = null;
    setHeadBadge(t('datatransfer.badge_in_progress'), false);
    if ($('dtImportPane')) $('dtImportPane').hidden = true;
    if ($('dtExportPane')) $('dtExportPane').hidden = true;
    if ($('dtExportDonePane')) $('dtExportDonePane').hidden = true;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = false;
    const okBtn = $('dtOkBtn');
    const cancelBtn = $('dtCancelBtn');
    const closeBtn = $('dtCloseBtn');
    if (okBtn) okBtn.hidden = true;
    if (cancelBtn) {
      setBtnDisabled(cancelBtn, false);
      cancelBtn.textContent = t('datatransfer.btn_cancel_import');
    }
    if (closeBtn) setBtnDisabled(closeBtn, false);
    setFootSummary('');
    renderImportProgress({ taskId, status: 'preparing', percent: -1, elapsedMs: 0 });
    importElapsedTimer = setInterval(() => {
      if (!importActive || !importStartTs) return;
      const elapsedEl = $('dtProgElapsed');
      if (elapsedEl) {
        const ms = Math.max((importLastSnap && importLastSnap.elapsedMs) || 0, Date.now() - importStartTs);
        elapsedEl.textContent = t('datatransfer.prog_elapsed', { time: qFmtDuration(ms) });
      }
    }, 250);
  }

  function exitImportProgressView() {
    stopImportStream();
    importActive = false;
    importCanceling = false;
    importTaskId = '';
    importStartTs = 0;
    importLastSnap = null;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = true;
    if (mode === 'import' && $('dtImportPane')) $('dtImportPane').hidden = false;
    syncImportModeUI();
    resetFootButtonsForEdit(false);
    if ($('dtCloseBtn')) setBtnDisabled($('dtCloseBtn'), false);
    updateImportOkState();
  }

  async function cancelActiveImport() {
    if (!importActive || importCanceling) return;
    importCanceling = true;
    const taskId = importTaskId;
    const stageEl = $('dtProgStage');
    const cancelBtn = $('dtCancelBtn');
    const closeBtn = $('dtCloseBtn');
    if (stageEl) stageEl.textContent = t('datatransfer.import_canceling');
    if (cancelBtn) setBtnDisabled(cancelBtn, true);
    if (closeBtn) setBtnDisabled(closeBtn, true);
    stopImportStream();
    try {
      await coreFetch('/api/data-transfer/import/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
      });
    } catch (_) {}
    exitImportProgressView();
    toast(t('datatransfer.import_canceled'));
  }

  function subscribeImportProgress(taskId) {
    const url = CORE + '/api/data-transfer/import/progress?id=' + encodeURIComponent(taskId);
    const es = new EventSource(url);
    importEventSource = es;

    es.onmessage = (evt) => {
      if (!importActive || importCanceling) return;
      let data = null;
      try { data = JSON.parse(evt.data); } catch (_) { return; }
      if (!data) return;
      if (data.status === 'done') {
        const res = data.result || {};
        exitImportProgressView();
        if (typeof signalCrossWindowSync === 'function') signalCrossWindowSync();
        if (typeof refreshUIFromServer === 'function') refreshUIFromServer();
        const added = res.importedBatches || 0;
        const ow = res.overwrittenConflicts || 0;
        const sk = res.skippedConflicts || 0;
        if (res.mode === 'replace') {
          toast(t('datatransfer.import_ok_replace', { added }));
        } else if (ow > 0 || sk > 0) {
          toast(t('datatransfer.import_ok_detail', { added, ow, sk }));
        } else {
          toast(added > 0 ? t('datatransfer.import_ok_batches', { n: added }) : t('datatransfer.import_ok'));
        }
        closeDlg();
        return;
      }
      if (data.status === 'canceled') {
        exitImportProgressView();
        toast(t('datatransfer.import_canceled'));
        return;
      }
      if (data.status === 'error') {
        const msg = data.error || '';
        exitImportProgressView();
        toast(t('datatransfer.import_fail', { err: msg }));
        return;
      }
      renderImportProgress(data);
    };

    es.onerror = () => {
      if (!importActive || importCanceling) return;
      if (es.readyState === EventSource.CLOSED) {
        exitImportProgressView();
        toast(t('datatransfer.import_fail', { err: 'connection closed' }));
      }
    };
  }

  function promptSingleConflict(item, index, total) {
    return new Promise((resolve) => {
      const ovl = $('dtConflictOverlay');
      const dlg = $('dtConflictDlg');
      if (!dlg) { resolve({ action: 'cancel', applyAll: false }); return; }
      const remain = total - index - 1;
      if ($('dtConflictCounter')) {
        $('dtConflictCounter').textContent = t('datatransfer.conflict_counter', { cur: index + 1, total });
      }
      if ($('dtConflictModule')) $('dtConflictModule').textContent = moduleDisplayName(item.module) || item.module || '';
      if ($('dtConflictName')) $('dtConflictName').textContent = item.name || item.key || '';
      if ($('dtConflictLocal')) $('dtConflictLocal').textContent = item.localSummary || '';
      if ($('dtConflictIncoming')) $('dtConflictIncoming').textContent = item.incomingSummary || '';
      const applyRow = $('dtConflictApplyAllRow');
      const applyChk = $('dtConflictApplyAll');
      const applyLbl = $('dtConflictApplyAllLbl');
      if (applyChk) applyChk.checked = false;
      if (applyRow) applyRow.hidden = remain <= 0;
      if (applyLbl && remain > 0) {
        applyLbl.textContent = t('datatransfer.conflict_apply_all', { n: remain });
      }

      const keepBtn = $('dtConflictKeepBtn');
      const owBtn = $('dtConflictOverwriteBtn');
      const cancelBtn = $('dtConflictCancelBtn');
      const closeBtn = $('dtConflictCloseBtn');

      const finish = (action) => {
        const applyAll = !!(applyChk && applyChk.checked && remain > 0);
        if (keepBtn) keepBtn.onclick = null;
        if (owBtn) owBtn.onclick = null;
        if (cancelBtn) cancelBtn.onclick = null;
        if (closeBtn) closeBtn.onclick = null;
        if (ovl) ovl.onclick = null;
        closeConflictDlg({ action, applyAll });
      };

      conflictActiveResolve = resolve;
      if (keepBtn) keepBtn.onclick = () => finish('local');
      if (owBtn) owBtn.onclick = () => finish('incoming');
      if (cancelBtn) cancelBtn.onclick = () => finish('cancel');
      if (closeBtn) closeBtn.onclick = () => finish('cancel');
      if (ovl) ovl.onclick = () => finish('cancel');

      if (window.LAYER && typeof window.LAYER.regEsc === 'function' && !conflictEscUnreg) {
        conflictEscUnreg = window.LAYER.regEsc('dtConflictDlg', () => {
          const d = $('dtConflictDlg');
          if (!d || !d.classList.contains('show')) return false;
          finish('cancel');
          return true;
        }, 110);
      }
      if (ovl) ovl.classList.add('show');
      dlg.classList.add('show');
    });
  }

  async function promptConflicts(conflicts) {
    const decisions = {};
    let defaultPolicy = '';
    let owCount = 0;
    let skCount = 0;
    for (let i = 0; i < conflicts.length; i++) {
      const item = conflicts[i];
      const ans = await promptSingleConflict(item, i, conflicts.length);
      if (!ans || ans.canceled || ans.action === 'cancel') {
        return { canceled: true, decisions, defaultPolicy, owCount, skCount };
      }
      const choice = ans.action === 'incoming' ? 'incoming' : 'local';
      decisions[item.key] = choice;
      if (choice === 'incoming') owCount++;
      else skCount++;
      if (ans.applyAll) {
        defaultPolicy = choice;
        for (let j = i + 1; j < conflicts.length; j++) {
          decisions[conflicts[j].key] = choice;
          if (choice === 'incoming') owCount++;
          else skCount++;
        }
        break;
      }
    }
    return { canceled: false, decisions, defaultPolicy, owCount, skCount };
  }

  async function doImport() {
    if (!importPath || !importManifest || busy || importActive) return;

    const modules = {};
    for (const grp of CONFIG_GROUPS) {
      modules[grp.key] = grp.items.some((it) => importSelectedItems.has(it.id));
    }
    modules.captureHistory = importSelectedBatches.size > 0;
    modules.restHistory = !!(importManifest.modules && importManifest.modules.restHistory && importHistSelected.restHistory);
    modules.grpcHistory = !!(importManifest.modules && importManifest.modules.grpcHistory && importHistSelected.grpcHistory);
    modules.aiHistory = !!(importManifest.modules && importManifest.modules.aiHistory && importHistSelected.aiHistory);

    const payload = {
      path: importPath,
      mode: importMode,
      modules,
      items: Array.from(importSelectedItems),
      historyBatchIds: modules.captureHistory ? Array.from(importSelectedBatches) : [],
    };

    let conflictDecisions = {};
    let defaultConflictPolicy = '';
    let owCount = 0;
    let skCount = 0;

    if (importMode === 'incremental') {
      setBusy(true, t('datatransfer.checking_conflicts'));
      try {
        const cRes = await coreFetch('/api/data-transfer/import/conflicts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const cData = await cRes.json();
        if (!cRes.ok) throw new Error(cData.error || cRes.statusText);
        const conflicts = Array.isArray(cData.conflicts) ? cData.conflicts : [];
        if (conflicts.length > 0) {
          setBusy(false, t('datatransfer.btn_import_start'));
          updateImportOkState();
          const solved = await promptConflicts(conflicts);
          if (solved.canceled) return;
          conflictDecisions = solved.decisions;
          defaultConflictPolicy = solved.defaultPolicy;
          owCount = solved.owCount;
          skCount = solved.skCount;
        }
      } catch (err) {
        toastError(t('datatransfer.conflict_check_fail', { err: coreErrText(err) }), err);
        return;
      } finally {
        setBusy(false, t('datatransfer.btn_import_start'));
        updateImportOkState();
      }
    }

    let confirmText = '';
    let okVariant = 'primary';
    if (importMode === 'replace') {
      okVariant = 'danger';
      confirmText = modules.captureHistory
        ? t('datatransfer.import_confirm_replace_hist', { n: payload.historyBatchIds.length })
        : t('datatransfer.import_confirm_replace');
    } else if (owCount > 0 || skCount > 0) {
      confirmText = t('datatransfer.import_confirm_inc_cfl', { ow: owCount, sk: skCount });
    } else {
      confirmText = t('datatransfer.import_confirm_inc');
    }

    const confirmed = await openConfirm({
      text: confirmText,
      okText: t('datatransfer.btn_import_start'),
      okVariant,
    });
    if (!confirmed) return;

    payload.conflictDecisions = conflictDecisions;
    if (defaultConflictPolicy) payload.defaultConflictPolicy = defaultConflictPolicy;

    try {
      const res = await coreFetch('/api/data-transfer/import/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data || !data.taskId) {
        throw new Error((data && data.error) || res.statusText);
      }
      enterImportProgressView(data.taskId);
      subscribeImportProgress(data.taskId);
    } catch (err) {
      toastError(t('datatransfer.import_fail', { err: coreErrText(err) }), err);
      updateImportOkState();
    }
  }

  function refreshExportTree() {
    if (!overview) return;
    renderConfigTree(
      $('dtExportTree'),
      overview.items || {},
      exportSelectedItems,
      exportExpandedGroups,
      t('datatransfer.not_configured'),
      () => { updateExportCfgSummary(); updateExportOkState(); },
      true,
    );
    updateExportCfgSummary();
    updateExportOkState();
  }

  function bindOnce() {
    const dlg = $(DLG_ID);
    if (!dlg || dlg.dataset.bound) return;
    dlg.dataset.bound = '1';

    const cancel = $('dtCancelBtn');
    const closeX = $('dtCloseBtn');
    const okBtn = $('dtOkBtn');
    const copyBtn = $('dtCopyPathBtn');
    const revealBtn = $('dtRevealBtn');
    const ovl = $(OVL_ID);
    if (cancel) {
      cancel.addEventListener('click', () => {
        if (exportActive) { cancelActiveExport(); return; }
        if (importActive) { cancelActiveImport(); return; }
        if (!busy) closeDlg();
      });
    }
    if (closeX) {
      closeX.addEventListener('click', () => {
        if (exportActive) { cancelActiveExport(); return; }
        if (importActive) { cancelActiveImport(); return; }
        if (!busy) closeDlg();
      });
    }
    if (ovl) {
      ovl.addEventListener('click', () => {
        if (!busy && !exportActive && !importActive) closeDlg();
      });
    }
    if (okBtn) {
      okBtn.addEventListener('click', () => {
        if (busy || exportActive || importActive || exportDoneView) return;
        if (mode === 'export') doExport();
        else doImport();
      });
    }
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        if (!exportLastSavedPath) return;
        qCopyText(exportLastSavedPath, { okMsg: t('datatransfer.copied_path') });
      });
    }
    if (revealBtn) {
      revealBtn.addEventListener('click', () => {
        if (!exportLastSavedPath || typeof qingReveal !== 'function') return;
        qingReveal(exportLastSavedPath);
      });
    }

    const changeDirBtn = $('dtExportChangeDir');
    if (changeDirBtn) {
      changeDirBtn.addEventListener('click', () => {
        if (!busy && !exportActive) pickExportDir();
      });
    }

    const expSecrets = $('dtExpSecrets');
    if (expSecrets) {
      expSecrets.addEventListener('change', () => refreshExportTree());
    }

    const expCfgAll = $('dtExportCfgAll');
    if (expCfgAll) {
      expCfgAll.addEventListener('click', () => {
        if (!overview) return;
        const availMap = overview.items || {};
        for (const grp of CONFIG_GROUPS) {
          for (const it of grp.items) {
            if (isItemSelectable(availMap, it, true)) exportSelectedItems.add(it.id);
          }
        }
        refreshExportTree();
      });
    }
    const expCfgNone = $('dtExportCfgNone');
    if (expCfgNone) {
      expCfgNone.addEventListener('click', () => {
        if (!overview) return;
        exportSelectedItems.clear();
        refreshExportTree();
      });
    }

    const expHistAll = $('dtExportHistAll');
    if (expHistAll) {
      expHistAll.addEventListener('click', () => {
        if (!overview) return;
        for (const b of (overview.historyBatches || [])) exportSelectedBatches.add(b.id);
        ['dtExpRestHist', 'dtExpGrpcHist', 'dtExpAiHist'].forEach((id) => {
          const el = $(id);
          if (el && !el.disabled) el.checked = true;
        });
        renderExportBatchRows();
      });
    }
    const expHistNone = $('dtExportHistNone');
    if (expHistNone) {
      expHistNone.addEventListener('click', () => {
        exportSelectedBatches.clear();
        exportBatchDrawerOpen = false;
        ['dtExpRestHist', 'dtExpGrpcHist', 'dtExpAiHist'].forEach((id) => {
          const el = $(id);
          if (el) el.checked = false;
        });
        renderExportBatchRows();
      });
    }

    const impCfgAll = $('dtImportCfgAll');
    if (impCfgAll) {
      impCfgAll.addEventListener('click', () => {
        if (!importManifest) return;
        for (const grp of CONFIG_GROUPS) {
          for (const it of grp.items) {
            if (getItemStatus(importAvailMap, it.id).available) importSelectedItems.add(it.id);
          }
        }
        renderConfigTree(
          $('dtImportTree'),
          importAvailMap,
          importSelectedItems,
          importExpandedGroups,
          t('datatransfer.not_in_bundle'),
          updateImportOkState,
          false,
        );
        updateImportOkState();
      });
    }
    const impCfgNone = $('dtImportCfgNone');
    if (impCfgNone) {
      impCfgNone.addEventListener('click', () => {
        if (!importManifest) return;
        importSelectedItems.clear();
        renderConfigTree(
          $('dtImportTree'),
          importAvailMap,
          importSelectedItems,
          importExpandedGroups,
          t('datatransfer.not_in_bundle'),
          updateImportOkState,
          false,
        );
        updateImportOkState();
      });
    }

    const impHistAll = $('dtImportHistAll');
    if (impHistAll) {
      impHistAll.addEventListener('click', () => {
        if (!importManifest) return;
        importSelectedBatches = new Set(getImportSelectableBatches().map((b) => b.id));
        const m = importManifest;
        importHistSelected = {
          restHistory: !!(m.modules && m.modules.restHistory && m.counts && m.counts.restHistory > 0),
          grpcHistory: !!(m.modules && m.modules.grpcHistory && m.counts && m.counts.grpcHistory > 0),
          aiHistory: !!(m.modules && m.modules.aiHistory && m.counts && m.counts.aiHistory > 0),
        };
        renderImportHistSection();
        updateImportOkState();
      });
    }
    const impHistNone = $('dtImportHistNone');
    if (impHistNone) {
      impHistNone.addEventListener('click', () => {
        if (!importManifest) return;
        importSelectedBatches.clear();
        importBatchDrawerOpen = false;
        importHistSelected = { restHistory: false, grpcHistory: false, aiHistory: false };
        renderImportHistSection();
        updateImportOkState();
      });
    }

    const expCap = $('dtExpCapHist');
    if (expCap) {
      expCap.addEventListener('change', () => {
        const all = (overview && overview.historyBatches) || [];
        if (expCap.checked) {
          for (const b of all) exportSelectedBatches.add(b.id);
          // 勾选抓包历史批次默认保持折叠，需要微调时再点「选择批次」展开。
          exportBatchDrawerOpen = false;
        } else {
          exportSelectedBatches.clear();
          exportBatchDrawerOpen = false;
        }
        renderExportBatchRows();
      });
    }
    const expToggleBatches = $('dtExportToggleBatches');
    if (expToggleBatches) {
      expToggleBatches.addEventListener('click', () => {
        exportBatchDrawerOpen = !exportBatchDrawerOpen;
        updateExportSummary();
      });
    }
    ['dtExpRestHist', 'dtExpGrpcHist', 'dtExpAiHist'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('change', updateExportOkState);
    });

    const search = $('dtExportBatchSearch');
    if (search) search.addEventListener('input', renderExportBatchRows);
    const selAll = $('dtExportSelAll');
    if (selAll) {
      selAll.addEventListener('click', () => {
        getFilteredExportBatches().forEach((b) => exportSelectedBatches.add(b.id));
        renderExportBatchRows();
      });
    }
    const selNone = $('dtExportSelNone');
    if (selNone) {
      selNone.addEventListener('click', () => {
        getFilteredExportBatches().forEach((b) => exportSelectedBatches.delete(b.id));
        renderExportBatchRows();
      });
    }

    const modeSeg = $('dtImportModeSeg');
    if (modeSeg) {
      modeSeg.querySelectorAll('.dt-mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (busy || importActive) return;
          setImportMode(btn.dataset.mode);
        });
      });
    }

    const dropZone = $('dtImportDrop');
    if (dropZone) {
      dropZone.addEventListener('click', () => pickImportZipFile());
    }
    const isFileEvt = (e) => {
      const dt = e && e.dataTransfer;
      return !!(dt && dt.types && Array.from(dt.types).includes('Files'));
    };
    [dlg, ovl, dropZone].forEach((el) => {
      if (!el) return;
      el.addEventListener('dragover', (e) => {
        if (!isFileEvt(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const canDrop = mode === 'import' && !busy && !importActive;
        try { if (e.dataTransfer) e.dataTransfer.dropEffect = canDrop ? 'copy' : 'none'; } catch (_) {}
        if (dropZone) dropZone.classList.toggle('is-dragover', canDrop);
      });
      el.addEventListener('dragleave', (e) => {
        if (dropZone && (!e.relatedTarget || !dlg.contains(e.relatedTarget))) {
          dropZone.classList.remove('is-dragover');
        }
      });
      el.addEventListener('drop', (e) => {
        if (!isFileEvt(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (dropZone) dropZone.classList.remove('is-dragover');
        if (mode !== 'import' || busy || importActive) return;
        handleImportDropFiles(e.dataTransfer && e.dataTransfer.files);
      });
    });
  }

  async function openExport() {
    bindOnce();
    stopWarmPoll();
    exportDoneView = false;
    exportLastSavedPath = '';
    if (exportActive) exitExportProgressView();
    mode = 'export';
    overview = null;
    exportSelectedItems.clear();
    exportExpandedGroups.clear();
    exportSelectedBatches.clear();
    exportBatchDrawerOpen = false;
    exportTargetDir = typeof qingSavedir === 'function' ? qingSavedir() : '';
    exportTargetDirValid = exportTargetDir ? null : false;
    $('dtTitle').textContent = t('datatransfer.export_title');
    setHeadBadge(t('datatransfer.badge_no_ca'));
    $('dtExportPane').hidden = false;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = true;
    if ($('dtExportDonePane')) $('dtExportDonePane').hidden = true;
    $('dtImportPane').hidden = true;
    resetFootButtonsForEdit(true);
    setBtnDisabled($('dtOkBtn'), true);
    setFootSummary('');
    if ($('dtExpSecrets')) $('dtExpSecrets').checked = true;
    if ($('dtExpCapHist')) {
      $('dtExpCapHist').checked = false;
      $('dtExpCapHist').indeterminate = false;
    }
    if ($('dtExpRestHist')) $('dtExpRestHist').checked = false;
    if ($('dtExpGrpcHist')) $('dtExpGrpcHist').checked = false;
    if ($('dtExpAiHist')) $('dtExpAiHist').checked = false;
    if ($('dtExportBatchSearch')) $('dtExportBatchSearch').value = '';
    if ($('dtExportTree')) {
      $('dtExportTree').innerHTML =
        '<div class="qdlg-sk" aria-hidden="true">' +
          '<div class="qdlg-sk-bar w75"></div>' +
          '<div class="qdlg-sk-bar w100"></div>' +
          '<div class="qdlg-sk-bar w55"></div>' +
        '</div>';
    }
    if ($('dtExportCfgSummary')) $('dtExportCfgSummary').textContent = '';
    if ($('dtExportHistSummary')) $('dtExportHistSummary').textContent = t('datatransfer.hist_optional');
    if ($('dtExportCapSub')) $('dtExportCapSub').hidden = true;
    if ($('dtExportBatchList')) $('dtExportBatchList').hidden = true;
    if ($('dtExportSizeWarn')) $('dtExportSizeWarn').hidden = true;
    renderExportDirUI();

    const loadingEl = $('dtExportLoading');
    if (exportLoadTimer) {
      clearTimeout(exportLoadTimer);
      exportLoadTimer = null;
    }
    if (loadingEl) {
      loadingEl.hidden = true;
      loadingEl.textContent = t('datatransfer.loading_overview');
      exportLoadTimer = setTimeout(() => {
        if (mode === 'export' && !overview && loadingEl) loadingEl.hidden = false;
      }, 150);
    }
    showDlg();
    try {
      const ovUrl = exportTargetDir
        ? `/api/data-transfer/overview?targetDir=${encodeURIComponent(exportTargetDir)}`
        : '/api/data-transfer/overview';
      const res = await coreFetch(ovUrl);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      if (exportLoadTimer) {
        clearTimeout(exportLoadTimer);
        exportLoadTimer = null;
      }
      overview = data;
      if (exportTargetDir && typeof data.targetDirValid === 'boolean') {
        exportTargetDirValid = data.targetDirValid;
        renderExportDirUI();
      }
      const availMap = data.items || {};
      for (const grp of CONFIG_GROUPS) {
        for (const it of grp.items) {
          if (getItemStatus(availMap, it.id).available) exportSelectedItems.add(it.id);
        }
      }
      refreshExportTree();
      if ($('dtExportTree')) {
        $('dtExportTree').classList.remove('qdlg-fade');
        void $('dtExportTree').offsetWidth;
        $('dtExportTree').classList.add('qdlg-fade');
      }
      syncExportHistoryMeta();
      renderExportBatchRows();
      if (loadingEl) loadingEl.hidden = true;
      updateExportOkState();
      if (data.warmingSizes) scheduleWarmSizeRefresh();
    } catch (err) {
      if (exportLoadTimer) {
        clearTimeout(exportLoadTimer);
        exportLoadTimer = null;
      }
      if (loadingEl) {
        loadingEl.hidden = false;
        loadingEl.textContent = t('datatransfer.overview_fail', { err: coreErrText(err) });
      }
      toastError(t('datatransfer.overview_fail', { err: coreErrText(err) }), err);
    }
  }

  function openImport() {
    bindOnce();
    stopWarmPoll();
    exportDoneView = false;
    if (exportActive) exitExportProgressView();
    if (importActive) exitImportProgressView();
    mode = 'import';
    importMode = 'incremental';
    importPath = '';
    importZipSize = 0;
    importManifest = null;
    importAvailMap = {};
    importSelectedItems.clear();
    importExpandedGroups.clear();
    importSelectedBatches.clear();
    importBatchDrawerOpen = false;
    importHistSelected = { restHistory: false, grpcHistory: false, aiHistory: false };
    $('dtTitle').textContent = t('datatransfer.import_title');
    syncImportModeUI();
    $('dtExportPane').hidden = true;
    if ($('dtExportProgressPane')) $('dtExportProgressPane').hidden = true;
    if ($('dtExportDonePane')) $('dtExportDonePane').hidden = true;
    $('dtImportPane').hidden = false;
    resetFootButtonsForEdit(false);
    const nameEl = $('dtImportFileName');
    if (nameEl) nameEl.textContent = t('datatransfer.pick_hint');
    renderImportManifest();
    showDlg();
  }

  return { openExport, openImport, close: closeDlg, isOpen };
})();
