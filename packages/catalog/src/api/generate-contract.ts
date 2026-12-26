/**
 * CLI entry point for `pnpm contract:generate` (task 9.3; design D11).
 * Regenerates `openapi/catalog.openapi.json` from `catalogContract`, with
 * stable key order, and writes it to disk. Run with `tsx` (root CLAUDE.md).
 * Never edit the generated file by hand.
 */
import { catalogDocument } from './contract.js';

await catalogDocument.write();
