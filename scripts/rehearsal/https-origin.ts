/**
 * The target rule of the rehearsal tools (049 design D8): an `https:` origin from the
 * environment, with no credentials, path, query or fragment. The error names the variable and
 * never its value.
 */
export function readHttpsOrigin(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name] ?? '';
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    url?.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error(`${name} must be an https origin, with no credentials, path or query`);
  }
  return url.origin;
}
