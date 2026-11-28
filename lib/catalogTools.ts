/**
 * Aggregates all FIDES catalog MCP tools into one registration entry point.
 * See docs/MCP-IMPLEMENTATION-PLAN.md.
 */

import { type ToolServer, originFor, CATALOGS } from "./catalogClient";
import { registerWalletTools } from "./walletTools";
import { registerConnectorTools } from "./connectorTools";
import { registerCredentialTools } from "./credentialTools";
import { registerOrganizationTools } from "./organizationTools";
import { registerIssuerTools } from "./issuerTools";
import { registerRpTools } from "./rpTools";
import { registerUseCaseTools } from "./useCaseTools";
import { registerGenericTools } from "./genericTools";
import { registerVocabularyTools } from "./vocabularyTools";
import { isSiteContentEnabled, registerSiteTools } from "./siteTools";

export function registerAllTools(server: ToolServer): void {
  // Catalog-specific tools (rich, typed filters).
  registerWalletTools(server);
  // Dark until the Explorer page exists and the origin env is set.
  if (originFor(CATALOGS.connector.originEnv)) {
    registerConnectorTools(server);
  }
  registerCredentialTools(server);
  registerOrganizationTools(server);
  registerIssuerTools(server);
  registerRpTools(server);
  registerUseCaseTools(server);
  // Generic federated search/fetch (ChatGPT connector / Deep Research shape).
  registerGenericTools(server);
  // Shared vocabulary/glossary lookups (definitions behind the catalog terms).
  registerVocabularyTools(server);
  // Optional WordPress site-content browsing for conceptual questions.
  // Kill switch: CHAT_SITE_CONTENT_ENABLED=0 removes both tools entirely.
  if (isSiteContentEnabled()) {
    registerSiteTools(server);
  }
}
