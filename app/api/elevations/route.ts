import { NextRequest, NextResponse } from "next/server";
import { config, props } from "@/lib/config";
import { isNotionId, queryAll, readNumber, readRelationIds, readText } from "@/lib/notion";
import { canAccessBuilding } from "@/lib/assignments";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const buildingId = req.nextUrl.searchParams.get("buildingId");
  if (!isNotionId(buildingId)) return NextResponse.json({ error: "Invalid building" }, { status: 400 });
  if (!(await canAccessBuilding(session, buildingId))) {
    return NextResponse.json({ error: "This building isn't on a project assigned to you." }, { status: 403 });
  }

  const e = props.elevations;
  const pages = await queryAll(config.elevationsDb, {
    filter: { property: e.building, relation: { contains: buildingId } },
  });

  const elevations = pages
    .map((pg) => {
      const pct = readNumber(pg, e.percent);
      return {
        id: pg.id,
        name: readText(pg, e.name) || readText(pg, e.code),
        // "Elevation Code" formula column; falls back to the page title if it's empty
        code: readText(pg, e.elevCode) || readText(pg, e.code),
        percent: pct === null ? null : Math.round(pct * 100),
        submittedBy: readText(pg, e.submittedBy),
        // Group that last worked on it (Groups DB relation)
        groupId: e.group ? (readRelationIds(pg, e.group)[0] ?? "").replace(/-/g, "") || null : null,
        groupIds: e.group ? readRelationIds(pg, e.group).map((id) => id.replace(/-/g, "")) : [],
        lastEdited: pg.last_edited_time ?? null,
      };
    })
    .filter((x) => config.showTestElevations || !/^test/i.test(x.name))
    .sort((a, z) => a.name.localeCompare(z.name));

  return NextResponse.json({ elevations });
}
