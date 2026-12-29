/**
 * Whether a Markdown would stop the page (060 design D4). The parser compares each mark of a paragraph with
 * the ones before it, and goes one step deeper for each quote or list that a line opens, so a text of
 * 100,000 characters could take a minute. A text of a person is far from these limits.
 */

/** Of emphasis and of links, in one paragraph: some 250 links. */
const MAX_MARKS = 1_000;
/** Quotes and lists that one line opens. */
const MAX_OPENED = 32;
const MAX_LINES = 5_000;

const MARK = /[*_[\]]/g;
/** What always ends the paragraph before it. A number does not. */
const NEW_PARAGRAPH = /^ {0,3}(?:[-*+]|#{1,6})[ \t]+\S/;
const OPENING = /[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))/y;

function countOpened(line: string): number {
  OPENING.lastIndex = 0;
  let count = 0;
  while (count <= MAX_OPENED && OPENING.test(line)) count += 1;
  return count;
}

export function isTooCostly(source: string): boolean {
  let marks = 0;
  const lines = source.split(/\r\n|\r|\n/);
  if (lines.length > MAX_LINES) return true;
  for (const line of lines) {
    if (line.trim() === '' || NEW_PARAGRAPH.test(line)) marks = 0;
    marks += line.match(MARK)?.length ?? 0;
    if (marks > MAX_MARKS || countOpened(line) > MAX_OPENED) return true;
  }
  return false;
}
