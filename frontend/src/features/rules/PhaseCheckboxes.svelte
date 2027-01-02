<script lang="ts">
  import { t } from '../../lib/i18n.svelte';

  interface Props {
    req?: boolean;
    resp?: boolean;
    reqLabel?: string;
    respLabel?: string;
    disabled?: boolean;
    requireOne?: boolean;
    testId?: string;
    onChange?: (next: { req: boolean; resp: boolean }) => void;
  }

  let {
    req = $bindable(true),
    resp = $bindable(false),
    reqLabel,
    respLabel,
    disabled = false,
    requireOne = false,
    testId,
    onChange,
  }: Props = $props();

  function toggleReq(checked: boolean): void {
    if (disabled) return;
    if (requireOne && !checked && !resp) return;
    req = checked;
    onChange?.({ req, resp });
  }

  function toggleResp(checked: boolean): void {
    if (disabled) return;
    if (requireOne && !checked && !req) return;
    resp = checked;
    onChange?.({ req, resp });
  }
</script>

<div class="rm-phases" data-testid={testId}>
  <label class="rm-phase-item" class:disabled={disabled}>
    <input
      type="checkbox"
      checked={req}
      {disabled}
      onchange={(e) => toggleReq((e.currentTarget as HTMLInputElement).checked)}
    />
    <span>{reqLabel ?? t('sc.phase_req_short')}</span>
  </label>
  <label class="rm-phase-item" class:disabled={disabled}>
    <input
      type="checkbox"
      checked={resp}
      {disabled}
      onchange={(e) => toggleResp((e.currentTarget as HTMLInputElement).checked)}
    />
    <span>{respLabel ?? t('sc.phase_resp_short')}</span>
  </label>
</div>
