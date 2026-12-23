import "server-only";
import { props } from "./config";
import { getPage, readRelationIds, readText, type NotionPage } from "./notion";
import type { Session } from "./session";

/**
 * Who sees which projects comes from Authorized Supervisors → "Project Access":
 * - "All"      → every project.
 * - "Assigned" (or empty) → only projects that link them in Project DB v2
 *   "Field Manager2" or "Project Manager 2".
 * Read from Notion each time (remembered ~2 min), so a change applies without signing out.
 */
export async function seesAllProjects(
  session: Pick<Session, "id"> | null | undefined,
): Promise<boolean> {
  if (!session?.id) return false;
  // Column from lib/notion-props.json → supervisors.projectAccess; falls back to its name.
  const key = (props.supervisors as { projectAccess?: string }).projectAccess || "Project Access";
  const me = await getPage(session.id).catch(() => null);
  return !!me && readText(me, key).trim().toLowerCase() === "all";
}

const norm = (id: string) => id.replace(/-/g, "").toLowerCase();

/**
 * The people assigned to a project: Project DB v2 "Field Manager2" and "Project Manager 2".
 * Both are relations to Authorized Supervisors, so we compare page ids (no name matching).
 */
export function assignedPeople(project: NotionPage): string[] {
  const ids: string[] = [];
  for (const key of [
    props.projects.fieldManagers,
    props.projects.projectManagers,
  ]) {
    if (key) ids.push(...readRelationIds(project, key).map(norm));
  }
  return ids;
}

/** Is this person linked to the project as its Field Manager or Project Manager? */
export function isAssigned(
  session: Pick<Session, "id">,
  project: NotionPage,
): boolean {
  const me = norm(session.id ?? "");
  return me !== "" && assignedPeople(project).includes(me);
}

/** Can this person open/report on this project? */
export async function canAccessProject(
  session: Session,
  projectId: string,
): Promise<boolean> {
  if (await seesAllProjects(session)) return true;
  const project = await getPage(projectId).catch(() => null);
  return !!project && isAssigned(session, project);
}

/** Can this person open/report on this building? (through its project) */
export async function canAccessBuilding(
  session: Session,
  buildingId: string,
): Promise<boolean> {
  if (await seesAllProjects(session)) return true;
  const building = await getPage(buildingId).catch(() => null);
  if (!building) return false;
  for (const pid of readRelationIds(building, props.buildings.project)) {
    if (await canAccessProject(session, pid)) return true;
  }
  return false;
}
