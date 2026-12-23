/**
 * CLI entry point for `pnpm contract:check` (task 9.3; design D11). Fails
 * (non-zero exit) on contract drift against the committed
 * `openapi/catalog.openapi.json`, or on a forbidden `tenantId`/`actor` field
 * in any procedure input (spec "Contract cannot carry the tenant"). Run with
 * `tsx` (root CLAUDE.md).
 */
import { catalogDocument } from './contract.js';
import { reportContractCheck } from './contract-document.js';

await reportContractCheck(catalogDocument);
