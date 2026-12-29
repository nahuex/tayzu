/** `EMBED_HOSTS` (060 D5): the sites whose pages can be shown inside of an entity, by exact name. */
const MAX_HOSTS = 20;
const MAX_NAME_LENGTH = 253;
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** The last label starts with a letter: a browser reads one that is a number as an IPv4 address. */
const HOST = new RegExp(`^(?:${LABEL}\\.)+(?=[a-z])${LABEL}$`);

function refuse(reason: string): never {
  // Never with the value.
  throw new Error(`EMBED_HOSTS is malformed (${reason}).`);
}

/** In their order, each one once. `ownOrigins`: a page of Tayzu inside of Tayzu could act as the person. */
export function parseEmbedHosts(
  value: string | undefined,
  ownOrigins: readonly string[],
): readonly string[] {
  const names = (value ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
  const hosts = [...new Set(names)];
  if (hosts.length > MAX_HOSTS) refuse(`at most ${String(MAX_HOSTS)} names are allowed`);
  if (hosts.some((host) => host.length > MAX_NAME_LENGTH || !HOST.test(host))) {
    refuse('a list of host names is required, with no scheme, port, path or wildcard');
  }
  const own = ownOrigins.map((origin) => new URL(origin).hostname);
  if (hosts.some((host) => own.includes(host))) refuse('it must not have a host of Tayzu');
  return hosts;
}
