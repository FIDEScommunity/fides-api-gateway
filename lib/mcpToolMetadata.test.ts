import assert from "node:assert/strict";
import { it } from "node:test";
import type { z } from "zod";
import { registerAllTools } from "./catalogTools";
import type { ToolAnnotations, ToolServer } from "./catalogClient";

interface RegisteredTool {
  name: string;
  schema: Record<string, z.ZodTypeAny>;
  annotations: ToolAnnotations;
}

const EXPECTED_TOOLS: { name: string; title: string }[] = [
  { name: "search_wallets", title: "Search wallets" },
  { name: "get_wallet", title: "Get wallet" },
  { name: "search_connectors", title: "Search wallet connectors" },
  { name: "get_connector", title: "Get wallet connector" },
  { name: "search_credential_types", title: "Search credential types" },
  { name: "get_credential_type", title: "Get credential type" },
  { name: "search_organizations", title: "Search organizations" },
  { name: "get_organization", title: "Get organization" },
  { name: "search_issuers", title: "Search issuers" },
  { name: "get_issuer", title: "Get issuer" },
  { name: "search_relying_parties", title: "Search relying parties" },
  { name: "get_relying_party", title: "Get relying party" },
  { name: "search_use_cases", title: "Search use cases" },
  { name: "get_use_case", title: "Get use case" },
  { name: "search", title: "Search FIDES catalogs" },
  { name: "fetch", title: "Fetch FIDES record" },
  { name: "explain_terms", title: "Explain FIDES terms" },
  { name: "list_site_content", title: "List FIDES site content" },
  { name: "read_site_page", title: "Read FIDES site page" },
];

function registerForTest(): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  const server: ToolServer = {
    tool(name, _description, schema, annotations) {
      tools.push({ name, schema, annotations });
    },
  };
  const previousOrigin = process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN;
  const previousSite = process.env.CHAT_SITE_CONTENT_ENABLED;
  process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN = "https://connector.example";
  delete process.env.CHAT_SITE_CONTENT_ENABLED;
  try {
    registerAllTools(server);
  } finally {
    if (previousOrigin === undefined) {
      delete process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN;
    } else {
      process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN = previousOrigin;
    }
    if (previousSite === undefined) {
      delete process.env.CHAT_SITE_CONTENT_ENABLED;
    } else {
      process.env.CHAT_SITE_CONTENT_ENABLED = previousSite;
    }
  }
  return tools;
}

it("keeps the published tool names read-only and the corrected example ids", () => {
  const tools = registerForTest();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    EXPECTED_TOOLS.map((tool) => tool.name),
  );
  for (const expected of EXPECTED_TOOLS) {
    const tool = tools.find((entry) => entry.name === expected.name);
    assert.ok(tool);
    assert.equal(tool.annotations.title, expected.title);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
  }

  const credentialExample = tools.find((tool) => tool.name === "get_credential_type")
    ?.schema.id?.description;
  const issuerExample = tools.find((tool) => tool.name === "search_issuers")
    ?.schema.credentialCatalogId?.description;
  const fetchExample = tools.find((tool) => tool.name === "fetch")?.schema.id?.description;

  assert.match(credentialExample ?? "", /'cred:eu:pid'/);
  assert.doesNotMatch(credentialExample ?? "", /pid-vc-sd-jwt/);
  assert.match(issuerExample ?? "", /'cred:eu:pid'/);
  assert.doesNotMatch(issuerExample ?? "", /pid-vc-sd-jwt/);
  assert.match(fetchExample ?? "", /'wallet:org:animo::paradym-wallet'/);
  assert.doesNotMatch(fetchExample ?? "", /wallet:org:animo::paradym'/);
});
