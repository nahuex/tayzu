import { fileURLToPath } from 'node:url';
import { configDefaults, defineProject, type UserWorkspaceConfig } from 'vitest/config';

/** Unit tests: pure, no database. */
export const UNIT_TEST_GLOB = 'src/**/*.test.ts';

/** Web component tests: jsdom, `.ts` and `.tsx`. */
export const WEB_TEST_GLOB = 'src/**/*.test.{ts,tsx}';

/** Integration tests: need a real PostgreSQL 18 through `DATABASE_URL`. */
export const INTEGRATION_TEST_GLOB = 'src/**/*.int.test.ts';

const integrationGlobalSetup = fileURLToPath(new URL('./vitest.int.setup.ts', import.meta.url));

/** Per-worker stub of the breached-password range query (task 8.1a). */
const integrationFetchStub = fileURLToPath(new URL('./vitest.int.stub.mjs', import.meta.url));

/**
 * The Vitest config of one workspace package. It declares two nested
 * projects, `<name> (unit)` and `<name> (int)`:
 *
 * - `vitest run` runs both (`pnpm test`).
 * - `vitest run --project "*unit*"` runs unit tests only (`pnpm test:unit`).
 *
 * The `int` project has a global setup that fails fast when `DATABASE_URL`
 * is missing. Vitest only runs it when the run contains integration tests.
 * `unitGlobalSetup` adds global setup files to the `unit` project only, for
 * example the test certificates of `@tayzu/auth`'s SMTP test relay (`050` D10).
 */
export function definePackageConfig(
  name: string,
  opts: { readonly unitGlobalSetup?: readonly string[] } = {},
): UserWorkspaceConfig {
  return defineProject({
    test: {
      name,
      projects: [
        {
          test: {
            name: 'unit',
            environment: 'node',
            include: [UNIT_TEST_GLOB],
            exclude: [...configDefaults.exclude, INTEGRATION_TEST_GLOB],
            ...(opts.unitGlobalSetup ? { globalSetup: [...opts.unitGlobalSetup] } : {}),
            // Under Turborepo's parallel runs a cold dynamic import of a package
            // entry can pass 5 s (the default). A timeout is not an assertion.
            testTimeout: 15_000,
          },
        },
        {
          test: {
            name: 'int',
            environment: 'node',
            include: [INTEGRATION_TEST_GLOB],
            globalSetup: [integrationGlobalSetup],
            setupFiles: [integrationFetchStub],
            // Integration tests hash passwords and round-trip Postgres and
            // Cerbos; under Turborepo's parallel package runs one shared
            // database and CPU make 5 s (the default) too tight. A timeout
            // is not an assertion: tests still fail on any wrong result.
            testTimeout: 30_000,
            hookTimeout: 60_000,
          },
        },
      ],
    },
  });
}

/**
 * The Vitest config of the web app (`apps/web`). It declares one nested
 * project, `<name> (unit)`, so `pnpm test:unit` (`--project "*unit*"`)
 * selects it like the other packages' unit projects. Tests run under jsdom,
 * and the setup file (owned by the `test-writer`) registers the
 * `@testing-library/jest-dom` matchers. There is no `int` project: component
 * tests replace the network with a fake `fetch` and never need a database.
 * `alias` is the app's `resolve.alias` (the `@/` of `vite.config.ts`), given to
 * the nested project because inline projects do not inherit the parent config.
 */
export function defineWebPackageConfig(
  name: string,
  alias: Record<string, string> = {},
): UserWorkspaceConfig {
  return defineProject({
    test: {
      name,
      projects: [
        {
          resolve: { alias },
          test: {
            name: 'unit',
            environment: 'jsdom',
            include: [WEB_TEST_GLOB],
            setupFiles: ['src/__fixtures__/setup-tests.ts'],
            // jsdom flows through the real router, query client and Radix
            // components take several seconds on a loaded CI runner, so 5 s
            // (the default) is too tight. A timeout is not an assertion: a
            // wrong answer still fails, and the paging tests wait on results.
            testTimeout: 20_000,
          },
        },
      ],
    },
  });
}
