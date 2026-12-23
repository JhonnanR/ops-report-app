import "server-only";
import propsJson from "./notion-props.json";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

export const config = {
  get notionToken() {
    return required("NOTION_TOKEN");
  },
  get sessionSecret() {
    return required("SESSION_SECRET");
  },
  get supervisorsDb() {
    return required("NOTION_SUPERVISORS_DB");
  },
  get projectsDb() {
    return required("NOTION_PROJECTS_DB");
  },
  get buildingsDb() {
    return required("NOTION_BUILDINGS_DB");
  },
  get elevationsDb() {
    return required("NOTION_ELEVATIONS_DB");
  },
  /** Elevation Progress Log DB. Optional: if not set, history is simply skipped. */
  get logDb(): string | null {
    return process.env.NOTION_LOG_DB || null;
  },
  /** Groups DB (crews who do the work). Optional: if not set, the Group dropdown is hidden. */
  get groupsDb(): string | null {
    return process.env.NOTION_GROUPS_DB || null;
  },
  /** App Reports DB (issues / change requests sent from the app). Optional: hides the form if not set. */
  get appReportsDb(): string | null {
    return process.env.NOTION_APP_REPORTS_DB || null;
  },
  /** Change Order DB. Optional: if not set, the Change orders tab is hidden. */
  get changeOrdersDb(): string | null {
    return process.env.NOTION_CHANGE_ORDERS_DB || null;
  },
  /** SOV DB (schedule of values lines). Optional: the BizDev tab explains it's not connected. */
  get sovDb(): string | null {
    return process.env.NOTION_SOV_DB || null;
  },
  get showTestElevations() {
    return process.env.SHOW_TEST_ELEVATIONS === "true";
  },
  get sessionHours() {
    const n = Number(process.env.SESSION_HOURS ?? "12");
    return Number.isFinite(n) && n > 0 ? n : 12;
  },
};

/**
 * Notion property keys, loaded from lib/notion-props.json.
 * After `npm run notion:ids` these are property IDs, which stay the same
 * when a column is renamed in Notion. (Names also work, as a fallback.)
 */
export const props = {
  supervisors: propsJson.supervisors,
  projects: propsJson.projects,
  buildings: propsJson.buildings,
  elevations: propsJson.elevations,
  log: propsJson.log,
  groups: propsJson.groups,
  appReports: propsJson.appReports,
  changeOrders: propsJson.changeOrders,
  sov: propsJson.sov,
};
