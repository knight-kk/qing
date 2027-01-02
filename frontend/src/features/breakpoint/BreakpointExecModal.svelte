<script lang="ts">
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t } from '../../lib/i18n.svelte';
  import { downloadFile } from '../../lib/save';
  import { shellOpen } from '../../lib/shell';
  import { copyText } from '../../lib/ui/clipboard';
  import { confirmDialog } from '../../lib/ui/dialog-service';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { RuleCodeEditor, RuleStatusPill } from '../rules';
  import '../rules/rules.css';
  import './breakpoint.css';
  import {
    clearPendingBody,
    extendPendingBreakpoint,
    fetchPendingBodyBlob,
    fetchPendingBodyText,
    fetchPendingBreakpoints,
    isBreakpointGoneError,
    replacePendingBody,
    resolvePendingBreakpoint,
    syncPendingDraft,
  } from './breakpoint-api';
  import {
    BP_STATUS_LIST,
    bodyContentTypeOf,
    bodyKindOf,
    bodyPartsOf,
    bodySideOf,
    bodySizeOf,
    buildFormBody,
    buildQueryUrl,
    buildResolveAction,
    clearPendingPartReplacement,
    computeCountdown,
    createDraftFromPending,
    draftBodyOf,
    editorLangForBody,
    fileToBase64,
    filterPendingByPhase,
    formatByteSize,
    hasBodyReplacement,
    isBinaryOrMultipartKind,
    isDraftDirty,
    isExtendCapped,
    isPendingExpired,
    parseFormBody,
    parseQueryUrl,
    patchPendingPart,
    shouldDraftSyncBody,
    splitUrlDisplay,
    statusTextForCode,
    tryParseJsonObject,
    withDraftBody,
    type BpPart,
    type BreakpointDraft,
    type BreakpointExecTab,
    type BreakpointPhase,
    type PendingBreakpoint,
  } from './breakpoint-utils';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    phase: BreakpointPhase;
    onClose?: () => void;
    onPopout?: () => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    phase,
    onClose,
    onPopout,
  }: Props = $props();

  let allPending = $state<PendingBreakpoint[]>([]);
  let drafts = $state<Record<string, BreakpointDraft>>({});
  const stoppedSyncIds = new SvelteSet<string>();
  let curId = $state('');
  let activeTab = $state<BreakpointExecTab>(untrack(() => (phase === 'response' ? 'stat' : 'hdr')));
  let wordWrap = $state(true);
  let resolving = $state(false);
  let abortConfirmOpen = $state(false);
  let nowMs = $state(Date.now());
  let pollInFlight = false;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let imgUrls = $state<Record<string, string>>({});
  const imgLoadingKeys = new SvelteSet<string>();

  // Optional inline JSON formatter sub-modal for form fields
  let jsonDlgOpen = $state(false);
  let jsonDlgIdx = $state(-1);
  let jsonDlgKey = $state('');
  let jsonDlgText = $state('');
  let jsonDlgBaseline = $state('');

  const phaseList = $derived(filterPendingByPhase(allPending, phase));
  const curPending = $derived<PendingBreakpoint | null>(
    phaseList.find((p) => p.id === curId) ?? phaseList[0] ?? null,
  );
  const curDraft = $derived<BreakpointDraft | null>(
    curPending ? drafts[curPending.id] ?? null : null,
  );
  const curCountdown = $derived(computeCountdown(curPending?.deadlineMs, nowMs));
  const curExpired = $derived(curPending ? isPendingExpired(curPending, nowMs) : false);
  const curDirty = $derived(isDraftDirty(curPending, curDraft));
  const curExtendCapped = $derived(isExtendCapped(curPending));
  const showBatch = $derived(phaseList.length >= 2);
  const hasActiveItem = $derived(phaseList.some((p) => !isPendingExpired(p, nowMs)));
  const sideLabel = $derived(phase === 'response' ? t('col.resp') : t('col.req'));
  const modalTitle = $derived(
    phase === 'response' ? t('be.win_title_resp') : t('be.win_title_req'),
  );
  const usable = $derived(Boolean(curPending && !curExpired && !resolving));
  const batchUsable = $derived(Boolean(hasActiveItem && !resolving));

  const statusOptions = $derived<QselOption[]>([
    ...BP_STATUS_LIST.map((code) => ({
      value: String(code),
      text: `${code} ${statusTextForCode(code)}`.trim(),
    })),
    { value: 'custom', text: `${t('common.custom')}...` },
  ]);

  const bodyTypeOptions = $derived<QselOption[]>(
    phase === 'request'
      ? [
          { value: 'none', text: t('be.none_short') },
          { value: 'text', text: 'Text' },
          { value: 'json', text: 'JSON' },
          { value: 'form', text: 'Form data' },
        ]
      : [
          { value: 'text', text: 'Text' },
          { value: 'json', text: 'JSON' },
          { value: 'html', text: 'HTML' },
          { value: 'xml', text: 'XML' },
          { value: 'none', text: t('be.none_short') },
        ],
  );

  const curStatusSelect = $derived(
    curDraft && BP_STATUS_LIST.includes(curDraft.statusCode)
      ? String(curDraft.statusCode)
      : 'custom',
  );

  const curBodyKind = $derived(curPending ? bodyKindOf(curPending) : 'none');
  const curBodySize = $derived(curPending ? bodySizeOf(curPending) : 0);
  const curBodyCT = $derived(curPending ? bodyContentTypeOf(curPending) : '');
  const curHasRepl = $derived(curPending ? hasBodyReplacement(curPending) : false);
  const curParts = $derived<BpPart[]>(curPending ? bodyPartsOf(curPending) : []);
  const curBodyType = $derived(
    curDraft ? (phase === 'response' ? curDraft.respBodyType : curDraft.reqBodyType) : 'text',
  );
  const curBodyLang = $derived(editorLangForBody(curBodyType, curBodyCT, curBodyKind));
  const curBodyText = $derived(curDraft ? draftBodyOf(curDraft) : '');
  const curIsBinaryOrMultipart = $derived(isBinaryOrMultipartKind(curBodyKind));

  const tabs = $derived<{ id: BreakpointExecTab; label: string }[]>(
    phase === 'request'
      ? [
          { id: 'param', label: t('fa.tab_query') },
          {
            id: 'hdr',
            label: t('ds.tab_cnt_headers', { n: (curDraft?.reqHeaders || []).length }),
          },
          { id: 'body', label: t('fl.find_req_body') },
          { id: 'raw', label: t('ma.view_raw') },
        ]
      : [
          { id: 'stat', label: t('fl.find_status') },
          {
            id: 'hdr',
            label: t('ds.tab_cnt_resp_headers', { n: (curDraft?.respHeaders || []).length }),
          },
          { id: 'body', label: t('fl.find_resp_body') },
          { id: 'raw', label: t('ma.view_raw') },
        ],
  );

  function methodBadgeClass(m: string): string {
    const low = (m || '').toLowerCase();
    if (
      low === 'get' ||
      low === 'post' ||
      low === 'put' ||
      low === 'patch' ||
      low === 'delete' ||
      low === 'head' ||
      low === 'options'
    ) {
      return `m-${low}`;
    }
    return '';
  }

  function bodyKindLabel(kind: string): string {
    switch (kind) {
      case 'multipart':
        return t('be.kind_multipart');
      case 'image':
        return t('fl.mime_image');
      case 'binary':
        return t('fl.mime_binary');
      case 'json':
        return 'JSON';
      case 'form':
        return t('be.kind_form');
      case 'text':
        return t('fl.mime_text');
      default:
        return t('be.kind_none');
    }
  }

  let imgGen = 0;

  function revokeAllImages(): void {
    imgGen += 1;
    for (const url of Object.values(imgUrls)) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }
    imgUrls = {};
    imgLoadingKeys.clear();
  }

  function revokeImageKey(key: string): void {
    imgGen += 1;
    const prev = imgUrls[key];
    if (prev) {
      try {
        URL.revokeObjectURL(prev);
      } catch {
        /* ignore */
      }
      const next = { ...imgUrls };
      delete next[key];
      imgUrls = next;
    }
    imgLoadingKeys.delete(key);
  }

  async function ensureImagePreview(p: PendingBreakpoint, partIdx: number): Promise<void> {
    const side = bodySideOf(p);
    const key = `${p.id}|${side}|${partIdx}`;
    if (imgUrls[key] || imgLoadingKeys.has(key)) return;
    const gen = imgGen;
    imgLoadingKeys.add(key);
    try {
      const blob = await fetchPendingBodyBlob(p.id, side, partIdx);
      if (gen !== imgGen || (mode === 'modal' && !open)) return;
      const url = URL.createObjectURL(blob);
      imgUrls = { ...imgUrls, [key]: url };
    } catch {
      /* leave preview blank on transient failure */
    } finally {
      imgLoadingKeys.delete(key);
    }
  }

  $effect(() => {
    const p = curPending;
    const tab = activeTab;
    if (!p || tab !== 'body') return;
    const kind = bodyKindOf(p);
    if (kind === 'image') {
      void ensureImagePreview(p, -1);
    } else if (kind === 'multipart') {
      for (const pt of bodyPartsOf(p)) {
        if (pt.isImage) void ensureImagePreview(p, pt.index);
      }
    }
  });

  async function pollPending(): Promise<void> {
    if (pollInFlight) return;
    pollInFlight = true;
    try {
      const res = await fetchPendingBreakpoints();
      const list = res.pending;
      allPending = list;
      const ids = new Set(list.map((p) => p.id));
      let draftChanged = false;
      const nextDrafts: Record<string, BreakpointDraft> = { ...drafts };
      for (const p of list) {
        if (!nextDrafts[p.id]) {
          nextDrafts[p.id] = createDraftFromPending(p);
          draftChanged = true;
        }
      }
      for (const k of Object.keys(nextDrafts)) {
        if (!ids.has(k)) {
          delete nextDrafts[k];
          stoppedSyncIds.delete(k);
          draftChanged = true;
        }
      }
      if (draftChanged) drafts = nextDrafts;

      const filtered = filterPendingByPhase(list, phase);
      if (!filtered.some((p) => p.id === curId)) {
        curId = filtered[0]?.id ?? '';
      }
    } catch {
      /* silent polling retry */
    } finally {
      pollInFlight = false;
    }
  }

  function scheduleDraftSync(p: PendingBreakpoint, d: BreakpointDraft): void {
    if (stoppedSyncIds.has(p.id)) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (!isDraftDirty(p, d) || stoppedSyncIds.has(p.id)) return;
      const bodyTxt = draftBodyOf(d);
      if (d.bodyDirty && !shouldDraftSyncBody(bodyTxt)) return;
      const payload = buildResolveAction('resume', p, d, { draftOnly: true });
      void syncPendingDraft(p.id, payload)
        .then((res) => {
          if (res?.status === 'gone') stoppedSyncIds.add(p.id);
        })
        .catch(() => {
          /* ignore transient sync failures */
        });
    }, 400);
  }

  function updateDraft(id: string, next: BreakpointDraft): void {
    drafts = { ...drafts, [id]: next };
    const p = allPending.find((x) => x.id === id);
    if (p) scheduleDraftSync(p, next);
  }

  function restoreDraft(id: string): void {
    const src = allPending.find((x) => x.id === id);
    if (!src) return;
    drafts = { ...drafts, [id]: createDraftFromPending(src) };
    stoppedSyncIds.delete(id);
    toast(t('be.restored_orig'));
  }

  function ensureRowsWithBlank(pairs: readonly [string, string][]): [string, string][] {
    const out: [string, string][] = pairs.map(([k, v]) => [k, v]);
    if (out.length === 0 || out[out.length - 1][0].trim() !== '' || out[out.length - 1][1] !== '') {
      out.push(['', '']);
    }
    return out;
  }

  function updateQueryPair(idx: number, keyVal: string, valVal: string): void {
    if (!curPending || !curDraft) return;
    const { base, pairs } = parseQueryUrl(curDraft.url);
    const rows = ensureRowsWithBlank(pairs);
    rows[idx] = [keyVal, valVal];
    const clean = rows.filter(([k]) => k.trim() !== '');
    updateDraft(curPending.id, { ...curDraft, url: buildQueryUrl(base, clean) });
  }

  function removeQueryPair(idx: number): void {
    if (!curPending || !curDraft) return;
    const { base, pairs } = parseQueryUrl(curDraft.url);
    const next = pairs.filter((_, i) => i !== idx);
    updateDraft(curPending.id, { ...curDraft, url: buildQueryUrl(base, next) });
  }

  function updateHeaderPair(idx: number, keyVal: string, valVal: string): void {
    if (!curPending || !curDraft) return;
    const raw = phase === 'response' ? curDraft.respHeaders : curDraft.reqHeaders;
    const rows = ensureRowsWithBlank(raw);
    rows[idx] = [keyVal, valVal];
    const trimmed = rows.filter(([k, v], i) => i < rows.length - 1 || k.trim() !== '' || v !== '');
    updateDraft(
      curPending.id,
      phase === 'response'
        ? { ...curDraft, respHeaders: trimmed }
        : { ...curDraft, reqHeaders: trimmed },
    );
  }

  function removeHeaderPair(idx: number): void {
    if (!curPending || !curDraft) return;
    const raw = phase === 'response' ? curDraft.respHeaders : curDraft.reqHeaders;
    const next = raw.filter((_, i) => i !== idx);
    updateDraft(
      curPending.id,
      phase === 'response'
        ? { ...curDraft, respHeaders: next }
        : { ...curDraft, reqHeaders: next },
    );
  }

  function updateFormPair(idx: number, keyVal: string, valVal: string): void {
    if (!curPending || !curDraft) return;
    const rows = ensureRowsWithBlank(parseFormBody(curDraft.reqBody));
    rows[idx] = [keyVal, valVal];
    const nextBody = buildFormBody(rows);
    updateDraft(curPending.id, withDraftBody(curDraft, nextBody));
  }

  function removeFormPair(idx: number): void {
    if (!curPending || !curDraft) return;
    const rows = parseFormBody(curDraft.reqBody).filter((_, i) => i !== idx);
    updateDraft(curPending.id, withDraftBody(curDraft, buildFormBody(rows)));
  }

  function openFormJsonEditor(idx: number, key: string, rawVal: string): void {
    const parsed = tryParseJsonObject(rawVal);
    if (!parsed) {
      toast(t('be.not_json_obj_arr'));
      return;
    }
    const pretty = JSON.stringify(parsed, null, 2);
    jsonDlgIdx = idx;
    jsonDlgKey = key || t('df.unnamed_field');
    jsonDlgText = pretty;
    jsonDlgBaseline = pretty;
    jsonDlgOpen = true;
  }

  function applyFormJsonEditor(): void {
    try {
      const parsed = JSON.parse(jsonDlgText);
      const compact = JSON.stringify(parsed);
      if (curPending && curDraft && jsonDlgIdx >= 0) {
        const rows = ensureRowsWithBlank(parseFormBody(curDraft.reqBody));
        if (rows[jsonDlgIdx]) {
          rows[jsonDlgIdx] = [rows[jsonDlgIdx][0], compact];
          updateDraft(curPending.id, withDraftBody(curDraft, buildFormBody(rows)));
        }
      }
      jsonDlgBaseline = jsonDlgText;
      jsonDlgOpen = false;
      toast(t('be.updated_json_field'));
    } catch {
      toast(t('be.json_fix_first'));
    }
  }

  function handleBodyTypeChange(nextType: string): void {
    if (!curPending || !curDraft) return;
    if (phase === 'request') {
      const nextBody =
        nextType === 'form' ? buildFormBody(parseFormBody(curDraft.reqBody)) : curDraft.reqBody;
      updateDraft(curPending.id, { ...curDraft, reqBodyType: nextType, reqBody: nextBody });
    } else {
      updateDraft(curPending.id, { ...curDraft, respBodyType: nextType });
    }
  }

  function handleStatusSelectChange(val: string): void {
    if (!curPending || !curDraft) return;
    if (val === 'custom') return;
    const code = Number.parseInt(val, 10);
    if (Number.isFinite(code) && code >= 100 && code <= 599) {
      updateDraft(curPending.id, { ...curDraft, statusCode: code });
    }
  }

  async function handleLoadBody(): Promise<void> {
    if (!curPending || !curDraft) return;
    const p = curPending;
    try {
      const txt = await fetchPendingBodyText(p.id, bodySideOf(p), -1, false);
      const d = drafts[p.id];
      if (!d) return;
      drafts = {
        ...drafts,
        [p.id]: {
          ...withDraftBody({ ...d, bodyOrig: txt }, txt),
          bodyDirty: false,
        },
      };
    } catch (err) {
      if (isBreakpointGoneError(err)) {
        toast(t('be.auto_forwarded'));
        await pollPending();
      } else {
        toastError(
          t('be.load_body_msg', { msg: err instanceof Error ? err.message : String(err) }),
          err,
        );
      }
    }
  }

  async function handleLoadRaw(): Promise<void> {
    if (!curPending || !curDraft) return;
    const p = curPending;
    try {
      const txt = await fetchPendingBodyText(p.id, bodySideOf(p), -1, true);
      const d = drafts[p.id];
      if (!d) return;
      drafts = { ...drafts, [p.id]: { ...d, rawLoaded: true, rawText: txt } };
    } catch (err) {
      toastError(
        t('be.load_raw_msg', { msg: err instanceof Error ? err.message : String(err) }),
        err,
      );
    }
  }

  function pickAndReplacePart(partIdx: number, acceptImagesOnly = false): void {
    if (!curPending) return;
    const p = curPending;
    const input = document.createElement('input');
    input.type = 'file';
    if (acceptImagesOnly) input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return;
      void (async () => {
        const side = bodySideOf(p);
        try {
          const b64 = await fileToBase64(file);
          const res = await replacePendingBody(p.id, side, partIdx, {
            data: b64,
            filename: file.name,
            contentType: file.type || '',
          });
          if (res?.part) {
            allPending = allPending.map((it) => (it.id === p.id ? patchPendingPart(it, res.part) : it));
          }
          const d = drafts[p.id];
          if (d) {
            drafts = { ...drafts, [p.id]: { ...d, bodyDirty: true } };
          }
          revokeImageKey(`${p.id}|${side}|${partIdx}`);
          if (acceptImagesOnly || res?.part?.isImage) {
            const refreshed = allPending.find((it) => it.id === p.id);
            if (refreshed) void ensureImagePreview(refreshed, partIdx);
          }
          toast(t('be.replaced_apply_hint'));
        } catch (err) {
          if (isBreakpointGoneError(err)) {
            toast(t('be.auto_forwarded'));
            await pollPending();
          } else {
            toastError(
              t('be.replace_msg', { msg: err instanceof Error ? err.message : String(err) }),
              err,
            );
          }
        }
      })();
    });
    input.click();
  }

  async function handleRevertBody(partIdx: number): Promise<void> {
    if (!curPending) return;
    const p = curPending;
    const side = bodySideOf(p);
    try {
      const targets =
        partIdx === -2
          ? bodyPartsOf(p)
              .filter((x) => x.replaced)
              .map((x) => x.index)
          : [partIdx];
      if (partIdx === -2 && targets.length === 0) targets.push(-1);
      for (const target of targets) {
        try {
          await clearPendingBody(p.id, side, target);
        } catch (err) {
          if (isBreakpointGoneError(err)) {
            toast(t('be.auto_forwarded'));
            await pollPending();
            return;
          }
          throw err;
        }
        revokeImageKey(`${p.id}|${side}|${target}`);
      }
      const updated = clearPendingPartReplacement(p, partIdx);
      allPending = allPending.map((it) => (it.id === p.id ? updated : it));
      const d = drafts[p.id];
      if (d) {
        drafts = {
          ...drafts,
          [p.id]: { ...d, bodyDirty: hasBodyReplacement(updated) },
        };
      }
      toast(t('be.reverted'));
    } catch (err) {
      toastError(
        t('be.revert_msg', { msg: err instanceof Error ? err.message : String(err) }),
        err,
      );
    }
  }

  async function handleDownloadBody(partIdx: number): Promise<void> {
    if (!curPending) return;
    const p = curPending;
    try {
      const blob = await fetchPendingBodyBlob(p.id, bodySideOf(p), partIdx);
      let fileName = 'body.bin';
      if (partIdx >= 0) {
        const pt = bodyPartsOf(p).find((x) => x.index === partIdx);
        if (pt?.filename) fileName = pt.filename;
      }
      await downloadFile(fileName, blob);
    } catch (err) {
      toastError(
        t('be.dl_msg', { msg: err instanceof Error ? err.message : String(err) }),
        err,
      );
    }
  }

  async function handleExtend(): Promise<void> {
    if (!curPending || resolving) return;
    const target = curPending;
    if (isPendingExpired(target, nowMs)) {
      toast(t('be.auto_forwarded'));
      return;
    }
    resolving = true;
    try {
      const res = await extendPendingBreakpoint(target.id);
      if (res?.deadlineMs) {
        allPending = allPending.map((it) =>
          it.id === target.id ? { ...it, deadlineMs: Number(res.deadlineMs) } : it,
        );
      }
      nowMs = Date.now();
      toast(res?.capped ? t('be.extend_capped') : t('be.extended_60'));
    } catch (err) {
      if (isBreakpointGoneError(err)) {
        toast(t('be.auto_forwarded'));
        await pollPending();
      } else {
        toastError(
          t('be.extend_msg', { msg: err instanceof Error ? err.message : String(err) }),
          err,
        );
      }
    } finally {
      resolving = false;
    }
  }

  async function handleResolve(action: 'resume' | 'abort', applyEdits = true): Promise<void> {
    if (!curPending || !curDraft || resolving) return;
    if (isPendingExpired(curPending, nowMs)) {
      toast(t('be.auto_forwarded'));
      await pollPending();
      return;
    }
    const payload = buildResolveAction(action, curPending, curDraft, { applyEdits });
    resolving = true;
    try {
      await resolvePendingBreakpoint(curPending.id, payload);
      toast(
        action === 'abort'
          ? t('be.aborted')
          : applyEdits
            ? t('dw.forwarded_msg')
            : t('be.forwarded_orig'),
      );
    } catch (err) {
      if (isBreakpointGoneError(err)) {
        toast(t('be.auto_forwarded_60'));
      } else {
        toastError(
          t('be.exec_msg', { msg: err instanceof Error ? err.message : String(err) }),
          err,
        );
      }
    } finally {
      resolving = false;
    }
    await pollPending();
  }

  async function handleResolveAll(action: 'resume' | 'abort', applyEdits = true): Promise<void> {
    if (resolving) return;
    const active = phaseList.filter((p) => !isPendingExpired(p, nowMs));
    if (active.length === 0) {
      toast(t('be.no_pending'));
      return;
    }
    resolving = true;
    let okCount = 0;
    let failCount = 0;
    try {
      for (const p of active) {
        const d = drafts[p.id];
        if (!d) continue;
        try {
          await resolvePendingBreakpoint(
            p.id,
            buildResolveAction(action, p, d, { applyEdits }),
          );
          okCount++;
        } catch (err) {
          if (isBreakpointGoneError(err)) continue;
          failCount++;
        }
      }
    } finally {
      resolving = false;
    }
    const failPart = failCount > 0 ? t('be.fail_count_part', { n: failCount }) : '';
    toast(
      action === 'abort'
        ? t('be.aborted_n', { ok: okCount, fail: failPart })
        : applyEdits
          ? t('be.executed_n', { ok: okCount, fail: failPart })
          : t('be.forwarded_n', { ok: okCount, fail: failPart }),
    );
    await pollPending();
  }

  async function confirmAbortAll(): Promise<void> {
    if (resolving || abortConfirmOpen) return;
    const active = phaseList.filter((p) => !isPendingExpired(p, nowMs));
    if (active.length === 0) {
      toast(t('be.no_pending'));
      return;
    }
    if (active.length < 2) {
      await handleResolveAll('abort', true);
      return;
    }
    abortConfirmOpen = true;
    try {
      const ok = await confirmDialog({
        text: t('be.abort_all_confirm', { n: active.length, side: sideLabel }),
        okText: t('htmlui.bp_abort_all'),
        cancelText: t('common.cancel'),
        okVariant: 'danger',
      });
      if (!ok) return;
    } finally {
      abortConfirmOpen = false;
    }
    await handleResolveAll('abort', true);
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout();
      return;
    }
    const opener = phase === 'response' ? shellOpen.breakpointResp : shellOpen.breakpointExec;
    void opener({
      onUnavailable: () => toast(phase === 'response' ? t('be.no_resp_exec') : t('be.no_exec_win')),
    });
  }

  $effect(() => {
    const p = phase;
    if (p === 'request' && activeTab === 'stat') {
      activeTab = 'param';
    } else if (p === 'response' && activeTab === 'param') {
      activeTab = 'stat';
    }
  });

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;

    void pollPending();
    if (mode === 'window') {
      const win = window as unknown as { bpPrewarmReady?: () => void };
      if (typeof win.bpPrewarmReady === 'function') {
        try {
          win.bpPrewarmReady();
        } catch {
          /* ignore */
        }
      }
    }

    const pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollPending();
    }, 600);
    const tickTimer = setInterval(() => {
      nowMs = Date.now();
    }, 500);
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || resolving || jsonDlgOpen) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void handleResolveAll('resume', true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        void confirmAbortAll();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      window.removeEventListener('keydown', onKeyDown);
      revokeAllImages();
    };
  });
</script>

{#snippet execContent()}
  <div class="bp-exec-shell" data-testid={`bp-exec-root-${phase}`} data-phase={phase}>
    <div class="bp-exec-layout">
      <!-- Left 288px pending queue sidebar -->
      <aside class="bp-exec-sidebar" data-testid="bp-exec-sidebar">
        <div class="bp-exec-sb-head">
          <div class="bp-exec-sb-title">
            <span>{t('htmlui.bp_pending')}</span>
            <RuleStatusPill
              label={phase === 'response' ? t('col.resp') : t('col.req')}
              tone={phase === 'response' ? 'tertiary' : 'primary'}
            />
          </div>
          <span class="bp-exec-count" data-testid="bp-exec-count">{phaseList.length}</span>
        </div>

        <div class="bp-exec-queue" data-testid="bp-exec-queue">
          {#if phaseList.length === 0}
            <div class="bp-exec-queue-empty" data-testid="bp-exec-queue-empty">
              {t('bi.no_pending_side', { side: sideLabel })}
            </div>
          {:else}
            {#each phaseList as item (item.id)}
              {@const disp = splitUrlDisplay(item.url, item.host)}
              {@const itemDraft = drafts[item.id]}
              {@const itemDirty = isDraftDirty(item, itemDraft)}
              {@const itemExp = isPendingExpired(item, nowMs)}
              {@const badgeText =
                phase === 'response' && item.statusCode
                  ? String(item.statusCode)
                  : (item.method || '-').toUpperCase()}
              <div
                role="button"
                tabindex="0"
                class="bp-qrow"
                class:is-active={curPending?.id === item.id}
                class:is-expired={itemExp}
                data-tip={item.url}
                data-testid={`bp-exec-row-${item.id}`}
                onclick={() => {
                  curId = item.id;
                }}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    curId = item.id;
                  }
                }}
              >
                <div class="bp-qrow-top">
                  <span class={`bp-method-badge ${phase === 'request' ? methodBadgeClass(item.method) : ''}`}>
                    {badgeText}
                  </span>
                  <span class="bp-qrow-path">{disp.shortPath}</span>
                  {#if itemExp}
                    <RuleStatusPill label={t('be.timeout_short')} tone="error" />
                  {:else if itemDirty}
                    <RuleStatusPill label={t('be.dirty_short')} tone="warning" />
                  {/if}
                </div>
                <div class="bp-qrow-sub">
                  <span class="bp-qrow-host">{disp.host}</span>
                  {#if itemDirty && !itemExp}
                    <button
                      type="button"
                      class="bp-qrow-restore"
                      data-tip={t('bi.revert_tip')}
                      data-testid={`bp-exec-restore-${item.id}`}
                      onclick={(e) => {
                        e.stopPropagation();
                        restoreDraft(item.id);
                      }}
                    >
                      {t('fa.restore')}
                    </button>
                  {/if}
                </div>
              </div>
            {/each}
          {/if}
        </div>
      </aside>

      <!-- Right main editor pane -->
      <div class="bp-exec-main">
        {#if !curPending || !curDraft}
          <div class="bp-exec-empty" data-testid="bp-exec-empty">
            <div>{t('bi.no_pending_side', { side: sideLabel })}</div>
            <div class="bp-exec-empty-sub">{t('bi.no_pending_sub', { side: sideLabel })}</div>
          </div>
        {:else}
          {@const disp = splitUrlDisplay(curDraft.url || curPending.url, curPending.host)}
          {@const fullUrl = curDraft.url || curPending.url || ''}
          {@const topBadge =
            phase === 'response' && curDraft.statusCode
              ? String(curDraft.statusCode)
              : (curDraft.method || curPending.method || '-').toUpperCase()}

          <!-- Top URL + countdown + Extend bar -->
          <div class="bp-exec-topbar" data-testid="bp-exec-topbar">
            <div class="bp-exec-url-wrap">
              <span
                class={`bp-method-badge ${phase === 'request' ? methodBadgeClass(curDraft.method || curPending.method) : ''}`}
              >
                {topBadge}
              </span>
              <span class="bp-exec-url" data-tip={fullUrl} data-testid="bp-exec-url">
                {fullUrl}
              </span>
              <button
                type="button"
                class="rm-btn rm-btn-icon rm-btn-ghost"
                aria-label={t('be.copy_url')}
                data-tip={t('be.copy_url')}
                data-testid="bp-exec-copy-url"
                onclick={() => copyText(fullUrl, t('be.copied_url'))}
              >
                <Icon name="ic_action_copy" size={14} />
              </button>
            </div>

            <span
              class="bp-exec-timer"
              class:is-warn={curCountdown.state === 'warn'}
              class:is-expired={curCountdown.state === 'expired'}
              data-testid="bp-exec-timer"
            >
              {curCountdown.expired
                ? t('be.timeout_short')
                : t('be.countdown', { n: curCountdown.leftSec })}
            </span>

            <button
              type="button"
              class="rm-btn"
              disabled={!usable || curExtendCapped}
              data-tip={curExpired
                ? t('be.extend_expired_tip')
                : curExtendCapped
                  ? t('be.extend_capped_tip')
                  : t('htmlui.bp_extend_tip')}
              data-testid="bp-exec-extend"
              onclick={() => void handleExtend()}
            >
              {t('be.extend_short')}
            </button>
          </div>

          <!-- Metadata bar -->
          <div class="bp-exec-meta" data-testid="bp-exec-meta">
            {#if curPending.ruleName}
              <span>{t('bi.hit_bp', { name: curPending.ruleName })}</span>
              <span class="bp-exec-meta-sep" aria-hidden="true">|</span>
            {/if}
            {#if disp.host}
              <span class="bp-exec-meta-host">{disp.host}</span>
              <span class="bp-exec-meta-sep" aria-hidden="true">|</span>
            {/if}
            <RuleStatusPill
              label={phase === 'request' ? t('bi.phase_req') : t('bi.phase_resp')}
              tone={phase === 'request' ? 'primary' : 'tertiary'}
              testId="bp-exec-phase-pill"
            />
            {#if curExpired}
              <RuleStatusPill label={t('be.timeout_banner')} tone="error" testId="bp-exec-expired-pill" />
            {:else if curDirty}
              <RuleStatusPill label={t('bi.dirty_inline')} tone="warning" testId="bp-exec-dirty-pill" />
            {/if}
          </div>

          <!-- Phase-specific tabs -->
          <div class="bp-exec-tabs" role="tablist" data-testid="bp-exec-tabs">
            {#each tabs as tab (tab.id)}
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                class="bp-exec-tab"
                class:is-active={activeTab === tab.id}
                data-testid={`bp-exec-tab-${tab.id}`}
                onclick={() => {
                  activeTab = tab.id;
                }}
              >
                {tab.label}
              </button>
            {/each}
          </div>

          <!-- Active tab panel -->
          <div class="bp-exec-body" data-testid={`bp-exec-pane-${activeTab}`}>
            {#if activeTab === 'param' && phase === 'request'}
              {@const queryRows = ensureRowsWithBlank(parseQueryUrl(curDraft.url).pairs)}
              <div class="bp-exec-hint">{t('bi.query_hint')}</div>
              <table class="bp-kv-table" data-testid="bp-exec-query-table">
                <thead>
                  <tr>
                    <th class="bp-kv-col-k">{t('wp.name_label')}</th>
                    <th>{t('bi.val_ph')}</th>
                    <th class="bp-kv-col-del"></th>
                  </tr>
                </thead>
                <tbody>
                  {#each queryRows as kv, idx (idx)}
                    <tr>
                      <td>
                        <input
                          type="text"
                          class="bp-kv-input"
                          value={kv[0]}
                          placeholder={t('wp.name_label')}
                          oninput={(e) =>
                            updateQueryPair(idx, (e.currentTarget as HTMLInputElement).value, kv[1])}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          class="bp-kv-input"
                          value={kv[1]}
                          placeholder={t('bi.val_ph')}
                          oninput={(e) =>
                            updateQueryPair(idx, kv[0], (e.currentTarget as HTMLInputElement).value)}
                        />
                      </td>
                      <td class="bp-kv-del-cell">
                        <button
                          type="button"
                          class="rm-btn rm-btn-icon rm-btn-ghost"
                          aria-label={t('re.del_row')}
                          data-tip={t('re.del_row')}
                          onclick={() => removeQueryPair(idx)}
                        >
                          <Icon name="ic_action_remove" size={12} />
                        </button>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {:else if activeTab === 'stat' && phase === 'response'}
              <div class="bp-stat-row">
                <div class="bp-stat-sel">
                  <Qsel
                    id="bpExecStatSel"
                    selectTestid="bp-exec-stat-sel"
                    options={statusOptions}
                    value={curStatusSelect}
                    onchange={handleStatusSelectChange}
                    ariaLabel={t('fl.find_status')}
                  />
                </div>
                <input
                  type="number"
                  min="100"
                  max="599"
                  class="bp-stat-custom"
                  placeholder="100~599"
                  value={curDraft.statusCode}
                  data-testid="bp-exec-stat-custom"
                  oninput={(e) => {
                    const n = Number.parseInt((e.currentTarget as HTMLInputElement).value, 10);
                    if (Number.isFinite(n) && n >= 100 && n <= 599) {
                      updateDraft(curPending.id, { ...curDraft, statusCode: n });
                    }
                  }}
                />
              </div>
              <div class="bp-exec-hint">{t('bi.status_hint')}</div>
            {:else if activeTab === 'hdr'}
              {@const hdrRows = ensureRowsWithBlank(
                phase === 'response' ? curDraft.respHeaders : curDraft.reqHeaders,
              )}
              {#if phase === 'response'}
                <div class="bp-exec-hint">{t('bi.resp_hdr_hint')}</div>
              {/if}
              <table class="bp-kv-table" data-testid="bp-exec-headers-table">
                <thead>
                  <tr>
                    <th class="bp-kv-col-k">{t('wp.name_label')}</th>
                    <th>{t('bi.val_ph')}</th>
                    <th class="bp-kv-col-del"></th>
                  </tr>
                </thead>
                <tbody>
                  {#each hdrRows as kv, idx (idx)}
                    <tr>
                      <td>
                        <input
                          type="text"
                          class="bp-kv-input"
                          value={kv[0]}
                          placeholder={t('wp.name_label')}
                          oninput={(e) =>
                            updateHeaderPair(
                              idx,
                              (e.currentTarget as HTMLInputElement).value,
                              kv[1],
                            )}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          class="bp-kv-input"
                          value={kv[1]}
                          placeholder={t('bi.val_ph')}
                          oninput={(e) =>
                            updateHeaderPair(
                              idx,
                              kv[0],
                              (e.currentTarget as HTMLInputElement).value,
                            )}
                        />
                      </td>
                      <td class="bp-kv-del-cell">
                        <button
                          type="button"
                          class="rm-btn rm-btn-icon rm-btn-ghost"
                          aria-label={t('re.del_row')}
                          data-tip={t('re.del_row')}
                          onclick={() => removeHeaderPair(idx)}
                        >
                          <Icon name="ic_action_remove" size={12} />
                        </button>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {:else if activeTab === 'body'}
              <div class="bp-body-head">
                <RuleStatusPill label={bodyKindLabel(curBodyKind)} tone="neutral" />
                <span class="bp-body-size">
                  {formatByteSize(curBodySize)}{curBodyCT ? ` · ${curBodyCT}` : ''}
                </span>
                {#if curHasRepl}
                  <RuleStatusPill label={t('be.replaced_pending_hint')} tone="warning" />
                  <button
                    type="button"
                    class="rm-btn"
                    data-testid="bp-exec-revert-all"
                    onclick={() => void handleRevertBody(-2)}
                  >
                    {t('be.revert_all')}
                  </button>
                {/if}
              </div>

              {#if curBodyKind === 'multipart'}
                <!-- Inline .bpparts cards (NO #bpPartDlg modal!) -->
                <div class="bpparts" data-testid="bp-exec-parts">
                  {#each curParts as pt (pt.index)}
                    {@const partImgKey = `${curPending.id}|${bodySideOf(curPending)}|${pt.index}`}
                    <div class="bppart" data-testid={`bp-exec-part-${pt.index}`}>
                      <div class="bppart-hd">
                        <span class="bppart-name">
                          {pt.name || t('be.part_n', { n: pt.index + 1 })}
                        </span>
                        {#if pt.filename}
                          <span class="bppart-file">{pt.filename}</span>
                        {/if}
                        <span class="bppart-meta">
                          {[pt.contentType || '', formatByteSize(pt.size)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {#if pt.replaced}
                          <RuleStatusPill
                            label={`${t('be.replaced')}${pt.replacedName ? `: ${pt.replacedName}` : ''}`}
                            tone="warning"
                          />
                        {/if}
                        <div class="bppart-acts">
                          <button
                            type="button"
                            class="rm-btn"
                            disabled={!usable}
                            data-testid={`bp-part-replace-${pt.index}`}
                            onclick={() => pickAndReplacePart(pt.index, Boolean(pt.isImage))}
                          >
                            {pt.isImage ? t('be.change_img') : t('be.change_file')}
                          </button>
                          <button
                            type="button"
                            class="rm-btn"
                            data-testid={`bp-part-download-${pt.index}`}
                            onclick={() => void handleDownloadBody(pt.index)}
                          >
                            {t('be.download')}
                          </button>
                          {#if pt.replaced}
                            <button
                              type="button"
                              class="rm-btn"
                              disabled={!usable}
                              data-testid={`bp-part-revert-${pt.index}`}
                              onclick={() => void handleRevertBody(pt.index)}
                            >
                              {t('fa.restore')}
                            </button>
                          {/if}
                        </div>
                      </div>
                      {#if pt.isImage && imgUrls[partImgKey]}
                        <div class="bp-img-wrap small">
                          <img class="bp-img-el" src={imgUrls[partImgKey]} alt={pt.filename || pt.name || ''} />
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
                <div class="bp-exec-hint">{t('be.multipart_hint')}</div>
              {:else if curBodyKind === 'image'}
                {@const fullImgKey = `${curPending.id}|${bodySideOf(curPending)}|-1`}
                <div class="bp-img-box" data-testid="bp-exec-image-box">
                  <div class="bp-img-wrap">
                    {#if imgUrls[fullImgKey]}
                      <img class="bp-img-el" src={imgUrls[fullImgKey]} alt={t('fl.mime_image')} />
                    {/if}
                  </div>
                  <div class="bp-img-acts">
                    <button
                      type="button"
                      class="rm-btn"
                      disabled={!usable}
                      data-testid="bp-body-replace"
                      onclick={() => pickAndReplacePart(-1, true)}
                    >
                      {t('be.change_img')}
                    </button>
                    <button
                      type="button"
                      class="rm-btn"
                      data-testid="bp-body-download"
                      onclick={() => void handleDownloadBody(-1)}
                    >
                      {t('be.download_orig')}
                    </button>
                    {#if curHasRepl}
                      <button
                        type="button"
                        class="rm-btn"
                        disabled={!usable}
                        data-testid="bp-body-revert"
                        onclick={() => void handleRevertBody(-1)}
                      >
                        {t('be.revert_orig')}
                      </button>
                    {/if}
                  </div>
                </div>
              {:else if curBodyKind === 'binary'}
                <div class="bp-exec-hint">{t('be.bin_hint')}</div>
                <div class="bp-img-acts">
                  <button
                    type="button"
                    class="rm-btn"
                    disabled={!usable}
                    data-testid="bp-body-replace"
                    onclick={() => pickAndReplacePart(-1, false)}
                  >
                    {t('be.change_file')}
                  </button>
                  <button
                    type="button"
                    class="rm-btn"
                    data-testid="bp-body-download"
                    onclick={() => void handleDownloadBody(-1)}
                  >
                    {t('be.download')}
                  </button>
                  {#if curHasRepl}
                    <button
                      type="button"
                      class="rm-btn"
                      disabled={!usable}
                      data-testid="bp-body-revert"
                      onclick={() => void handleRevertBody(-1)}
                    >
                      {t('fa.restore')}
                    </button>
                  {/if}
                </div>
              {:else}
                <div class="bp-body-toolbar">
                  <Qsel
                    id="bpExecBodyType"
                    selectTestid="bp-exec-body-type"
                    options={bodyTypeOptions}
                    value={curBodyType}
                    onchange={handleBodyTypeChange}
                    ariaLabel={t('ma.scope_body')}
                  />
                  <div class="bp-body-toolbar-acts">
                    {#if curDraft.bodyLoaded && !(phase === 'request' && curBodyType === 'form')}
                      <button
                        type="button"
                        class="rm-btn"
                        onclick={() => copyText(curBodyText, t('common.copied'))}
                      >
                        {t('common.copy')}
                      </button>
                    {/if}
                    {#if curBodySize > 0}
                      <button
                        type="button"
                        class="rm-btn"
                        onclick={() => void handleDownloadBody(-1)}
                      >
                        {t('be.download')}
                      </button>
                    {/if}
                  </div>
                </div>

                {#if !curDraft.bodyLoaded}
                  <div class="bp-body-load-box">
                    <button
                      type="button"
                      class="rm-btn"
                      data-testid="bp-exec-load-body"
                      onclick={() => void handleLoadBody()}
                    >
                      {t('be.load_body_btn', { size: formatByteSize(curBodySize) })}
                    </button>
                    <span class="bp-exec-hint">{t('be.big_body_hint')}</span>
                  </div>
                {:else if phase === 'request' && curBodyType === 'form'}
                  {@const formRows = ensureRowsWithBlank(parseFormBody(curDraft.reqBody))}
                  <div class="bp-exec-hint">{t('bi.form_hint')}</div>
                  <table class="bp-kv-table" data-testid="bp-exec-form-table">
                    <thead>
                      <tr>
                        <th class="bp-kv-col-k">{t('wp.name_label')}</th>
                        <th>{t('bi.val_ph')}</th>
                        <th class="bp-kv-col-del"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {#each formRows as kv, idx (idx)}
                        {@const isJsonVal = Boolean(tryParseJsonObject(kv[1]))}
                        <tr>
                          <td>
                            <input
                              type="text"
                              class="bp-kv-input"
                              value={kv[0]}
                              placeholder={t('wp.name_label')}
                              oninput={(e) =>
                                updateFormPair(
                                  idx,
                                  (e.currentTarget as HTMLInputElement).value,
                                  kv[1],
                                )}
                            />
                          </td>
                          <td>
                            <div class="bp-kv-valwrap">
                              <input
                                type="text"
                                class="bp-kv-input"
                                value={kv[1]}
                                placeholder={t('bi.val_ph')}
                                oninput={(e) =>
                                  updateFormPair(
                                    idx,
                                    kv[0],
                                    (e.currentTarget as HTMLInputElement).value,
                                  )}
                              />
                              {#if isJsonVal}
                                <button
                                  type="button"
                                  class="rm-btn"
                                  data-tip={t('bi.json_fmt_tip')}
                                  onclick={() => openFormJsonEditor(idx, kv[0], kv[1])}
                                >
                                  JSON
                                </button>
                              {/if}
                            </div>
                          </td>
                          <td class="bp-kv-del-cell">
                            <button
                              type="button"
                              class="rm-btn rm-btn-icon rm-btn-ghost"
                              aria-label={t('re.del_row')}
                              data-tip={t('re.del_row')}
                              onclick={() => removeFormPair(idx)}
                            >
                              <Icon name="ic_action_remove" size={12} />
                            </button>
                          </td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                {:else}
                  <div class="bp-body-editor-wrap">
                    <RuleCodeEditor
                      value={curBodyText}
                      lang={curBodyLang}
                      bind:wordWrap
                      highlightVars={false}
                      testId="bp-exec-body-editor"
                      onChange={(next) => {
                        updateDraft(curPending.id, withDraftBody(curDraft, next));
                      }}
                    />
                  </div>
                {/if}
              {/if}
            {:else if activeTab === 'raw'}
              {#if curIsBinaryOrMultipart}
                <div class="bp-exec-hint">{t('be.raw_ro_hint')}</div>
                {#if !curDraft.rawLoaded}
                  <div class="bp-body-load-box">
                    <button
                      type="button"
                      class="rm-btn"
                      data-testid="bp-exec-load-raw"
                      onclick={() => void handleLoadRaw()}
                    >
                      {t('be.load_raw_btn', { size: formatByteSize(curBodySize) })}
                    </button>
                  </div>
                {:else}
                  <div class="bp-body-editor-wrap">
                    <RuleCodeEditor
                      value={curDraft.rawText}
                      lang={editorLangForBody('text', curBodyCT, curBodyKind)}
                      readOnly={true}
                      highlightVars={false}
                      testId="bp-exec-raw-editor"
                    />
                  </div>
                {/if}
              {:else if !curDraft.bodyLoaded}
                <div class="bp-body-load-box">
                  <button
                    type="button"
                    class="rm-btn"
                    data-testid="bp-exec-load-body"
                    onclick={() => void handleLoadBody()}
                  >
                    {t('be.load_body_btn', { size: formatByteSize(curBodySize) })}
                  </button>
                </div>
              {:else}
                <div class="bp-body-editor-wrap">
                  <RuleCodeEditor
                    value={curBodyText}
                    lang={curBodyLang}
                    bind:wordWrap
                    highlightVars={false}
                    testId="bp-exec-raw-editor"
                    onChange={(next) => {
                      updateDraft(curPending.id, withDraftBody(curDraft, next));
                    }}
                  />
                </div>
              {/if}
            {/if}
          </div>
        {/if}
      </div>
    </div>

    <!-- Dual footer: batch group (>=2 pending) + current group -->
    <footer class="bp-exec-foot" data-testid="bp-exec-footer">
      {#if showBatch}
        <div class="bp-exec-foot-group" data-testid="bp-exec-batch-group">
          <span class="bp-exec-foot-lbl">{t('be.batch_lbl', { n: phaseList.length })}</span>
          <button
            type="button"
            class="rm-btn"
            disabled={!batchUsable}
            data-tip={t('be.batch_orig_tip')}
            data-testid="bp-exec-continue-all"
            onclick={() => void handleResolveAll('resume', false)}
          >
            {t('be.batch_orig')}
          </button>
          <button
            type="button"
            class="rm-btn"
            disabled={!batchUsable}
            data-tip={t('be.batch_apply_tip')}
            data-testid="bp-exec-apply-all"
            onclick={() => void handleResolveAll('resume', true)}
          >
            {t('be.batch_apply')}
          </button>
          <button
            type="button"
            class="rm-btn bp-btn-danger"
            disabled={!batchUsable}
            data-tip={t('be.batch_abort_tip')}
            data-testid="bp-exec-abort-all"
            onclick={() => void confirmAbortAll()}
          >
            {t('htmlui.bp_abort_all')}
          </button>
        </div>
      {/if}

      <div class="bp-exec-foot-group is-current" data-testid="bp-exec-current-group">
        {#if showBatch}
          <span class="bp-exec-foot-lbl">{t('be.current_lbl')}</span>
        {/if}
        <button
          type="button"
          class="rm-btn bp-btn-danger"
          disabled={!usable}
          data-tip={curExpired ? t('be.expired_action_tip') : t('be.abort_tip_short')}
          data-testid="bp-exec-abort"
          onclick={() => void handleResolve('abort', false)}
        >
          {t('htmlui.bp_abort')}
        </button>
        <button
          type="button"
          class="rm-btn"
          disabled={!(usable && curDirty)}
          data-tip={curExpired
            ? t('be.expired_action_tip')
            : curDirty
              ? t('be.release_orig_tip')
              : t('be.release_orig_clean_tip')}
          data-testid="bp-exec-release-orig"
          onclick={() => void handleResolve('resume', false)}
        >
          {t('be.release_orig')}
        </button>
        <button
          type="button"
          class="rm-btn rm-btn-primary"
          disabled={!usable}
          data-tip={curExpired
            ? t('be.expired_action_tip')
            : curDirty
              ? t('be.release_dirty_tip')
              : t('be.release_clean_tip')}
          data-testid="bp-exec-apply"
          onclick={() => void handleResolve('resume', true)}
        >
          {curDirty && !curExpired ? t('be.apply_release') : t('be.release')}
        </button>
      </div>
    </footer>
  </div>
{/snippet}

{#if mode === 'window'}
  {@render execContent()}
{:else}
  <ModalShell
    bind:open
    tier="rich"
    width="1160px"
    height="780px"
    title={modalTitle}
    testId={`bp-exec-modal-${phase}`}
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render execContent()}
  </ModalShell>
{/if}

{#if jsonDlgOpen}
  <ModalShell
    bind:open={jsonDlgOpen}
    tier="sub-modal"
    width="720px"
    title={`${t('be.json_editor_title')} · ${jsonDlgKey}`}
    dirty={jsonDlgText !== jsonDlgBaseline}
    dirtyMessage={t('be.json_discard_confirm')}
    testId="bp-exec-json-modal"
  >
    <div class="bp-body-toolbar" style="padding: 8px 16px;">
      <span class="bp-exec-hint">{t('be.json_apply_hint')}</span>
      <div class="bp-body-toolbar-acts">
        <button
          type="button"
          class="rm-btn"
          onclick={() => {
            try {
              jsonDlgText = JSON.stringify(JSON.parse(jsonDlgText), null, 2);
            } catch {
              toast(t('be.json_err_no_fmt'));
            }
          }}
        >
          {t('re.act_format')}
        </button>
        <button
          type="button"
          class="rm-btn"
          onclick={() => {
            try {
              jsonDlgText = JSON.stringify(JSON.parse(jsonDlgText));
            } catch {
              toast(t('be.json_err_no_min'));
            }
          }}
        >
          {t('re.act_minify')}
        </button>
      </div>
    </div>
    <div class="bp-body-editor-wrap" style="padding: 0 16px 12px; min-height: 280px;">
      <RuleCodeEditor
        bind:value={jsonDlgText}
        lang="json"
        highlightVars={false}
        testId="bp-exec-json-editor"
      />
    </div>
    {#snippet footer()}
      <button
        type="button"
        class="rm-btn"
        onclick={() => {
          jsonDlgOpen = false;
        }}
      >
        {t('common.cancel')}
      </button>
      <button type="button" class="rm-btn rm-btn-primary" onclick={applyFormJsonEditor}>
        {t('common.apply')}
      </button>
    {/snippet}
  </ModalShell>
{/if}
