import { NextResponse } from "next/server";
import { getFieldManagerAdminSession } from "@/lib/access";
import { config, props } from "@/lib/config";
import { queryAll, readRelationIds, readText } from "@/lib/notion";

export const dynamic = "force-dynamic";

/** Project statuses that show in "Field managers" (work that's won or under way). */
const ASSIGNABLE_STATUSES = ["Awarded", "PreCon", "Active", "Punch", "On Hold"];
/** Same as the Report tab: Brick projects are handled by the Brick app. */
const HIDE_DIVISION = "Brick";

const norm = (id: string) => id.replace(/-/g, "");

/**
 * GET /api/assign/projects  (Project Managers / Business Transformation only)
 * → { projects: [{ id, name, status, fieldManagerIds }], fieldManagers: [{ id, name }] }
 */
export async function GET() {
  if (!(await getFieldManagerAdminSession())) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const p = props.projects;
  const s = props.supervisors;
  if (!p.fieldManagers) return NextResponse.json({ error: "Field Manager2 column is not set up." }, { status: 500 });

  const [projectPages, supervisorPages] = await Promise.all([
    queryAll(config.projectsDb, {
      filter: {
        and: [
          { property: p.division, multi_select: { does_not_contain: HIDE_DIVISION } },
          { or: ASSIGNABLE_STATUSES.map((st) => ({ property: p.status, status: { equals: st } })) },
        ],
      },
      sorts: [{ property: p.name, direction: "ascending" }],
    }),
    queryAll(config.supervisorsDb, { filter: { property: s.active, checkbox: { equals: true } } }),
  ]);

  const fieldManagers = supervisorPages
    .filter((pg) => /field manager/i.test(readText(pg, s.role)))
    .map((pg) => ({ id: norm(pg.id), name: readText(pg, s.name) }))
    .filter((x) => x.name)
    .sort((a, b) => a.name.localeCompare(b.name));

  const projects = projectPages
    .map((pg) => ({
      id: norm(pg.id),
      name: readText(pg, p.name),
      status: readText(pg, p.status),
      fieldManagerIds: readRelationIds(pg, p.fieldManagers).map(norm),
    }))
    .filter((x) => x.name);

  return NextResponse.json({ projects, fieldManagers });
}
