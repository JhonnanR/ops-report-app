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
  if (!p.changeOrders || !config.changeOrdersDb)
    redirect(firstAllowedPath(p, false) ?? "/no-access");
  const q = await searchParams;
  const projectId = clean(q.project);
  return (
    <Tracker
      mode="changeOrder"
      supervisorName={session.name}
      canReport={p.report}
      canManage={p.manager}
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
