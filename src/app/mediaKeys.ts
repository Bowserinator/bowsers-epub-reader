// Connects the operating system's media keys and now-playing controls to reading aloud.

export interface MediaKeyActions {
  play(): void;
  pause(): void;
  next(): void;
  previous(): void;
}

const SILENCE_RATE = 8000;
const SILENCE_SECONDS = 1;

/** A short silent recording, so the web view counts as playing media and receives the media keys. */
function silentTrack(): string {
  const samples = SILENCE_RATE * SILENCE_SECONDS;
  const bytes = new Uint8Array(44 + samples).fill(128);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, SILENCE_RATE, true); view.setUint32(28, SILENCE_RATE, true);
  view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  text(36, 'data'); view.setUint32(40, samples, true);
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

export class MediaKeys {
  private audio: HTMLAudioElement | null = null;
  private actions: MediaKeyActions;

  constructor(actions: MediaKeyActions) { this.actions = actions; }

  private get session(): MediaSession | null {
    return 'mediaSession' in navigator ? navigator.mediaSession : null;
  }

  /** Takes over the media keys while `active`, and shows the book and whether it is being read. */
  sync(active: boolean, playing: boolean, title: string, author: string) {
    const session = this.session;
    if (!session) return;
    if (!active) { this.release(session); return; }
    if (!this.audio) {
      this.audio = new Audio(silentTrack());
      this.audio.loop = true;
      this.audio.volume = 0.01;
      const handlers: [MediaSessionAction, () => void][] = [
        ['play', this.actions.play], ['pause', this.actions.pause], ['stop', this.actions.pause],
        ['nexttrack', this.actions.next], ['previoustrack', this.actions.previous]
      ];
      for (const [action, run] of handlers) {
        try { session.setActionHandler(action, run); } catch { /* action not supported here */ }
      }
    }
    session.metadata = new MediaMetadata({ title, artist: author });
    session.playbackState = playing ? 'playing' : 'paused';
    if (playing && this.audio.paused) this.audio.play().catch(() => { /* needs a user gesture first */ });
  }

  private release(session: MediaSession) {
    if (!this.audio) return;
    this.audio.pause();
    URL.revokeObjectURL(this.audio.src);
    this.audio = null;
    for (const action of ['play', 'pause', 'stop', 'nexttrack', 'previoustrack'] as MediaSessionAction[]) {
      try { session.setActionHandler(action, null); } catch { /* action not supported here */ }
    }
    session.metadata = null;
    session.playbackState = 'none';
  }
}
