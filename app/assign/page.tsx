import { redirect } from "next/navigation";
import { firstAllowedPath, getPermissions } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import Tracker from "../Tracker";

export const dynamic = "force-dynamic";

/**
 * Assign tab (Permissions: Assign or All): crews → elevations.
 * "Assign field managers" box: Assign + Project Access All.
 */
export default async function AssignPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const p = await getPermissions(session);
  const coOn = !!config.changeOrdersDb;
  if (!p.assign) redirect(firstAllowedPath(p, coOn) ?? "/no-access");
  return (
    <Tracker
      mode="assign"
      supervisorName={session.name}
      canReport={p.report}
      canManage={p.manager}
      canBizDev={p.sov}
      canAssign
      showFieldManagers={p.projectsAll}
      changeOrdersEnabled={p.changeOrders}
    />
  );
}
