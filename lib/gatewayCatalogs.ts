/**
 * Single source of truth for which public catalog APIs this gateway exposes and how
 * they are named on the gateway hostname.
 *
 * **When you change the gateway API surface**, update this module first, then adjust
 * proxy handlers under `api/public/` (and `vercel.json` redirects) as needed.
 * The following read from `GATEWAY_CATALOG_ROUTES` / `isCatalogConfigured()`:
 * - `GET /api/public/catalogs` — JSON discovery for humans and tools
 * - `GET /.well-known/api-catalog` — RFC 9727 Linkset for automated agent discovery
 *
 * See README.md → “Maintaining discovery (`lib/gatewayCatalogs.ts`)”.
 */

export type GatewayCatalogId =
  | "credential"
  | "organization"
  | "issuer"
  | "wallet"
  | "rp"
  | "usecase"
  | "connector";

/**
 * Single server-wide MCP (Model Context Protocol) endpoint for the FIDES
 * Ecosystem Explorer. Served by `api/mcp.ts` (Streamable HTTP). Not per-catalog:
 * one endpoint exposes tools for every configured catalog.
 */
export const GATEWAY_MCP_PATH = "/api/mcp";

export interface GatewayCatalogRoute {
  id: GatewayCatalogId;
  /** Env var holding the upstream origin (e.g. FIDES_CREDENTIAL_CATALOG_ORIGIN). */
  originEnv: string;
  listPath: string;
  detailPathPattern: string;
  openApiPath: string;
  swaggerPath: string;
  legacyOpenApiPath?: string;
  legacySwaggerPath?: string;
}

export const GATEWAY_CATALOG_ROUTES: readonly GatewayCatalogRoute[] = [
  {
    id: "credential",
    originEnv: "FIDES_CREDENTIAL_CATALOG_ORIGIN",
    listPath: "/api/public/credentialtype",
    detailPathPattern: "/api/public/credentialtype/{id}",
    openApiPath: "/api/public/credential-api-docs",
    swaggerPath: "/swagger-credentialtype.html",
    legacyOpenApiPath: "/api/public/api-docs",
    legacySwaggerPath: "/swagger.html",
  },
  {
    id: "organization",
    originEnv: "FIDES_ORGANIZATION_CATALOG_ORIGIN",
    listPath: "/api/public/organization",
    detailPathPattern: "/api/public/organization/{id}",
    openApiPath: "/api/public/organization-api-docs",
    swaggerPath: "/swagger-organization.html",
  },
  {
    id: "issuer",
    originEnv: "FIDES_ISSUER_CATALOG_ORIGIN",
    listPath: "/api/public/issuer",
    detailPathPattern: "/api/public/issuer/{id}",
    openApiPath: "/api/public/issuer-api-docs",
    swaggerPath: "/swagger-issuer.html",
  },
  {
    id: "wallet",
    originEnv: "FIDES_WALLET_CATALOG_ORIGIN",
    listPath: "/api/public/wallet",
    detailPathPattern: "/api/public/wallet/{orgId}/{walletId}",
    openApiPath: "/api/public/wallet-api-docs",
    swaggerPath: "/swagger-wallet.html",
  },
  {
    id: "rp",
    originEnv: "FIDES_RP_CATALOG_ORIGIN",
    listPath: "/api/public/rp",
    detailPathPattern: "/api/public/rp/{id}",
    openApiPath: "/api/public/rp-api-docs",
    swaggerPath: "/swagger-rp.html",
  },
  {
    id: "usecase",
    originEnv: "FIDES_USE_CASE_CATALOG_ORIGIN",
    listPath: "/api/public/usecase",
    detailPathPattern: "/api/public/usecase/{id}",
    openApiPath: "/api/public/usecase-api-docs",
    swaggerPath: "/swagger-usecase.html",
  },
  {
    // Leave FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN unset until the Explorer page
    // https://fides.community/ecosystem-explorer/wallet-connectors/ is public.
    // Unset means this route is listed as not configured and the proxy returns 503.
    id: "connector",
    originEnv: "FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN",
    listPath: "/api/public/connector",
    detailPathPattern: "/api/public/connector/{id}",
    openApiPath: "/api/public/connector-api-docs",
    swaggerPath: "/swagger-connector.html",
  },
] as const;

export function isCatalogConfigured(route: GatewayCatalogRoute): boolean {
  const v = process.env[route.originEnv];
  return !!v && /^https?:\/\//i.test(String(v));
}

/**
 * ARF TS11 catalogue-of-attestations surface, proxied from the credential catalog.
 * Not a separate GATEWAY_CATALOG_ROUTES entry — same upstream origin, different paths.
 */
export const GATEWAY_TS11 = {
  originEnv: "FIDES_CREDENTIAL_CATALOG_ORIGIN",
  listPath: "/schemas",
  detailPathPattern: "/schemas/{schemaId}",
  jwksPath: "/api/jwks",
  wellKnownJwksPath: "/.well-known/jwks.json",
  /** Authoritative OpenAPI for SchemaMeta paths lives on the credential project. */
  openApiPath: "/api/public/credential-api-docs",
  description:
    "EUDI ARF TS11 catalogue of attestations (JWS-signed SchemaMeta when signing is enabled).",
} as const;

export function isTs11Configured(): boolean {
  const v = process.env[GATEWAY_TS11.originEnv];
  return !!v && /^https?:\/\//i.test(String(v));
}
