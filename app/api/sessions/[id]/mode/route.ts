import { NextResponse } from "next/server";
import { errorMessage, httpErrorStatus } from "@/lib/errors";
import { parseExecutionMode } from "@/lib/harness/execution-mode-state";
import { getSessionExecutionMode, setRpcSessionExecutionMode } from "@/lib/harness/execution-mode-service";

// GET /api/sessions/[id]/mode - the session's execution mode (docs/agents/harness.md)
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const data = await getSessionExecutionMode(id);
    if (!data) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true, data });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

// PUT /api/sessions/[id]/mode  body: { mode }
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const body = await req.json().catch(() => null) as { mode?: unknown } | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Body must be JSON: { mode }" }, { status: 400 });
    }
    const mode = parseExecutionMode(body.mode);
    if (mode === undefined) {
      return NextResponse.json(
        { error: `Invalid execution mode: ${String(body.mode)}` },
        { status: 400 },
      );
    }
    const data = await setRpcSessionExecutionMode(id, mode);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    // A refusal's own status: the service's "Session not found" is 404, and the tool pin the
    // mode applies refuses a running session with 409 (setRpcSessionTools) — not a 500.
    return NextResponse.json({ error: errorMessage(error) }, { status: httpErrorStatus(error) });
  }
}
