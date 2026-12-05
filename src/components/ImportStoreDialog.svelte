<script lang="ts">
  import { app } from '../app/app.svelte';
  import { onBackdrop, trap } from '../app/actions';
  let busy = $state(false);
  const changes = $derived(app.storeImport ?? []);
  async function confirm() {
    busy = true;
    await app.confirmStoreImport();
    busy = false;
  }
</script>

<div class="overlay" role="presentation" onpointerdown={onBackdrop(() => app.cancelStoreImport())}>
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="import-h" style="max-width:min(760px,92vw);width:min(760px,92vw)" use:trap>
    <h2 id="import-h">Import data?</h2>
    <p class="muted">These changes will be made. Everything else is kept as it is.</p>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="code" role="region" aria-label="Changes" tabindex="0">
      <div class="grid">
        {#each changes as c}
          <span class="key">{c.key}</span>
          <span class="val" class:old={c.old !== null}>{c.old ?? '—'}</span>
          <span class="arrow">=&gt;</span>
          <span class="val" class:new={c.new !== null}>{c.new ?? '—'}</span>
        {/each}
      </div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
      <button class="btn" onclick={() => app.cancelStoreImport()} disabled={busy}>Cancel</button>
      <button class="btn primary" onclick={confirm} disabled={busy} data-autofocus>Import</button>
    </div>
  </div>
</div>

<style>
  .code { max-height: 50vh; overflow: auto; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 12px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--fs-base); }
  .grid { display: grid; grid-template-columns: max-content max-content max-content max-content; column-gap: 12px; row-gap: 2px; width: max-content; min-width: 100%; }
  .key { color: var(--muted); }
  .val { white-space: pre; padding: 0 4px; border-radius: 3px; }
  .val.old { background: rgba(218, 30, 40, 0.18); }
  .val.new { background: rgba(36, 161, 72, 0.24); }
  .arrow { color: var(--muted); }
</style>
