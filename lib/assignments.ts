import "server-only";
import { isManager } from "./access";
import { props } from "./config";
import { findProp, getPage, readRelationIds, type NotionPage } from "./notion";
import type { Session } from "./session";

/**
 * Who sees which projects:
 * - Project Manager / Business Transformation (Role) → every project.
 * - Everyone else → only projects whose "Field Manager" (Project DB v2) includes their name.
 *
 * A Field Manager option matches when it equals the person's full name or their first name
 * (case-insensitive). E.g. "William" matches "William Pérez"; "EJ" matches "EJ".
 */
export function seesAllProjects(session: Pick<Session, "role"> | null | undefined): boolean {
  return isManager(session);
}

const clean = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // é → e
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

/** The Field Manager names on a project page. */
export function fieldManagers(project: NotionPage): string[] {
  const p = findProp(project, props.projects.fieldManager);
  if (p?.type === "multi_select") return (p.multi_select ?? []).map((o: { name: string }) => o.name);
  if (p?.type === "select") return p.select?.name ? [p.select.name] : [];
  if (p?.type === "rich_text") return [(p.rich_text ?? []).map((t: { plain_text: string }) => t.plain_text).join("")];
  return [];
}

/** Does this person's name match one of the project's Field Managers? */
export function isAssigned(session: Pick<Session, "name">, project: NotionPage): boolean {
  const full = clean(session.name ?? "");
  if (!full) return false;
  const first = full.split(" ")[0];
  return fieldManagers(project).some((opt) => {
    const o = clean(opt);
    return o !== "" && (o === full || o === first || full.startsWith(o + " "));
  });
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
