import assert from "node:assert/strict";
import { it } from "node:test";
import { registerVocabularyTools } from "./vocabularyTools";
import type { ToolResult, ToolServer } from "./catalogClient";

it("returns the full glossary without arguments and a detailUrl for a specific term", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        version: "test",
        terms: [
          {
            id: "proximity",
            name: "Proximity",
            description: "Nearby interaction",
          },
          {
            id: "sd-jwt-vc",
            name: "SD-JWT-VC",
            description: "Selective disclosure credential format",
            url: "https://datatracker.ietf.org/doc/draft-ietf-oauth-sd-jwt-vc/",
            aliases: ["SD-JWT VC"],
          },
          {
            id: "mdl-mdoc",
            name: "mDL/mDoc",
            description: "ISO mobile document format",
            aliases: ["ISO mdoc"],
          },
        ],
      }),
      { status: 200 },
    );
  try {
    let invoke!: (args: Record<string, unknown>) => ToolResult | Promise<ToolResult>;
    const server: ToolServer = {
      tool(_name, _description, _schema, _annotations, callback) {
        invoke = callback;
      },
    };
    registerVocabularyTools(server);

    for (const args of [{}, { terms: [] }]) {
      const output = JSON.parse((await invoke(args)).content[0].text);
      assert.equal(output.count, 3);
      assert.equal(output.terms[0].description, "Nearby interaction");
      assert.match(output.terms[0].glossaryUrl, /[?]term=proximity$/);
      assert.equal(output.terms[0].type, undefined);
    }

    const specific = JSON.parse(
      (await invoke({ terms: ["proximity", "SD-JWT VC", "ISO mdoc"] })).content[0].text,
    );
    assert.equal(specific.definitions[0].description, "Nearby interaction");
    assert.match(specific.definitions[0].detailUrl, /[?]term=proximity$/);
    assert.equal(specific.definitions[1].term, "SD-JWT-VC");
    assert.match(specific.definitions[1].detailUrl, /[?]term=sd-jwt-vc$/);
    assert.equal(specific.definitions[2].term, "mDL/mDoc");
    assert.match(specific.definitions[2].detailUrl, /[?]term=mdl-mdoc$/);
    assert.equal(specific.unknown, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
