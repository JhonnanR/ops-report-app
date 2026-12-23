import { NextRequest, NextResponse } from "next/server";
import { config, props } from "@/lib/config";
import {
  createPage,
  findProp,
  getPage,
  isNotionId,
  queryAll,
  readNumber,
  readRelationIds,
  readText,
  updatePage,
  getPageFresh,
} from "@/lib/notion";
import { buildingPercent, elevationsByBuilding, norm } from "@/lib/progress";
import { canAccessBuilding, seesAllProjects } from "@/lib/assignments";
import { getPermissions } from "@/lib/access";
import { getSession } from "@/lib/session";

/** Building % (0–100) after this save: weighted by elevation SQ, or simple average if none have SQ. */
async function buildingAverage(
  buildingId: string,
  saved: { id: string; percent: number },
) {
  const pages = await queryAll(config.elevationsDb, {
    filter: {
      property: props.elevations.building,
      relation: { contains: buildingId },
    },
  });
  const rows = (elevationsByBuilding(pages).get(norm(buildingId)) ?? []).map(
    (r) => (r.id === norm(saved.id) ? { ...r, percent: saved.percent } : r),
  );
  const bp = buildingPercent(rows);
  return bp.percent === null ? saved.percent : Math.round(bp.percent);
}

/** Reports made offline keep the time they were made (up to 30 days back, never in the future). */
function reportTime(raw: unknown): string {
  const now = Date.now();
  const t = typeof raw === "string" ? Date.parse(raw) : NaN;
  if (Number.isNaN(t) || t > now + 5 * 60_000 || t < now - 30 * 24 * 3600_000)
    return new Date(now).toISOString();
  return new Date(t).toISOString();
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session)
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const { elevationId } = body;
  const percent = Number(body.percent);
  const reason =
    typeof body.reason === "string" ? body.reason.trim().slice(0, 100) : "";
  const reasonId =
    typeof body.reasonId === "string" ? body.reasonId.trim().slice(0, 100) : "";
  const reasonOther =
    typeof body.reasonOther === "string"
      ? body.reasonOther.trim().slice(0, 300)
      : "";
  const description =
    typeof body.description === "string"
      ? body.description.trim().slice(0, 1000)
      : "";
  // Unique ID from the phone, so a report sent twice (weak signal / offline outbox) is only saved once.
  const reportId =
    typeof body.reportId === "string" &&
    /^[0-9a-f-]{32,36}$/i.test(body.reportId)
      ? body.reportId
      : "";
  // Crews who did the work (Groups DB). Older phones send one "groupId"; newer ones send "groupIds".
  const rawGroups: unknown[] = Array.isArray(body.groupIds)
    ? body.groupIds
    : body.groupId
      ? [body.groupId]
      : [];
  const groupIds = [
    ...new Set(rawGroups.filter((x): x is string => isNotionId(x))),
  ].slice(0, 20);
  // Extra people (not in a crew): "Juan, Pedro"
  const extraPeople =
    typeof body.extraPeople === "string"
      ? body.extraPeople
          .split(/[,\n]/)
          .map((s: string) => s.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [];
  // Crew Size (optional): how many people were there
  const crewSizeNum = Number(body.crewSize);
  const crewSize =
    body.crewSize === null ||
    body.crewSize === undefined ||
    body.crewSize === "" ||
    !Number.isFinite(crewSizeNum)
      ? null
      : Math.max(0, Math.min(500, Math.round(crewSizeNum)));
  // "Assignment" = record the crews on the elevation without changing progress (no photo needed).
  const isAssignment = body.reportType === "Assignment";
  const perms = await getPermissions(session);
  if (!isAssignment && !perms.report) {
    return NextResponse.json({ error: "You don't have the Report permission." }, { status: 403 });
  }
  if (isAssignment && !perms.assign) {
    return NextResponse.json(
      { error: "Only Field Managers and Project Managers can assign crews." },
      { status: 403 },
    );
  }
  // Crews typed in that aren't in the Groups DB: [{ name, count }]
  const newCrews: { name: string; count: number }[] = Array.isArray(
    body.newCrews,
  )
    ? body.newCrews
        .map((c: { name?: unknown; count?: unknown }) => ({
          name: typeof c?.name === "string" ? c.name.trim().slice(0, 80) : "",
          count: Math.max(0, Math.min(200, Math.round(Number(c?.count)) || 0)),
        }))
        .filter((c: { name: string }) => c.name)
        .slice(0, 20)
    : [];
  // How many people in each crew: { groupId: 5 }
  const groupCounts: Record<string, number> = {};
  if (body.groupCounts && typeof body.groupCounts === "object") {
    for (const [id, n] of Object.entries(
      body.groupCounts as Record<string, unknown>,
    )) {
      const num = Math.round(Number(n));
      if (isNotionId(id) && Number.isFinite(num) && num > 0)
        groupCounts[id.replace(/-/g, "")] = Math.min(num, 200);
    }
  }
  // When the report was made (offline reports are sent later).
  const reportedAt = reportTime(body.changedAt);
  // Photo upload IDs from /api/upload (1–3, required)
  const photoIds: string[] = Array.isArray(body.photoIds)
    ? body.photoIds
        .filter(
          (x: unknown): x is string =>
            typeof x === "string" && /^[0-9a-f-]{32,36}$/i.test(x),
        )
        .slice(0, 3)
    : [];

  if (!isNotionId(elevationId))
    return NextResponse.json({ error: "Invalid elevation" }, { status: 400 });
  if (
    !isAssignment &&
    (!Number.isInteger(percent) || percent < 1 || percent > 100)
  ) {
    return NextResponse.json(
      {
        error:
          percent === 0
            ? "Reports start above 0%. To put crews on an elevation before work starts, use the Assign tab."
            : "Percent must be a whole number from 1 to 100.",
      },
      { status: 400 },
    );
  }

  const e = props.elevations;
  const b = props.buildings;
  const l = props.log;

  const photosEnabled = Boolean(config.logDb && l.photos);
  // A photo is required with every progress report (not with assignments).
  if (!isAssignment && photosEnabled && photoIds.length === 0) {
    return NextResponse.json(
      { error: "Add at least 1 photo to save this report." },
      { status: 400 },
    );
  }

  // At least one crew or extra person is required once the Groups DB is set up.
  if (
    config.groupsDb &&
    groupIds.length === 0 &&
    extraPeople.length === 0 &&
    newCrews.length === 0
  ) {
    return NextResponse.json({ error: "Pick a crew." }, { status: 400 });
  }

  // Already saved? (the phone sent it again after a dropped connection) → just say OK.
  if (reportId && config.logDb && l.reportId) {
    const existing = await queryAll(
      config.logDb,
      { filter: { property: l.reportId, rich_text: { equals: reportId } } },
      1,
    );
    if (existing.length) {
      return NextResponse.json({
        ok: true,
        duplicate: true,
        percent,
        submittedBy: session.name,
        logged: true,
      });
    }
  }

  // Make sure the page really is an elevation, and find its building + project.
  const page = await getPageFresh(elevationId); // fresh: we're about to change its %
  const parentDb = (page.parent?.database_id ?? "").replace(/-/g, "");
  if (
    parentDb !== config.elevationsDb.replace(/-/g, "") ||
    !findProp(page, e.percent)
  ) {
    return NextResponse.json(
      { error: "Not an elevation record" },
      { status: 400 },
    );
  }
  const buildingIds = readRelationIds(page, e.building);
  // Field managers can only report on projects assigned to them.
  if (!(await seesAllProjects(session))) {
    const allowed = await Promise.all(
      buildingIds.map((id) => canAccessBuilding(session, id)),
    );
    if (!allowed.some(Boolean)) {
      return NextResponse.json(
        { error: "This elevation isn't on a project assigned to you." },
        { status: 403 },
      );
    }
  }

  // Progress can go down, but only with a reason. Assignments keep the current %.
  const current = Math.round((readNumber(page, e.percent) ?? 0) * 100);
  const newPercent = isAssignment ? current : percent;
  const isDecrease = newPercent < current;
  const isOther = /other/i.test(reason); // the option whose name contains "Other" needs a typed reason
  if (isDecrease && (!reason || (isOther && !reasonOther))) {
    return NextResponse.json(
      { error: `Lowering from ${current}% to ${newPercent}% needs a reason.` },
      { status: 400 },
    );
  }

  // 1. Save the elevation (and replace its Latest Photo with this save's photos).
  await updatePage(elevationId, {
    [e.percent]: { number: newPercent / 100 },
    [e.completed]: { checkbox: newPercent === 100 },
    [e.submittedBy]: { rich_text: [{ text: { content: session.name } }] },
    [e.submitterEmail]: { email: session.email || null },
    // Group that last worked on this elevation
    ...(groupIds.length && e.group
      ? { [e.group]: { relation: groupIds.map((id) => ({ id })) } }
      : {}),
    ...(e.latestPhoto && photoIds.length
      ? {
          [e.latestPhoto]: {
            files: photoIds.map((id, i) => ({
              type: "file_upload",
              file_upload: { id },
              name: `latest-${i + 1}.jpg`,
            })),
          },
        }
      : {}),
  });

  const now = new Date().toISOString();

  // Group members at the time of this report (Groups DB → Members), copied so later changes don't rewrite history.
  // e.g. "Group A (5): Person 1, Person 2 · (Int.) Juan (1) · Extra people: Pedro"
  let groupMembers = "";
  if (l.groupMembers) {
    const parts: string[] = [];
    const groupPages = await Promise.all(
      groupIds.map((id) => getPage(id).catch(() => null)),
    );
    groupPages.forEach((gp, i) => {
      if (!gp) return;
      const count = groupCounts[groupIds[i].replace(/-/g, "")];
      const name =
        readText(gp, props.groups.name) + (count ? ` (${count})` : "");
      const membersKey = (props.groups as { members?: string }).members; // optional column
      const members = membersKey
        ? readText(gp, membersKey).replace(/\s*\n\s*/g, ", ")
        : "";
      parts.push(members ? `${name}: ${members}` : name);
    });
    for (const c of newCrews) parts.push(`${c.name} (${c.count}) [new crew]`);
    if (extraPeople.length)
      parts.push(`Extra people: ${extraPeople.join(", ")}`);
    groupMembers = parts.join(" · ").slice(0, 2000);
  }

  // 2. Add a row to the history log (never blocks the save if it fails).
  let logged = false;
  if (config.logDb) {
    const elevationName =
      readText(page, e.code) || readText(page, e.name) || "Elevation";
    try {
      // Report number for this elevation: existing reports + 1 → "… - Rep 3"
      const prior = await queryAll(config.logDb, {
        filter: { property: l.elevation, relation: { contains: elevationId } },
      });
      const repNo = prior.length + 1;

      await createPage(config.logDb, {
        [l.title]: {
          title: [{ text: { content: `${elevationName} - Rep ${repNo}` } }],
        },
        ...(l.reportNo ? { [l.reportNo]: { number: repNo } } : {}),
        [l.elevation]: { relation: [{ id: elevationId }] },
        [l.building]: { relation: buildingIds.map((id) => ({ id })) },
        [l.from]: { number: current / 100 },
        [l.to]: { number: newPercent / 100 },
        // Progress or Assignment (crews only, no % change)
        ...(l.reportType
          ? {
              [l.reportType]: {
                select: { name: isAssignment ? "Assignment" : "Progress" },
              },
            }
          : {}),
        ...(crewSize !== null && l.crewSize
          ? { [l.crewSize]: { number: crewSize } }
          : {}),
        [l.changedBy]: { rich_text: [{ text: { content: session.name } }] },
        [l.changedByEmail]: { email: session.email || null },
        [l.changedAt]: { date: { start: reportedAt } },
        // Group who did the work
        ...(groupIds.length && l.group
          ? { [l.group]: { relation: groupIds.map((id) => ({ id })) } }
          : {}),
        // Who was in that group at the time of the report
        ...(groupMembers && l.groupMembers
          ? {
              [l.groupMembers]: {
                rich_text: [{ text: { content: groupMembers } }],
              },
            }
          : {}),
        // Unique report ID (duplicate check)
        ...(reportId && l.reportId
          ? { [l.reportId]: { rich_text: [{ text: { content: reportId } }] } }
          : {}),
        // Reason (Notion Select) + Other Reason (Text, only when "Other" was picked)
        // Select by option ID when we have it (rename-safe), otherwise by name.
        ...(isDecrease && l.reason
          ? {
              [l.reason]: {
                select: reasonId ? { id: reasonId } : { name: reason },
              },
            }
          : {}),
        ...(isDecrease && isOther && l.reasonOther
          ? {
              [l.reasonOther]: {
                rich_text: [{ text: { content: reasonOther } }],
              },
            }
          : {}),
        // Description (optional note, Text column)
        ...(description && l.description
          ? {
              [l.description]: {
                rich_text: [{ text: { content: description } }],
              },
            }
          : {}),
        // Photos (Notion "Files & media" column)
        ...(photosEnabled && photoIds.length
          ? {
              [l.photos]: {
                files: photoIds.map((id, i) => ({
                  type: "file_upload",
                  file_upload: { id },
                  name: `photo-${i + 1}.jpg`,
                })),
              },
            }
          : {}),
      });
      logged = true;
    } catch (err) {
      console.error("ops-report: could not write history log", err);
    }
  }

  // 3. Roll up to the building.
  const buildingPercents = await Promise.all(
    buildingIds.map(async (id) => {
      const avg = await buildingAverage(id, {
        id: elevationId,
        percent: newPercent,
      });
      await updatePage(id, {
        [b.progress]: { number: avg / 100 },
        [b.completed]: { checkbox: avg === 100 },
        [b.lastReported]: { date: { start: now } },
      });
      return avg;
    }),
  );

  return NextResponse.json({
    ok: true,
    percent: newPercent,
    reportType: isAssignment ? "Assignment" : "Progress",
    buildingPercent: buildingPercents[0] ?? null,
    submittedBy: session.name,
    at: reportedAt,
    logged,
  });
}

export const dynamic = "force-dynamic";
