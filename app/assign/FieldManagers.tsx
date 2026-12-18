"use client";

import { useEffect, useMemo, useState } from "react";
import SearchSelect, { type Option } from "@/components/SearchSelect";

type Project = {
  id: string;
  name: string;
  status: string;
  fieldManagerIds: string[];
};
type Person = { id: string; name: string };

/**
 * "Assign field managers" box on the Assign tab (Project Managers / Business Transformation only).
 * 1. Search and pick a project.  2. Add Field Managers from a search box, or remove them with ×.
 * Each change saves straight to Notion (Project DB v2 → Field Manager2), which decides
 * which projects each Field Manager sees in the app.
 */
export default function FieldManagers({
  open = true,
  onToggle,
}: {
  open?: boolean;
  onToggle?: () => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<string | null>(null); // confirmation after Submit
  const [draft, setDraft] = useState<string[]>([]); // Field Managers picked, not submitted yet
  const [addKey, setAddKey] = useState(0); // resets the "Add a field manager" box after each pick

  useEffect(() => {
    fetch("/api/assign/projects", { cache: "no-store" })
      .then(async (res) => {
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || "Couldn't load projects.");
        setProjects(d.projects);
        setPeople(d.fieldManagers);
      })
      .catch((e) =>
        setError(e instanceof Error ? e.message : "Couldn't load projects."),
      )
      .finally(() => setLoading(false));
  }, []);

  const nameOf = (id: string) =>
    people.find((p) => p.id === id)?.name ?? "Unknown";
  const project = projects.find((p) => p.id === projectId) ?? null;
  const same = (a: string[], b: string[]) =>
    a.length === b.length && a.every((x) => b.includes(x));
  const changed = !!project && !same(draft, project.fieldManagerIds);

  // Project search: name, status on the right, who's on it in the middle
  const projectOptions: Option[] = useMemo(
    () =>
      projects.map((p) => ({
        id: p.id,
        label: p.name,
        tag: p.status,
        middle: p.fieldManagerIds.length
          ? p.fieldManagerIds.map(nameOf).join(", ")
          : "No field manager",
      })),
    [projects, people], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Field Managers not on this project yet
  const addOptions: Option[] = useMemo(
    () =>
      project
        ? people
            .filter((p) => !draft.includes(p.id))
            .map((p) => ({ id: p.id, label: p.name }))
        : [],
    [project, people, draft],
  );

  /** Submit: save the picked Field Managers for this project to Notion. */
  async function submit() {
    if (!project || !changed) return;
    const ids = draft;
    setSaving(true);
    setDone(null);
    setError(null);
    try {
      const res = await fetch("/api/assign/field-managers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: project.id, fieldManagerIds: ids }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't save.");
      setProjects((all) =>
        all.map((p) =>
          p.id === project.id ? { ...p, fieldManagerIds: ids } : p,
        ),
      );
      setDone(
        ids.length
          ? `Saved: ${project.name} → ${ids.map(nameOf).join(", ")}`
          : `Saved: ${project.name} has no field manager now`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="assign-box">
      <button
        type="button"
        className="assign-toggle"
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className="section-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <h2 className="page-title assign-title">Assign field managers</h2>
      </button>
      {open && (
        <>
          <div className="hint" style={{ marginTop: 0, marginBottom: 12 }}>
            Field Managers only see the projects they&apos;re assigned to. Pick
            a project, add or remove people, then tap Submit.
          </div>

          <label className="field">Project</label>
          <SearchSelect
            options={projectOptions}
            value={projectId}
            onChange={(id) => {
              setProjectId(id);
              setDraft(
                projects.find((p) => p.id === id)?.fieldManagerIds ?? [],
              );
              setDone(null);
              setError(null);
            }}
            placeholder={loading ? "Loading projects…" : "Search projects"}
            disabled={loading}
            emptyText="No project matches"
          />

          {project && (
            <div className="fm-box">
              <label className="field">Field managers on this project</label>
              {draft.length === 0 ? (
                <div className="hint" style={{ marginTop: 0 }}>
                  Nobody yet.
                </div>
              ) : (
                <ul className="fm-current">
                  {draft.map((id) => (
                    <li key={id} className="crew-row">
                      <span className="crew-name">
                        {nameOf(id)}
                        {!project.fieldManagerIds.includes(id) && (
                          <span className="crew-new-tag">new</span>
                        )}
                      </span>
                      <button
                        type="button"
                        className="row-remove"
                        onClick={() => {
                          setDraft((d) => d.filter((x) => x !== id));
                          setDone(null);
                        }}
                        disabled={saving}
                        aria-label={`Remove ${nameOf(id)}`}
                        title="Remove"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <label className="field fm-add-label">Add a field manager</label>
              <SearchSelect
                key={`${project.id}-${addKey}`}
                options={addOptions}
                value={null}
                onChange={(id) => {
                  if (!id) return;
                  setAddKey((k) => k + 1);
                  setDraft((d) => (d.includes(id) ? d : [...d, id]));
                  setDone(null);
                }}
                placeholder={
                  addOptions.length
                    ? "Search field managers"
                    : "Everyone is already on this project"
                }
                disabled={saving || addOptions.length === 0}
                emptyText="No field manager matches"
              />
              {project.fieldManagerIds.filter((id) => !draft.includes(id))
                .length > 0 && (
                <div className="hint">
                  Will be removed:{" "}
                  {project.fieldManagerIds
                    .filter((id) => !draft.includes(id))
                    .map(nameOf)
                    .join(", ")}
                </div>
              )}
              <div style={{ marginTop: 16 }}>
                <button
                  className="btn"
                  onClick={submit}
                  disabled={!changed || saving}
                >
                  {saving ? "Saving…" : "Submit field managers"}
                </button>
                {changed && !saving && (
                  <div className="hint photo-required">
                    Changes not submitted yet.
                  </div>
                )}
              </div>
            </div>
          )}

          {done && <div className="msg ok">{done}</div>}
          {error && <div className="msg err">{error}</div>}
          {!loading && people.length === 0 && (
            <div className="hint">
              No active Field Managers found. In Authorized Supervisors, their
              Role needs to include &quot;Field Manager&quot;.
            </div>
          )}
        </>
      )}
    </div>
  );
}
