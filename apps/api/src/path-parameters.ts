/**
 * A field that the address of a request names is refused in its body and in its query (053
 * design D2; spec catalog-core, "A request names its target once"), in every catalog route.
 *
 * oRPC merges the three into one input, and the body (or the query of a `GET`) wins over the
 * address. So the operation could act on a target that the access log does not name. The
 * identity routes need no such rule: their own parser keeps the three apart.
 */
import { ORPCError } from '@orpc/server';
import { catalogContract } from '@tayzu/catalog/contract';

/** The parameters of the route `path` that the request repeats outside its address. */
function repeatedParameters(
  path: string,
  { url, body }: { readonly url: string; readonly body: unknown },
): string[] {
  const names = [...path.matchAll(/\{\+?([^}]+)\}/g)].map((match) => match[1] ?? '');
  // The base is not read: the address is always origin-form (002 Q74).
  const { searchParams } = new URL(url, 'http://localhost');
  const inQuery = new Set([...searchParams.keys()].map(topLevelField));
  const isObject = typeof body === 'object' && body !== null;
  return names.filter((name) => inQuery.has(name) || (isObject && Object.hasOwn(body, name)));
}

/**
 * The field that oRPC reads from `a`, `a[]` or `a[b]`. In a key with brackets it also drops
 * the backslashes, so `\a[]` is `a`. This drops them in every key, which can only refuse more.
 */
function topLevelField(key: string): string {
  return (key.split('[', 1)[0] ?? '').replaceAll('\\', '');
}

/**
 * Throws oRPC's own input error, which `errorMappingInterceptor` turns into the 400 of
 * `CATALOG_VALIDATION_FAILED`. It has the names of the contract and nothing of the caller.
 *
 * `request` is Fastify's: its `body` is the one that oRPC reads only for JSON, and a hook of
 * `server.ts` refuses any other type with 415 before this runs.
 */
export function refuseRepeatedParameters(
  procedurePath: readonly string[],
  routePath: string | undefined,
  request: { readonly url: string; readonly body: unknown },
): void {
  const [namespace = ''] = procedurePath;
  if (routePath === undefined || !Object.hasOwn(catalogContract, namespace)) return;
  const repeated = repeatedParameters(routePath, request);
  if (repeated.length === 0) return;
  throw new ORPCError('BAD_REQUEST', {
    data: { issues: repeated.map((name) => ({ path: [name] })) },
  });
}
