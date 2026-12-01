import { NextResponse } from "next/server";
import { openSessionManager, resolveSessionPath } from "@/lib/session-reader";
import { getLiveRpcSession } from "@/lib/rpc-manager";
import type { SessionEntry } from "@/lib/types";
import { derivePlanState, findPlanFile } from "@/lib/harness/plan-state";

// GET /api/sessions/[id]/plan — the Plan panel's read-only state (lib/harness/plan-state):
// the plan-mode status derived from the current branch and the session's plan file.
// Entries come from a live wrapper's in-memory SessionManager, else the .jsonl,
// like sessions/[id]; the plan folder hangs off the session's own cwd.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const liveRpc = getLiveRpcSession(id);
    const filePath = liveRpc ? null : await resolveSessionPath(id);
    if (!liveRpc && !filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const sm = liveRpc?.inner.sessionManager ?? openSessionManager(filePath!);
    const entries = sm.getEntries();
    const state = derivePlanState(entries as unknown as SessionEntry[]);
    const sessionCwd = sm.getHeader()?.cwd ?? "";
    const planFile = findPlanFile(sessionCwd, id);
    return NextResponse.json({
      success: true,
      data: { ...state, ...(planFile === undefined ? {} : { planFile }) },
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
