// Splits a document's readable text into sentences and words, keeping offsets into the text.

export interface Piece { start: number; end: number }
export interface SpeechText { text: string; spans: { node: Text; start: number; end: number }[] }

const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript', 'rt', 'rp', 'svg', 'math', 'table', 'header', 'footer', 'nav']);
const RUNNING_TEXT_TYPES = new Set(['pagebreak', 'doc-pagebreak', 'doc-pageheader', 'doc-pagefooter', 'page-header', 'page-footer']);
const BLOCK_TAGS = new Set([
  'p', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'td', 'th', 'tr', 'table', 'section', 'article',
  'aside', 'dd', 'dt', 'dl', 'figure', 'figcaption', 'pre', 'caption', 'header', 'footer', 'main', 'nav', 'body'
]);
const OPS_NS = 'http://www.idpf.org/2007/ops';
const MAX_SENTENCE_CHARS = 1500;
const HAS_CONTENT = /[\p{L}\p{N}]/u;

type SegmenterCtor = new (locale: string, opts: { granularity: 'sentence' | 'word' }) => {
  segment(text: string): Iterable<{ index: number; segment: string; isWordLike?: boolean }>;
};
const Segmenter: SegmenterCtor | undefined = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;

function isNoteRef(el: Element): boolean {
  const type = `${el.getAttributeNS(OPS_NS, 'type') ?? el.getAttribute('epub:type') ?? ''} ${el.getAttribute('role') ?? ''}`.toLowerCase();
  return type.includes('noteref');
}

function isRunningText(el: Element): boolean {
  const type = `${el.getAttributeNS(OPS_NS, 'type') ?? el.getAttribute('epub:type') ?? ''} ${el.getAttribute('role') ?? ''}`.toLowerCase();
  return type.split(/\s+/).some((t) => RUNNING_TEXT_TYPES.has(t));
}

function blockOf(node: Node): Element | null {
  for (let p = node.parentElement; p; p = p.parentElement) if (BLOCK_TAGS.has(p.localName.toLowerCase())) return p;
  return null;
}

/** The readable text of a document, with a line break wherever a block or line ends. */
export function collectSpeechText(doc: Document): SpeechText {
  const root = doc.body ?? doc.documentElement;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
      const el = n as Element;
      const tag = el.localName.toLowerCase();
      if (SKIP_TAGS.has(tag) || el.hasAttribute('hidden') || isRunningText(el) || (tag === 'a' && isNoteRef(el)) || (tag === 'sup' && el.querySelector('a[href]'))) return NodeFilter.FILTER_REJECT;
      return tag === 'br' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }
  });
  let text = '';
  let lastBlock: Element | null = null;
  let lineBreak = false;
  const spans: SpeechText['spans'] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) { lineBreak = true; continue; }
    const t = n as Text;
    const block = blockOf(t);
    if (text && (lineBreak || block !== lastBlock) && !text.endsWith('\n')) text += '\n';
    lineBreak = false;
    lastBlock = block;
    const start = text.length;
    text += t.data.replace(/\s/g, ' ');
    spans.push({ node: t, start, end: text.length });
  }
  return { text, spans };
}

/** The offset in `text` of a DOM point, or of the nearest text after it. */
export function offsetOfPoint(spans: SpeechText['spans'], node: Node, offset: number): number {
  for (const s of spans) {
    if (s.node === node) return s.start + Math.min(offset, s.end - s.start);
    if (node.nodeType !== 3 && (node.contains(s.node) || node.compareDocumentPosition(s.node) & 4)) return s.start;
  }
  return spans.length ? spans[spans.length - 1].end : 0;
}

/** A DOM range covering the text between two offsets. */
export function rangeAt(doc: Document, spans: SpeechText['spans'], start: number, end: number): Range | null {
  let lo = 0, hi = spans.length - 1, a = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].end <= start) lo = mid + 1; else { a = mid; hi = mid - 1; }
  }
  if (a < 0 || spans[a].start > start) return null;
  let b = a;
  while (b < spans.length - 1 && spans[b].end < end) b++;
  if (spans[b].start >= end) b--;
  if (b < a) return null;
  const r = doc.createRange();
  try {
    r.setStart(spans[a].node, start - spans[a].start);
    r.setEnd(spans[b].node, Math.min(end, spans[b].end) - spans[b].start);
  } catch { return null; }
  return r;
}

function splitRaw(text: string, locale: string): Piece[] {
  if (Segmenter) {
    try {
      const out: Piece[] = [];
      for (const s of new Segmenter(locale, { granularity: 'sentence' }).segment(text)) out.push({ start: s.index, end: s.index + s.segment.length });
      return out;
    } catch { /* unsupported locale: use the pattern below */ }
  }
  const out: Piece[] = [];
  const re = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

function trimmed(text: string, p: Piece): Piece | null {
  let { start, end } = p;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return end > start && HAS_CONTENT.test(text.slice(start, end)) ? { start, end } : null;
}

/** Breaks an overlong piece at spaces so each part stays small enough to speak in one go. */
function chunk(text: string, p: Piece): Piece[] {
  if (p.end - p.start <= MAX_SENTENCE_CHARS) return [p];
  const out: Piece[] = [];
  let start = p.start;
  while (p.end - start > MAX_SENTENCE_CHARS) {
    const window = text.slice(start, start + MAX_SENTENCE_CHARS);
    const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(' '));
    const end = start + (cut > MAX_SENTENCE_CHARS / 2 ? cut + 1 : MAX_SENTENCE_CHARS);
    const piece = trimmed(text, { start, end });
    if (piece) out.push(piece);
    start = end;
  }
  const rest = trimmed(text, { start, end: p.end });
  if (rest) out.push(rest);
  return out;
}

const ABBREVIATION = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|No)\.\s*$/;

/** Rejoins pieces that were split after an abbreviation. */
function mergeAbbreviations(line: string, pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && ABBREVIATION.test(line.slice(last.start, last.end))) last.end = p.end;
    else out.push({ ...p });
  }
  return out;
}

/** Sentences of the text, never crossing a line break. */
export function splitSentences(text: string, locale: string): Piece[] {
  const out: Piece[] = [];
  let lineStart = 0;
  for (const line of text.split('\n')) {
    for (const raw of mergeAbbreviations(line, splitRaw(line, locale))) {
      const p = trimmed(line, raw);
      if (p) out.push(...chunk(text, { start: lineStart + p.start, end: lineStart + p.end }));
    }
    lineStart += line.length + 1;
  }
  return out;
}

/** Words of a sentence, as offsets relative to the sentence. */
export function splitWords(sentence: string, locale: string): Piece[] {
  const out: Piece[] = [];
  if (Segmenter) {
    try {
      for (const s of new Segmenter(locale, { granularity: 'word' }).segment(sentence)) {
        if (s.isWordLike) out.push({ start: s.index, end: s.index + s.segment.length });
      }
      return out;
    } catch { /* unsupported locale: use the pattern below */ }
  }
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  for (let m = re.exec(sentence); m; m = re.exec(sentence)) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

/** When each word starts, as a fraction of the time spent on the sentence. Longer words and words before punctuation take longer. */
export function wordSchedule(sentence: string, words: Piece[]): number[] {
  const weights = words.map((w) => {
    const next = sentence[w.end] ?? '';
    return (w.end - w.start) + 1 + (/[,;:]/.test(next) ? 2 : /[.!?…]/.test(next) ? 3 : 0);
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return weights.map((w) => { const at = acc / total; acc += w; return at; });
}

/** The language declared for the text at an offset, from the closest element that sets one, or the document's own. */
export function languageAt(doc: Document, spans: SpeechText['spans'], offset: number): string {
  let lo = 0, hi = spans.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].end <= offset) lo = mid + 1; else { found = mid; hi = mid - 1; }
  }
  for (let el = spans[Math.max(0, found)]?.node.parentElement ?? null; el; el = el.parentElement) {
    const lang = (el.getAttribute('lang') || el.getAttribute('xml:lang') || '').trim();
    if (lang) return lang;
  }
  return (doc.documentElement.getAttribute('lang') || doc.documentElement.getAttribute('xml:lang') || '').trim();
}

const SCRIPTS: [RegExp, string][] = [
  [/[\u3040-\u30ff]/gu, 'ja'], [/[\uac00-\ud7af]/gu, 'ko'], [/[\u4e00-\u9fff]/gu, 'zh'], [/[\u0400-\u04ff]/gu, 'ru'],
  [/[\u0600-\u06ff]/gu, 'ar'], [/[\u0590-\u05ff]/gu, 'he'], [/[\u0370-\u03ff]/gu, 'el'], [/[\u0900-\u097f]/gu, 'hi'], [/[\u0e00-\u0e7f]/gu, 'th']
];

/** The language of text whose letters are mostly in a script used by one language, or an empty string when that does not tell. */
export function languageOfScript(text: string): string {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters < 3) return '';
  for (const [re, lang] of SCRIPTS) if ((text.match(re) ?? []).length > letters / 2) return lang;
  return '';
}
