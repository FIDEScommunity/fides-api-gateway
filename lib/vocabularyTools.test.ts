import assert from "node:assert/strict";
import { it } from "node:test";
import { registerVocabularyTools } from "./vocabularyTools";
import type { ToolServer, ToolResult } from "./catalogClient";

it("lists compact names and returns citable definitions for requested terms", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    version: "test",
    terms: [
      { id: "proximity", name: "Proximity", type: "interaction", description: "Nearby interaction" },
      ...Array.from({ length: 306 }, (_, i) => ({ id: `term-${i}`, name: `Term ${i}`, description: "x".repeat(500) })),
    ],
  }), { status: 200 });
  try {
    let invoke!: (args: Record<string, unknown>) => ToolResult | Promise<ToolResult>;
    const server: ToolServer = { tool(_name, _description, _schema, _annotations, callback) { invoke = callback; } };
    registerVocabularyTools(server);
    for (const args of [{}, { terms: [] }]) {
      const text = (await invoke(args)).content[0].text;
      const output = JSON.parse(text);
      assert.equal(output.count, 307);
      assert.deepEqual(output.terms[0], { term: "Proximity", type: "interaction" });
      assert.ok(Buffer.byteLength(text) < 15000);
      assert.ok(!text.includes("Nearby interaction"));
    }
    const specific = JSON.parse((await invoke({ terms: ["proximity"] })).content[0].text);
    assert.equal(specific.definitions[0].description, "Nearby interaction");
    assert.match(specific.definitions[0].detailUrl, /[?]term=proximity$/);
  } finally { globalThis.fetch = originalFetch; }
});
