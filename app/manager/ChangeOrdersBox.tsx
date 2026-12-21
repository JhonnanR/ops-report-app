"use client";

import { useEffect, useMemo, useState } from "react";
import { timeAgo } from "@/lib/timeAgo";

type ChangeOrder = {
  id: string;
  title: string;
  status: string;
  completed: boolean;
  projectId: string;
  project: string;
  building: string;
  elevations: string[];
  labor: number | null;
  time: number | null;
  materials: string;
  by: string;
  createdAt: string | null;
};

/** What a change order is for: one or more elevations, a whole building, or the whole project. */
const scopeOf = (co: { elevations: string[]; building: string }) =>
  co.elevations.length ? "Elevation" : co.building ? "Building" : "Project";

const STATUSES = [
  "Requested",
  "Pending Approval",
  "Approved",
  "Hold",
  "Not Approved",
  "Cancelled",
];

const statusClass = (s: string) =>
  `tag co-status co-${s.toLowerCase().replace(/[^a-z]+/g, "-")}`;

/**
 * "Change Orders" box in the Manager view: open change orders by project, with a box to tick
 * once the work is done. Done ones move to a darker "Done" list at the bottom (untick to move back).
 */
export default function ChangeOrdersBox() {
  const [open, setOpen] = useState(true);
  const [items, setItems] = useState<ChangeOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [canComplete, setCanComplete] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set()); // collapsed project groups (+ "done")
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    fetch("/api/change-orders/all", { cache: "no-store" })
      .then(async (res) => {
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || "Couldn't load change orders.");
        setItems(d.changeOrders ?? []);
        setEnabled(d.enabled !== false);
        setCanComplete(d.canComplete !== false);
      })
      .catch((e) =>
        setError(
          e instanceof Error ? e.message : "Couldn't load change orders.",
        ),
      )
      .finally(() => setLoading(false));
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const openItems = items.filter((x) => !x.completed);
  const doneItems = items.filter((x) => x.completed);
  // Open change orders grouped by project (newest project activity first)
  const groups = useMemo(() => {
    const out: { key: string; project: string; rows: ChangeOrder[] }[] = [];
    for (const co of openItems) {
      const key = co.projectId || "none";
      let g = out.find((x) => x.key === key);
      if (!g)
        out.push((g = { key, project: co.project || "No project", rows: [] }));
      g.rows.push(co);
    }
    return out;
  }, [openItems]);

  const allKeys = [...groups.map((g) => g.key), "done"];
  const anyOpen = allKeys.some((k) => !closed.has(k));
  const toggleGroup = (key: string) =>
    setClosed((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  /** Status dropdown: save the new status (put the old one back if it fails). */
  async function setStatus(co: ChangeOrder, status: string) {
    if (status === co.status) return;
    const before = co.status;
    setItems((list) =>
      list.map((x) => (x.id === co.id ? { ...x, status } : x)),
    );
    setBusy((s) => new Set(s).add(co.id));
    setError(null);
    try {
      const res = await fetch("/api/change-orders/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: co.id, status }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't save.");
    } catch (e) {
      setItems((list) =>
        list.map((x) => (x.id === co.id ? { ...x, status: before } : x)),
      );
      setError(
        `${co.title}: ${e instanceof Error ? e.message : "Couldn't save."}`,
      );
    } finally {
      setBusy((s) => {
        const n = new Set(s);
        n.delete(co.id);
        return n;
      });
    }
  }

  async function setDone(co: ChangeOrder, done: boolean) {
    setItems((list) =>
      list.map((x) => (x.id === co.id ? { ...x, completed: done } : x)),
    );
    setBusy((s) => new Set(s).add(co.id));
    setError(null);
    try {
      const res = await fetch("/api/change-orders/done", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: co.id, done }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't save.");
    } catch (e) {
      setItems((list) =>
        list.map((x) => (x.id === co.id ? { ...x, completed: !done } : x)),
      ); // put it back
      setError(
        `${co.title}: ${e instanceof Error ? e.message : "Couldn't save."}`,
      );
    } finally {
      setBusy((s) => {
        const n = new Set(s);
        n.delete(co.id);
        return n;
      });
    }
  }

  const row = (co: ChangeOrder) => {
    const where =
      [
        co.building +
          (co.building && !co.elevations.length ? " (whole building)" : ""),
        co.elevations.join(", "),
      ]
        .filter(Boolean)
        .join(" · ") || "Whole project";
    const details = [
      co.labor ? `${co.labor} workers` : "",
      co.time ? `${co.time} day${co.time === 1 ? "" : "s"}` : "",
      co.materials ? `Materials: ${co.materials}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <li key={co.id} className={`cob-row${co.completed ? " done" : ""}`}>
        <label
          className="cob-check"
          title={co.completed ? "Mark as not done" : "Mark as done"}
        >
          <input
            type="checkbox"
            checked={co.completed}
            onChange={(e) => setDone(co, e.target.checked)}
            disabled={!canComplete || busy.has(co.id)}
            aria-label={`Done: ${co.title}`}
          />
        </label>
        <div className="cob-main">
          <span className="cob-title">
            {co.completed ? "✓ " : ""}
            <span
              className={`tag co-scope co-scope-${scopeOf(co).toLowerCase()}`}
            >
              {scopeOf(co)}
            </span>{" "}
            {co.title || "Untitled"}
          </span>
          <span className="cob-sub">
            {co.completed ? `${co.project} · ` : ""}
            {where}
            {details ? ` · ${details}` : ""}
          </span>
          <span className="cob-sub">
            {co.by ? `${co.by} · ` : ""}
            {co.createdAt ? timeAgo(co.createdAt, now) : ""}
          </span>
        </div>
        <select
          className={`co-status-select ${statusClass(co.status).replace("tag co-status ", "")}`}
          value={STATUSES.includes(co.status) ? co.status : "Requested"}
          onChange={(e) => setStatus(co, e.target.value)}
          disabled={busy.has(co.id)}
          aria-label={`Status of ${co.title}`}
        >
          {STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </li>
    );
  };

  return (
    <section className="card">
      <button
        type="button"
        className="section-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span className="page-title">Change Orders</span>
        <span className="section-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>

      {open && (
        <>
          <div className="toolbar">
            {!loading && enabled && (
              <span className="chip">
                {openItems.length} open · {doneItems.length} done
              </span>
            )}
            <button
              type="button"
              className="btn-tool"
              onClick={() => setClosed(anyOpen ? new Set(allKeys) : new Set())}
              disabled={loading || items.length === 0}
            >
              {anyOpen ? "⊟ Collapse all" : "⊞ Expand all"}
            </button>
          </div>

          {error && <div className="msg err">{error}</div>}
          {!enabled && (
            <div className="hint">
              Change orders aren&apos;t set up yet (NOTION_CHANGE_ORDERS_DB is
              missing).
            </div>
          )}
          {enabled && !canComplete && (
            <div className="hint">
              Add a &quot;Completed&quot; checkbox to the Change Order DB to
              tick change orders off.
            </div>
          )}
          {loading && <div className="hint">Loading change orders…</div>}
          {!loading && enabled && openItems.length === 0 && (
            <div className="hint">No open change orders.</div>
          )}

          {groups.map((g) => (
            <div key={g.key} className="past-group">
              <button
                type="button"
                className="cob-group-head"
                onClick={() => toggleGroup(g.key)}
                aria-expanded={!closed.has(g.key)}
              >
                <span className="cob-caret" aria-hidden="true">
                  {closed.has(g.key) ? "▸" : "▾"}
                </span>
                <span className="past-project-name">{g.project}</span>
                <span className="chip">{g.rows.length} open</span>
              </button>
              {!closed.has(g.key) && (
                <ul className="cob-list">{g.rows.map(row)}</ul>
              )}
            </div>
          ))}

          {doneItems.length > 0 && (
            <div className="cob-done">
              <button
                type="button"
                className="cob-group-head"
                onClick={() => toggleGroup("done")}
                aria-expanded={!closed.has("done")}
              >
                <span className="cob-caret" aria-hidden="true">
                  {closed.has("done") ? "▸" : "▾"}
                </span>
                <span className="cob-done-title">✓ Done</span>
                <span className="chip">{doneItems.length}</span>
              </button>
              {!closed.has("done") && (
                <ul className="cob-list">{doneItems.map(row)}</ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
