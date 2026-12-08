/**
 * In-memory tool registry for the homepage chat endpoint (Phase 2).
 *
 * The MCP server (Phase 1) registers its tools by calling `registerAllTools()`
 * with an `mcp-handler` server. Here we implement the *same* minimal
 * `ToolServer` contract with a collector that records every tool, so the chat
 * endpoint reuses the exact catalog tool definitions — no duplication. The only
 * extra step the LLM needs is a JSON-Schema view of each tool's zod shape for
 * function calling, produced here once at registry-build time.
 *
 * See docs/MCP-IMPLEMENTATION-PLAN.md → section 4 (Phase 2).
 */

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import {
  errorContent,
  strictInputObject,
  type ToolResult,
  type ToolServer,
} from "./catalogClient";
import { registerAllTools } from "./catalogTools";

export interface RegisteredTool {
  name: string;
  description: string;
  /** JSON-Schema for the tool parameters, suitable for LLM function calling. */
  parameters: Record<string, unknown>;
  /** Strict zod object. Unknown keys are rejected instead of ignored. */
  input: z.ZodTypeAny;
  handler: (
    args: Record<string, unknown>,
  ) => ToolResult | Promise<ToolResult>;
}

export interface ToolRegistry {
  list(): RegisteredTool[];
  get(name: string): RegisteredTool | undefined;
  /** Execute a tool by name with already-parsed arguments. */
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

// `zodToJsonSchema` is generic over the schema type; inferring it against
// our wide object schema re-triggers the deep instantiation, so call it through
// a loose signature too.
const toJson = zodToJsonSchema as unknown as (
  schema: unknown,
  options?: unknown,
) => Record<string, unknown>;

function toJsonSchema(input: z.ZodTypeAny): Record<string, unknown> {
  // Inline all refs so the result is one self-contained JSON-Schema object.
  const schema = toJson(input, {
    $refStrategy: "none",
    target: "jsonSchema7",
  });
  // LLM function-calling parameters must not carry a `$schema` meta key.
  delete schema.$schema;
  return schema;
}

/** Build the chat tool registry by replaying the shared tool registration. */
export function buildToolRegistry(): ToolRegistry {
  const tools = new Map<string, RegisteredTool>();

  const collector: ToolServer = {
    // Annotations are MCP-client hints; the chat function-calling layer does not
    // need them, so we accept and ignore the 4th argument.
    tool: (name, description, paramsSchema, _annotations, cb) => {
      const input = strictInputObject(paramsSchema);
      tools.set(name, {
        name,
        description,
        parameters: toJsonSchema(input),
        input,
        handler: cb,
      });
    },
  };

  registerAllTools(collector);

  return {
    list: () => Array.from(tools.values()),
    get: (name) => tools.get(name),
    call: async (name, args) => {
      const tool = tools.get(name);
      if (!tool) {
        return errorContent({ error: `Unknown tool: ${name}` });
      }
      const parsed = tool.input.safeParse(args ?? {});
      if (!parsed.success) {
        return errorContent({
          error: "Invalid parameters",
          details: parsed.error.issues.map((issue) => issue.message),
        });
      }
      return tool.handler(parsed.data as Record<string, unknown>);
    },
  };
}
