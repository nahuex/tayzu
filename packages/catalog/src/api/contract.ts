/**
 * The catalog contract's Node-only half (task 9.3; design D11): its OpenAPI document and the drift
 * check behind `pnpm contract:check`, both from `./contract-document.ts`.
 *
 * `catalogContract` itself, with every Zod schema, lives in
 * `./contract-definition.ts`, the browser-safe module of 003 design D4, and
 * is re-exported here so server-side callers keep importing
 * `./contract.js`.
 */
import { catalogContract } from './contract-definition.js';
import { defineContractDocument } from './contract-document.js';

export { catalogContract } from './contract-definition.js';
export {
  serializeWithStableKeyOrder,
  type ContractCheckOptions,
  type ContractCheckResult,
} from './contract-document.js';

export const catalogDocument = defineContractDocument({
  contract: catalogContract,
  title: 'Tayzu Catalog API',
  name: 'catalog',
});

/** The committed contract document (design D11: "`pnpm contract:generate` writes `openapi/catalog.openapi.json`"). */
export const OPENAPI_DOCUMENT_PATH = catalogDocument.path;
export const generateOpenApiDocument = catalogDocument.generate;
export const checkContract = catalogDocument.check;
