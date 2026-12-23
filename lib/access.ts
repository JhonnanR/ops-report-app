/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import { props } from "./config";
import { getPage, readText } from "./notion";
import { getSession, type Session } from "./session";

/**
 * What each person can open comes from Authorized Supervisors → "Permissions" (multi-select):
 *   Report        → Report tab (progress)
 *   Assign        → Assign tab (crews → elevations)
 *   Manager View  → Manager view (and its Change Orders box)
 *   SOV           → SOV tab (coming soon)
 *   Change Orders → Change orders tab (optional option: Report or Assign also open it)
 *   All           → everything
 * Which PROJECTS they see is separate: "Project Access" (All / Assigned), see lib/assignments.ts.
 * Read from Notion as people use the app (remembered ~2 min), so changes apply without signing out.
 */
export type Permissions = {
  all: boolean;
  report: boolean;
  assign: boolean;
  manager: boolean;
  sov: boolean;
  changeOrders: boolean;
  projectsAll: boolean; // Project Access = All
};

const NONE: Permissions = {
  all: false,
  report: false,
  assign: false,
  manager: false,
  sov: false,
  changeOrders: false,
  projectsAll: false,
};

export async function getPermissions(session: Pick<Session, "id"> | null | undefined): Promise<Permissions> {
  if (!session?.id) return NONE;
  const me = await getPage(session.id).catch(() => null);
  if (!me) return NONE;
  const s = props.supervisors as { permissions?: string; projectAccess?: string };
  const p = me.properties;
  const permKey = s.permissions || "Permissions";
  const col = Object.values(p).find((x: any) => x?.id === permKey) ?? p[permKey];
  const names: string[] = col?.type === "multi_select" ? col.multi_select.map((o: { name: string }) => o.name) : [];
  const has = (n: string) => names.some((x) => x.trim().toLowerCase() === n);
  const all = has("all");
  const report = all || has("report");
  const assign = all || has("assign");
  return {
    all,
    report,
    assign,
    manager: all || has("manager view"),
    sov: all || has("sov"),
    changeOrders: all || has("change orders") || report || assign,
    projectsAll: readText(me, s.projectAccess || "Project Access").trim().toLowerCase() === "all",
  };
}

/** Signed in and allowed into the Manager view (Permissions: Manager View or All); otherwise null. */
export async function getManagerSession(): Promise<Session | null> {
  const session = await getSession();
  return session && (await getPermissions(session)).manager ? session : null;
}

/** Can assign crews to elevations (Permissions: Assign or All). */
export async function canAssignCrews(session: Pick<Session, "id"> | null | undefined): Promise<boolean> {
  return (await getPermissions(session)).assign;
}

/**
 * Can assign Field Managers to projects (Assign tab, bottom box):
 * Permissions Assign (or All) AND Project Access All, since it covers every project.
 */
export async function getFieldManagerAdminSession(): Promise<Session | null> {
  const session = await getSession();
  if (!session) return null;
  const p = await getPermissions(session);
  return p.assign && p.projectsAll ? session : null;
}

/** Where to send someone whose page they can't open: the first tab they're allowed to use. */
export function firstAllowedPath(p: Permissions, changeOrdersOn: boolean): string | null {
  if (p.report) return "/";
  if (p.manager) return "/manager";
  if (p.assign) return "/assign";
  if (p.changeOrders && changeOrdersOn !== false) return "/change-orders";
  if (p.sov) return "/bizdev";
  return null;
}
