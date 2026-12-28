/** Hides the secrets that a receiver sends back (006 design D11). */

const MASK = '***';

/** A percent escape means the same with capital letters and without them. */
const lowerEscapes = (text: string) =>
  text.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());

/** A line of a secret of several lines, when it is alone. A shorter one is any word. */
const MIN_PIECE = 4;
/**
 * Of all the secrets together. Each one is looked for in the whole text, and nothing else runs
 * meanwhile: a key with its chain of certificates has less than a hundred.
 */
const MAX_PIECES = 500;
/** Shorter ones can be there by chance once the spaces are gone. */
const MIN_SPREAD = 8;
/** The one that a job sends with its report. The signature is always 32 bytes. */
const CALLBACK_TOKEN = /wcb1\.[\w-]+\.[\w-]{43}/g;

const linesOf = (secret: string) => secret.split(/[\r\n]+/).map((line) => line.trim());

function piecesOf(secret: string): readonly string[] {
  const lines = linesOf(secret);
  return lines.length > 1 ? lines.filter((line) => line.length >= MIN_PIECE) : [];
}

const asJson = (text: string) => JSON.stringify(text).slice(1, -1);

function formsOf(secret: string): readonly string[] {
  const url = encodeURIComponent(secret.toWellFormed());
  const urls = [url, url.replaceAll('%20', '+')];
  const bytes = Buffer.from(secret);
  const base64 = bytes.toString('base64');
  return [
    secret,
    asJson(secret),
    ...urls,
    ...urls.map(lowerEscapes),
    base64,
    base64.replace(/=+$/, ''),
    bytes.toString('base64url'),
    base64.replaceAll('+', '-').replaceAll('/', '_'),
  ];
}

/** Undefined when they are too many to look for them. */
function allForms(secrets: readonly string[]): readonly string[] | undefined {
  const used = secrets.filter((secret) => secret !== '');
  const pieces = new Set(used.flatMap(piecesOf));
  if (pieces.size > MAX_PIECES) return undefined;
  const forms = [...used.flatMap(formsOf), ...[...pieces].flatMap((one) => [one, asJson(one)])];
  return [...new Set(forms)];
}

/** From, and to, which is not in it. */
type Range = readonly [number, number];

function find(text: string, forms: readonly string[]): readonly Range[] {
  const found: Range[] = [];
  for (const form of forms) {
    for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + form.length)) {
      found.push([at, at + form.length]);
    }
  }
  for (const { index, 0: token } of text.matchAll(CALLBACK_TOKEN)) {
    found.push([index, index + token.length]);
  }
  return found;
}

/** The texts, that are one after another in the whole one, with `***` where it is hidden. */
function cut(texts: readonly string[], hidden: Uint8Array, gap: number): readonly string[] {
  let start = 0;
  return texts.map((text) => {
    let masked = '';
    for (let at = 0; at < text.length;) {
      const kind = hidden[start + at];
      let end = at + 1;
      while (end < text.length && hidden[start + end] === kind) end += 1;
      masked += kind === 1 ? MASK : text.slice(at, end);
      at = end;
    }
    start += text.length + gap;
    return masked;
  });
}

/** No secret goes from one text to the next one. */
const GAP = '\0';

/** All of them at once: one by one, many short texts would take seconds. */
function maskEach(texts: readonly string[], forms: readonly string[]): readonly string[] {
  const whole = texts.join(GAP);
  const found = find(whole, forms);
  if (found.length === 0) return texts;
  const hidden = new Uint8Array(whole.length);
  for (const [from, to] of found) hidden.fill(1, from, to);
  return cut(texts, hidden, GAP.length);
}

/**
 * A copy of `value`, which is JSON, with `***` in the place of each secret and of each token of a
 * callback, in texts and names. With too many secrets, nothing of it is left.
 */
export function maskSecrets(value: unknown, secrets: readonly string[]): unknown {
  const forms = allForms(secrets);
  if (forms === undefined) return MASK;

  /** A copy, where `mask` gives what is in the place of each text. */
  function walk(item: unknown, mask: (text: string) => string): unknown {
    if (typeof item === 'string') return mask(item);
    if (typeof item === 'number') {
      const text = String(item);
      return mask(text) === text ? item : MASK;
    }
    if (Array.isArray(item)) return item.map((one) => walk(one, mask));
    if (typeof item !== 'object' || item === null) return item;
    // `fromEntries` defines each field, so `__proto__` is one more.
    return Object.fromEntries(
      Object.entries(item).map(([name, field]) => [mask(name), walk(field, mask)]),
    );
  }

  const texts: string[] = [];
  walk(value, (text) => {
    texts.push(text);
    return text;
  });
  const masked = maskEach(texts, forms)[Symbol.iterator]();
  // The same texts in the same order.
  return walk(value, (text) => masked.next().value ?? text);
}

/**
 * The same number of texts, that a program wrote one after another: a long secret can be cut in
 * several of them, with spaces and new lines between.
 */
export function maskLines(texts: readonly string[], secrets: readonly string[]): readonly string[] {
  const forms = allForms(secrets);
  if (forms === undefined) return texts.map(() => MASK);
  // Every text one after another with no spaces, and where each character was.
  const places: number[] = [];
  const whole = texts.join('');
  let stripped = '';
  for (const { index, 0: word } of whole.matchAll(/\S+/g)) {
    stripped += word;
    for (let at = 0; at < word.length; at += 1) places.push(index + at);
  }
  const spread = new Set(forms.map((form) => form.replace(/\s+/g, '')));
  const hidden = new Uint8Array(whole.length);
  for (const [from, to] of find(
    stripped,
    [...spread].filter((form) => form.length >= MIN_SPREAD),
  )) {
    // The spaces between two of its characters go too.
    hidden.fill(1, places[from], (places[to - 1] ?? 0) + 1);
  }
  return maskEach(cut(texts, hidden, 0), forms);
}

/** Those that have no secret. With one, an address leads nowhere. */
export function unmasked(links: readonly string[], secrets: readonly string[]): readonly string[] {
  const forms = allForms(secrets);
  if (forms === undefined) return [];
  const masked = maskEach(links, forms);
  return links.filter((link, index) => masked[index] === link);
}
