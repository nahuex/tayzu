/**
 * Finds the enum color tokens (047 design D3) an element refers to. jsdom computes no
 * Tailwind style, so a color is recognized by the token names `enum-<color>-bg` and
 * `enum-<color>-fg` in the `class` or `style` of an element.
 */
const TOKEN = /enum-([a-z]+)-(bg|fg)\b/g;

function tokensOf(element: Element): string[] {
  const source = `${element.getAttribute('class') ?? ''} ${element.getAttribute('style') ?? ''}`;
  return [...new Set(Array.from(source.matchAll(TOKEN), ([token]) => token))].sort();
}

/** Every enum token referred to inside `root`, itself included. */
export function enumTokensIn(root: Element): string[] {
  return [root, ...root.querySelectorAll('*')].flatMap(tokensOf);
}

/** The tokens of the label around `element`: its own, else its nearest ancestor's. */
export function enumTokensAround(element: Element): string[] {
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    const tokens = tokensOf(node);
    if (tokens.length > 0) return tokens;
  }
  return [];
}

/** What `enumTokensAround` answers for a label in `color`. */
export function labelTokens(color: string): string[] {
  return [`enum-${color}-bg`, `enum-${color}-fg`];
}
