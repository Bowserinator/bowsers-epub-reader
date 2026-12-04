// Recognises footnote links and builds short previews of the notes they point to.
import { collectText } from './searchText';

const OPS_NS = 'http://www.idpf.org/2007/ops';
const NOTE_TYPES = new Set(['footnote', 'endnote', 'rearnote', 'doc-footnote', 'doc-endnote']);
const BLOCK_SELECTOR = 'p,li,aside,div,dd,dt,td,blockquote,section,article,figure';
const MARKER = /^[[(]?\s*(?:\d{1,4}|[a-z]|[*†‡§¶#])\s*[\])]?\.?$/i;
const MIN_NOTE_CHARS = 3;
const MAX_SOURCE_CHARS = 3000;
const MAX_PREVIEW_CHARS = 600;
export const FOOTNOTE_HOVER_DELAY_MS = 250;

export interface FootnoteTarget { path: string; id: string }

/** The `epub:type` and ARIA role tokens of an element. */
function semanticTypes(el: Element): string[] {
  const type = el.getAttributeNS(OPS_NS, 'type') ?? el.getAttribute('epub:type') ?? '';
  return `${type} ${el.getAttribute('role') ?? ''}`.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Where an in-book link points, or null for external links and links without a fragment. */
export function linkTarget(href: string, fromHref: string): FootnoteTarget | null {
  const hash = href.indexOf('#');
  if (hash < 0 || /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  let id: string;
  try { id = decodeURIComponent(href.slice(hash + 1)); } catch { return null; }
  if (!id) return null;
  const rel = href.slice(0, hash);
  if (!rel) return { path: fromHref, id };
  try { return { path: new URL(rel, `http://book/${fromHref}`).pathname.slice(1), id }; } catch { return null; }
}

export function findById(doc: Document, id: string): Element | null {
  return doc.getElementById(id) ?? doc.getElementsByName(id)[0] ?? null;
}

/** Whether a link to `target` is a note reference rather than ordinary navigation. */
export function isNoteLink(link: Element, target: Element): boolean {
  if (target.contains(link) || /^h[1-6]$/i.test(target.tagName)) return false;
  const kinds = semanticTypes(link);
  if (kinds.includes('noteref') || kinds.includes('doc-noteref')) return true;
  if (semanticTypes(target).some((t) => NOTE_TYPES.has(t))) return true;
  const label = (link.textContent ?? '').trim();
  return MARKER.test(label) || !!link.closest('sup') || !!link.querySelector('sup');
}

function isBackLink(a: Element): boolean {
  const kinds = semanticTypes(a);
  return kinds.includes('backlink') || kinds.includes('doc-backlink') || /^[\s↩↑⏎^]+$/.test(a.textContent ?? '');
}

function textOf(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('a').forEach((a) => { if (isBackLink(a)) a.remove(); });
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function stripMarker(text: string, marker: string): string {
  const m = marker.replace(/^[[(\s]+|[\])\s.]+$/g, '');
  if (!m) return text;
  const escaped = m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^[[(]?${escaped}[\\])]?[.:)]?\\s*`), '').trim() || text;
}

/** Plain-text preview of the note an element starts, or null when it is not a usable note. */
export function notePreview(target: Element, marker: string): string | null {
  let el = target;
  if (!/^(p|li|aside|div|dd|dt|td|blockquote|section|article|figure)$/i.test(el.tagName)) el = el.closest(BLOCK_SELECTOR) ?? el;
  let text = textOf(el);
  if (text.length < MIN_NOTE_CHARS && el.nextElementSibling) text = textOf(el.nextElementSibling);
  if (text.length < MIN_NOTE_CHARS || text.length > MAX_SOURCE_CHARS) return null;
  text = stripMarker(text, marker);
  if (text.length <= MAX_PREVIEW_CHARS) return text;
  const cut = text.slice(0, MAX_PREVIEW_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), MAX_PREVIEW_CHARS / 2))}…`;
}

/** Text offset (as used by the page map) of the first text at or after a node. */
export function textOffsetOf(doc: Document, node: Node): number {
  const { spans } = collectText(doc);
  for (const s of spans) {
    if (node.contains(s.node) || node.compareDocumentPosition(s.node) & 4) return s.start;
  }
  return spans.length ? spans[spans.length - 1].end : 0;
}

export interface FootnoteHoverOptions {
  enabled: () => boolean;
  onLink: (link: HTMLAnchorElement) => void;
  onCancel: () => void;
}

/** Reports in-book links the pointer rests on, and when it leaves or the page is interacted with. */
export function attachFootnoteHover(doc: Document, o: FootnoteHoverOptions): () => void {
  let timer: number | undefined;
  let current: Element | null = null;
  const clear = () => { if (timer) { clearTimeout(timer); timer = undefined; } };
  const cancel = () => { clear(); current = null; o.onCancel(); };
  const over = (e: MouseEvent) => {
    if (!o.enabled()) return;
    const t = e.target as Element | null;
    const link = t && typeof t.closest === 'function' ? t.closest('a[href]') : null;
    if (link === current) return;
    clear();
    current = link;
    if (!link) { o.onCancel(); return; }
    if (e.buttons !== 0) return;
    timer = window.setTimeout(() => o.onLink(link as HTMLAnchorElement), FOOTNOTE_HOVER_DELAY_MS);
  };
  const events = ['mouseleave', 'mousedown', 'keydown', 'wheel'] as const;
  doc.addEventListener('mouseover', over, { passive: true });
  for (const n of events) doc.addEventListener(n, cancel, { passive: true });
  doc.addEventListener('scroll', cancel, { passive: true, capture: true });
  return () => {
    clear();
    doc.removeEventListener('mouseover', over);
    for (const n of events) doc.removeEventListener(n, cancel);
    doc.removeEventListener('scroll', cancel, true);
  };
}
