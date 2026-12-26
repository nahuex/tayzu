/** Hides the secrets that a receiver sends back (006 design D11). */

const MASK = '***';

/** A percent escape means the same with capital letters and without them. */
const lowerEscapes = (text: string) =>
  text.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());

function formsOf(secret: string): readonly string[] {
  const url = encodeURIComponent(secret.toWellFormed());
  const urls = [url, url.replaceAll('%20', '+')];
  const bytes = Buffer.from(secret);
  const base64 = bytes.toString('base64');
  return [
    secret,
    JSON.stringify(secret).slice(1, -1),
    ...urls,
    ...urls.map(lowerEscapes),
    base64,
    base64.replace(/=+$/, ''),
    bytes.toString('base64url'),
    base64.replaceAll('+', '-').replaceAll('/', '_'),
  ];
}

/** A copy of `value`, which is JSON, with `***` in the place of each secret, in texts and names. */
export function maskSecrets(value: unknown, secrets: readonly string[]): unknown {
  const forms = [...new Set(secrets.filter((secret) => secret !== '').flatMap(formsOf))]
    // A long one first: one that is inside another would leave the rest in sight.
    .sort((a, b) => b.length - a.length);
  if (forms.length === 0) return value;
  const mask = (text: string) =>
    forms.reduce((masked, form) => masked.replaceAll(form, MASK), text);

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
