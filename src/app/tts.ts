// Text-to-speech through the OS speech engine.
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface TtsVoice { id: string; name: string; language: string }
export interface SpeakArgs { text: string; rate: number; pitch: number; volume: number; queueMode: 'flush' | 'add'; voiceId?: string; language?: string }
export type TtsEvent = 'speech:start' | 'speech:finish' | 'speech:cancel' | 'speech:error';
export interface TtsEventPayload { eventType: string; id?: string; error?: string }

/** The error code of a rejected speech call, or an empty string. */
export function ttsErrorCode(e: unknown): string {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '';
}

export function ttsErrorText(e: unknown): string {
  return typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : String(e);
}

export const tts = {
  speak: (a: SpeakArgs) => invoke<void>('plugin:tts|speak', { payload: a }),
  stop: () => invoke<void>('plugin:tts|stop'),
  isSpeaking: async () => (await invoke<{ speaking: boolean }>('plugin:tts|is_speaking')).speaking,
  voices: async () => (await invoke<{ voices: TtsVoice[] }>('plugin:tts|get_voices', { payload: {} })).voices,
  preview: (voiceId: string) => invoke<void>('plugin:tts|preview_voice', { payload: { voiceId } }),
  on: (type: TtsEvent, cb: (e: TtsEventPayload) => void): Promise<UnlistenFn> => listen<TtsEventPayload>(`tts://${type}`, (ev) => cb(ev.payload))
};
