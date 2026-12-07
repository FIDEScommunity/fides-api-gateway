import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { upstreamGet } from "./catalogClient";

const ORIGIN_ENV = "FIDES_WALLET_CATALOG_ORIGIN";
const SECRET = "secret-lookup-phrase";
const PATH_AND_QUERY = `/api/public/wallet?search=${SECRET}&size=2`;

afterEach(() => {
  delete process.env[ORIGIN_ENV];
});

it("keeps upstream query parameters out of timing logs", async () => {
  process.env[ORIGIN_ENV] = "https://wallet.example";
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const logs: string[] = [];
  console.log = (message?: unknown) => {
    logs.push(String(message));
  };
  globalThis.fetch = async (input) => {
    assert.match(String(input), new RegExp(`search=${SECRET}`));
    return new Response(JSON.stringify({ content: [] }), { status: 200 });
  };
  try {
    const result = await upstreamGet(ORIGIN_ENV, PATH_AND_QUERY);
    assert.equal(result.ok, true);
    const line = logs.find((entry) => entry.includes("[fides-timing] upstream"));
    assert.ok(line);
    assert.match(line, /status=200/);
    assert.match(line, new RegExp(ORIGIN_ENV));
    assert.equal(line.includes(SECRET), false);
    assert.equal(line.includes("search="), false);
    assert.equal(line.includes("/api/public/wallet"), false);
  } finally {
    console.log = originalLog;
    globalThis.fetch = originalFetch;
  }
});

it("keeps upstream query parameters out of failure timing logs", async () => {
  process.env[ORIGIN_ENV] = "https://wallet.example";
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const logs: string[] = [];
  console.log = (message?: unknown) => {
    logs.push(String(message));
  };
  globalThis.fetch = async (input) => {
    assert.match(String(input), new RegExp(`search=${SECRET}`));
    throw new Error(`connect failed for ${String(input)}`);
  };
  try {
    const result = await upstreamGet(ORIGIN_ENV, PATH_AND_QUERY);
    assert.equal(result.ok, false);
    assert.equal(result.status, 502);
    const line = logs.find((entry) => entry.includes("[fides-timing] upstream"));
    assert.ok(line);
    assert.match(line, /FAILED/);
    assert.match(line, new RegExp(ORIGIN_ENV));
    assert.equal(line.includes(SECRET), false);
    assert.equal(line.includes("search="), false);
  } finally {
    console.log = originalLog;
    globalThis.fetch = originalFetch;
  }
});
