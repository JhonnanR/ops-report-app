"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import ReportIssue from "@/components/ReportIssue";
import SearchSelect, { type Option } from "@/components/SearchSelect";

type Project = { id: string; name: string; status: string };

const money = (n: number | null) =>
  n === null
    ? ""
    : n.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      });
const dayOnly = (d: string | null) => (d ? d.slice(0, 10) : "");

/** BizDev tab (Permissions: SOV or All): set a project's SOV date (SOV DB → Date). */
export default function BizDev({
  userName,
  canReport,
  canAssign,
  canChangeOrders,
  canManage,
  connected,
}: {
  userName: string;
  canReport: boolean;
  canAssign: boolean;
  canChangeOrders: boolean;
  canManage: boolean;
  connected: boolean; // NOTION_SOV_DB is set
}) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null); // SOV date saved in Notion
  const [date, setDate] = useState(""); // what's in the date box
  const [loading, setLoading] = useState<"projects" | "date" | null>(
    "projects",
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    fetch("/api/projects", { cache: "no-store" })
      .then(async (res) => {
        if (res.status === 401) return router.replace("/login");
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || "Couldn't load projects.");
        setProjects(d.projects ?? []);
      })
      .catch((e) =>
        setMessage({
          kind: "err",
          text: e instanceof Error ? e.message : "Couldn't load projects.",
        }),
      )
      .finally(() => setLoading(null));
  }, [router]);

  async function loadDate(pid: string) {
    setLoading("date");
    setMessage(null);
    setCurrent(null);
    setDate("");
    try {
      const res = await fetch(
        `/api/bizdev/sov?projectId=${encodeURIComponent(pid)}`,
        { cache: "no-store" },
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't load the SOV date.");
      setCurrent(dayOnly(d.date) || null);
      setDate(dayOnly(d.date));
    } catch (e) {
      setMessage({
        kind: "err",
        text: e instanceof Error ? e.message : "Couldn't load the SOV date.",
      });
    } finally {
      setLoading(null);
    }
  }

  const projectOptions: Option[] = useMemo(
    () => projects.map((p) => ({ id: p.id, label: p.name, tag: p.status })),
    [projects],
  );
  const projectName = projects.find((p) => p.id === projectId)?.name ?? "";
  const changed = (date || null) !== (current || null);
  const pretty = (d: string) =>
    new Date(`${d}T12:00:00`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });

  async function submit() {
    if (!projectId || !changed) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/bizdev/sov", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, date: date || null }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't save.");
      setCurrent(date || null);
      setMessage({
        kind: "ok",
        text: date
          ? `Saved: ${projectName} SOV date is ${pretty(date)}.`
          : `Cleared the SOV date for ${projectName}.`,
      });
    } catch (e) {
      setMessage({
        kind: "err",
        text: e instanceof Error ? e.message : "Couldn't save.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <main className="shell">
      <div className="topbar">
        <div className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/icon-192.png" alt="" width={32} height={32} />
          <h1>Ops Report</h1>
        </div>
        <div className="who">
          {userName} ·{" "}
          <button className="btn link" onClick={logout}>
            Sign out
          </button>
        </div>
      </div>

      <nav className="tabs">
        {canReport && (
          <Link className="tab" href="/">
            Report
          </Link>
        )}
        {canAssign && (
          <Link className="tab" href="/assign">
            Assign
          </Link>
        )}
        {canChangeOrders && (
          <Link className="tab" href="/change-orders">
            Change orders
          </Link>
        )}
        {canManage && (
          <Link className="tab" href="/manager">
            Manager view
          </Link>
        )}
        <span className="tab active">BizDev</span>
      </nav>

      {!connected ? (
        <div className="card">
          <h2 className="page-title assign-title">
            BizDev isn&apos;t connected yet
          </h2>
          <p>
            Add <code>NOTION_SOV_DB</code> (the SOV DB&apos;s ID) to{" "}
            <code>.env.local</code> and to Vercel → Environment Variables, then
            restart / redeploy.
          </p>
        </div>
      ) : (
        <div className="assign-box">
          <h2 className="page-title assign-title">SOV date</h2>
          <div className="hint" style={{ marginTop: 0, marginBottom: 12 }}>
            Pick a project, set its SOV date, then tap Submit. It saves to the
            SOV DB&apos;s Date column.
          </div>

          <label className="field">Project</label>
          <SearchSelect
            options={projectOptions}
            value={projectId}
            onChange={(id) => {
              setProjectId(id);
              if (id) loadDate(id);
              else {
                setCurrent(null);
                setDate("");
              }
            }}
            placeholder={
              loading === "projects" ? "Loading projects…" : "Search projects"
            }
            disabled={loading === "projects"}
            emptyText="No project matches"
          />

          {projectId && (
            <div style={{ marginTop: 14 }}>
              <label className="field" htmlFor="sov-date">
                SOV date
              </label>
              {loading === "date" ? (
                <div className="hint">Loading…</div>
              ) : (
                <>
                  <div className="sov-all-row">
                    <input
                      id="sov-date"
                      type="date"
                      className="sov-date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      disabled={saving}
                    />
                    {date && (
                      <button
                        type="button"
                        className="btn-tool"
                        onClick={() => setDate("")}
                        disabled={saving}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="hint">
                    {current
                      ? `Saved in Notion: ${pretty(current)}`
                      : "Not set yet."}
                  </div>
                  <div style={{ marginTop: 14 }}>
                    <button
                      className="btn"
                      onClick={submit}
                      disabled={saving || !changed}
                    >
                      {saving ? "Saving…" : "Submit"}
                    </button>
                    {changed && !saving && (
                      <div className="hint photo-required">
                        Change not submitted yet.
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          {message && (
            <div className={`msg ${message.kind}`}>{message.text}</div>
          )}
        </div>
      )}

      <ReportIssue page="Report" />
    </main>
  );
}
