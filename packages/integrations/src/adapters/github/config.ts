/** The variables of Tayzu's GitHub App (004 design D2, D11). An error names them and has no value. */
import { createPrivateKey } from 'node:crypto';
import { inspect } from 'node:util';

export interface GithubConfig {
  readonly appId: string;
  readonly appSlug: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** PEM. */
  readonly privateKey: string;
  /** One, or two while it rotates. */
  readonly webhookSecrets: readonly string[];
}

/** What the worker has: enough to read as the App, and nothing of a person or of the webhook. */
export type GithubAppCredentials = Pick<GithubConfig, 'appId' | 'privateKey'>;

export const GITHUB_VARIABLES = [
  'GITHUB_APP_ID',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_WEBHOOK_SECRET',
] as const;

function parsePrivateKey(value: string): string {
  // Many tools can keep a variable only in one line.
  const pem = value.replaceAll('\\n', '\n');
  let type: string | undefined;
  try {
    type = createPrivateKey(pem).asymmetricKeyType;
  } catch {
    // Reported below: the error of the parser could describe the value.
  }
  if (type !== 'rsa') throw new Error('GITHUB_APP_PRIVATE_KEY must be an RSA private key in PEM');
  return pem;
}

function parseWebhookSecrets(value: string): string[] {
  const secrets = value.split(',').map((secret) => secret.trim());
  if (secrets.length > 2 || secrets.includes('')) {
    throw new Error('GITHUB_APP_WEBHOOK_SECRET must be one secret, or two with a comma');
  }
  return secrets;
}

/** Keeps the secrets out of a log that receives the whole configuration. */
function hideSecrets<Config extends GithubAppCredentials>(config: Config, shown: object): Config {
  const value = () => shown;
  return Object.defineProperties(config, { toJSON: { value }, [inspect.custom]: { value } });
}

/** `null` when no variable is set: GitHub is not available, and the rest works. */
export function parseGithubConfig(
  env: Readonly<Record<string, string | undefined>>,
): GithubConfig | null {
  const read = (name: (typeof GITHUB_VARIABLES)[number]): string => env[name] ?? '';
  const missing = GITHUB_VARIABLES.filter((name) => read(name).trim() === '');
  if (missing.length === GITHUB_VARIABLES.length) return null;
  if (missing.length > 0) {
    throw new Error(`The GitHub App needs all of its variables. Missing: ${missing.join(', ')}`);
  }
  const shown = {
    appId: read('GITHUB_APP_ID'),
    appSlug: read('GITHUB_APP_SLUG'),
    clientId: read('GITHUB_APP_CLIENT_ID'),
  };
  const config = {
    ...shown,
    clientSecret: read('GITHUB_APP_CLIENT_SECRET'),
    privateKey: parsePrivateKey(read('GITHUB_APP_PRIVATE_KEY')),
    webhookSecrets: parseWebhookSecrets(read('GITHUB_APP_WEBHOOK_SECRET')),
  };
  return hideSecrets(config, shown);
}

/** For the worker (design D11): it refuses the secrets that are only of the API. */
export function parseGithubAppCredentials(
  env: Readonly<Record<string, string | undefined>>,
): GithubAppCredentials {
  const isSet = (name: (typeof GITHUB_VARIABLES)[number]): boolean =>
    (env[name] ?? '').trim() !== '';
  const refused = (['GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_WEBHOOK_SECRET'] as const).filter(
    isSet,
  );
  if (refused.length > 0) {
    throw new Error(`The worker must not receive ${refused.join(', ')}`);
  }
  const missing = (['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY'] as const).filter(
    (name) => !isSet(name),
  );
  if (missing.length > 0) {
    throw new Error(`The worker needs the GitHub App. Missing: ${missing.join(', ')}`);
  }
  const appId = env['GITHUB_APP_ID'] ?? '';
  const privateKey = parsePrivateKey(env['GITHUB_APP_PRIVATE_KEY'] ?? '');
  return hideSecrets({ appId, privateKey }, { appId });
}
