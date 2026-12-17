import "server-only";
import { isManager } from "./access";
import { props } from "./config";
import { getPage, readRelationIds, type NotionPage } from "./notion";
import type { Session } from "./session";

/**
 * Who sees which projects:
 * - Project Manager / Business Transformation (Role) → every project.
 * - Everyone else → only projects that link to them (Authorized Supervisors) in
 *   Project DB v2 "Field Manager2" or "Project Manager 2".
 */
export function seesAllProjects(session: Pick<Session, "role"> | null | undefined): boolean {
  return isManager(session);
}

const norm = (id: string) => id.replace(/-/g, "").toLowerCase();

/**
 * The people assigned to a project: Project DB v2 "Field Manager2" and "Project Manager 2".
 * Both are relations to Authorized Supervisors, so we compare page ids (no name matching).
 */
export function assignedPeople(project: NotionPage): string[] {
  const ids: string[] = [];
  for (const key of [props.projects.fieldManagers, props.projects.projectManagers]) {
    if (key) ids.push(...readRelationIds(project, key).map(norm));
  }
  return ids;
}

/** Is this person linked to the project as its Field Manager or Project Manager? */
export function isAssigned(session: Pick<Session, "id">, project: NotionPage): boolean {
  const me = norm(session.id ?? "");
  return me !== "" && assignedPeople(project).includes(me);
}

/** Can this person open/report on this project? */
export async function canAccessProject(session: Session, projectId: string): Promise<boolean> {
  if (seesAllProjects(session)) return true;
  const project = await getPage(projectId).catch(() => null);
  return !!project && isAssigned(session, project);
}

/** Can this person open/report on this building? (through its project) */
export async function canAccessBuilding(session: Session, buildingId: string): Promise<boolean> {
  if (seesAllProjects(session)) return true;
  const building = await getPage(buildingId).catch(() => null);
  if (!building) return false;
  for (const pid of readRelationIds(building, props.buildings.project)) {
    if (await canAccessProject(session, pid)) return true;
  }
  return false;
}
