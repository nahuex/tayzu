import { GRPC } from '@cerbos/grpc';

/** Options for {@link createCerbosClient}. The address is always explicit. */
export interface CerbosClientOptions {
  /** `host:port` of the Cerbos gRPC endpoint, supplied by the host. */
  readonly address: string;
  /**
   * `false` only for the loopback sidecar link (Resolved decision Q8) and the
   * local/CI test container; TLS stays mandatory for every other link.
   */
  readonly tls: boolean;
  /** The most that one question waits. {@link CERBOS_TIMEOUT_MS} by default. */
  readonly timeoutMs?: number;
}

/**
 * A write asks inside its transaction, with a connection and its locks: without a limit, a Cerbos
 * that accepts and never answers would leave the platform without connections (014 Q15).
 */
export const CERBOS_TIMEOUT_MS = 5000;

/** The Cerbos gRPC client (`CheckResources`, `PlanResources`, ...). */
export type CerbosClient = GRPC;

/** Every other question of the SDK goes through one of these two. */
class ClientWithTimeout extends GRPC {
  readonly #timeoutMs: number;

  constructor({ address, tls, timeoutMs = CERBOS_TIMEOUT_MS }: CerbosClientOptions) {
    super(address, { tls });
    this.#timeoutMs = timeoutMs;
  }

  override checkResources(...[request, options]: Parameters<GRPC['checkResources']>) {
    return super.checkResources(request, this.#limited(options));
  }

  override planResources(...[request, options]: Parameters<GRPC['planResources']>) {
    return super.planResources(request, this.#limited(options));
  }

  #limited(options: Parameters<GRPC['checkResources']>[1]) {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    return { ...options, signal };
  }
}

/** Creates a Cerbos gRPC client for an explicitly supplied address. */
export function createCerbosClient(options: CerbosClientOptions): CerbosClient {
  return new ClientWithTimeout(options);
}
