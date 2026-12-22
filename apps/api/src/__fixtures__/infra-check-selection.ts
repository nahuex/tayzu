/**
 * Which checks `scripts/ci/infra-check.sh` singles out or leaves out of a Checkov scan, read
 * from its text (`049` Resolved decision Q21). The contract is that both options name
 * `SWITCH_POLICY` once and nothing else, so no check is lost. The reading fails closed: an
 * option without a readable operand, or a variable assigned more than once, never reads as
 * the policy.
 */

/** 049 Q21: the policy that only a variables file with the switch off can prove. */
export const SWITCH_POLICY = 'TAYZU_APP_006';

/**
 * The lines the shell runs: comments and blank lines dropped, `\` continuations and
 * pipelines broken after a trailing `|` joined into one line.
 */
export function codeLines(text: string): string[] {
  return text
    .replace(/\\\n\s*/g, ' ')
    .replace(/\|\n\s*/g, '| ')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
}

/** Every operand of `option` in the script, a variable resolved to its one assigned value. */
export function selectedIds(text: string, option: '--check' | '--skip-check'): string[] {
  const code = codeLines(text).join('\n');
  const uses = new RegExp(
    String.raw`(?<![\w-])${option}(?![\w-])(?:["']?(?:=|[^\S\n]+)(\S+))?`,
    'g',
  );
  return [...code.matchAll(uses)].map((match) => {
    const operand = (match[1] ?? '').replace(/["')]/g, '');
    const variable = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(operand)?.[1];
    if (variable === undefined) return operand;
    const assigned = [
      ...code.matchAll(new RegExp(String.raw`(?<![\w-])${variable}\+?=([^\s;]*)`, 'g')),
    ].map((assignment) => assignment[1] ?? '');
    const value = /^["']?([\w,]+)["']?$/.exec(assigned[0] ?? '')?.[1];
    return assigned.length === 1 && value !== undefined ? value : operand;
  });
}
