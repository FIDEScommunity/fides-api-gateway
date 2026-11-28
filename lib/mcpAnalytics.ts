/**
 * Privacy-friendly Matomo analytics for the public MCP endpoint.
 *
 * One Matomo event (category "MCP") is emitted per tracked MCP request, AFTER
 * the handler finished, so the outcome can be recorded:
 *
 *   action        event name (e_n)                 meaning
 *   ------------- -------------------------------- --------------------------------
 *   initialize    client family                    MCP session handshake. The only
 *                                                  action that carries clientInfo.
 *   tools_list    client family                    Client discovered the tool list.
 *   tools_call    name of the called tool          One tool invocation. Name is
 *                                                  sanitised; unsafe names => "unknown".
 *   request_rejected  forbidden | rate_limited     Request refused BEFORE the handler
 *                                                  (origin allowlist / rate limit),
 *                                                  any HTTP method. result is always
 *                                                  client_error. Body is not read.
 *                                                  Capped per instance (see below).
 *
 * Action-scoped Custom Dimensions (ids from env, see lib/matomo.ts):
 *   client_family    chatgpt | claude | copilot | gemini | grok | perplexity |
 *                    cursor | inspector | script | other | unknown
 *   client_version   normalised "major[.minor[.patch]]" or "unknown"
 *   traffic_purpose  production | test | healthcheck | unknown
 *                    HEURISTIC, NOT PROOF. Every input is client-supplied
 *                    (User-Agent, clientInfo.name, Origin) and spoofable, and the
 *                    gateway has no authentication. "production" means only:
 *                    production deployment + known hosted assistant family + no
 *                    browser Origin. Treat it as "probably real usage".
 *   result           success | client_error | server_error | timeout | unknown
 *
 * NEVER sent: prompts, tool arguments, tokens, e-mail addresses, full
 * User-Agent strings, IP addresses. Only enumerated labels and a regex-validated
 * version number leave this module.
 *
 * Not tracked in Matomo (known measurement gaps): batch requests (JSON arrays),
 * notifications, and GET/DELETE that reach the handler. Batches are counted only
 * as a plain server log line ("mcp_batch_seen size=N") to size the gap first.
 */

import { classifyClient, trackEvent } from "./matomo";

type WebHandler = (req: Request, ...rest: unknown[]) => Response | Promise<Response>;

export const MCP_ACTION_URL = "https://api.fides.community/api/mcp";

export type McpResult = "success" | "client_error" | "server_error" | "timeout" | "unknown";
export type TrafficPurpose = "production" | "test" | "healthcheck" | "unknown";

/** Families that are hosted assistants calling us server-to-server. */
const HOSTED_FAMILIES = new Set([
  "chatgpt",
  "claude",
  "copilot",
  "gemini",
  "grok",
  "perplexity",
]);

const TOOL_NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const VERSION_RE = /(?:^|[^0-9.])v?(\d{1,4}(?:\.\d{1,4}){0,2})(?![0-9])/;

/** Normalise a version string to major[.minor[.patch]] or "unknown". */
export function normalizeVersion(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const m = raw.trim().slice(0, 64).match(VERSION_RE);
  return m ? m[1] : "unknown";
}

/**
 * Best-effort version from a User-Agent: only trusted when it follows a known
 * product token (e.g. "openai-mcp/1.0.0", "claude-code/2.1.3"). The raw UA is
 * never forwarded.
 */
function versionFromUserAgent(ua: string | null | undefined): string {
  if (!ua) return "unknown";
  const m = ua
    .slice(0, 300)
    .match(
      /(?:openai[\w-]*|chatgpt[\w-]*|claude[\w-]*|anthropic[\w-]*|cursor[\w-]*|mcp-inspector|copilot[\w-]*|gemini[\w-]*|grok[\w-]*|perplexity[\w-]*)\/v?(\d{1,4}(?:\.\d{1,4}){0,2})/i,
    );
  return m ? m[1] : "unknown";
}

export interface McpRequestInfo {
  action: "initialize" | "tools_list" | "tools_call" | "request_rejected";
  name: string;
  family: string;
  version: string;
  purpose: TrafficPurpose;
}

export function classifyPurpose(opts: {
  family: string;
  userAgent?: string | null;
  clientName?: string | null;
  origin?: string | null;
  env?: NodeJS.ProcessEnv;
}): TrafficPurpose {
  const env = opts.env ?? process.env;
  const ua = (opts.userAgent ?? "").toLowerCase();
  const cname = (opts.clientName ?? "").toLowerCase();

  // Our own scheduled check (scripts/health-check.mjs). Client-supplied, so it
  // is only a label, not proof.
  if (ua.includes("fides-health-check") || cname.includes("fides-health-check")) {
    return "healthcheck";
  }
  // Non-production deployments and developer tooling are test traffic.
  if (env.VERCEL_ENV && env.VERCEL_ENV !== "production") return "test";
  if (opts.family === "inspector") return "test";
  if (/\b(test|e2e|smoke)\b/.test(cname)) return "test";
  if (opts.origin) {
    try {
      const h = new URL(opts.origin).hostname;
      if (h === "localhost" || h === "127.0.0.1" || h === "::1") return "test";
    } catch {
      /* ignore */
    }
  }
  // "production" only for hosted assistants calling server-to-server (no
  // browser Origin) on the production deployment. Desktop/dev clients such as
  // Cursor or scripts cannot be told apart from testing => unknown.
  if (env.VERCEL_ENV === "production" && HOSTED_FAMILIES.has(opts.family) && !opts.origin) {
    return "production";
  }
  return "unknown";
}

/** Parse a cloned request body into a trackable descriptor (or null). */
export async function describeMcpRequest(req: Request): Promise<McpRequestInfo | null> {
  if (req.method !== "POST") return null;
  let body: { method?: unknown; params?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return null;
  }
  if (Array.isArray(body)) {
    // Measurement gap on purpose: log only the size (no content) so the
    // frequency can be read from Vercel logs before deciding to track batches.
    console.log(`mcp_batch_seen size=${(body as unknown[]).length}`);
    return null;
  }
  if (!body || typeof body.method !== "string") return null;
  const params = (body.params && typeof body.params === "object" ? body.params : {}) as Record<
    string,
    unknown
  >;
  const ua = req.headers.get("user-agent");
  const origin = req.headers.get("origin");

  if (body.method === "initialize") {
    const info = params.clientInfo as { name?: unknown; version?: unknown } | undefined;
    const clientName = typeof info?.name === "string" ? info.name : null;
    const family = classifyClient(ua, clientName);
    const v = normalizeVersion(info?.version);
    return {
      action: "initialize",
      name: family,
      family,
      version: v !== "unknown" ? v : versionFromUserAgent(ua),
      purpose: classifyPurpose({ family, userAgent: ua, clientName, origin }),
    };
  }
  if (body.method === "tools/list" || body.method === "tools/call") {
    const family = classifyClient(ua);
    const common = {
      family,
      version: versionFromUserAgent(ua),
      purpose: classifyPurpose({ family, userAgent: ua, origin }),
    };
    if (body.method === "tools/list") {
      return { action: "tools_list", name: family, ...common };
    }
    const tool =
      typeof params.name === "string" && TOOL_NAME_RE.test(params.name) ? params.name : "unknown";
    return { action: "tools_call", name: tool, ...common };
  }
  return null;
}

/** Extract the first JSON-RPC message from a JSON or SSE (`data:`) body. */
function parseRpc(raw: string): Record<string, unknown> | null {
  const candidates = [raw.trim()];
  for (const line of raw.split("\n")) {
    if (line.startsWith("data:")) candidates.push(line.slice(5).trim());
  }
  for (const c of candidates.reverse()) {
    if (!c) continue;
    try {
      const v = JSON.parse(c);
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * Outcome of a request. Only status code and JSON-RPC error *codes* are used;
 * messages and payloads are never inspected for content.
 * - JSON-RPC -32603 / -32000..-32099 => server_error, other error codes => client_error
 * - a tool result with isError:true is ambiguous (bad input vs. upstream
 *   failure) => unknown
 */
export function classifyResult(
  status: number | null,
  rpc: Record<string, unknown> | null,
): McpResult {
  if (status === null) return "server_error";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "server_error";
  if (status >= 400) return "client_error";
  if (!rpc) return "unknown";
  const err = rpc.error as { code?: unknown } | undefined;
  if (err) {
    const code = typeof err.code === "number" ? err.code : NaN;
    if (code === -32603 || (code <= -32000 && code >= -32099)) return "server_error";
    return "client_error";
  }
  const result = rpc.result as { isError?: unknown } | undefined;
  if (result && result.isError === true) return "unknown";
  return result ? "success" : "unknown";
}

function emit(info: McpRequestInfo, result: McpResult): void {
  trackEvent({
    category: "MCP",
    action: info.action,
    name: info.name,
    url: MCP_ACTION_URL,
    client: info.family,
    dimensions: {
      client_family: info.family,
      client_version: info.version,
      traffic_purpose: info.purpose,
      result,
    },
  });
}

export type RejectReason = "forbidden" | "rate_limited";

const REJECT_WINDOW_MS = 60_000;
let rejectWindowStart = 0;
let rejectCount = 0;

/** Per-instance cap so a flood of rejected requests cannot flood Matomo. */
function rejectBudgetLeft(now = Date.now()): boolean {
  const max = Number(process.env.MCP_REJECT_TRACK_MAX_PER_MIN);
  const limit = Number.isFinite(max) && max >= 0 ? max : 60;
  if (now - rejectWindowStart >= REJECT_WINDOW_MS) {
    rejectWindowStart = now;
    rejectCount = 0;
  }
  if (rejectCount >= limit) return false;
  rejectCount += 1;
  return true;
}

/** Test helper: reset the per-instance reject budget. */
export function resetRejectBudget(): void {
  rejectWindowStart = 0;
  rejectCount = 0;
}

/**
 * Record a request that was rejected BEFORE the MCP handler ran (origin
 * allowlist => "forbidden", rate limit => "rate_limited").
 *
 * Call this only on the rejection path: such a request never reaches
 * `withMcpAnalytics`, so exactly one event results (no double counting).
 * The body is NOT read (unauthenticated, possibly hostile), so only headers
 * feed the labels. The Origin header and IP are never sent; the Origin is only
 * used for the localhost => "test" heuristic. result is always "client_error".
 * Capped per instance (MCP_REJECT_TRACK_MAX_PER_MIN, default 60) — rejected
 * traffic above the cap is not counted.
 */
export function trackMcpRejection(req: Request, reason: RejectReason): void {
  try {
    if (!rejectBudgetLeft()) return;
    const ua = req.headers.get("user-agent");
    const family = classifyClient(ua);
    emit(
      {
        action: "request_rejected",
        name: reason,
        family,
        version: versionFromUserAgent(ua),
        purpose: classifyPurpose({ family, userAgent: ua, origin: req.headers.get("origin") }),
      },
      "client_error",
    );
  } catch {
    /* tracking must never affect the response */
  }
}

function timeoutMs(): number {
  const n = Number(process.env.MCP_TRACK_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 55_000;
}

/**
 * Wrap the MCP handler: returns the handler's response untouched while a
 * detached observer emits exactly one event per tracked request.
 */
export function withMcpAnalytics(handler: WebHandler): WebHandler {
  return async (req: Request, ...rest: unknown[]): Promise<Response> => {
    // Clone synchronously so the handler still reads the original body.
    let infoPromise: Promise<McpRequestInfo | null> = Promise.resolve(null);
    try {
      if (req.method === "POST") infoPromise = describeMcpRequest(req.clone());
    } catch {
      /* tracking must never affect the request */
    }

    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: McpResult): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      void infoPromise
        .then((info) => {
          if (info) emit(info, result);
        })
        .catch(() => undefined);
    };

    timer = setTimeout(() => finish("timeout"), timeoutMs());
    (timer as { unref?: () => void }).unref?.();

    let res: Response;
    try {
      res = await handler(req, ...rest);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      finish(name === "AbortError" || name === "TimeoutError" ? "timeout" : "server_error");
      throw err;
    }

    // Observe a tee of the body in the background; the original is returned as-is.
    let copy: Response | null = null;
    try {
      const type = res.headers.get("content-type") ?? "";
      if (res.status < 400 && res.body && /json|event-stream/i.test(type)) copy = res.clone();
    } catch {
      copy = null;
    }
    if (!copy) {
      finish(classifyResult(res.status, null));
    } else {
      void copy
        .text()
        .then((raw) => finish(classifyResult(res.status, parseRpc(raw))))
        .catch(() => finish("unknown"));
    }
    return res;
  };
}
