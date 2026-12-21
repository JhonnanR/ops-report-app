import { NextResponse } from "next/server";
import { getManagerSession } from "@/lib/access";
import { config, props } from "@/lib/config";
import { findProp, getPage, queryAll, readNumber, readRelationIds, readText } from "@/lib/notion";

export const dynamic = "force-dynamic";

const norm = (id: string) => id.replace(/-/g, "");

/**
 * GET /api/change-orders/all  (Project Managers / Business Transformation only)
 * Every change order with its project / building / elevation names, newest first.
 */
export async function GET() {
  if (!(await getManagerSession())) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  if (!config.changeOrdersDb) return NextResponse.json({ changeOrders: [], enabled: false });

  const c = props.changeOrders as typeof props.changeOrders & { completed?: string };
  const pages = await queryAll(config.changeOrdersDb, {
    sorts: [{ timestamp: "created_time", direction: "descending" }],
  });

  // Names for the linked project / building / elevations (one lookup per page).
  const ids = new Set<string>();
  for (const pg of pages) {
    for (const key of [c.project, c.building, c.elevations]) readRelationIds(pg, key).forEach((id) => ids.add(norm(id)));
  }
  const names = new Map<string, string>();
  await Promise.all(
    [...ids].map(async (id) => {
      const pg = await getPage(id).catch(() => null);
      if (!pg) return;
      const title = Object.values(pg.properties).find((p: any) => p?.type === "title") as any;
      names.set(id, (title?.title ?? []).map((t: any) => t.plain_text).join("").trim());
    }),
  );
  const nameOf = (id: string) => names.get(norm(id)) ?? "";

  const changeOrders = pages.map((pg) => {
    const notes = readText(pg, c.notes);
    const by = /^Requested by:\s*(.+)$/m.exec(notes)?.[1]?.trim() ?? "";
    const projectId = readRelationIds(pg, c.project).map(norm)[0] ?? "";
    const buildingId = readRelationIds(pg, c.building).map(norm)[0] ?? "";
    return {
      id: norm(pg.id),
      title: readText(pg, c.title),
      status: readText(pg, c.status) || "Requested",
      completed: c.completed ? findProp(pg, c.completed)?.checkbox === true : false,
      projectId,
      project: projectId ? nameOf(projectId) : "",
      building: buildingId ? nameOf(buildingId) : "",
      elevations: readRelationIds(pg, c.elevations).map(nameOf).filter(Boolean),
      labor: readNumber(pg, c.labor),
      time: readNumber(pg, c.time),
      materials: readText(pg, c.materials),
      by,
      createdAt: (pg as { created_time?: string }).created_time ?? null,
    };
  });

  return NextResponse.json({ changeOrders, enabled: true, canComplete: Boolean(c.completed) });
}
