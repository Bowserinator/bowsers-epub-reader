// Reads the book aloud sentence by sentence and keeps the page marked at the spoken position.
import type { ReaderEngine } from '../reader/ReaderEngine';
import { splitWords, wordSchedule, type Piece } from '../reader/sentences';
import { applyPronunciations } from '../reader/pronunciation';
import type { ReaderSettings } from '../settings/defaults';
import { tts, ttsErrorCode, ttsErrorText, type TtsVoice } from './tts';
import { ipc, type SpeechSupport } from './ipc';
import type { UnlistenFn } from '@tauri-apps/api/event';

export interface SpeechHost {
  engine(): ReaderEngine | null;
  settings(): ReaderSettings;
  language(): string;
  fail(what: string, error: unknown): void;
  problem(title: string, message: string): void;
  notify(message: string): void;
}

/** Characters spoken per second at normal speed, until the voice in use has been timed. */
const DEFAULT_CPS = 14;
const TICK_MS = 50;
const VOICE_POLL_MS = 250;
const VOICE_POLL_TRIES = 20;
const REQUEST_TIMEOUT_MS = 10000;
const MINUTE_MS = 60000;
/** A finish reported sooner than this after an utterance began belongs to speech that was cut off. */
const MIN_UTTERANCE_MS = 120;
const LOOKAHEAD = 2;
const STALL_CHECK_MS = 2000;
const LINUX_HINT = 'Read aloud needs the Speech Dispatcher service and a speech synthesizer such as espeak-ng. The README lists the packages to install.';

interface Section { spineIndex: number; sentences: string[]; langs: string[] }

/** One sentence handed to the speech engine. */
interface Utterance {
  spineIndex: number;
  index: number;
  rate: number;
  text: string;
  words: Piece[];
  starts: number[];
  expectedMs: number;
  /** When the engine began speaking it; zero until then. */
  begun: number;
  nextCheck: number;
  done: Promise<boolean>;
  settle(ok: boolean): void;
}

const primaryLanguage = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('The speech engine did not respond.')), REQUEST_TIMEOUT_MS);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export class Speech {
  enabled = $state(false);
  playing = $state(false);
  voices = $state.raw<TtsVoice[]>([]);
  voicesStatus = $state<'idle' | 'loading' | 'ready' | 'none'>('idle');
  voicesError = $state('');

  private host: SpeechHost;
  private section: Section | null = null;
  private index = 0;
  /** Where in the current sentence speaking starts; zero unless the reader clicked a word. */
  private from = 0;
  private support: SpeechSupport | null = null;
  private sleepTimer: number | undefined;
  /** The page reading stopped on at its end, so that resuming carries on instead of rereading the page. */
  private heldPage: string | null = null;
  private epoch = 0;
  private stopping: Promise<unknown> = Promise.resolve();
  private queue: Utterance[] = [];
  private ticker: number | undefined;
  private checking = false;
  private shown: { utterance: Utterance; word: number } | null = null;
  private cps = DEFAULT_CPS;
  private unlisten: Promise<UnlistenFn>[] = [];

  constructor(host: SpeechHost) { this.host = host; }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this.listen();
      void this.loadVoices();
    } else this.shutdown();
  }

  /** Stops reading and removes the marks from the page. */
  shutdown() {
    this.clearSleep();
    this.interrupt();
    this.section = null;
    this.host.engine()?.clearSpeech();
    for (const u of this.unlisten) u.then((off) => off()).catch(() => { /* already gone */ });
    this.unlisten = [];
  }

  private listen() {
    if (this.unlisten.length) return;
    this.unlisten = [
      tts.on('speech:start', () => this.markBegun()),
      tts.on('speech:finish', () => this.finishHead()),
      tts.on('speech:error', (e) => { this.interrupt(); this.report(e.error ?? 'The speech engine reported an error.'); })
    ];
  }

  async loadVoices() {
    if (this.voicesStatus === 'loading' || this.voicesStatus === 'ready') return;
    this.voicesStatus = 'loading';
    this.voicesError = '';
    try {
      // Some engines finish starting up after the app does, and list no voices until then.
      let found: TtsVoice[] = [];
      for (let i = 0; i < VOICE_POLL_TRIES && !found.length; i++) {
        found = await tts.voices();
        if (!found.length) await sleep(VOICE_POLL_MS);
      }
      this.voices = [...found].sort((a, b) => a.language.localeCompare(b.language) || a.name.localeCompare(b.name));
      this.voicesStatus = found.length ? 'ready' : 'none';
    } catch (e) {
      this.voicesError = ttsErrorText(e);
      this.voicesStatus = 'none';
    }
  }

  private report(message: string) {
    const hint = this.support?.platform === 'linux' ? `\n\n${LINUX_HINT}` : '';
    this.host.problem('Could not read aloud', message + hint);
  }

  /** False, after telling the reader why, when the system cannot speak. */
  private async engineReady(): Promise<boolean> {
    this.support ??= await ipc.speechSupport().catch(() => null);
    if (this.support?.platform === 'linux' && !this.support.engineInstalled) {
      this.host.problem('Speech Dispatcher is not installed', `Reading aloud on Linux needs the Speech Dispatcher service, and it was not found on this system.\n\n${LINUX_HINT}`);
      return false;
    }
    return true;
  }

  previewVoice(id: string) {
    this.interrupt();
    tts.preview(id).catch((e) => this.host.fail('play the voice sample', ttsErrorText(e)));
  }

  /** Stops speaking without losing the position. */
  private interrupt() {
    this.epoch++;
    this.playing = false;
    this.dropQueue();
    this.stopping = tts.stop().catch(() => { /* nothing was speaking */ });
  }

  pause() {
    this.clearSleep();
    this.rememberWord();
    this.interrupt();
  }

  /** Makes the next play start at the word being read rather than at the start of its sentence. */
  private rememberWord() {
    const u = this.queue[0];
    if (!u || !u.begun || u.spineIndex !== this.section?.spineIndex || u.index !== this.index) return;
    this.from = u.words[this.wordAt(u, performance.now())]?.start ?? this.from;
  }

  /** The word of an utterance that is being spoken at a moment. */
  private wordAt(u: Utterance, now: number): number {
    const frac = Math.min(0.999, (now - u.begun) / Math.max(1, u.expectedMs));
    let w = 0;
    while (w + 1 < u.starts.length && u.starts[w + 1] <= frac) w++;
    return w;
  }

  /** Applies a changed sleep setting to reading that is already under way. */
  rearmSleep() {
    this.clearSleep();
    if (this.playing) this.armSleep();
  }

  private armSleep() {
    const minutes = this.host.settings().ttsSleepMinutes;
    if (!minutes || this.sleepTimer !== undefined) return;
    this.sleepTimer = window.setTimeout(() => {
      this.sleepTimer = undefined;
      this.pause();
      this.host.notify('Sleep timer: reading aloud stopped.');
    }, minutes * MINUTE_MS);
  }

  private clearSleep() {
    clearTimeout(this.sleepTimer);
    this.sleepTimer = undefined;
  }

  togglePlay() { if (this.playing) this.pause(); else void this.play(); }

  /** Starts reading from the current position, or from the top of the page if the page has changed. */
  async play() {
    const eng = this.host.engine();
    if (!eng || this.playing) return;
    const epoch = ++this.epoch;
    this.playing = true;
    try {
      if (!(await this.engineReady()) || epoch !== this.epoch) return;
      const held = this.heldPage !== null && this.heldPage === eng.currentPage();
      this.heldPage = null;
      const sec = this.section;
      const here = sec && (this.index >= sec.sentences.length || held || eng.isSpeechSentenceVisible(sec.spineIndex, this.index));
      if (!here) {
        this.from = 0;
        if (!(await this.load(null))) return;
      }
      this.armSleep();
      await this.run(epoch);
    } catch (e) {
      this.report(ttsErrorText(e));
    } finally {
      if (epoch === this.epoch) this.playing = false;
    }
  }

  /** Reads again from the current sentence, so a changed voice or speed takes effect at once. */
  restart() {
    if (!this.playing) return;
    this.rememberWord();
    this.interrupt();
    void this.play();
  }

  /** Marks the current sentence again, for when the highlight style changes while paused. */
  repaint() {
    if (this.playing || !this.section) return;
    this.host.engine()?.paintSpeech(this.section.spineIndex, this.index, this.host.settings().ttsHighlight, null);
  }

  async skip(delta: 1 | -1) {
    const eng = this.host.engine();
    if (!eng) return;
    const wasPlaying = this.playing;
    this.interrupt();
    this.from = 0;
    this.heldPage = null;
    const epoch = this.epoch;
    const sec = this.section;
    if (!sec) {
      if (!(await this.load(null)) || epoch !== this.epoch) return;
    } else {
      const i = this.index + delta;
      if (i >= sec.sentences.length) {
        if (sec.spineIndex + 1 >= eng.spineItems.length || !(await this.load(sec.spineIndex + 1)) || epoch !== this.epoch) return;
      } else if (i < 0) {
        const prev = sec.spineIndex > 0 ? await eng.speechSection(sec.spineIndex - 1) : null;
        if (epoch !== this.epoch) return;
        if (prev && prev.sentences.length) {
          this.section = { spineIndex: prev.spineIndex, sentences: prev.sentences, langs: prev.langs };
          this.index = prev.sentences.length - 1;
        } else this.index = 0;
      } else this.index = i;
    }
    this.host.engine()?.paintSpeech(this.section!.spineIndex, this.index, this.host.settings().ttsHighlight, null);
    if (wasPlaying) void this.play();
  }

  /** Moves reading to a word of a sentence, carrying on from there if it was playing. */
  async seek(spineIndex: number, index: number, offset: number) {
    const wasPlaying = this.playing;
    this.interrupt();
    this.heldPage = null;
    const epoch = this.epoch;
    if (this.section?.spineIndex !== spineIndex && (!(await this.load(spineIndex)) || epoch !== this.epoch)) return;
    if (!this.section?.sentences[index]) return;
    this.index = index;
    this.from = offset;
    this.host.engine()?.paintSpeech(spineIndex, index, this.host.settings().ttsHighlight, null);
    if (wasPlaying) void this.play();
  }

  private async load(spineIndex: number | null): Promise<boolean> {
    const sec = await this.host.engine()?.speechSection(spineIndex);
    if (!sec) return false;
    this.section = { spineIndex: sec.spineIndex, sentences: sec.sentences, langs: sec.langs };
    this.index = sec.first;
    this.from = 0;
    return true;
  }

  private async run(epoch: number) {
    const eng = this.host.engine();
    while (eng && epoch === this.epoch && this.section) {
      const sec = this.section;
      if (this.index >= sec.sentences.length) {
        if (sec.spineIndex + 1 >= eng.spineItems.length) { this.finishBook(); return; }
        if (!(await this.load(sec.spineIndex + 1))) return;
        continue;
      }
      if (!eng.paintSpeech(sec.spineIndex, this.index, this.host.settings().ttsHighlight, null)) {
        // The section is no longer on screen, e.g. after a layout change, so bring it back.
        if (!(await this.load(sec.spineIndex)) || epoch !== this.epoch) return;
        continue;
      }
      this.shown = null;
      const page = eng.currentPage();
      let current = this.queue.find((u) => u.spineIndex === sec.spineIndex && u.index === this.index);
      if (!current) {
        try {
          current = await this.request(epoch, sec, this.index, this.from);
        } catch (e) {
          if (epoch === this.epoch) { this.interrupt(); this.report(ttsErrorText(e)); }
          return;
        }
        if (!current) return;
      }
      this.prefetch(epoch, eng, sec);
      const ok = await current.done;
      if (epoch !== this.epoch) return;
      if (!ok) { this.interrupt(); return; }
      this.index++;
      this.from = 0;
      if (this.atStopPoint(eng, sec, page)) { this.heldPage = eng.currentPage(); this.pause(); return; }
    }
  }

  /** Queues the sentence after the current one so the engine goes on without a pause between them. */
  private prefetch(epoch: number, eng: ReaderEngine, sec: Section) {
    const paged = this.host.settings().ttsStopAt === 'page';
    const depth = paged ? 1 : LOOKAHEAD;
    for (let next = this.index + 1; next <= this.index + depth && next < sec.sentences.length; next++) {
      if (this.queue.some((u) => u.spineIndex === sec.spineIndex && u.index === next)) continue;
      if (paged && !(eng.isSpeechSentenceVisible(sec.spineIndex, this.index, true) && eng.isSpeechSentenceVisible(sec.spineIndex, next))) return;
      this.request(epoch, sec, next, 0).catch(() => { /* the loop asks again when it gets there */ });
    }
  }

  /** Whether the sentence just read was the last one the reader asked for. */
  private atStopPoint(eng: ReaderEngine, sec: Section, startPage: string): boolean {
    const stopAt = this.host.settings().ttsStopAt;
    const endOfSection = this.index >= sec.sentences.length && sec.spineIndex + 1 < eng.spineItems.length;
    if (stopAt === 'chapter') return endOfSection;
    if (stopAt === 'page') return endOfSection || eng.currentPage() !== startPage || (this.index < sec.sentences.length && !eng.isSpeechSentenceVisible(sec.spineIndex, this.index));
    return false;
  }

  private finishBook() {
    this.clearSleep();
    this.playing = false;
    this.section = null;
    this.host.engine()?.clearSpeech();
  }

  private markBegun() {
    const head = this.queue[0];
    if (head && !head.begun) head.begun = performance.now();
  }

  /** The engine reported the first queued sentence as read. */
  private finishHead(force = false) {
    const head = this.queue[0];
    const now = performance.now();
    if (!head || !head.begun || (!force && now - head.begun < MIN_UTTERANCE_MS / head.rate)) return;
    this.queue.shift();
    const next = this.queue[0];
    if (next && !next.begun) next.begun = now;
    else if (!next) this.stopTicker();
    const secs = (now - head.begun) / 1000;
    if (secs > 0.3 && head.text.length > 12) this.cps = 0.6 * this.cps + 0.4 * (head.text.length / secs / head.rate);
    head.settle(true);
  }

  private dropQueue() {
    const dropped = this.queue;
    this.queue = [];
    this.shown = null;
    this.stopTicker();
    for (const u of dropped) u.settle(false);
  }

  private stopTicker() {
    clearInterval(this.ticker);
    this.ticker = undefined;
  }

  /** Moves the word mark along the sentence being spoken, and moves on if the engine never reports its end. */
  private tick() {
    const u = this.queue[0];
    const eng = this.host.engine();
    if (!u || !u.begun || !eng) return;
    const now = performance.now();
    const w = this.wordAt(u, now);
    if (u.words.length && (this.shown?.utterance !== u || this.shown.word !== w)) {
      this.shown = { utterance: u, word: w };
      eng.paintSpeech(u.spineIndex, u.index, this.host.settings().ttsHighlight, u.words[w]);
    }
    if (now - u.begun > u.expectedMs * 2 + 4000 / u.rate && now >= u.nextCheck && !this.checking) {
      u.nextCheck = now + STALL_CHECK_MS;
      this.checking = true;
      tts.isSpeaking().catch(() => false).then((speaking) => {
        this.checking = false;
        if (!speaking && this.queue[0] === u) this.finishHead(true);
      });
    }
  }

  /** Hands a sentence to the speech engine, behind whatever is already queued. */
  private async request(epoch: number, sec: Section, index: number, from: number): Promise<Utterance | null> {
    const { ttsSpeed: rate, ttsVoiceId, ttsPitch: pitch, ttsVolume, ttsMuted, ttsPronunciations } = this.host.settings();
    const sentence = sec.sentences[index];
    const declared = sec.langs[index];
    const book = this.host.language();
    const text = sentence.slice(from);
    const bare = splitWords(text, declared || book || 'en');
    let settle!: (ok: boolean) => void;
    const done = new Promise<boolean>((resolve) => { settle = resolve; });
    const u: Utterance = {
      spineIndex: sec.spineIndex, index, rate, text, done, settle, begun: 0, nextCheck: 0,
      words: bare.map((w) => ({ start: w.start + from, end: w.end + from })), starts: wordSchedule(text, bare),
      expectedMs: (text.length / (this.cps * rate)) * 1000
    };
    if (!this.queue.length) {
      await this.stopping;
      if (epoch !== this.epoch) return null;
    }
    const queueMode = this.queue.length ? 'add' : 'flush';
    this.queue.push(u);
    this.ticker ??= window.setInterval(() => this.tick(), TICK_MS);

    const voice = ttsVoiceId ? this.voices.find((v) => v.id === ttsVoiceId) : undefined;
    const useVoice = !!ttsVoiceId && (!declared || !voice || primaryLanguage(voice.language) === primaryLanguage(declared));
    const language = declared || book;
    const base = { text: applyPronunciations(text.replace(/\s+/g, ' '), ttsPronunciations), rate, pitch, volume: ttsMuted ? 0 : ttsVolume, queueMode } as const;
    try {
      try {
        await withTimeout(tts.speak({ ...base, ...(useVoice ? { voiceId: ttsVoiceId } : language ? { language } : {}) }));
      } catch (e) {
        // Some engines list voice ids that the plugin then refuses; the voice's language is the best fallback.
        if (!(useVoice && ttsErrorCode(e) === 'INVALID_VOICE_ID')) throw e;
        const lang = voice?.language ?? language;
        await tts.speak({ ...base, ...(lang ? { language: lang } : {}) });
      }
    } catch (e) {
      this.queue = this.queue.filter((x) => x !== u);
      if (!this.queue.length) this.stopTicker();
      u.settle(false);
      throw e;
    }
    if (this.queue[0] === u && !u.begun) u.begun = performance.now();
    return u;
  }
}
