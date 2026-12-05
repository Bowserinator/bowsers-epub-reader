// Marks the reading position on a book page: text outside the spoken sentence is dimmed and the spoken word or line is tinted.

export type SpeechHighlight = 'word' | 'line' | 'off';

export interface SpeechPaint {
  sentence: Range;
  word: Range | null;
  highlight: SpeechHighlight;
  /** The theme's text colour. */
  fg: string;
  dark: boolean;
  /** The part of the document that is on screen, in document coordinates. */
  view: { left: number; top: number; width: number; height: number };
}

const OVERLAY_ID = 'bowser-speech';
const STYLE_ID = 'bowser-speech-style';
const HIGHLIGHT_NAME = 'bowser-speech';
const SVG_NS = 'http://www.w3.org/2000/svg';
const DIM_ALPHA = 0.32;
const PAD = 2;

interface HighlightRegistry { set(name: string, h: unknown): void; delete(name: string): void }
type HighlightWindow = Window & { CSS?: { highlights?: HighlightRegistry }; Highlight?: new (...r: Range[]) => unknown };

/** The colour with reduced opacity, or null when it is not a six digit hex colour. */
function dimmed(hex: string): string | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${DIM_ALPHA})`;
}

interface Box { left: number; top: number; right: number; bottom: number }

/** Merges the rectangles of a range into one box per visual line. */
function lineBoxes(range: Range, scroll: { x: number; y: number }): Box[] {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
  rects.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Box[] = [];
  for (const r of rects) {
    const box = { left: r.left + scroll.x, top: r.top + scroll.y, right: r.right + scroll.x, bottom: r.bottom + scroll.y };
    const last = lines[lines.length - 1];
    const overlap = last ? Math.min(last.bottom, box.bottom) - Math.max(last.top, box.top) : 0;
    if (last && overlap > Math.min(last.bottom - last.top, box.bottom - box.top) * 0.5) {
      last.left = Math.min(last.left, box.left);
      last.right = Math.max(last.right, box.right);
      last.top = Math.min(last.top, box.top);
      last.bottom = Math.max(last.bottom, box.bottom);
    } else lines.push(box);
  }
  return lines;
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function rectEl(doc: Document, b: Box, origin: { left: number; top: number }, fill: string, extra: Record<string, string | number> = {}) {
  return el(doc, 'rect', {
    x: b.left - origin.left - PAD, y: b.top - origin.top - PAD, width: b.right - b.left + PAD * 2, height: b.bottom - b.top + PAD * 2, rx: 3, fill, ...extra
  });
}

/** Removes the marks and the dimming from a document. */
export function clearSpeechPaint(doc: Document | null | undefined) {
  doc?.getElementById(OVERLAY_ID)?.remove();
  doc?.getElementById(STYLE_ID)?.remove();
  (doc?.defaultView as HighlightWindow | null | undefined)?.CSS?.highlights?.delete(HIGHLIGHT_NAME);
}

/** Dims all text except the spoken sentence. Does nothing where the engine cannot restyle a range. */
function dimText(doc: Document, win: HighlightWindow, p: SpeechPaint) {
  const registry = win.CSS?.highlights;
  const dim = dimmed(p.fg);
  if (!registry || !win.Highlight || !dim || !doc.head) return;
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) { style = doc.createElement('style'); style.id = STYLE_ID; doc.head.appendChild(style); }
  const css = `body, body * { color: ${dim} !important; }\n::highlight(${HIGHLIGHT_NAME}) { color: ${p.fg}; }`;
  if (style.textContent !== css) style.textContent = css;
  registry.set(HIGHLIGHT_NAME, new win.Highlight(p.sentence));
}

/** Replaces the marks in the sentence's document. */
export function paintSpeech(doc: Document, p: SpeechPaint) {
  doc.getElementById(OVERLAY_ID)?.remove();
  const win = doc.defaultView as HighlightWindow | null;
  if (win) dimText(doc, win, p);
  const scroll = { x: win?.scrollX ?? 0, y: win?.scrollY ?? 0 };
  const { view } = p;
  const holder = doc.createElement('div');
  holder.id = OVERLAY_ID;
  holder.setAttribute('aria-hidden', 'true');
  holder.style.cssText = `position:absolute;left:${view.left}px;top:${view.top}px;width:${view.width}px;height:${view.height}px;pointer-events:none;z-index:2147483000;overflow:hidden;`;

  const svg = el(doc, 'svg', { width: view.width, height: view.height });
  const mark = p.dark ? 'rgba(120, 190, 140, 0.38)' : 'rgba(86, 150, 104, 0.36)';
  const blend = p.dark ? 'screen' : 'multiply';
  const marked = p.highlight === 'line' ? lineBoxes(p.sentence, scroll) : p.highlight === 'word' && p.word ? lineBoxes(p.word, scroll) : [];
  for (const b of marked) svg.appendChild(rectEl(doc, b, view, mark, { style: `mix-blend-mode:${blend}` }));

  holder.appendChild(svg);
  doc.documentElement.appendChild(holder);
}
