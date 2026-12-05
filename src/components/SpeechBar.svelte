<script lang="ts">
  import Settings from 'carbon-icons-svelte/lib/Settings.svelte';
  import Dropdown from './Dropdown.svelte';
  import SpeechIcon from './SpeechIcon.svelte';
  import { app } from '../app/app.svelte';
  import { TTS_SLEEP_MINUTES, TTS_SPEEDS, TTS_STOP_AT, type TtsStopAt } from '../settings/defaults';

  const STOP_LABEL: Record<TtsStopAt, string> = { chapter: 'Stop at chapter end', book: 'Stop at book end', page: 'Stop at page end' };

  const e = $derived(app.effective);
  const speeds = $derived(TTS_SPEEDS.includes(e.ttsSpeed as never) ? [...TTS_SPEEDS] : [...TTS_SPEEDS, e.ttsSpeed].sort((a, b) => a - b));
  const speedOptions = $derived(speeds.map((v) => ({ value: String(v), label: `${v}x` })));
  const stopOptions = TTS_STOP_AT.map((v) => ({ value: v, label: STOP_LABEL[v] }));
  const sleepOptions = TTS_SLEEP_MINUTES.map((m) => ({ value: String(m), label: m ? `${m}m` : 'Never sleep' }));
  const level = $derived(e.ttsMuted ? 0 : e.ttsVolume);
</script>

<div class="speechbar" role="group" aria-label="Read aloud">
  <div class="side">
    <Dropdown compact direction="up" label="When to stop" options={stopOptions} value={e.ttsStopAt} onchange={(v) => app.setSpeechStopAt(v as TtsStopAt)} />
    <Dropdown compact direction="up" label="Sleep timer" options={sleepOptions} value={String(e.ttsSleepMinutes)} onchange={(v) => app.setSpeechSleep(Number(v))} />
  </div>
  <div class="center">
    <Dropdown compact direction="up" label="Speaking speed" options={speedOptions} value={String(e.ttsSpeed)} onchange={(v) => app.setSpeechSpeed(Number(v))} />
    <div class="transport">
      <button class="icon-btn" title="Previous sentence" aria-label="Previous sentence" onclick={() => app.speech.skip(-1)}><SpeechIcon name="back" /></button>
      <button class="play" title={app.speech.playing ? 'Pause' : 'Read aloud'} aria-label={app.speech.playing ? 'Pause' : 'Read aloud'} onclick={() => app.speech.togglePlay()}>
        <SpeechIcon name={app.speech.playing ? 'pause' : 'play'} size={16} />
      </button>
      <button class="icon-btn" title="Next sentence" aria-label="Next sentence" onclick={() => app.speech.skip(1)}><SpeechIcon name="forward" /></button>
    </div>
    <button class="icon-btn" title="Speech settings" aria-label="Speech settings" onclick={() => app.openSpeechSettings()}><Settings size={16} /></button>
  </div>
  <div class="side right">
    <button class="icon-btn" title={e.ttsMuted ? 'Unmute' : 'Mute'} aria-label={e.ttsMuted ? 'Unmute' : 'Mute'} aria-pressed={e.ttsMuted} onclick={() => app.toggleSpeechMuted()}>
      <SpeechIcon name={level === 0 ? 'mute' : 'volume'} />
    </button>
    <input class="volume" type="range" min="0" max="1" step="0.05" value={level} aria-label="Volume"
      oninput={(ev) => app.setSpeechVolume(Number(ev.currentTarget.value))} onchange={() => app.speech.restart()} />
  </div>
</div>

<style>
  .speechbar { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 8px; height: 28px; }
  .speechbar :global(.icon-btn) { min-width: 28px; min-height: 28px; height: 28px; padding: 0 6px; }
  .side { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .side.right { justify-content: flex-end; }
  .center { display: flex; align-items: center; gap: 8px; }
  .transport { display: flex; align-items: center; gap: 8px; margin: 0 28px; }
  .play { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: var(--accent); color: var(--on-accent); }
  .play:hover { filter: brightness(1.08); }
  .volume { width: 96px; height: 28px; margin: 0; padding: 0; accent-color: var(--accent); cursor: pointer; }
  @media (max-width: 900px) { .volume { width: 56px; } .transport { margin: 0 12px; } }
</style>
