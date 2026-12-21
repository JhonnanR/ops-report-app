import { NextResponse } from "next/server";
import { getManagerSession } from "@/lib/access";
import { config, props } from "@/lib/config";
import { isNotionId, updatePage } from "@/lib/notion";

export const dynamic = "force-dynamic";

const STATUSES = ["Requested", "Pending Approval", "Approved", "Hold", "Not Approved", "Cancelled"];

/**
 * POST /api/change-orders/status  { id, status }
 * Project Managers / Business Transformation: change a change order's Status
 * (Requested → Pending Approval → Approved / Hold / Not Approved / Cancelled).
 */
export async function POST(req: Request) {
  if (!(await getManagerSession())) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const key = (props.changeOrders as { status?: string }).status;
  if (!config.changeOrdersDb || !key) return NextResponse.json({ error: "Change Order DB is not set up." }, { status: 500 });
  const body = await req.json().catch(() => ({}));
  if (!isNotionId(body.id)) return NextResponse.json({ error: "Invalid change order" }, { status: 400 });
  if (!STATUSES.includes(body.status)) return NextResponse.json({ error: "Unknown status" }, { status: 400 });
  try {
    await updatePage(body.id, { [key]: { select: { name: body.status } } });
  } catch {
    return NextResponse.json({ error: "Couldn't save to Notion. Try again." }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
