/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getPermissions } from "@/lib/access";
import { canAccessProject } from "@/lib/assignments";
import { config, props } from "@/lib/config";
import { createPage, getPage, isNotionId, queryAll, readDate, readText, updatePage } from "@/lib/notion";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Signed in with Permissions: SOV (or All), and the SOV DB is connected. */
async function sovSession() {
  const session = await getSession();
  if (!session) return { error: NextResponse.json({ error: "Not signed in" }, { status: 401 }) };
  if (!(await getPermissions(session)).sov) {
    return { error: NextResponse.json({ error: "You don't have the SOV permission." }, { status: 403 }) };
  }
  if (!config.sovDb) return { error: NextResponse.json({ error: "NOTION_SOV_DB is not set." }, { status: 500 }) };
  return { session };
}

/** The SOV DB row(s) for a project: SOV DB "🏗️ Project" must point to Project DB v2. */
async function sovRows(projectId: string) {
  const s = props.sov as Record<string, string>;
  return queryAll(config.sovDb!, { filter: { property: s.project, relation: { contains: projectId } } });
}

/** GET /api/bizdev/sov?projectId=… → { date } (the project's SOV date, or null) */
export async function GET(req: Request) {
  const { session, error } = await sovSession();
  if (error) return error;
  const projectId = new URL(req.url).searchParams.get("projectId");
  if (!isNotionId(projectId)) return NextResponse.json({ error: "Invalid project" }, { status: 400 });
  if (!(await canAccessProject(session!, projectId))) {
    return NextResponse.json({ error: "This project isn't assigned to you." }, { status: 403 });
  }
  try {
    const rows = await sovRows(projectId);
    const key = (props.sov as Record<string, string>).date;
    const date = rows.map((pg) => readDate(pg, key)).find(Boolean) ?? null;
    return NextResponse.json({ date, rows: rows.length });
  } catch (e) {
    console.error("ops-report: SOV read failed", e);
    return NextResponse.json(
      { error: "Couldn't read the SOV DB. Check that its 🏗️ Project column links to Project DB v2." },
      { status: 502 },
    );
  }
}

/**
 * POST /api/bizdev/sov  { projectId, date }   (date "YYYY-MM-DD", or null to clear)
 * Sets the SOV DB "Date" on the project's SOV row. If the project has no SOV row yet, one is created.
 */
export async function POST(req: Request) {
  const { session, error } = await sovSession();
  if (error) return error;
  const s = props.sov as Record<string, string>;
  const body = await req.json().catch(() => ({}));
  const projectId = body.projectId;
  const date: string | null = body.date === null || body.date === "" ? null : body.date;
  if (!isNotionId(projectId)) return NextResponse.json({ error: "Pick a project." }, { status: 400 });
  if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "Pick a valid date." }, { status: 400 });
  }
  if (!(await canAccessProject(session!, projectId))) {
    return NextResponse.json({ error: "This project isn't assigned to you." }, { status: 403 });
  }
  const value = { date: date ? { start: date } : null };
  try {
    const rows = await sovRows(projectId);
    if (rows.length) {
      for (const pg of rows) await updatePage(pg.id, { [s.date]: value });
      return NextResponse.json({ ok: true, created: false });
    }
    if (!date) return NextResponse.json({ ok: true, created: false });
    // No SOV row for this project yet: create one named after the project
    const project = await getPage(projectId).catch(() => null);
    const name = project ? readText(project, props.projects.name) : "SOV";
    await createPage(config.sovDb!, {
      [s.title]: { title: [{ text: { content: name || "SOV" } }] },
      [s.project]: { relation: [{ id: projectId }] },
      [s.date]: value,
    });
    return NextResponse.json({ ok: true, created: true });
  } catch (e) {
    console.error("ops-report: SOV save failed", e);
    return NextResponse.json(
      { error: "Couldn't save to the SOV DB. Check that its 🏗️ Project column links to Project DB v2." },
      { status: 502 },
    );
  }
}
