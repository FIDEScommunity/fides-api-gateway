import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { withMcpGuards } from "./mcpGuards";
import { classifyResult, normalizeVersion, resetRejectBudget } from "./mcpAnalytics";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";

const realFetch = globalThis.fetch;
let hits: URL[] = [];
const saved: Record<string, string | undefined> = {};
const ENV = {
  MATOMO_URL: "https://matomo.example",
  MATOMO_SITE_ID: "7",
  MATOMO_DIM_CLIENT_FAMILY: "11",
  MATOMO_DIM_CLIENT_VERSION: "12",
  MATOMO_DIM_TRAFFIC_PURPOSE: "13",
  MATOMO_DIM_RESULT: "14",
  VERCEL_ENV: "production",
  MCP_RATE_LIMIT_PER_MIN: "0",
};

beforeEach(() => {
  hits = [];
  resetRejectBudget();
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  globalThis.fetch = (async (u: string | URL | Request) => {
    hits.push(new URL(String(u)));
    return new Response("");
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const tick = () => new Promise((r) => setTimeout(r, 30));

function rpcResponse(payload: unknown, status = 200): Response {
  return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

async function call(
  body: unknown,
  respond: () => Response | Promise<Response>,
  headers: Record<string, string> = {},
) {
  const handler = withMcpGuards(async (req) => {
    await req.text(); // handler must still be able to read the body
    return respond();
  });
  const req = new Request("https://api.fides.community/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  let res: Response | undefined;
  try {
    res = await handler(req);
  } catch {
    /* handler error path */
  }
  await tick();
  return res;
}

const ok = (result: unknown = {}) => () => rpcResponse({ jsonrpc: "2.0", id: 1, result });

test("tools_call: tool name as event name, dimensions, single event", async () => {
  const res = await call(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { q: "secret prompt" } } },
    ok({ content: [] }),
    { "user-agent": "openai-mcp/1.2.3" },
  );
  assert.ok(res);
  assert.equal(hits.length, 1);
  const p = hits[0].searchParams;
  assert.equal(p.get("e_c"), "MCP");
  assert.equal(p.get("e_a"), "tools_call");
  assert.equal(p.get("e_n"), "search");
  assert.equal(p.get("dimension11"), "chatgpt");
  assert.equal(p.get("dimension12"), "1.2.3");
  assert.equal(p.get("dimension13"), "production");
  assert.equal(p.get("dimension14"), "success");
});

test("initialize: unknown client without UA/clientInfo", async () => {
  await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, ok());
  assert.equal(hits.length, 1);
  const p = hits[0].searchParams;
  assert.equal(p.get("e_a"), "initialize");
  assert.equal(p.get("e_n"), "unknown");
  assert.equal(p.get("dimension11"), "unknown");
  assert.equal(p.get("dimension12"), "unknown");
  assert.equal(p.get("dimension13"), "unknown");
});

test("initialize: clientInfo version normalised, health check labelled", async () => {
  await call(
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "cursor-vscode", version: "1.7.2-beta+abc" } } },
    ok(),
    { "user-agent": "FIDES-Health-Check/1.0" },
  );
  const p = hits[0].searchParams;
  assert.equal(p.get("dimension12"), "1.7.2");
  assert.equal(p.get("dimension13"), "healthcheck");
});

test("tools_list is tracked once", async () => {
  await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ok({ tools: [] }));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].searchParams.get("e_a"), "tools_list");
});

test("errors: JSON-RPC client error, server error, HTTP 500, thrown", async () => {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x" } };
  await call(body, () => rpcResponse({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }));
  assert.equal(hits[0].searchParams.get("dimension14"), "client_error");
  hits = [];
  await call(body, () => rpcResponse({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "boom" } }));
  assert.equal(hits[0].searchParams.get("dimension14"), "server_error");
  hits = [];
  await call(body, () => new Response("x", { status: 500 }));
  assert.equal(hits[0].searchParams.get("dimension14"), "server_error");
  hits = [];
  await call(body, () => {
    throw new Error("kaput");
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].searchParams.get("dimension14"), "server_error");
});

test("timeout emits exactly one event even if handler finishes later", async () => {
  process.env.MCP_TRACK_TIMEOUT_MS = "10";
  try {
    await call(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      () => new Promise<Response>((r) => setTimeout(() => r(rpcResponse({ result: {} })), 50)),
    );
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(hits.length, 1);
    assert.equal(hits[0].searchParams.get("dimension14"), "timeout");
  } finally {
    delete process.env.MCP_TRACK_TIMEOUT_MS;
  }
});

test("no sensitive data in the Matomo request", async () => {
  await call(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search", arguments: { query: "my prompt", email: "a@b.nl", token: "tok-123" } },
    },
    ok(),
    {
      "user-agent": "Mozilla/5.0 (X11; Linux) claude/2.0.1 SecretUAFragment",
      authorization: "Bearer tok-123",
      "x-forwarded-for": "203.0.113.9",
    },
  );
  assert.equal(hits.length, 1);
  const raw = decodeURIComponent(hits[0].toString());
  for (const s of ["my prompt", "a@b.nl", "tok-123", "Mozilla", "SecretUAFragment", "203.0.113.9"]) {
    assert.ok(!raw.includes(s), `leaked: ${s}`);
  }
  assert.equal(hits[0].searchParams.get("cip"), null);
  assert.equal(hits[0].searchParams.get("ua"), null);
});

test("unsafe tool name is not forwarded", async () => {
  await call(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x@y.nl some prompt text" } },
    ok(),
  );
  assert.equal(hits[0].searchParams.get("e_n"), "unknown");
});

test("works without dimension configuration", async () => {
  for (const k of Object.keys(ENV).filter((k) => k.startsWith("MATOMO_DIM_"))) delete process.env[k];
  await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ok());
  assert.equal(hits.length, 1);
  assert.ok(![...hits[0].searchParams.keys()].some((k) => k.startsWith("dimension")));
});

test("non-tracked: notifications, batches, GET", async () => {
  await call({ jsonrpc: "2.0", method: "notifications/initialized" }, ok());
  await call([{ jsonrpc: "2.0", id: 1, method: "tools/list" }], ok());
  assert.equal(hits.length, 0);
});

test("purpose: non-production deployment and inspector are test", async () => {
  process.env.VERCEL_ENV = "preview";
  await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ok(), { "user-agent": "openai-mcp/1.0.0" });
  assert.equal(hits[0].searchParams.get("dimension13"), "test");
});

test("helpers", () => {
  assert.equal(normalizeVersion("v2.10.3-rc1"), "2.10.3");
  assert.equal(normalizeVersion("latest"), "unknown");
  assert.equal(normalizeVersion(undefined), "unknown");
  assert.equal(classifyResult(200, { result: { isError: true } }), "unknown");
  assert.equal(classifyResult(429, null), "client_error");
  assert.equal(classifyResult(504, null), "timeout");
});

function postReq(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://api.fides.community/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

test("rejected: forbidden origin => one request_rejected event, no sensitive data", async () => {
  let handlerCalls = 0;
  const handler = withMcpGuards(() => {
    handlerCalls++;
    return new Response("");
  });
  const res = await handler(
    postReq({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { q: "my prompt" } } }, {
      origin: "https://evil.example",
      "user-agent": "Mozilla/5.0 SecretUAFragment",
      "x-forwarded-for": "203.0.113.9",
      authorization: "Bearer tok-123",
    }),
  );
  await tick();
  assert.equal(res.status, 403);
  assert.equal(handlerCalls, 0);
  assert.equal(hits.length, 1);
  const p = hits[0].searchParams;
  assert.equal(p.get("e_c"), "MCP");
  assert.equal(p.get("e_a"), "request_rejected");
  assert.equal(p.get("e_n"), "forbidden");
  assert.equal(p.get("dimension14"), "client_error");
  assert.equal(p.get("dimension13"), "unknown");
  const raw = decodeURIComponent(hits[0].toString());
  for (const x of ["evil.example", "my prompt", "SecretUAFragment", "203.0.113.9", "tok-123", "search"]) {
    assert.ok(!raw.includes(x), `leaked: ${x}`);
  }
});

test("rejected: rate limit => one event, handler/analytics wrapper not double counting", async () => {
  process.env.MCP_RATE_LIMIT_PER_MIN = "1";
  const handler = withMcpGuards(async () => rpcResponse({ jsonrpc: "2.0", id: 1, result: {} }));
  const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const hdr = { "x-forwarded-for": "198.51.100.77" };
  const r1 = await handler(postReq(body, hdr));
  const r2 = await handler(postReq(body, hdr));
  await tick();
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 429);
  assert.equal(hits.length, 2);
  const actions = hits.map((h) => `${h.searchParams.get("e_a")}:${h.searchParams.get("e_n") ?? ""}`);
  assert.deepEqual(actions.filter((a) => a.startsWith("request_rejected")), ["request_rejected:rate_limited"]);
  assert.equal(actions.filter((a) => a.startsWith("tools_list")).length, 1);
});

test("rejected events are capped per instance", async () => {
  process.env.MCP_REJECT_TRACK_MAX_PER_MIN = "2";
  try {
    const handler = withMcpGuards(() => new Response(""));
    for (let i = 0; i < 5; i++) await handler(postReq({}, { origin: "https://evil.example" }));
    await tick();
    assert.equal(hits.length, 2);
  } finally {
    delete process.env.MCP_REJECT_TRACK_MAX_PER_MIN;
  }
});

test("batches stay an explicit gap: no Matomo event, size-only log line", async () => {
  const logs: string[] = [];
  const orig = console.log;
  console.log = (m: unknown) => void logs.push(String(m));
  try {
    await call([{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }], ok());
  } finally {
    console.log = orig;
  }
  assert.equal(hits.length, 0);
  assert.deepEqual(logs, ["mcp_batch_seen size=2"]);
});

// --- Runtime test against the real mcp-handler (real SSE framing) ----------
function realHandler() {
  // mcp-handler starts a module-level cleanup interval that would keep the test
  // process alive; unref it while the handler is created.
  const origSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((...a: Parameters<typeof setInterval>) => {
    const t = origSetInterval(...a);
    (t as { unref?: () => void }).unref?.();
    return t;
  }) as typeof setInterval;
  try {
    return buildRealHandler();
  } finally {
    globalThis.setInterval = origSetInterval;
  }
}

function buildRealHandler() {
  return createMcpHandler(
    (server) => {
      server.tool("ok_tool", "ok", {}, async () => ({ content: [{ type: "text", text: "fine" }] }));
      server.tool("failing_tool", "fails", {}, async () => ({
        isError: true,
        content: [{ type: "text", text: "upstream down" }],
      }));
      server.tool("typed_tool", "typed", { n: z.number() }, async () => ({ content: [] }));
    },
    { serverInfo: { name: "test", version: "0.0.0" } },
    { basePath: "/api", disableSse: true, verboseLogs: false },
  ) as unknown as (req: Request) => Promise<Response>;
}

const rpcCall = (name: string, args: unknown = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

test("runtime: SSE body and headers are byte-identical with and without guards", async () => {
  const bare = realHandler();
  const guarded = withMcpGuards(realHandler() as never);
  const body = rpcCall("ok_tool");
  const a = await bare(postReq(body));
  const b = await guarded(postReq(body));
  assert.match(a.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.equal(b.status, a.status);
  assert.equal(b.headers.get("content-type"), a.headers.get("content-type"));
  assert.equal(await b.text(), await a.text());
  await tick();
  assert.equal(hits.length, 1);
  assert.equal(hits[0].searchParams.get("dimension14"), "success");
});

test("runtime: the guarded response is returned as-is (not re-wrapped)", async () => {
  const sentinel = rpcResponse({ jsonrpc: "2.0", id: 1, result: {} });
  const guarded = withMcpGuards(() => sentinel);
  const res = await guarded(postReq({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  assert.equal(res, sentinel);
  await tick(); // let the background observer finish before the next test
  assert.equal(await res.text(), 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n');
});

test("runtime: HTTP 200 is not enough for result=success", async () => {
  const guarded = withMcpGuards(realHandler() as never);

  // Tool-level failure: HTTP 200, result.isError => unknown
  const r1 = await guarded(postReq(rpcCall("failing_tool")));
  assert.equal(r1.status, 200);
  await r1.text();
  await tick();
  assert.equal(hits.at(-1)!.searchParams.get("dimension14"), "unknown");

  // Protocol-level failure: HTTP 200 (or 4xx), JSON-RPC error => never success
  const r2 = await guarded(postReq(rpcCall("typed_tool", { n: "not-a-number" })));
  await r2.text();
  await tick();
  const bad = hits.at(-1)!.searchParams.get("dimension14");
  assert.ok(bad === "client_error" || bad === "unknown", `got ${bad}`);
  assert.notEqual(bad, "success");

  const r3 = await guarded(postReq(rpcCall("does_not_exist")));
  await r3.text();
  await tick();
  assert.notEqual(hits.at(-1)!.searchParams.get("dimension14"), "success");
  assert.equal(hits.length, 3);
});
