/**
 * A minimal reader for the YAML subset of a GitHub Actions workflow (`046` design
 * D15, task 1.4): block mappings, block sequences, flow lists and literal or folded
 * block scalars. No YAML parser is a dependency, so the workflow text tests
 * (`identity-maintenance-workflow.test.ts`, `ci-e2e-workflow.test.ts`,
 * `ci-infra-workflow.test.ts` and `deploy-workflow.test.ts`) share this one reader
 * instead of each keeping a copy.
 *
 * It is extracted unchanged from the two readers those first two tests held; the
 * only merge is that every node carries the 0-based line where it starts (the
 * maintenance test reports violations by line).
 */

export interface YamlNode {
  /** The mapping key, unquoted; `undefined` for a sequence item. */
  key: string | undefined;
  /** The inline scalar after `key:` or `- `, comment stripped and unquoted. */
  value: string;
  /** The content of a `|` or `>` block scalar, dedented. */
  block: string | undefined;
  children: YamlNode[];
  /** 0-based line index where the node starts; -1 for the root or a synthetic node. */
  line: number;
}

export function newNode(key: string | undefined, line = -1): YamlNode {
  return { key, value: '', block: undefined, children: [], line };
}

/** Removes a trailing ` # comment` that is outside quotes. */
export function stripComment(content: string): string {
  let quote: string | undefined;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charAt(i);
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(content.charAt(i - 1)))) {
      return content.slice(0, i).trimEnd();
    }
  }
  return content;
}

export function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

const KEY_LINE = /^("[^"]*"|'[^']*'|[^\s"'#\-[{][^:]*?|-[^\s:][^:]*?)\s*:(?=\s|$)\s*(.*)$/;

export function indentOf(raw: string): number {
  return raw.length - raw.trimStart().length;
}

/** A blank line or a whole-line comment. */
export function isSkippable(raw: string): boolean {
  return /^\s*(#.*)?$/.test(raw);
}

export function parseYaml(text: string): YamlNode {
  const lines = text.split(/\r?\n/);
  const root = newNode(undefined, -1);
  const stack: { indent: number; node: YamlNode }[] = [{ indent: -1, node: root }];

  const top = (): YamlNode => stack[stack.length - 1]?.node ?? root;

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    if (isSkippable(raw)) continue;
    let indent = indentOf(raw);
    let content = stripComment(raw.trim());

    while (stack.length > 1 && (stack[stack.length - 1]?.indent ?? -1) >= indent) stack.pop();

    if (content === '-' || content.startsWith('- ')) {
      const item = newNode(undefined, i);
      top().children.push(item);
      stack.push({ indent, node: item });
      const rest = content.slice(1).trimStart();
      indent += content.length - rest.length;
      content = rest;
      if (content === '') continue;
      if (!KEY_LINE.test(content)) {
        item.value = unquote(content);
        continue;
      }
    }

    const match = KEY_LINE.exec(content);
    if (match === null) {
      // A continuation of a multi-line plain scalar: append to the parent.
      const parent = top();
      parent.value = `${parent.value} ${unquote(content)}`.trim();
      continue;
    }
    const node = newNode(unquote(match[1] ?? ''), i);
    const value = match[2] ?? '';
    top().children.push(node);
    stack.push({ indent, node });

    if (/^[|>][-+0-9]*$/.test(value)) {
      const blockLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j] ?? '';
        if (next.trim() !== '' && indentOf(next) <= indent) break;
        blockLines.push(next);
        j += 1;
      }
      const nonBlank = blockLines.filter((l) => l.trim() !== '');
      const base = nonBlank.length === 0 ? 0 : Math.min(...nonBlank.map(indentOf));
      node.block = blockLines.map((l) => l.slice(base)).join('\n');
      i = j - 1;
    } else {
      node.value = unquote(value);
    }
  }
  return root;
}

// ---------------------------------------------------------------------------
// Accessors.
// ---------------------------------------------------------------------------

export function child(node: YamlNode | undefined, key: string): YamlNode | undefined {
  return node?.children.find((c) => c.key === key);
}

/** The block scalar of a node if it has one, else its inline value; '' when absent. */
export function textOf(node: YamlNode | undefined): string {
  return node === undefined ? '' : (node.block ?? node.value);
}

/** A flow list `[a, b]`, or the scalar items of a block sequence. */
export function listOf(node: YamlNode | undefined): string[] {
  if (node === undefined) return [];
  const inline = node.value.trim();
  if (inline.startsWith('[') && inline.endsWith(']')) {
    return inline
      .slice(1, -1)
      .split(',')
      .map((s) => unquote(s))
      .filter((s) => s !== '');
  }
  if (inline !== '') return [inline];
  return node.children.filter((c) => c.key === undefined).map((c) => c.value);
}

/** The `on:` mapping (YAML 1.1 readers turn a bare `on` into `true`). */
export function triggerNode(root: YamlNode): YamlNode | undefined {
  return root.children.find((c) => c.key === 'on' || c.key === 'true');
}

export function jobsOf(root: YamlNode): YamlNode[] {
  return child(root, 'jobs')?.children ?? [];
}

export function jobOf(root: YamlNode, key: string): YamlNode | undefined {
  return jobsOf(root).find((job) => job.key === key);
}

export function stepsOf(job: YamlNode | undefined): YamlNode[] {
  return child(job, 'steps')?.children ?? [];
}

export function runOf(step: YamlNode): string {
  return textOf(child(step, 'run'));
}

export function usesOf(step: YamlNode): string {
  return child(step, 'uses')?.value ?? '';
}

export function withOf(step: YamlNode, key: string): string {
  return textOf(child(child(step, 'with'), key));
}

/** `${{ failure() }}` and `failure()` are the same condition. */
export function normalizeExpression(value: string): string {
  return value
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A remote action pinned by a 40-character commit SHA (`owner/repo[/path]@<sha>`). */
export const PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@\s]+)?@[0-9a-f]{40}$/;
