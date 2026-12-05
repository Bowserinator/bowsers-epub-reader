<script module lang="ts">
  export interface DropdownOption { value: string; label: string }
  let uid = 0;
</script>

<script lang="ts">
  import ChevronDown from 'carbon-icons-svelte/lib/ChevronDown.svelte';

  let { options, value, label, onchange, direction = 'auto', compact = false, disabled = false, minWidth }: {
    options: DropdownOption[];
    value: string;
    label: string;
    onchange: (value: string) => void;
    direction?: 'up' | 'down' | 'auto';
    compact?: boolean;
    disabled?: boolean;
    minWidth?: string;
  } = $props();

  const LIST_MAX_PX = 260;
  const ROW_PX = 28;
  const TYPEAHEAD_MS = 700;

  const id = `dd-${++uid}`;
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let list = $state<HTMLUListElement>();
  let open = $state(false);
  let up = $state(false);
  let active = $state(0);
  let typed = '';
  let typedAt = 0;

  const selected = $derived(options.findIndex((o) => o.value === value));
  const shown = $derived(options[selected]?.label ?? '');

  $effect(() => {
    if (open && list) (list.children[active] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  });

  function show() {
    if (disabled || open || !options.length) return;
    const r = root.getBoundingClientRect();
    const need = Math.min(LIST_MAX_PX, options.length * ROW_PX + 4);
    up = direction === 'up' || (direction === 'auto' && r.bottom + need > window.innerHeight && r.top > window.innerHeight - r.bottom);
    active = Math.max(0, selected);
    open = true;
  }

  function hide(refocus = false) {
    open = false;
    if (refocus) trigger?.focus();
  }

  function choose(i: number) {
    const o = options[i];
    hide(true);
    if (o && o.value !== value) onchange(o.value);
  }

  function search(ch: string) {
    const now = Date.now();
    typed = now - typedAt > TYPEAHEAD_MS ? ch : typed + ch;
    typedAt = now;
    const from = typed.length === 1 ? active + 1 : active;
    const hit = [...options.slice(from), ...options.slice(0, from)].find((o) => o.label.toLowerCase().startsWith(typed.toLowerCase()));
    if (hit) active = options.indexOf(hit);
  }

  function keydown(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') { handled(); show(); }
      return;
    }
    if (k === 'ArrowDown') { handled(); active = Math.min(options.length - 1, active + 1); }
    else if (k === 'ArrowUp') { handled(); active = Math.max(0, active - 1); }
    else if (k === 'Home') { handled(); active = 0; }
    else if (k === 'End') { handled(); active = options.length - 1; }
    else if (k === 'Enter' || k === ' ') { handled(); choose(active); }
    else if (k === 'Escape') { handled(); hide(true); }
    else if (k === 'Tab') hide();
    else if (k.length === 1) { handled(); search(k); }
  }
</script>

<svelte:window onpointerdown={(e) => { if (open && !root.contains(e.target as Node)) hide(); }} onblur={() => hide()} />

<div class="dd" class:compact bind:this={root} style:min-width={minWidth}>
  <button type="button" role="combobox" class="dd-trigger" bind:this={trigger} {disabled} aria-label={label} aria-haspopup="listbox" aria-expanded={open}
    aria-controls={open ? `${id}-list` : undefined} aria-activedescendant={open ? `${id}-${active}` : undefined}
    onclick={() => (open ? hide() : show())} onkeydown={keydown}>
    <span class="dd-label">{shown}</span>
    <span class="dd-chevron" class:open><ChevronDown size={16} /></span>
  </button>
  {#if open}
    <ul class="popover dd-list" class:up id="{id}-list" role="listbox" aria-label={label} bind:this={list}>
      {#each options as o, i (o.value)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li id="{id}-{i}" role="option" aria-selected={i === selected} class:active={i === active} onclick={() => choose(i)} onpointermove={() => (active = i)}>{o.label}</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .dd { position: relative; display: inline-block; min-width: 0; max-width: 100%; }
  .dd-trigger { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-height: var(--control-h); padding: 0 6px 0 10px; text-align: left; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); }
  .dd-trigger:hover:not(:disabled) { background: var(--hover); }
  .dd-trigger:disabled { color: var(--muted); cursor: not-allowed; }
  .compact .dd-trigger { min-height: 24px; height: 24px; padding: 0 4px 0 8px; }
  .dd-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dd-chevron { display: inline-flex; flex: 0 0 auto; transition: transform var(--motion); }
  .dd-chevron.open { transform: rotate(180deg); }
  .dd-list { position: absolute; left: 0; top: calc(100% + 2px); min-width: 100%; max-width: min(480px, 90vw); max-height: 260px; overflow-y: auto; margin: 0; padding: 2px 0; list-style: none; }
  .dd-list.up { top: auto; bottom: calc(100% + 2px); }
  .dd-list li { display: block; padding: 0 10px; line-height: var(--row-h); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
  .dd-list li.active { background: var(--hover); }
  .dd-list li[aria-selected='true'] { box-shadow: inset 3px 0 0 var(--accent); font-weight: 600; }
</style>
