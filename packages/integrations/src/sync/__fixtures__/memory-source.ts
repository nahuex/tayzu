/** A source in memory for the tests of the full sync (004 design D5): pages, failures, and moves. */
import type { ObjectPage, SourceAdapter } from '../../adapters/types.js';

export type Page = readonly unknown[];

/** A page that is read: the first read of a kind in a run is 1, and so is its first page. */
export interface PageRead {
  readonly kind: string;
  readonly read: number;
  readonly page: number;
}

export class MemorySource {
  readonly adapter: SourceAdapter & { readonly fromEvent: () => never };
  /** Every page that the last run asked for, in order. */
  pagesRead: PageRead[] = [];
  /** Runs while a page is read, before the sync gets it. */
  onPage: ((at: PageRead) => unknown) | undefined;

  readonly #lists = new Map<string, readonly (readonly Page[])[]>();
  readonly #failures: { at: PageRead; error: Error }[] = [];
  #timesRead = new Map<string, number>();

  constructor(kinds: readonly string[]) {
    this.adapter = {
      kind: 'github',
      objectKinds: kinds,
      defaults: { blueprints: [], mapping: {} },
      readAll: (_installation, kind, { signal }) => this.#read(kind, signal),
      readOne: () => Promise.reject(new Error('A full sync reads lists, never one object')),
      fromEvent: () => {
        throw new Error('A full sync reads no event');
      },
    };
  }

  /** The pages of a kind, the same in every read. */
  set(kind: string, ...pages: readonly Page[]): void {
    this.#lists.set(kind, [pages]);
  }

  /** A list that moves: the pages of each read of a run. The last ones stay for any later read. */
  setReads(kind: string, ...reads: readonly (readonly Page[])[]): void {
    this.#lists.set(kind, reads);
  }

  failAt(at: PageRead, error: Error): void {
    this.#failures.push({ at, error });
  }

  timesRead(kind: string): number {
    return this.#timesRead.get(kind) ?? 0;
  }

  startRun(): void {
    this.pagesRead = [];
    this.#timesRead = new Map();
  }

  async *#read(kind: string, signal: AbortSignal): AsyncGenerator<ObjectPage> {
    const read = this.timesRead(kind) + 1;
    this.#timesRead.set(kind, read);
    const reads = this.#lists.get(kind) ?? [];
    const pages = reads[Math.min(read, reads.length) - 1] ?? [[]];
    for (const [index, objects] of pages.entries()) {
      signal.throwIfAborted();
      const at = { kind, read, page: index + 1 };
      this.pagesRead.push(at);
      await this.onPage?.(at);
      signal.throwIfAborted();
      const failure = this.#failures.find(
        (each) => each.at.kind === kind && each.at.read === read && each.at.page === at.page,
      );
      if (failure) throw failure.error;
      yield { kind, objects: structuredClone([...objects]) };
    }
  }
}
