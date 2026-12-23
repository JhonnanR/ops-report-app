import { NextResponse } from "next/server";
import { config, props } from "@/lib/config";
import { findProp, queryAll, readDate, readNumber, readRelationIds, readText } from "@/lib/notion";
import { buildingPercent, elevationsByBuilding, norm, rollup } from "@/lib/progress";
import { isAssigned, seesAllProjects } from "@/lib/assignments";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Projects to leave out of the app. Option names must match Notion exactly. */
const HIDE_DIVISION = "Brick";
const HIDE_STATUSES = ["Completed"];

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  // PMs and Business Transformation see every project; everyone else only their own (Field Manager).
  const all = await seesAllProjects(session);

  const p = props.projects;
  const b = props.buildings;

  const [projectPages, elevationPages, buildingPages] = await Promise.all([
    queryAll(config.projectsDb, {
      filter: {
        and: [
          { property: p.division, multi_select: { does_not_contain: HIDE_DIVISION } },
          // Status is a Notion "Status" column in Project DB v2
          ...HIDE_STATUSES.map((s) => ({ property: p.status, status: { does_not_equal: s } })),
        ],
      },
      sorts: [{ property: p.name, direction: "ascending" }],
    }),
    queryAll(config.elevationsDb, {}, 100),
    queryAll(config.buildingsDb, {}, 100),
  ]);

  // Projects that have at least one elevation (through their buildings).
  const withElevations = new Set<string>();

  // Building % (weighted by elevation SQ, or simple average) grouped by project, with building SQ.
  const elevByBuilding = elevationsByBuilding(elevationPages);
  const buildingsByProject = new Map<string, { percent: number | null; sq: number | null }[]>();
  const lastReportedByProject = new Map<string, string>();
  // Elevations still at 0% per project (the Assign tab only lists projects that have some).
  const notStartedByProject = new Map<string, number>();
  // Buildings fully at 100% vs buildings that have elevations, per project.
  const countsByProject = new Map<string, { done: number; total: number }>();
  for (const bp of buildingPages) {
    const rows = elevByBuilding.get(norm(bp.id)) ?? [];
    const row = { percent: buildingPercent(rows).percent, sq: readNumber(bp, b.sq) };
    const reported = readDate(bp, b.lastReported);
    // A building counts as complete when every one of its elevations is at 100%.
    const buildingDone = rows.length > 0 && rows.every((r) => r.percent >= 100);
    for (const pid of readRelationIds(bp, b.project)) {
      const key = norm(pid);
      if (rows.length) {
        const c = countsByProject.get(key) ?? { done: 0, total: 0 };
        c.done += buildingDone ? 1 : 0;
        c.total += 1;
        countsByProject.set(key, c);
      }
      if (rows.length) withElevations.add(key);
      notStartedByProject.set(key, (notStartedByProject.get(key) ?? 0) + rows.filter((r) => r.percent <= 0).length);
      if (!buildingsByProject.has(key)) buildingsByProject.set(key, []);
      buildingsByProject.get(key)!.push(row);
      // Most recent report across the project's buildings
      if (reported && (!lastReportedByProject.has(key) || reported > lastReportedByProject.get(key)!)) {
        lastReportedByProject.set(key, reported);
      }
    }
  }

  const projects = projectPages
    .filter((pg) => withElevations.has(norm(pg.id)))
    .filter((pg) => all || isAssigned(session, pg))
    .map((pg) => {
      // Project % comes from its buildings' %s (weighted by building SQ when all have SQ).
      const w = rollup(buildingsByProject.get(norm(pg.id)) ?? []);
      const division = findProp(pg, p.division);
      return {
        id: pg.id,
        name: readText(pg, p.name),
        status: readText(pg, p.status),
        divisions: (division?.multi_select ?? []).map((o: { name: string }) => o.name) as string[],
        percent: w.percent === null ? null : Math.round(w.percent),
        included: w.included, // buildings that have progress
        total: w.total, // all buildings on the project
        lastReported: lastReportedByProject.get(norm(pg.id)) ?? null,
        bldgDone: countsByProject.get(norm(pg.id))?.done ?? 0, // buildings fully at 100%
        bldgTotal: countsByProject.get(norm(pg.id))?.total ?? 0, // buildings that have elevations
        notStarted: notStartedByProject.get(norm(pg.id)) ?? 0, // elevations still at 0%
      };
    })
    .filter((x) => x.name);

  return NextResponse.json({ projects, seesAll: all });
}
