/** Hides the secrets that a receiver sends back (006 design D11). */

const MASK = '***';

/** A percent escape means the same with capital letters and without them. */
const lowerEscapes = (text: string) =>
  text.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());

/** A line of a secret of several lines, when it is alone. A shorter one is any word. */
const MIN_PIECE = 4;
/** Shorter ones can be there by chance once the spaces are gone. */
const MIN_SPREAD = 8;
/** The one that a job sends with its report. The signature is always 32 bytes. */
const CALLBACK_TOKEN = /wcb1\.[\w-]+\.[\w-]{43}/g;

function formsOf(secret: string): readonly string[] {
  const url = encodeURIComponent(secret.toWellFormed());
  const urls = [url, url.replaceAll('%20', '+')];
  const bytes = Buffer.from(secret);
  const base64 = bytes.toString('base64');
  const lines = secret.split(/[\r\n]+/).map((line) => line.trim());
  const pieces = lines.length > 1 ? lines.filter((line) => line.length >= MIN_PIECE) : [];
  return [
    secret,
    JSON.stringify(secret).slice(1, -1),
    ...urls,
    ...urls.map(lowerEscapes),
    base64,
    base64.replace(/=+$/, ''),
    bytes.toString('base64url'),
    base64.replaceAll('+', '-').replaceAll('/', '_'),
    ...pieces.flatMap((piece) => [piece, JSON.stringify(piece).slice(1, -1)]),
  ];
}

function allForms(secrets: readonly string[]): readonly string[] {
  return (
    [...new Set(secrets.filter((secret) => secret !== '').flatMap(formsOf))]
      // A long one first: one that is inside another would leave the rest in sight.
      .sort((a, b) => b.length - a.length)
  );
}

const maskText = (text: string, forms: readonly string[]) =>
  forms.reduce((masked, form) => masked.replaceAll(form, MASK), text).replace(CALLBACK_TOKEN, MASK);

/**
 * A copy of `value`, which is JSON, with `***` in the place of each secret and of each token of a
 * callback, in texts and names.
 */
export function maskSecrets(value: unknown, secrets: readonly string[]): unknown {
  const forms = allForms(secrets);
  const mask = (text: string) => maskText(text, forms);

  function walk(item: unknown): unknown {
    if (typeof item === 'string') return mask(item);
    if (typeof item === 'number') return mask(String(item)) === String(item) ? item : MASK;
    if (Array.isArray(item)) return item.map(walk);
    if (typeof item !== 'object' || item === null) return item;
    // `fromEntries` defines each field, so `__proto__` is one more.
    return Object.fromEntries(
      Object.entries(item).map(([name, field]) => [mask(name), walk(field)]),
    );
  }
  return walk(value);
}

/** Where a text goes on in the next one, whatever spaces and new lines are between. */
function findSpread(
  text: string,
  forms: readonly string[],
): readonly (readonly [number, number])[] {
  const found: [number, number][] = [];
  for (const form of new Set(forms.map((one) => one.replace(/\s+/g, '')))) {
    if (form.length < MIN_SPREAD) continue;
    for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + form.length)) {
      found.push([at, at + form.length]);
    }
  }
  for (const { index, 0: token } of text.matchAll(CALLBACK_TOKEN)) {
    found.push([index, index + token.length]);
  }
  return found;
}

/**
 * The same number of texts, that a program wrote one after another: a long secret can be cut in
 * several of them.
 */
export function maskLines(texts: readonly string[], secrets: readonly string[]): readonly string[] {
  const forms = allForms(secrets);
  // Every text one after another with no spaces, and where each character was.
  const places: number[] = [];
  const whole = texts.join('');
  let stripped = '';
  for (const { index, 0: word } of whole.matchAll(/\S+/g)) {
    stripped += word;
    for (let at = 0; at < word.length; at += 1) places.push(index + at);
  }
  const hidden = new Uint8Array(whole.length);
  for (const [from, to] of findSpread(stripped, forms)) {
    // The spaces between two of its characters go too.
    hidden.fill(1, places[from], (places[to - 1] ?? 0) + 1);
  }
  let start = 0;
  return texts.map((text) => {
    let masked = '';
    for (let at = 0; at < text.length;) {
      const isHidden = hidden[start + at] === 1;
      let end = at + 1;
      while (end < text.length && (hidden[start + end] === 1) === isHidden) end += 1;
      masked += isHidden ? MASK : text.slice(at, end);
      at = end;
    }
    start += text.length;
    return maskText(masked, forms);
  });
}

/** Those that have no secret. With one, an address leads nowhere. */
export function unmasked(links: readonly string[], secrets: readonly string[]): readonly string[] {
  const forms = allForms(secrets);
  return links.filter((link) => maskText(link, forms) === link);
}
