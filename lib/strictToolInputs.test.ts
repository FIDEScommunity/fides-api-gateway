import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { it } from "node:test";
import { withStrictToolInputs } from "./catalogClient";
import { registerCredentialTools } from "./credentialTools";
import { buildToolRegistry } from "./toolRegistry";

async function credentialClient(): Promise<Client> {
  const mcp = new McpServer({ name: "test", version: "0.0.0" });
  registerCredentialTools(
    withStrictToolInputs(
      mcp as unknown as Parameters<typeof registerCredentialTools>[0],
    ),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

it("rejects an unknown search parameter instead of listing every credential type", async () => {
  const client = await credentialClient();
  const result = await client.callTool({
    name: "search_credential_types",
    arguments: { search: "PID" },
  });
  assert.equal(result.isError, true);
  const text = JSON.stringify(result.content);
  assert.match(text, /search/);
  assert.doesNotMatch(text, /credentialTypes/);
  await client.close();
});

it("still accepts the tags filter the credential catalog actually supports", async () => {
  const previous = process.env.FIDES_CREDENTIAL_CATALOG_ORIGIN;
  delete process.env.FIDES_CREDENTIAL_CATALOG_ORIGIN;
  const client = await credentialClient();
  try {
    const result = await client.callTool({
      name: "search_credential_types",
      arguments: { tags: "PID" },
    });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    const payload = JSON.parse(text);
    assert.equal(payload.missingEnv, "FIDES_CREDENTIAL_CATALOG_ORIGIN");
    assert.equal(result.isError, true);
  } finally {
    if (previous === undefined) delete process.env.FIDES_CREDENTIAL_CATALOG_ORIGIN;
    else process.env.FIDES_CREDENTIAL_CATALOG_ORIGIN = previous;
    await client.close();
  }
});

it("rejects the same unknown parameter on the website assistant registry", async () => {
  const registry = buildToolRegistry();
  const result = await registry.call("search_credential_types", { search: "PID" });
  assert.equal(result.isError, true);
  const payload = JSON.parse(result.content[0].text);
  assert.match(payload.details.join(" "), /search/);
  const schema = registry.get("search_credential_types")?.parameters;
  assert.equal(schema?.additionalProperties, false);
});
