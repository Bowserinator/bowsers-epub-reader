<script lang="ts">
  import { fade } from 'svelte/transition';
  import { app } from '../app/app.svelte';
  import { placeTooltip, POPUP_MARGIN, TOOLTIP_MAX_WIDTH } from '../app/actions';
  const f = $derived(app.footnote!);
  let ht = $state(0);
  const width = $derived(Math.min(TOOLTIP_MAX_WIDTH, Math.max(0, app.viewportWidth - POPUP_MARGIN * 2)));
  const pos = $derived(placeTooltip(f.rect, width, ht));
</script>

<div class="popover fn" role="tooltip" lang={app.info?.language || undefined} transition:fade={{ duration: app.global.reducedAnimations ? 0 : 120 }} onpointerenter={() => app.holdFootnote()} onpointermove={() => app.holdFootnote()} onpointerleave={(e) => { if (!e.buttons) app.releaseFootnote(); }} bind:offsetHeight={ht} style="width:{width}px;left:{pos.left}px;top:{pos.top}px;visibility:{ht ? 'visible' : 'hidden'}">
  <div class="text">{f.text}</div>
  {#if f.page}<div class="page muted">{f.page}</div>{/if}
</div>

<style>
  .fn { --muted: #4f6b99; --border: #a9c3ee; background: #e4eefd; color: #12284a; width: min(360px, calc(100vw - 16px)); max-height: min(260px, calc(100vh - 16px)); overflow: auto; padding: 8px 12px; font-size: var(--fs-base); line-height: 1.3; }
  .page { margin-top: 4px; font-size: var(--fs-caption); }
</style>
