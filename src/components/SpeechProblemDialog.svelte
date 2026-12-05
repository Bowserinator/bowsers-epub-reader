<script lang="ts">
  import { app } from '../app/app.svelte';
  import { onBackdrop, trap } from '../app/actions';
  const problem = $derived(app.speechProblem!);
  const close = () => (app.speechProblem = null);
</script>

<div class="overlay" role="presentation" onpointerdown={onBackdrop(close)}>
  <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="sp-h" aria-describedby="sp-d" style="max-width:min(480px,92vw)" use:trap>
    <h2 id="sp-h">{problem.title}</h2>
    <p id="sp-d" class="msg">{problem.message}</p>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
      <button class="btn" onclick={() => { app.openSpeechSettings(); close(); }}>Speech settings</button>
      <button class="btn primary" data-autofocus onclick={close}>OK</button>
    </div>
  </div>
</div>

<style>
  .msg { margin: 0; white-space: pre-wrap; }
</style>
