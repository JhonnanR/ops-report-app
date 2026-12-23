import { redirect } from "next/navigation";
import { firstAllowedPath, getPermissions } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import Tracker from "./Tracker";

export const dynamic = "force-dynamic";

/** Report tab (Permissions: Report or All). */
export default async function Home() {
  const session = await getSession();
  if (!session) redirect("/login");
  const p = await getPermissions(session);
  const coOn = !!config.changeOrdersDb;
  if (!p.report) redirect(firstAllowedPath(p, coOn) ?? "/no-access");
  return (
    <Tracker
      supervisorName={session.name}
      canReport
      canManage={p.manager}
      canBizDev={p.sov}
      canAssign={p.assign}
      changeOrdersEnabled={p.changeOrders}
    />
  );
}
