import { getSession } from "@/lib/session";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Signed in, but no Permissions set in Authorized Supervisors. */
export default async function NoAccess() {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <main className="shell">
      <div className="card">
        <h1 style={{ marginTop: 0, color: "var(--brand)" }}>No access yet</h1>
        <p>
          Hi {session.name}. Your account doesn&apos;t have any permissions yet. Ask the office to add them in
          Authorized Supervisors (Permissions).
        </p>
        <a className="btn" href="/login" style={{ textAlign: "center", textDecoration: "none" }}>
          Back to sign in
        </a>
      </div>
    </main>
  );
}
