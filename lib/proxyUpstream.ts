import type { VercelRequest, VercelResponse } from "@vercel/node";
import { classifyClient, trackEvent } from "./matomo";

const HOP_BY_HOP = new Set([
  "connection",
  "transfer-encoding",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "upgrade",
]);

function stripTrailingSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}

export function applyCors(res: VercelResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, Authorization",
  );
}

function splitPathAndQuery(url: string): { path: string; query: string } {
  const i = url.indexOf("?");
  if (i === -1) {
    return { path: url, query: "" };
  }
  return { path: url.slice(0, i), query: url.slice(i) };
}

const CATALOG_BY_SEGMENT: Record<string, string> = {
  wallet: "wallet",
  credentialtype: "credential",
  organization: "organization",
  issuer: "issuer",
  rp: "rp",
  usecase: "usecase",
  connector: "connector",
};

/**
 * Emit a privacy-friendly Matomo usage event for a public API call. Only the
 * catalog and whether it was a list/detail/docs request are recorded (no ids,
 * no query string, no IP). Best-effort: never affects the response.
 */
function trackApiCall(req: VercelRequest, upstreamPathAndQuery: string): void {
  const path = upstreamPathAndQuery.split("?")[0] || "";
  const rest = path.replace(/^\/+/, "").replace(/^api\/public\/?/, "");
  const segments = rest.split("/").filter(Boolean);
  const first = segments[0] || "";

  let catalog: string;
  let kind: string;
  if (first.includes("api-docs")) {
    catalog = "docs";
    kind = "docs";
  } else {
    catalog = CATALOG_BY_SEGMENT[first] || "other";
    kind = segments.length > 1 ? "detail" : "list";
  }

  const ua =
    typeof req.headers["user-agent"] === "string"
      ? req.headers["user-agent"]
      : undefined;

  trackEvent({
    category: "API",
    action: catalog,
    name: kind,
    url: `https://api.fides.community/api/public/${catalog}`,
    client: classifyClient(ua),
  });
}

/**
 * Reverse-proxy a GET (or OPTIONS) to an upstream catalog deployment.
 */
export async function proxyToBackend(
  req: VercelRequest,
  res: VercelResponse,
  options: {
    origin: string | undefined;
    originEnvName: string;
    /** Path + query as seen by the upstream, e.g. "/api/public/organization?page=0" */
    upstreamPathAndQuery: string;
    /**
     * Optional per-header rewrite of upstream response headers before they are
     * forwarded (e.g. remap `x-jku-url` to the gateway hostname).
     */
    rewriteResponseHeader?: (
      name: string,
      value: string,
    ) => string | null | undefined;
  },
): Promise<void> {
  applyCors(res);
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    res.status(405).json({
      message: "Method not allowed",
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const { origin, originEnvName, upstreamPathAndQuery } = options;
  if (!origin || !/^https?:\/\//i.test(origin)) {
    res.status(503).json({
      message: "Upstream is not configured for this route",
      missingEnv: originEnvName,
      hint: "Set the env var to the catalog *.vercel.app URL (not the public gateway hostname).",
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // Best-effort, privacy-friendly usage analytics (counts only, no ids/IP).
  trackApiCall(req, upstreamPathAndQuery);

  const pq = upstreamPathAndQuery.startsWith("/")
    ? upstreamPathAndQuery
    : `/${upstreamPathAndQuery}`;
  const target = `${stripTrailingSlash(origin)}${pq}`;

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: "GET",
      headers: {
        ...(typeof req.headers.accept === "string" && req.headers.accept
          ? { Accept: req.headers.accept }
          : {}),
      },
      redirect: "manual",
    });
  } catch (e) {
    console.error("Gateway proxy fetch failed:", target, e);
    res.status(502).json({
      message: "Bad gateway: failed to reach upstream",
      target,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  res.status(upstream.status);
  upstream.headers.forEach((value, key) => {
    const lk = key.toLowerCase();
    if (HOP_BY_HOP.has(lk)) {
      return;
    }
    if (lk === "content-encoding") {
      return;
    }
    const rewritten = options.rewriteResponseHeader?.(key, value);
    if (rewritten === null) {
      return;
    }
    res.setHeader(key, rewritten === undefined ? value : rewritten);
  });
  applyCors(res);

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.send(buf);
}

/** Proxy using the same path and query string as the incoming request. */
export async function proxySamePath(
  req: VercelRequest,
  res: VercelResponse,
  origin: string | undefined,
  originEnvName: string,
): Promise<void> {
  const raw = req.url || "/";
  const pathAndQuery = raw.startsWith("/") ? raw : `/${raw}`;
  return proxyToBackend(req, res, {
    origin,
    originEnvName,
    upstreamPathAndQuery: pathAndQuery,
  });
}

/**
 * Map gateway path to upstream (e.g. organization OpenAPI lives at /api/public/api-docs on the org project).
 */
export async function proxyWithPathRewrite(
  req: VercelRequest,
  res: VercelResponse,
  origin: string | undefined,
  originEnvName: string,
  upstreamPath: string,
): Promise<void> {
  const { query } = splitPathAndQuery(req.url || "");
  const path = upstreamPath.startsWith("/") ? upstreamPath : `/${upstreamPath}`;
  return proxyToBackend(req, res, {
    origin,
    originEnvName,
    upstreamPathAndQuery: `${path}${query}`,
  });
}
