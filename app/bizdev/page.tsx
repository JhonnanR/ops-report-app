import { redirect } from "next/navigation";
import { firstAllowedPath, getPermissions } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import BizDev from "./BizDev";

export const dynamic = "force-dynamic";

/** BizDev tab (Permissions: SOV or All): SOV dates. */
export default async function BizDevPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const p = await getPermissions(session);
  if (!p.sov) redirect(firstAllowedPath(p, !!config.changeOrdersDb) ?? "/no-access");
  return (
    <BizDev
      userName={session.name}
      canReport={p.report}
      canAssign={p.assign}
      canChangeOrders={p.changeOrders}
      canManage={p.manager}
      connected={!!config.sovDb}
    />
  );
}
