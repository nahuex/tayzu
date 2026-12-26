/**
 * The stage of each environment (`049` design D4, Q7), the one table every test that pins a switch
 * reads. A switch of `infra/environments/<env>.tfvars.json` changes only in a reviewed pull request
 * that also changes that environment's row here.
 *
 * The order is an invariant: the identity routes, the purge schedule and GitHub wait for the
 * workloads.
 */
export const STAGE_SWITCHES = [
  'workload_secrets_ready',
  'mount_identity_routes',
  'purge_job_enabled',
  // `004` task 9.3: the integrations with GitHub, which need the App's variables and secrets.
  'github_app_enabled',
] as const;
export type StageSwitch = (typeof STAGE_SWITCHES)[number];
export type RolloutStage = Readonly<Record<StageSwitch, boolean>>;

export const ROLLOUT_STAGES: Readonly<Record<string, RolloutStage>> = {
  sandbox: {
    workload_secrets_ready: false,
    mount_identity_routes: false,
    purge_job_enabled: false,
    github_app_enabled: false,
  },
  production: {
    workload_secrets_ready: false,
    mount_identity_routes: false,
    purge_job_enabled: false,
    github_app_enabled: false,
  },
};

const ENV_FILE_SUFFIX = '.tfvars.json';

/** The declared stage of an environment, named by itself or by its variables file. */
export function stageOf(environmentOrFile: string): RolloutStage {
  const environment = environmentOrFile.endsWith(ENV_FILE_SUFFIX)
    ? environmentOrFile.slice(0, -ENV_FILE_SUFFIX.length)
    : environmentOrFile;
  const stage = Object.hasOwn(ROLLOUT_STAGES, environment)
    ? ROLLOUT_STAGES[environment]
    : undefined;
  if (stage === undefined) throw new Error(`no declared stage for environment "${environment}"`);
  return stage;
}

/** Each switch of an environment's file that is not exactly what its stage declares. */
export function stageViolations(
  environment: string,
  values: Readonly<Record<string, unknown>>,
  stage: RolloutStage = stageOf(environment),
): string[] {
  return STAGE_SWITCHES.filter((name) => values[name] !== stage[name]).map((name) =>
    Object.hasOwn(values, name)
      ? `${environment}: ${name} is not its declared stage (${String(stage[name])})`
      : `${environment}: ${name} is not set`,
  );
}

/**
 * The switches turned on while the workloads are off. Anything but `false` counts as on, because
 * OpenTofu converts the string `"true"` to a bool; only `true` counts as enabled workloads.
 */
export function switchOrderViolations(
  environment: string,
  values: Readonly<Record<string, unknown>>,
): string[] {
  if (values['workload_secrets_ready'] === true) return [];
  return STAGE_SWITCHES.filter((name) => name !== 'workload_secrets_ready')
    .filter((name) => values[name] !== undefined && values[name] !== false)
    .map((name) => `${environment}: ${name} is on while workload_secrets_ready is off`);
}
