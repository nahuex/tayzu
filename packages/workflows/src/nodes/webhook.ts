/**
 * Sends a request to an address of the tenant, and waits for the report of its receiver when it is
 * asynchronous (006 design D9, D10, D11). It is sent at most once.
 */
import { context as activeContext, propagation } from '@opentelemetry/api';
import type { CallbackKeys } from '../callbacks/token.js';
import { createCallbackToken } from '../callbacks/token.js';
import type { WebhookConfig } from '../definition/nodes.js';
import { renderText } from '../definition/template.js';
import { expressionsIn, renderValue, secretsIn, type TemplateValue } from '../definition/values.js';
import {
  type EndedNode,
  type NodeContext,
  type NodeExecutor,
  NodeFailure,
  type NodeResult,
} from '../engine/node-executor.js';
import { valuesOf } from '../engine/node-output.js';
import { isLink, type LogLine } from '../logs/lines.js';
import { maskSecrets, unmasked } from '../secrets/mask.js';
import {
  type ReceivedAnswer,
  RequestError,
  type RequestFailure,
  type SendRequest,
} from './send-request.js';
import { signRequest } from './signature.js';

const ANSWER_MS = 10_000;
const ACCEPT_MS = 5_000;
const MINUTE_MS = 60_000;
/** After the wait, a late report is a conflict and not a bad token. */
const TOKEN_MARGIN_MS = 60 * MINUTE_MS;

/** The secrets of a tenant, open. Only the worker can. */
export interface SecretReader {
  /**
   * Rejects with a `NodeFailure` when one is not there, does not open, or has another value than at
   * `since`.
   */
  open(
    tenantId: string,
    names: readonly string[],
    since?: Date,
  ): Promise<ReadonlyMap<string, string>>;
  /** Undefined when the organization has none. */
  signingKey(tenantId: string): Promise<string | undefined>;
}

export interface WebhookExecutorOptions {
  readonly send: SendRequest;
  readonly secrets: SecretReader;
  readonly callbacks: { readonly url: string; readonly keys: CallbackKeys };
  readonly now?: () => Date;
  readonly onAddressRefused?: (context: NodeContext) => void;
  readonly onAnswer?: (outcome: number | RequestFailure) => void;
}

/** What the API stored of a report, already checked there. */
interface Report {
  readonly status: 'SUCCESS' | 'FAILED';
  readonly output?: unknown;
  readonly links?: readonly string[];
}

/** One value for the whole request, so that jq is asked once. */
export function shapeOf({ url, headers, body }: WebhookConfig): TemplateValue {
  return {
    type: 'list',
    items: [
      ...[url, ...Object.values(headers)].map((template): TemplateValue => ({
        type: 'template',
        template,
      })),
      ...(body === undefined ? [] : [body]),
    ],
  };
}

function readBody({ contentType, text }: ReceivedAnswer): unknown {
  if (/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) {
    try {
      return JSON.parse(text);
    } catch {
      // It says that it is JSON and it is not.
    }
  }
  // The database does not store that character.
  return text.replaceAll('\0', '\uFFFD');
}

export function createWebhookExecutor({
  send,
  secrets: reader,
  callbacks,
  now = () => new Date(),
  onAddressRefused,
  onAnswer,
}: WebhookExecutorOptions): NodeExecutor<WebhookConfig> {
  async function start(config: WebhookConfig, context: NodeContext): Promise<NodeResult> {
    const { method, host } = config;
    const sentAt = performance.now();
    const result = await request(config, context);
    const { status } = (result.request ?? {}) as { readonly status?: number };
    const ms = String(Math.round(performance.now() - sentAt));
    const outcome = status === undefined ? 'had no answer' : `was answered with ${String(status)}`;
    const lines: LogLine[] = [
      {
        level: result.state === 'failed' ? 'ERROR' : 'INFO',
        message: `The request ${method} to ${host} ${outcome}, in ${ms} ms`,
      },
    ];
    if (result.state === 'waiting') {
      const until = result.deadline.toISOString();
      lines.push({ level: 'INFO', message: `Waits for the report until ${until}` });
    }
    return withLinks(config, context, { ...result, lines: config.verbose ? lines : [] });
  }

  /** With its links filled in. One that is not good is only left out. */
  async function withLinks<Result extends NodeResult>(
    { links }: WebhookConfig,
    { evaluate }: NodeContext,
    result: Result,
  ): Promise<Result> {
    const filled: string[] = [];
    let isWrong = false;
    for (const link of links) {
      try {
        const codes = expressionsIn({ type: 'template', template: link });
        const values = valuesOf(await evaluate(codes, { result: result.output ?? null }));
        const address = renderText(link, values);
        if (isLink(address)) filled.push(address);
        else isWrong = true;
      } catch (error: unknown) {
        if (!(error instanceof NodeFailure)) throw error;
        isWrong = true;
      }
    }
    const wrong: LogLine = { level: 'WARN', message: 'A link of the step was not valid' };
    return {
      ...result,
      ...(links.length > 0 && { links: filled }),
      lines: [...(result.lines ?? []), ...(isWrong ? [wrong] : [])],
    };
  }

  async function request(config: WebhookConfig, context: NodeContext): Promise<NodeResult> {
    const { run, nodeRunId, webhookId, evaluate, signal } = context;
    const { tenantId } = run;
    const { method, host, synchronized, timeoutMinutes = 0 } = config;
    const shape = shapeOf(config);
    const deadline = new Date(now().getTime() + timeoutMinutes * MINUTE_MS);
    const callbackToken = createCallbackToken(
      {
        tenantId,
        runId: run.id,
        nodeRunId,
        expiresAt: new Date(deadline.getTime() + TOKEN_MARGIN_MS),
      },
      callbacks.keys,
    );
    const own = synchronized ? {} : { callbackUrl: callbacks.url, callbackToken };
    const values = valuesOf(await evaluate(expressionsIn(shape), { own }));
    const secrets = await reader.open(tenantId, secretsIn(shape));
    const signingKey = await reader.signingKey(tenantId);

    const content = config.body && renderValue(config.body, values, secrets);
    const isText = typeof content === 'string';
    const body = isText || content === undefined ? (content ?? '') : JSON.stringify(content);
    const timestamp = Math.floor(now().getTime() / 1_000);
    const headers: Record<string, string> = {
      'user-agent': 'Tayzu',
      ...(content !== undefined && {
        'content-type': isText ? 'text/plain; charset=utf-8' : 'application/json',
      }),
      // The names in small letters, so that one of the tenant replaces one of these.
      ...Object.fromEntries(
        Object.entries(config.headers).map(([name, template]) => [
          name.toLowerCase(),
          renderText(template, values, secrets),
        ]),
      ),
      'webhook-id': webhookId,
      'webhook-timestamp': String(timestamp),
      ...(signingKey !== undefined && {
        'webhook-signature': signRequest({ id: webhookId, timestamp, body, key: signingKey }),
      }),
    };
    propagation.inject(activeContext.active(), headers);

    const sentTo = { method, host };
    let answer: ReceivedAnswer;
    try {
      answer = await send({
        url: renderText(config.url, values, secrets),
        host,
        method,
        headers,
        body,
        timeoutMs: synchronized ? ANSWER_MS : ACCEPT_MS,
        signal,
      });
    } catch (error: unknown) {
      if (!(error instanceof RequestError)) throw error;
      const { reason, status } = error;
      onAnswer?.(reason);
      if (reason === 'address_refused') onAddressRefused?.(context);
      return { state: 'failed', reason, request: { ...sentTo, ...(status && { status }) } };
    }

    const { status } = answer;
    onAnswer?.(status);
    const hidden = [...secrets.values(), ...(synchronized ? [] : [callbackToken])];
    const output = {
      status,
      body: maskSecrets(readBody(answer), hidden),
    };
    const sent = { output, request: { ...sentTo, status } };
    if (status < 200 || status > 299) return { state: 'failed', reason: 'http_status', ...sent };
    return synchronized ? { state: 'succeeded', ...sent } : { state: 'waiting', deadline, ...sent };
  }

  return {
    // Nobody knows if the other one arrived.
    repeatable: false,
    start: ({ config }, context) => start(config, context),

    async resume({ config }, context, waited) {
      const { run, since } = context;
      const answered = waited.output as Readonly<Record<string, unknown>> | null;
      if (waited.report === undefined) {
        const line = { level: 'WARN', message: 'The report did not arrive in time' } as const;
        const output = { ...answered };
        return withLinks(config, context, {
          state: 'failed',
          reason: 'timeout',
          output,
          lines: [line],
        });
      }
      // Again, because this can be another worker. Without them the report cannot be shown.
      const secrets = await reader.open(run.tenantId, secretsIn(shapeOf(config)), since);
      const { status, output, links = [] } = waited.report as Report;
      const hidden = [...secrets.values()];
      const report = maskSecrets(output ?? null, hidden);
      const received = { receivedLinks: unmasked(links, hidden) };
      const end = { output: { ...answered, report }, ...received };
      return withLinks<EndedNode>(
        config,
        context,
        status === 'SUCCESS'
          ? { state: 'succeeded', ...end }
          : { state: 'failed', reason: 'reported_failure', ...end },
      );
    },
  };
}
