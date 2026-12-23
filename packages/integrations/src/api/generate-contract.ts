/** `pnpm contract:generate`: writes `openapi/integrations.openapi.json`. Never edit that file by hand. */
import { integrationsDocument } from './contract.js';

await integrationsDocument.write();
