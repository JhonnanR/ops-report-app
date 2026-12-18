import { NextResponse } from "next/server";
import { config, props } from "@/lib/config";
import { findProp, queryAll, readText } from "@/lib/notion";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Type column wins when it's filled in; otherwise "(Int.) Name" means one person. */
function isIndividual(name: string, type: string): boolean {
  if (type) return /individual|person|persona/i.test(type);
  return /^\s*\(int\.?\)/i.test(name);
}

/**
 * GET /api/groups
 * The crews/groups from the Groups DB: { id, name, members, active, individual }, sorted by name.
 * The Report page lists the active ones in its "Group" dropdown; both pages use the names.
 */
export async function GET() {
  if (!(await getSession())) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!config.groupsDb) return NextResponse.json({ groups: [], enabled: false });

  // members / type are optional columns: they may be missing from lib/notion-props.json
  const g = props.groups as { name: string; active: string; members?: string; type?: string };
  const pages = await queryAll(config.groupsDb, {});
  const groups = pages
    .map((pg) => ({
      id: pg.id.replace(/-/g, ""),
      name: readText(pg, g.name),
      members: g.members ? readText(pg, g.members) : "",
      active: findProp(pg, g.active)?.checkbox === true,
      // A single person (not a crew): Type = "Individual" in Notion, or a name starting with "(Int.)"
      individual: isIndividual(readText(pg, g.name), g.type ? readText(pg, g.type) : ""),
    }))
    .filter((x) => x.name)
    .sort((a, z) => a.name.localeCompare(z.name, undefined, { numeric: true }));

  return NextResponse.json({ groups, enabled: true });
}
