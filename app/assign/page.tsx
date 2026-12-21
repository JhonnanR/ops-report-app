import { redirect } from "next/navigation";
import { canAssignCrews, isManager } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import Tracker from "../Tracker";

export const dynamic = "force-dynamic";

/** Assign tab: crews → elevations (Field Managers + managers), Field Managers → projects (managers only). */
export default async function AssignPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canAssignCrews(session)) redirect("/");
  const manager = isManager(session);
  return (
    <Tracker
      mode="assign"
      supervisorName={session.name}
      canManage={manager}
      canAssign
      showFieldManagers={manager}
      changeOrdersEnabled={!!config.changeOrdersDb}
    />
  );
}
