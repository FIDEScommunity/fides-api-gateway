/**
 * Proxies GET /api/public/connector/:id to the wallet connector catalog.
 * Returns 503 until FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN is set.
 */

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { proxySamePath } from "../../../lib/proxyUpstream";

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  await proxySamePath(
    req,
    res,
    process.env.FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN,
    "FIDES_WALLET_CONNECTOR_CATALOG_ORIGIN",
  );
}
