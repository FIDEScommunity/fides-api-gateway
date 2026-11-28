import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { connectorCatalogOriginConfigured } from "./connectorTools";

describe("connector MCP tools", () => {
  it("stays unregistered until the connector origin is set", () => {
    const previous = process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN;
    delete process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN;
    assert.equal(connectorCatalogOriginConfigured(), false);
    process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN =
      "https://wallet-connector.example";
    assert.equal(connectorCatalogOriginConfigured(), true);
    if (previous === undefined) {
      delete process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN;
    } else {
      process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN = previous;
    }
  });
});
