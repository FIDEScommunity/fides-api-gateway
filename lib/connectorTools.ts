/**
 * Wallet-connector catalog MCP tools.
 *
 * Registered only when FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN is an http(s) URL.
 * Leave that variable unset until /ecosystem-explorer/wallet-connectors/ is public,
 * so these tools stay out of the live MCP server.
 */

import { z } from "zod";
import {
  appendParam,
  CATALOGS,
  errorContent,
  gatewayUrl,
  jsonContent,
  normalizePage,
  originFor,
  readOnlyTool,
  connectorExplorerUrl,
  sanitizeRecord,
  type ToolServer,
  upstreamGet,
} from "./catalogClient";

const ORIGIN_ENV = CATALOGS.connector.originEnv;

export function connectorCatalogOriginConfigured(): boolean {
  return Boolean(originFor(ORIGIN_ENV));
}

interface RawConnector {
  id?: string;
  name?: string;
  orgId?: string;
  organization?: { name?: string; country?: string };
  connectorFunctions?: string[];
  deploymentModel?: string;
  openSource?: boolean;
  status?: string;
  vcFormat?: string[];
  serviceModels?: string[];
  isEudiWalletConnector?: boolean;
  website?: string;
}

function apiDetailUrl(id: string): string {
  return gatewayUrl(`/api/public/connector/${encodeURIComponent(id)}`);
}

function summarize(connector: RawConnector): Record<string, unknown> {
  const id = connector.id ?? "";
  return {
    id,
    name: connector.name,
    orgId: connector.orgId,
    provider: connector.organization?.name,
    country: connector.organization?.country,
    connectorFunctions: connector.connectorFunctions,
    deploymentModel: connector.deploymentModel,
    openSource: connector.openSource,
    status: connector.status,
    vcFormat: connector.vcFormat,
    serviceModels: connector.serviceModels,
    isEudiWalletConnector: connector.isEudiWalletConnector,
    website: connector.website,
    detailUrl: id ? connectorExplorerUrl(id) : undefined,
    apiUrl: id ? apiDetailUrl(id) : undefined,
  };
}

interface SearchArgs {
  search?: string;
  country?: string;
  orgId?: string;
  connectorFunction?: string;
  deploymentModel?: string;
  openSource?: boolean;
  status?: string;
  vcFormat?: string;
  backendIntegration?: string;
  serviceModel?: string;
  eudi?: boolean;
  rpIntermediary?: boolean;
  sort?: "name" | "status" | "country" | "updatedAt";
  direction?: "asc" | "desc";
  page?: number;
  size?: number;
}

interface GetArgs {
  id: string;
}

const searchSchema: Record<string, z.ZodTypeAny> = {
  search: z
    .string()
    .optional()
    .describe("Full-text search on name, description, organization, website, or pricing"),
  country: z
    .string()
    .length(2)
    .optional()
    .describe("ISO 3166-1 alpha-2 country of the providing organization, e.g. 'NL'"),
  orgId: z.string().optional().describe("Owning organization id, e.g. 'org:affinidi'"),
  connectorFunction: z
    .string()
    .optional()
    .describe("Comma-separated capabilities (OR): issuer, verifier"),
  deploymentModel: z
    .string()
    .optional()
    .describe("Comma-separated deployment models (OR): saas, on_premises, hybrid"),
  openSource: z.boolean().optional().describe("true for open source, false for proprietary"),
  status: z
    .string()
    .optional()
    .describe("Comma-separated status values (OR): development, beta, production, deprecated"),
  vcFormat: z
    .string()
    .optional()
    .describe("Comma-separated credential formats (OR), e.g. 'sd_jwt_vc,mdoc'"),
  backendIntegration: z
    .string()
    .optional()
    .describe("Comma-separated backend integrations (OR), e.g. 'rest_api,oidc_oauth2'"),
  serviceModel: z
    .string()
    .optional()
    .describe(
      "Comma-separated service models (OR): software_only, managed_verification, managed_issuance",
    ),
  eudi: z
    .boolean()
    .optional()
    .describe("When true, only EUDI Wallet Connectors. When false, only the others."),
  rpIntermediary: z
    .boolean()
    .optional()
    .describe("When true, only connectors with the eIDAS rp_intermediary role"),
  sort: z.enum(["name", "status", "country", "updatedAt"]).optional().describe("Sort field"),
  direction: z.enum(["asc", "desc"]).optional().describe("Sort direction"),
  page: z.number().int().min(0).optional().describe("Zero-based page (default 0)"),
  size: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Page size, max 50 (default 20)"),
};

const getSchema: Record<string, z.ZodTypeAny> = {
  id: z.string().describe("Connector catalog id, e.g. 'affinidi-portal-connector'"),
};

function appendCsv(params: URLSearchParams, key: string, value?: string): void {
  if (typeof value === "string" && value.trim()) {
    for (const v of value.split(",").map((s) => s.trim())) {
      if (v) params.append(key, v);
    }
  }
}

function appendBool(params: URLSearchParams, key: string, value?: boolean): void {
  if (value === true) params.set(key, "true");
  else if (value === false) params.set(key, "false");
}

export function registerConnectorTools(server: ToolServer): void {
  server.tool(
    "search_connectors",
    "Search the FIDES wallet connector catalog for issuer and verifier " +
      "products that connect an application to a digital wallet. Filter by " +
      "free-text, country, organization, capability, deployment model, " +
      "license, status, credential format, backend integration, service " +
      "model, EUDI Wallet Connector, and eIDAS intermediary. Returns a " +
      "compact, paginated list with canonical detail URLs.",
    searchSchema,
    readOnlyTool("Search wallet connectors"),
    async (rawArgs) => {
      const args = rawArgs as unknown as SearchArgs;
      const params = new URLSearchParams();
      appendParam(params, "search", args.search);
      appendParam(params, "country", args.country);
      appendParam(params, "orgId", args.orgId);
      appendCsv(params, "connectorFunction", args.connectorFunction);
      appendCsv(params, "deploymentModel", args.deploymentModel);
      appendBool(params, "openSource", args.openSource);
      appendCsv(params, "status", args.status);
      appendCsv(params, "vcFormat", args.vcFormat);
      appendCsv(params, "backendIntegration", args.backendIntegration);
      appendCsv(params, "serviceModel", args.serviceModel);
      appendBool(params, "eudi", args.eudi);
      appendBool(params, "rpIntermediary", args.rpIntermediary);
      appendParam(params, "sort", args.sort);
      appendParam(params, "direction", args.direction);
      params.set("page", String(args.page ?? 0));
      params.set("size", String(args.size ?? 20));

      const result = await upstreamGet(
        ORIGIN_ENV,
        `/api/public/connector?${params.toString()}`,
      );
      if (!result.ok) return errorContent(result.data);

      const pageData = normalizePage(result.data);
      return jsonContent({
        totalElements: pageData.totalElements ?? pageData.content.length,
        totalPages: pageData.totalPages,
        page: pageData.page ?? args.page ?? 0,
        size: pageData.size ?? args.size ?? 20,
        listUrl: gatewayUrl(`/api/public/connector?${params.toString()}`),
        connectors: pageData.content.map((item) => summarize(item as RawConnector)),
      });
    },
  );

  server.tool(
    "get_connector",
    "Get full details of a single FIDES wallet connector by its catalog id " +
      "(from search_connectors), e.g. 'affinidi-portal-connector'.",
    getSchema,
    readOnlyTool("Get wallet connector"),
    async (rawArgs) => {
      const args = rawArgs as unknown as GetArgs;
      const result = await upstreamGet(
        ORIGIN_ENV,
        `/api/public/connector/${encodeURIComponent(args.id)}`,
      );
      if (!result.ok) {
        return errorContent({
          ...(typeof result.data === "object" && result.data
            ? result.data
            : { error: "Connector not found" }),
          requested: { id: args.id },
        });
      }
      const connector = sanitizeRecord(result.data as RawConnector);
      return jsonContent({
        ...connector,
        detailUrl: connectorExplorerUrl(args.id),
        apiUrl: apiDetailUrl(args.id),
      });
    },
  );
}
