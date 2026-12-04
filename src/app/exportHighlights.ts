// Formats a book's highlights as downloadable text documents.
import { formatPage } from './format';

export type HighlightFormat = 'csv' | 'md' | 'txt';

export const HIGHLIGHT_FORMATS: { id: HighlightFormat; label: string; ext: string; filter: string }[] = [
  { id: 'csv', label: 'CSV', ext: 'csv', filter: 'CSV' },
  { id: 'md', label: 'Markdown', ext: 'md', filter: 'Markdown' },
  { id: 'txt', label: 'txt', ext: 'txt', filter: 'Text' }
];

export interface HighlightRow { chapter: string; page: string; color: string; text: string; date: string }
export interface HighlightMeta { title: string; author: string }

const csvField = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const pageLabel = (r: HighlightRow) => (r.page ? formatPage(r.page) : '');
const joinParts = (parts: string[], sep: string) => parts.filter(Boolean).join(sep);

function toCsv(rows: HighlightRow[]): string {
  const lines = [['Chapter', 'Page', 'Color', 'Highlight', 'Date'], ...rows.map((r) => [r.chapter, r.page, r.color, r.text, r.date])];
  return `\uFEFF${lines.map((l) => l.map(csvField).join(',')).join('\r\n')}\r\n`;
}

function toMarkdown(meta: HighlightMeta, rows: HighlightRow[]): string {
  const out = [`# ${meta.title}`, ...(meta.author ? [`*${meta.author}*`] : []), ''];
  let chapter: string | null = null;
  for (const r of rows) {
    if (r.chapter !== chapter) {
      chapter = r.chapter;
      if (chapter) out.push(`## ${chapter}`, '');
    }
    out.push(...r.text.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()), '>');
    out.push(`> *${joinParts([pageLabel(r), r.color, r.date], ' · ')}*`, '');
  }
  return out.join('\n');
}

function toText(meta: HighlightMeta, rows: HighlightRow[]): string {
  const out = [meta.title, ...(meta.author ? [`by ${meta.author}`] : []), `${rows.length} highlight${rows.length === 1 ? '' : 's'}`, ''];
  for (const r of rows) {
    out.push(joinParts([r.chapter, pageLabel(r), r.date], ' · '), r.text, '');
  }
  return out.join('\n');
}

export function formatHighlights(format: HighlightFormat, meta: HighlightMeta, rows: HighlightRow[]): string {
  if (format === 'csv') return toCsv(rows);
  return format === 'md' ? toMarkdown(meta, rows) : toText(meta, rows);
}

/** A file name stripped of characters most file systems reject. */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'highlights';
}
