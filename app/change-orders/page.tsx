import { redirect } from "next/navigation";
import { firstAllowedPath, getPermissions } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import Tracker from "../Tracker";

export const dynamic = "force-dynamic";

const clean = (v: string | string[] | undefined) =>
  typeof v === "string" && /^[0-9a-f-]{32,36}$/i.test(v) ? v : undefined;

/** Change orders tab (Permissions: Change Orders, Report, Assign or All). */
export default async function ChangeOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const p = await getPermissions(session);
  if (!p.changeOrders) redirect(firstAllowedPath(p, false) ?? "/no-access");
  if (!config.changeOrdersDb) {
    // Allowed, but the app isn't connected to the Change Order DB yet: say so instead of hiding the tab.
    return (
      <main className="shell">
        <div className="card">
          <h1 style={{ marginTop: 0, color: "var(--brand)" }}>
            Change orders aren&apos;t connected yet
          </h1>
          <p>
            Add <code>NOTION_CHANGE_ORDERS_DB</code> (the Change Order DB&apos;s
            ID) to <code>.env.local</code> for local testing, and to Vercel →
            Settings → Environment Variables for the live app, then restart /
            redeploy.
          </p>
          <a
            className="btn"
            href="/"
            style={{ textAlign: "center", textDecoration: "none" }}
          >
            Back to the app
          </a>
        </div>
      </main>
    );
  }
  const q = await searchParams;
  const projectId = clean(q.project);
  return (
    <Tracker
      mode="changeOrder"
      supervisorName={session.name}
      canReport={p.report}
      canManage={p.manager}
      canBizDev={p.sov}
      canAssign={p.assign}
      changeOrdersEnabled
      initial={
        projectId
          ? {
              projectId,
              buildingId: clean(q.building),
              elevationId: clean(q.elevation),
            }
          : null
      }
    />
  );
}
