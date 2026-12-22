/**
 * The Markdown reader of the release documents (`046` task 12.1, `049` tasks 3.1
 * to 3.4), shared by `release-checklist.test.ts`, `evidence-index.test.ts` and
 * `deploy-docs.test.ts`. The gate-table format is documented in
 * `release-checklist.test.ts`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const repoFile = (path: string): string =>
  fileURLToPath(new URL(`../../../../${path}`, import.meta.url));

export const CHECKLIST = 'docs/release/first-release-checklist.md';
export const RUNBOOK = 'docs/release/rehearsal-runbook.md';
/** The two documents, in the global order: the rehearsal, then the release. */
export const DOCS = [RUNBOOK, CHECKLIST] as const;

export const GATE_HEADER = ['Order', 'Gate', 'Owner', 'Evidence'] as const;

/** A cell that holds no value. */
export const PLACEHOLDER = /^(?:|-+|—|TBD|TODO|\?+|n\/a)$/i;

export interface Row {
  file: string;
  order: number;
  orderCell: string;
  id: string | undefined;
  gate: string;
  owner: string;
  evidence: string;
  text: string;
}

/** The text of a repository file, or an empty string when it does not exist. */
export function readDoc(path: string): string {
  const abs = repoFile(path);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : '';
}

export function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
}

/** The data rows (cells) of every table of a text whose header is exactly `header`. */
export function tablesWithHeader(text: string, header: readonly string[]): string[][][] {
  const lines = text.split('\n');
  const tables: string[][][] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!line.trim().startsWith('|')) continue;
    const head = cells(line);
    if (head.length !== header.length || !header.every((name, k) => head[k] === name)) continue;
    const rows: string[][] = [];
    let j = i + 2; // skip the separator row
    for (; j < lines.length && (lines[j] ?? '').trim().startsWith('|'); j += 1) {
      rows.push(cells(lines[j] ?? ''));
    }
    tables.push(rows);
    i = j;
  }
  return tables;
}

/** The gate id a cell starts with, in backticks. */
export const gateIdOf = (cell: string): string | undefined => /^`(G-[A-Z0-9-]+)`/.exec(cell)?.[1];

/** Every gate id a text names. */
export const gateIdsIn = (text: string): string[] =>
  text.match(/\bG-[A-Z0-9]+(?:-[A-Z0-9]+)*/g) ?? [];

export function toRow(file: string, row: readonly string[]): Row {
  const [orderCell = '', gate = '', owner = '', evidence = ''] = row;
  return {
    file,
    orderCell,
    order: /^\d+$/.test(orderCell) ? Number(orderCell) : Number.NaN,
    id: gateIdOf(gate),
    gate,
    owner,
    evidence,
    text: `${gate} ${owner} ${evidence}`,
  };
}

/** The gate tables of a document: one array of rows per table with the gate header. */
export function gateTables(file: string): Row[][] {
  return tablesWithHeader(readDoc(file), GATE_HEADER).map((rows) =>
    rows.map((row) => toRow(file, row)),
  );
}

export function allRows(): Row[] {
  return DOCS.flatMap((file) => gateTables(file).flat());
}

/** The paragraphs and list items of a text, without its tables, whitespace collapsed. */
export function proseBlocks(text: string): string[] {
  return text
    .split('\n')
    .map((line) => (line.trim().startsWith('|') ? '' : line))
    .join('\n')
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.)\s)/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((block) => block !== '');
}
