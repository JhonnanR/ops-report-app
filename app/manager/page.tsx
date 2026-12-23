import { redirect } from "next/navigation";
import { firstAllowedPath, getPermissions } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import ManagerView from "./ManagerView";

export const dynamic = "force-dynamic";

export default async function ManagerPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const p = await getPermissions(session);
  if (!p.manager)
    redirect(firstAllowedPath(p, !!config.changeOrdersDb) ?? "/no-access"); // Permissions: Manager View
  return (
    <ManagerView
      userName={session.name}
      changeOrdersEnabled={!!config.changeOrdersDb}
      canReport={p.report}
      canAssign={p.assign}
      canChangeOrders={!!config.changeOrdersDb && p.changeOrders}
    />
  );
}
