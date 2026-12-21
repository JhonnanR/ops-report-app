import { redirect } from "next/navigation";
import { canAssignCrews, isManager } from "@/lib/access";
import { config } from "@/lib/config";
import { getSession } from "@/lib/session";
import Tracker from "../Tracker";

export const dynamic = "force-dynamic";

const clean = (v: string | string[] | undefined) =>
  typeof v === "string" && /^[0-9a-f-]{32,36}$/i.test(v) ? v : undefined;

/** Change orders tab: Field Managers + managers create change orders for a project / building / elevation. */
export default async function ChangeOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canAssignCrews(session) || !config.changeOrdersDb) redirect("/");
  const q = await searchParams;
  const projectId = clean(q.project);
  return (
    <Tracker
      mode="changeOrder"
      supervisorName={session.name}
      canManage={isManager(session)}
      canAssign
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
