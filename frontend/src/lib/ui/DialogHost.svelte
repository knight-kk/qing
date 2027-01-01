<script lang="ts">
  // ============================================================
  // Global Dialog & ContextMenu Host (M1-Parity #18 Phase 1)
  //
  // Mount once inside App.svelte so imperative confirmDialog(),
  // nameDialog(), and showContextMenu() work from anywhere.
  // ============================================================
  import ConfirmDialog from './ConfirmDialog.svelte';
  import ContextMenu from './ContextMenu.svelte';
  import NameDialog from './NameDialog.svelte';
</script>

<ConfirmDialog />
<NameDialog />
<ContextMenu singleton={true} />
