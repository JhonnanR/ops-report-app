import { NextResponse } from "next/server";
import { getManagerSession } from "@/lib/access";
import { config, props } from "@/lib/config";
import { isNotionId, updatePage } from "@/lib/notion";

export const dynamic = "force-dynamic";

/**
 * POST /api/change-orders/done  { id, done: boolean }
 * Project Managers / Business Transformation: tick (or untick) a change order's "Completed" box.
 */
export async function POST(req: Request) {
  if (!(await getManagerSession())) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const key = (props.changeOrders as { completed?: string }).completed;
  if (!config.changeOrdersDb || !key) {
    return NextResponse.json({ error: "Add a Completed checkbox to the Change Order DB first." }, { status: 500 });
  }
  const body = await req.json().catch(() => ({}));
  if (!isNotionId(body.id)) return NextResponse.json({ error: "Invalid change order" }, { status: 400 });
  try {
    await updatePage(body.id, { [key]: { checkbox: body.done === true } });
  } catch {
    return NextResponse.json({ error: "Couldn't save to Notion. Try again." }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
