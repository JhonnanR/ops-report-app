/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getPermissions } from "@/lib/access";
import { canAccessProject } from "@/lib/assignments";
import { config, props } from "@/lib/config";
import {
  createPage,
  getPage,
  isNotionId,
  queryAll,
  readNumber,
  readPeopleIds,
  readRelationIds,
  readText,
  getDatabaseProps,
} from "@/lib/notion";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const norm = (id: string) => id.replace(/-/g, "");
const STATUSES = [
  "Requested",
  "Pending Approval",
  "Approved",
  "Hold",
  "Not Approved",
  "Cancelled",
];

/**
 * GET /api/change-orders?projectId=…
 * Change orders for one project, newest first: { changeOrders: [...] }
 */
export async function GET(req: Request) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!config.changeOrdersDb)
    return NextResponse.json({ changeOrders: [], enabled: false });

  const projectId = new URL(req.url).searchParams.get("projectId");
  if (!isNotionId(projectId))
    return NextResponse.json({ error: "Invalid project" }, { status: 400 });
  if (!(await canAccessProject(session, projectId))) {
    return NextResponse.json(
      { error: "This project isn't assigned to you." },
      { status: 403 },
    );
  }

  const c = props.changeOrders;
  const pages = await queryAll(config.changeOrdersDb, {
    filter: { property: c.project, relation: { contains: projectId } },
    sorts: [{ timestamp: "created_time", direction: "descending" }],
  });
  const changeOrders = pages.map((pg) => ({
    id: norm(pg.id),
    title: readText(pg, c.title),
    status: readText(pg, c.status) || "Requested",
    buildingIds: readRelationIds(pg, c.building).map(norm),
    elevationIds: readRelationIds(pg, c.elevations).map(norm),
    labor: readNumber(pg, c.labor),
    time: readNumber(pg, c.time),
    materials: readText(pg, c.materials),
    notes: readText(pg, c.notes),
    createdAt: (pg as { created_time?: string }).created_time ?? null,
  }));
  return NextResponse.json({ changeOrders, enabled: true });
}

/**
 * POST /api/change-orders
 * { projectId, buildingId?, elevationIds?, title, time?, materials?, notes?,
 *   groupIds?, groupCounts?, extraPeople?, newCrews?, crewSize? }
 * Field Managers + managers. Saves a new change order as "Requested".
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!(await getPermissions(session)).changeOrders) {
    return NextResponse.json(
      {
        error:
          "You don't have permission to create change orders.",
      },
      { status: 403 },
    );
  }
  if (!config.changeOrdersDb)
    return NextResponse.json(
      { error: "Change Order DB is not set up." },
      { status: 500 },
    );

  const body = await req.json().catch(() => ({}));
  const projectId = body.projectId;
  if (!isNotionId(projectId))
    return NextResponse.json({ error: "Pick a project." }, { status: 400 });
  if (!(await canAccessProject(session, projectId))) {
    return NextResponse.json(
      { error: "This project isn't assigned to you." },
      { status: 403 },
    );
  }
  const title =
    typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
  if (!title)
    return NextResponse.json(
      { error: "Describe the change order." },
      { status: 400 },
    );

  const buildingId = isNotionId(body.buildingId) ? body.buildingId : null;
  const elevationIds: string[] = Array.isArray(body.elevationIds)
    ? (body.elevationIds as unknown[]).filter(isNotionId).slice(0, 50)
    : [];
  const num = (v: unknown) => {
    const n = Number(v);
    return v === null || v === undefined || v === "" || !Number.isFinite(n)
      ? null
      : Math.max(0, Math.min(10000, n));
  };
  const time = num(body.time);
  const crewSize = num(body.crewSize);
  const materials =
    typeof body.materials === "string"
      ? body.materials.trim().slice(0, 2000)
      : "";
  const extraNotes =
    typeof body.notes === "string" ? body.notes.trim().slice(0, 1500) : "";

  // Crews: "Luna Siding (5) · (Int.) Juan (1) · Torres crew (3) [new crew] · Extra people: Pedro"
  const groupIds: string[] = Array.isArray(body.groupIds)
    ? (body.groupIds as unknown[]).filter(isNotionId).slice(0, 20)
    : [];
  const counts: Record<string, number> = {};
  if (body.groupCounts && typeof body.groupCounts === "object") {
    for (const [id, n] of Object.entries(
      body.groupCounts as Record<string, unknown>,
    )) {
      const v = Math.round(Number(n));
      if (Number.isFinite(v) && v > 0) counts[norm(id)] = Math.min(v, 200);
    }
  }
  const parts: string[] = [];
  if (config.groupsDb) {
    const groupPages = await Promise.all(
      groupIds.map((id) => getPage(id).catch(() => null)),
    );
    groupPages.forEach((gp, i) => {
      if (!gp) return;
      const n = counts[norm(groupIds[i])];
      parts.push(readText(gp, props.groups.name) + (n ? ` (${n})` : ""));
    });
  }
  if (Array.isArray(body.newCrews)) {
    for (const c of body.newCrews as { name?: unknown; count?: unknown }[]) {
      const name =
        typeof c?.name === "string" ? c.name.trim().slice(0, 80) : "";
      const n = Math.round(Number(c?.count)) || 0;
      if (name) parts.push(`${name} (${n}) [new crew]`);
    }
  }
  const extraPeople =
    typeof body.extraPeople === "string"
      ? body.extraPeople.trim().slice(0, 500)
      : "";
  if (extraPeople) parts.push(`Extra people: ${extraPeople}`);

  // Requested by: works with either column type in the Change Order DB.
  // - Relation → Authorized Supervisors: links the person who's signed in (no Notion notification).
  // - Person: their Notion account from Authorized Supervisors → Notion User, if set (Notion notifies them).
  const cKeys = props.changeOrders as Record<string, string>;
  const columns = await getDatabaseProps(config.changeOrdersDb).catch(
    () => ({}) as Record<string, any>,
  );
  const rbCol = Object.values(columns).find(
    (col: any) =>
      col?.id === cKeys.requestedBy || col?.name === cKeys.requestedBy,
  ) as { type?: string } | undefined;
  const requestedByIsRelation = rbCol?.type === "relation";
  let people: string[] = [];
  const nuKey = (props.supervisors as { notionUser?: string }).notionUser;
  if (!requestedByIsRelation && nuKey) {
    const me = await getPage(session.id).catch(() => null);
    if (me) people = readPeopleIds(me, nuKey);
  }

  const notes = [
    `Requested by: ${session.name}`,
    parts.length ? `Crew: ${parts.join(" · ")}` : "",
    extraNotes,
  ]
    .filter(Boolean)
    .join("\n");

  // Columns come from lib/notion-props.json → "changeOrders". A missing line there would send
  // "undefined" as a column name, so those are left out (the rest still saves).
  const c = props.changeOrders as Record<string, string>;
  const missing = [
    "title",
    "status",
    "project",
    "building",
    "elevations",
    "labor",
    "time",
    "materials",
    "notes",
    "requestedBy",
  ].filter((k) => !c[k]);
  if (missing.length)
    console.warn(
      `ops-report: notion-props.json changeOrders is missing: ${missing.join(", ")}`,
    );
  if (!c.title || !c.project) {
    return NextResponse.json(
      { error: "Change Order DB columns aren't set up (title / project)." },
      { status: 500 },
    );
  }
  const clean = (o: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(o).filter(([k]) => k && k !== "undefined"),
    );
  const rich = (text: string) => ({
    rich_text: text ? [{ text: { content: text.slice(0, 2000) } }] : [],
  });
  try {
    const page = await createPage(
      config.changeOrdersDb,
      clean({
        [c.title]: { title: [{ text: { content: title } }] },
        [c.status]: { select: { name: STATUSES[0] } },
        [c.project]: { relation: [{ id: projectId }] },
        ...(buildingId
          ? { [c.building]: { relation: [{ id: buildingId }] } }
          : {}),
        ...(elevationIds.length
          ? { [c.elevations]: { relation: elevationIds.map((id) => ({ id })) } }
          : {}),
        ...(crewSize !== null && crewSize > 0
          ? { [c.labor]: { number: crewSize } }
          : {}),
        ...(time !== null ? { [c.time]: { number: time } } : {}),
        ...(materials ? { [c.materials]: rich(materials) } : {}),
        [c.notes]: rich(notes),
        ...(requestedByIsRelation
          ? { [c.requestedBy]: { relation: [{ id: session.id }] } }
          : people.length
            ? { [c.requestedBy]: { people: people.map((id) => ({ id })) } }
            : {}),
      }),
    );
    return NextResponse.json({ ok: true, id: norm(page.id) });
  } catch (e) {
    console.error("ops-report: change order save failed", e);
    // A Person column the integration can't fill shouldn't block the save: try again without it.
    if (people.length) {
      try {
        const page = await createPage(
          config.changeOrdersDb,
          clean({
            [c.title]: { title: [{ text: { content: title } }] },
            [c.status]: { select: { name: STATUSES[0] } },
            [c.project]: { relation: [{ id: projectId }] },
            ...(buildingId
              ? { [c.building]: { relation: [{ id: buildingId }] } }
              : {}),
            ...(elevationIds.length
              ? {
                  [c.elevations]: {
                    relation: elevationIds.map((id) => ({ id })),
                  },
                }
              : {}),
            ...(crewSize !== null && crewSize > 0
              ? { [c.labor]: { number: crewSize } }
              : {}),
            ...(time !== null ? { [c.time]: { number: time } } : {}),
            ...(materials ? { [c.materials]: rich(materials) } : {}),
            [c.notes]: rich(notes),
          }),
        );
        return NextResponse.json({ ok: true, id: norm(page.id) });
      } catch {
        /* fall through */
      }
    }
    return NextResponse.json(
      { error: "Couldn't save the change order to Notion. Try again." },
      { status: 502 },
    );
  }
}
