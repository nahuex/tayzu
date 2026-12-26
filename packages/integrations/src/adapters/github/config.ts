/** The variables of Tayzu's GitHub App (004 design D2, D11). An error names them and has no value. */
import { createPrivateKey } from 'node:crypto';
import { inspect } from 'node:util';

/** What the API has: enough to connect an account and to receive its events, and not to read it. */
export interface GithubConfig {
  readonly appSlug: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** One, or two while it rotates. */
  readonly webhookSecrets: readonly string[];
}

/** What the worker has: enough to read as the App, and nothing of a person or of the webhook. */
export interface GithubAppCredentials {
  readonly appId: string;
  /** PEM. */
  readonly privateKey: string;
}

type Env = Readonly<Record<string, string | undefined>>;

const API_VARIABLES = [
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_WEBHOOK_SECRET',
] as const;
const WORKER_VARIABLES = ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY'] as const;

const isSet = (env: Env, name: string): boolean => (env[name] ?? '').trim() !== '';

/** A process does not start with a secret of the other (design D11). */
function refuse(env: Env, owner: string, names: readonly string[]): void {
  const refused = names.filter((name) => isSet(env, name));
  if (refused.length > 0) throw new Error(`The ${owner} must not receive ${refused.join(', ')}`);
}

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
function hideSecrets<Config extends object>(config: Config, shown: object): Config {
  const value = () => shown;
  return Object.defineProperties(config, { toJSON: { value }, [inspect.custom]: { value } });
}

/** For the API. `null` when no variable is set: GitHub is not available, and the rest works. */
export function parseGithubConfig(env: Env): GithubConfig | null {
  refuse(env, 'API', ['GITHUB_APP_PRIVATE_KEY']);
  const read = (name: (typeof API_VARIABLES)[number]): string => env[name] ?? '';
  const missing = API_VARIABLES.filter((name) => !isSet(env, name));
  if (missing.length === API_VARIABLES.length) return null;
  if (missing.length > 0) {
    throw new Error(`The GitHub App needs all of its variables. Missing: ${missing.join(', ')}`);
  }
  const shown = { appSlug: read('GITHUB_APP_SLUG'), clientId: read('GITHUB_APP_CLIENT_ID') };
  const config = {
    ...shown,
    clientSecret: read('GITHUB_APP_CLIENT_SECRET'),
    webhookSecrets: parseWebhookSecrets(read('GITHUB_APP_WEBHOOK_SECRET')),
  };
  return hideSecrets(config, shown);
}

/** For the worker. */
export function parseGithubAppCredentials(env: Env): GithubAppCredentials {
  refuse(env, 'worker', ['GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_WEBHOOK_SECRET']);
  const missing = WORKER_VARIABLES.filter((name) => !isSet(env, name));
  if (missing.length > 0) {
    throw new Error(`The worker needs the GitHub App. Missing: ${missing.join(', ')}`);
  }
  const appId = env['GITHUB_APP_ID'] ?? '';
  const privateKey = parsePrivateKey(env['GITHUB_APP_PRIVATE_KEY'] ?? '');
  return hideSecrets({ appId, privateKey }, { appId });
}
