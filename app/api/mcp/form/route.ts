import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { McpRequestProject } from "@/lib/mcp-entry-request";
import {
  isMcpEntryRefusal,
  mcpEntryRefusalResponse,
  mcpInternalsOrRefusal,
  mcpRefusalResponse,
  validateMcpProject,
} from "@/lib/mcp-entry-request";
import { handleMcpForget, handleMcpFormUndo } from "@/lib/mcp-form-route";
import { macKeychainStore } from "@/lib/mcp-secrets-store";
import { errorMessage } from "@/lib/errors";
import { isRecord } from "@/lib/is-record";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// The form's counterpart to `POST /api/mcp` (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.6 and §8): what the
// page asks after a save. A fork-local route with no registration point in
// the upstream one, since its `undo` only re-inserts a removed entry and
// answers `undo-name-taken` when the name exists again, where an edit's undo
// has to replace.
//
// GET  → { stores: { keychain: { available, reason? } } }: whether the login keychain can be
//        written here, read from the platform and the disk alone (`available()` spawns nothing).
// POST { action: "undo", token, cwd? }                 → the entry an edit replaced, put back
//      { action: "forget", service, account, cwd? }    → a keychain item nothing references, removed
//
// POST's guards are `/api/mcp`'s, in its order: origin, JSON, the cwd, then
// MCP off, which makes the server list read-only here too.

// GET /api/mcp/form
export async function GET(req: Request) {
  if (!isApiRequestAllowed(req)) return mcpRefusalResponse(403, "request-denied", "Untrusted API request");
  const availability = macKeychainStore.available();
  return Response.json({ stores: { keychain: availability.ok ? { available: true } : { available: false, reason: availability.reason } } });
}

// POST /api/mcp/form body: { action: "undo" | "forget", cwd?, ... }; `cwd` is the panel's project, whose entries a forget scans too.
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return mcpRefusalResponse(403, "request-denied", "Untrusted API request");
  if (!hasJsonContentType(req)) return mcpRefusalResponse(415, "content-type", "Content-Type must be application/json");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return mcpRefusalResponse(400, "invalid-request", "Invalid JSON body");
  }
  if (!isRecord(body)) return mcpRefusalResponse(400, "invalid-request", "Expected a JSON object");

  let project: McpRequestProject | undefined;
  if (body.cwd !== undefined && body.cwd !== null) {
    const result = await validateMcpProject(body.cwd);
    if (isMcpEntryRefusal(result)) return mcpEntryRefusalResponse(result);
    project = result;
  }

  const internals = await mcpInternalsOrRefusal("changes no MCP server");
  if (isMcpEntryRefusal(internals)) return mcpEntryRefusalResponse(internals);
  const agentDir = getAgentDir();

  try {
    switch (body.action) {
      case "undo":
        return await handleMcpFormUndo({ agentDir, project, internals, body });
      case "forget":
        return await handleMcpForget({ agentDir, project, internals, body });
      default:
        return mcpRefusalResponse(400, "invalid-request", "action must be undo or forget");
    }
  } catch (error) {
    return mcpRefusalResponse(500, "internal", errorMessage(error));
  }
}
