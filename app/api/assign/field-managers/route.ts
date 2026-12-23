import { NextResponse } from "next/server";
import { getFieldManagerAdminSession } from "@/lib/access";
import { config, props } from "@/lib/config";
import { isNotionId, queryAll, readText, updatePage } from "@/lib/notion";

export const dynamic = "force-dynamic";

const norm = (id: string) => id.replace(/-/g, "");

/**
 * POST /api/assign/field-managers  { projectId, fieldManagerIds: string[] }
 * Project Managers / Business Transformation only. Sets the project's "Field Manager2" to exactly these people.
 */
export async function POST(req: Request) {
  if (!(await getFieldManagerAdminSession())) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = props.projects;
  const s = props.supervisors;
  if (!p.fieldManagers) return NextResponse.json({ error: "Field Manager2 column is not set up." }, { status: 500 });

  const body = await req.json().catch(() => ({}));
  const projectId = body.projectId;
  if (!isNotionId(projectId)) return NextResponse.json({ error: "Invalid project" }, { status: 400 });
  const wanted: string[] = Array.isArray(body.fieldManagerIds)
    ? [...new Set((body.fieldManagerIds as unknown[]).filter(isNotionId).map((x) => norm(x as string)))]
    : [];

  // Only active people with a Field Manager role can be assigned.
  const supervisorPages = await queryAll(config.supervisorsDb, {
    filter: { property: s.active, checkbox: { equals: true } },
  });
  const allowed = new Set(
    supervisorPages.filter((pg) => /field manager/i.test(readText(pg, s.role))).map((pg) => norm(pg.id)),
  );
  if (wanted.some((id) => !allowed.has(id))) {
    return NextResponse.json({ error: "That person isn't an active Field Manager." }, { status: 400 });
  }

  try {
    await updatePage(projectId, { [p.fieldManagers]: { relation: wanted.map((id) => ({ id })) } });
  } catch {
    return NextResponse.json({ error: "Couldn't save to Notion. Try again." }, { status: 502 });
  }
  return NextResponse.json({ ok: true, fieldManagerIds: wanted });
}
