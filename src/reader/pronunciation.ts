// Replaces words with how they should be said aloud.

import type { Pronunciation } from '../settings/defaults';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with each listed term, matched as a whole word in any letter case, replaced by its pronunciation. */
export function applyPronunciations(text: string, entries: readonly Pronunciation[]): string {
  if (!entries.length) return text;
  const say = new Map(entries.map((e) => [e.term.toLowerCase(), e.say]));
  const terms = [...say.keys()].sort((a, b) => b.length - a.length).map(escape);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  return text.replace(re, (m) => say.get(m.toLowerCase()) ?? m);
}
