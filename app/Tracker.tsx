"use client";

import Delta from "@/components/Delta";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import PickList from "@/components/PickList";
import SearchSelect, { type Option } from "@/components/SearchSelect";
import ReportIssue from "@/components/ReportIssue";
import FieldManagers from "./assign/FieldManagers";
import { timeAgo } from "@/lib/timeAgo";
import {
  clearDraft,
  loadDraft,
  loadDraftPhotos,
  saveDraft,
  saveDraftPhotos,
  type Draft,
  clearPhoneData,
  flushOutbox,
  getJsonCached,
  loadList,
  newReportId,
  OfflineError,
  outboxAll,
  outboxDelete,
  outboxPut,
  saveList,
  sendReport,
  SignedOutError,
  storageNearlyFull,
  type OutboxItem,
  type ReportPayload,
} from "@/lib/offline";

type Project = {
  id: string;
  name: string;
  status: string;
  percent: number | null; // SQ-weighted average of its buildings
  included: number; // buildings counted (have SQ + elevations)
  total: number; // all buildings
  bldgTotal?: number; // buildings that have elevations
  notStarted?: number; // elevations still at 0%
};
type Building = {
  id: string;
  name: string;
  type: string;
  number: number | null;
  elevationCount: number;
  notStarted?: number; // elevations still at 0%
  sqCount: number; // elevations that have SQ (0 = using simple average)
  percent: number | null; // weighted by elevation SQ (or simple average if none have SQ)
};
type Elevation = {
  id: string;
  name: string;
  code: string;
  percent: number | null;
  submittedBy: string;
  lastEdited: string | null;
  groupId?: string | null; // first crew that last worked on it
  groupIds?: string[]; // all crews that last worked on it
};
type Group = {
  id: string;
  name: string;
  members: string;
  active: boolean;
  individual?: boolean;
};

const STEP = 5;
const LAST_GROUP_KEY = "ops-report:last-groups"; // remembers the crews picked last on this phone

/** "Person 1\nPerson 2, Person 3" → 3 */
const countNames = (text: string) =>
  text
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean).length;

const LAST_COUNTS_KEY = "ops-report:group-counts"; // last "How many" typed for each crew on this phone
function lastCounts(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_COUNTS_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function lastGroups(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_GROUP_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
const MAX_PHOTOS = 3;

type Photo = { key: string; blob: Blob; preview: string };

/** Shrink a phone photo before uploading (max 1600px, JPEG ~80%) so it uploads fast on site. */
async function compressImage(
  file: File,
  maxSide = 1600,
  quality = 0.8,
): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Could not read that photo."));
      i.src = url;
    });
    const scale = Math.min(
      1,
      maxSide / Math.max(img.naturalWidth, img.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (!blob) throw new Error("Could not process that photo.");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

type TodayReport = {
  id: string;
  elevationId: string | null;
  buildingId: string | null;
  projectId: string | null;
  project: string;
  building: string; // short, e.g. "B1"
  elevation: string; // code, e.g. "[A203-3]"
  from: number | null;
  to: number | null;
  at: string | null;
  pending?: boolean; // saved on the phone, waiting to send
  reportType?: string; // "Progress" or "Assignment"
};

/** Page IDs sometimes come with dashes, sometimes without. */
const norm = (id: string) => id.replace(/-/g, "");

/** Amenity = a building whose type isn't "Bldg Type N" / "Type N" (e.g. "Cabana", "Clubhouse"). */
const isAmenity = (type?: string | null) =>
  !!type && !/^(bldg\.?\s*)?type\b/i.test(type.trim());
/** Count bubble: grey "0/8 elev." until something's reported today, then green "✓ 2/8 elev.". Row shades dark when all are done. */
function countMark(
  done: number,
  total: number,
  unit: string,
): { mark?: string; markOn?: boolean; done?: boolean } {
  if (total <= 0) return {};
  const n = Math.min(done, total);
  return {
    mark: `${n > 0 ? "✓ " : ""}${n}/${total} ${unit}`,
    markOn: n > 0,
    done: n >= total,
  };
}

/** Local midnight today, as ISO (the "session" resets each day). */
function startOfToday(nowMs: number): string {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** "2:35 PM" */
const timeOf = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      })
    : "";

/** "9:42 AM" if today, otherwise "Oct 28, 9:42 AM" */
function savedAt(ms: number): string {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? timeOf(d.toISOString())
    : d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

type Reason = { id: string; name: string };
/** The reason whose name contains "Other" opens a text box. */
const isOtherReason = (name: string) => /other/i.test(name);

/** "Merdian Forty 54 - Bldg 1 - 1" → "Bldg 1 - 1" (used only if Bldg # is empty) */
function buildingLabel(name: string): string {
  const parts = name
    .split(/\s+-\s*|\s*-\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (parts.length > 1 ? parts.slice(1) : parts).join(" - ");
}

export default function Tracker({
  supervisorName,
  canReport = true,
  canBizDev = false,
  canManage = false,
  canAssign: canAssignCrews = false,
  mode = "report",
  showFieldManagers = false,
  changeOrdersEnabled = false,
  initial = null,
}: {
  supervisorName: string;
  canReport?: boolean; // Permissions: Report → Report tab
  canBizDev?: boolean; // Permissions: SOV → BizDev tab
  canManage?: boolean; // Permissions: Manager View → Manager view tab
  canAssign?: boolean; // Permissions: Assign → Assign tab
  mode?: "report" | "assign" | "changeOrder"; // Report tab, Assign tab or Change orders tab
  showFieldManagers?: boolean; // Assign tab: show "Assign field managers" (Assign + Project Access All)
  changeOrdersEnabled?: boolean; // Change Order DB is set up and allowed → show the tab
  initial?: {
    projectId?: string;
    buildingId?: string;
    elevationId?: string;
  } | null; // pre-picked (Report → "+ Change order")
}) {
  const assignMode = mode === "assign";
  const coMode = mode === "changeOrder";
  const formMode = assignMode || coMode; // not the Report tab: no %, photos or draft
  // Assign tab: each section opens/closes; "Collapse all" closes both
  const [crewsOpen, setCrewsOpen] = useState(true);
  const [fmOpen, setFmOpen] = useState(true);
  const anyOpen = crewsOpen || (showFieldManagers && fmOpen);
  const router = useRouter();

  const [projects, setProjects] = useState<Project[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [elevations, setElevations] = useState<Elevation[]>([]);

  const [projectId, setProjectId] = useState<string | null>(null);
  const [buildingId, setBuildingId] = useState<string | null>(null);
  const [elevationId, setElevationId] = useState<string>("");

  // percent = the value we save; pctText = what's shown in the box while typing
  const [percent, setPercent] = useState<number>(0);
  const [pctText, setPctText] = useState<string>("0");

  const [loading, setLoading] = useState<
    "projects" | "buildings" | "elevations" | null
  >("projects");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  // ---------- Offline ----------
  const [online, setOnline] = useState(true);
  const [listsFrom, setListsFrom] = useState<number | null>(null); // showing lists saved at this time
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [sendState, setSendState] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [storageFull, setStorageFull] = useState(false);

  /** A list came from the phone's saved copy (no signal) → show the "No signal" banner. */
  const noteCached = (at: number | null) => {
    if (at !== null)
      setListsFrom((prev) => (prev === null ? at : Math.min(prev, at)));
  };
  const showError = (e: unknown) => {
    if (e instanceof SignedOutError) {
      window.location.href = "/login";
      return;
    }
    setMessage({
      kind: "err",
      text: e instanceof Error ? e.message : "Something went wrong.",
    });
  };

  // Ticks every minute so "x minutes ago" stays current.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Today's reports by this supervisor (resets at local midnight).
  const [today, setToday] = useState<TodayReport[]>([]);
  const [todayOpen, setTodayOpen] = useState(true); // Changes Today open/closed
  const dayKey = new Date(now).toDateString(); // changes at midnight → reload
  const loadToday = useCallback(async () => {
    const r = await getJsonCached<{ reports: TodayReport[] }>(
      `/api/today?since=${encodeURIComponent(startOfToday(Date.now()))}`,
      `today:${new Date().toDateString()}`,
    );
    setToday(r.data.reports);
  }, []);
  useEffect(() => {
    loadToday().catch(() => {});
  }, [dayKey, loadToday]);

  // Reports waiting on this phone show in Changes Today too (marked "Waiting").
  const todayAll = useMemo(() => {
    const start = Date.parse(startOfToday(now));
    const pending: TodayReport[] = outbox
      .filter((o) => Date.parse(o.createdAt) >= start)
      .map((o) => ({
        id: o.id,
        elevationId: o.elevationId,
        buildingId: o.buildingId,
        projectId: o.projectId,
        project: o.project,
        building: o.building,
        elevation: o.elevation,
        from: o.from,
        to: o.percent,
        at: o.createdAt,
        pending: true,
        reportType: o.reportType ?? "Progress",
      }));
    return [...pending, ...today].sort((a, z) =>
      (z.at ?? "").localeCompare(a.at ?? ""),
    );
  }, [outbox, today, now]);

  // Elevations reported today → darkened in the list.
  const doneToday = useMemo(
    () =>
      new Set(
        todayAll
          .map((r) => (r.elevationId ? norm(r.elevationId) : ""))
          .filter(Boolean),
      ),
    [todayAll],
  );
  // Buildings: which elevations in each one were reported today → "✓ 2/8" on the building.
  const doneByBuilding = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const r of todayAll) {
      if (!r.buildingId || !r.elevationId) continue;
      const key = norm(r.buildingId);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(norm(r.elevationId));
    }
    return map;
  }, [todayAll]);
  // Projects: which buildings have a report today → "✓ 3/9 bldg." on the project.
  const doneByProject = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const r of todayAll) {
      if (!r.projectId || !r.buildingId) continue;
      const key = norm(r.projectId);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(norm(r.buildingId));
    }
    return map;
  }, [todayAll]);

  // Bottom list: every report today, grouped by project → building (newest first).
  // The newest report for each elevation is highlighted; earlier ones are dimmed.
  type TodayItem = TodayReport & { latest: boolean };
  const todayGroups = useMemo(() => {
    const seen = new Set<string>();
    const groups: {
      key: string;
      project: string;
      buildings: { key: string; building: string; items: TodayItem[] }[];
    }[] = [];
    for (const r of todayAll) {
      const elevKey = r.elevationId ? norm(r.elevationId) : r.id;
      const latest = !seen.has(elevKey);
      seen.add(elevKey);

      const pKey = r.projectId ? norm(r.projectId) : r.project;
      let g = groups.find((x) => x.key === pKey);
      if (!g)
        groups.push((g = { key: pKey, project: r.project, buildings: [] }));

      const bKey = r.buildingId ? norm(r.buildingId) : r.building || "—";
      let bg = g.buildings.find((x) => x.key === bKey);
      if (!bg)
        g.buildings.push(
          (bg = { key: bKey, building: r.building || "Other", items: [] }),
        );

      bg.items.push({ ...r, latest });
    }
    return groups;
  }, [todayAll]);

  // Each step appears only after the one before it is done; scroll it into view on phones.
  const buildingCard = useRef<HTMLDivElement>(null);
  const elevationCard = useRef<HTMLDivElement>(null);
  const completionCard = useRef<HTMLDivElement>(null);
  const reveal = (el: HTMLDivElement | null) =>
    setTimeout(
      () => el?.scrollIntoView({ behavior: "smooth", block: "start" }),
      50,
    );
  useEffect(() => {
    if (projectId) reveal(buildingCard.current);
  }, [projectId]);
  // Elevations: scroll to the list once it has loaded (same as project → building).
  const elevationsLoading = loading === "elevations";
  useEffect(() => {
    if (buildingId && !elevationsLoading) reveal(elevationCard.current);
  }, [buildingId, elevationsLoading]);
  useEffect(() => {
    if (elevationId) reveal(completionCard.current);
  }, [elevationId]);

  const elevation = elevations.find((e) => e.id === elevationId) ?? null;
  const project = projects.find((p) => p.id === projectId) ?? null;
  // What's saved right now. Going below it needs a reason.
  const current = elevation?.percent ?? 0;

  // Reason for lowering a percentage. The list comes from the "Reason" Select column in Notion.
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [reasonChoice, setReasonChoice] = useState(""); // option name
  const [reasonOther, setReasonOther] = useState("");
  const [description, setDescription] = useState(""); // optional note with the report

  // Group (crew) who did the work. The list comes from the Groups DB in Notion.
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsEnabled, setGroupsEnabled] = useState(false);
  // Worked by: one search box for crews and people. Picked ones are listed in two parts: Crews and Individual workers.
  const [crewSlots, setCrewSlots] = useState<string[]>([]); // picked from the Groups DB (crews and individuals)
  const [people, setPeople] = useState<string[]>([]); // people typed in that aren't on the list
  const [newCrews, setNewCrews] = useState<{ name: string; count: string }[]>(
    [],
  ); // crews typed in that aren't on the list
  const [counts, setCounts] = useState<Record<string, string>>({}); // "How many" for each crew picked
  const [crewQuery, setCrewQuery] = useState(""); // what's typed in the search box
  const [crewOpen, setCrewOpen] = useState(false); // search list showing
  const groupName = (id?: string | null) =>
    id ? (groups.find((g) => g.id === norm(id))?.name ?? "") : "";
  const activeGroups = groups.filter((g) => g.active);
  const groupIds = useMemo(
    () => [...new Set(crewSlots.filter(Boolean))],
    [crewSlots],
  );
  const extraPeople = people
    .map((p) => p.trim())
    .filter(Boolean)
    .join(", ");
  const isIndividual = (id: string) =>
    groups.find((g) => g.id === id)?.individual === true;
  /** "(Int.) Juan Perez" → "Juan Perez" */
  const cleanName = (name: string) => name.replace(/^\s*\(int\.?\)\s*/i, "");
  /** How many people for one crew: always 1 for a single person, otherwise what was typed (0 = not filled in). */
  const countFor = (id: string) =>
    isIndividual(id) ? 1 : Math.max(0, parseInt(counts[id] ?? "", 10) || 0);
  const newCrewCount = (c: { count: string }) =>
    Math.max(0, parseInt(c.count, 10) || 0);
  // Every crew needs its "How many" filled in (single people are 1 automatically)
  const countsOk =
    groupIds.every((id) => countFor(id) > 0) &&
    newCrews.every((c) => newCrewCount(c) > 0);
  // Total people = "How many" of each crew + 1 per individual (worked out, not typed)
  const crewSize = useMemo(
    () =>
      groupIds.reduce((n, id) => n + countFor(id), 0) +
      newCrews.reduce((n, c) => n + newCrewCount(c), 0) +
      countNames(extraPeople),
    [groupIds, extraPeople, counts, groups, newCrews], // eslint-disable-line react-hooks/exhaustive-deps
  );
  function setCountsFor(ids: string[], saved?: Record<string, string>) {
    const remembered = lastCounts();
    const next: Record<string, string> = {};
    for (const id of ids) next[id] = saved?.[id] ?? remembered[id] ?? "";
    setCounts(next);
  }
  const crewIds = groupIds.filter((id) => !isIndividual(id));
  const personIds = groupIds.filter((id) => isIndividual(id));
  // Search results: crews and people not picked yet, matching what's typed
  const crewMatches = useMemo(() => {
    const q = crewQuery.trim().toLowerCase();
    const list = activeGroups.filter(
      (g) =>
        !groupIds.includes(g.id) &&
        (!q ||
          cleanName(g.name).toLowerCase().includes(q) ||
          g.name.toLowerCase().includes(q)),
    );
    return {
      crews: list.filter((g) => !g.individual),
      people: list.filter((g) => g.individual),
    };
  }, [crewQuery, activeGroups, groupIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const typed = crewQuery.trim();
  const typedTaken =
    !typed ||
    groups.some(
      (g) => cleanName(g.name).toLowerCase() === typed.toLowerCase(),
    ) ||
    newCrews.some((c) => c.name.toLowerCase() === typed.toLowerCase()) ||
    people.some((p) => p.toLowerCase() === typed.toLowerCase());
  function pickGroup(id: string) {
    setCrewSlots((l) => (l.includes(id) ? l : [...l, id]));
    setCounts((c) =>
      c[id]
        ? c
        : { ...c, [id]: isIndividual(id) ? "1" : (lastCounts()[id] ?? "") },
    );
    setCrewQuery("");
    setCrewOpen(false);
  }
  function addNew(kind: "crew" | "person") {
    if (typedTaken) return;
    if (kind === "crew") setNewCrews((l) => [...l, { name: typed, count: "" }]);
    else setPeople((l) => [...l, typed]);
    setCrewQuery("");
    setCrewOpen(false);
  }
  const removeGroup = (id: string) =>
    setCrewSlots((l) => l.filter((x) => x !== id));
  const removePerson = (i: number) =>
    setPeople((l) => l.filter((_, k) => k !== i));
  const removeNewCrew = (i: number) =>
    setNewCrews((l) => l.filter((_, k) => k !== i));
  const toSlots = (ids: string[]) => ids;
  const toPeople = (text: string) =>
    text
      .split(/[,\n]/)
      .map((x) => x.trim())
      .filter(Boolean);

  // Photos for this save (at least 1, up to 3)
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);

  function clearPhotos() {
    setPhotos((list) => {
      list.forEach((p) => URL.revokeObjectURL(p.preview));
      return [];
    });
  }

  async function addPhotos(files: FileList | null) {
    if (!files || files.length === 0) return;
    setPhotoBusy(true);
    try {
      const room = MAX_PHOTOS - photos.length;
      const picked = Array.from(files).slice(0, Math.max(0, room));
      const added: Photo[] = [];
      for (const f of picked) {
        const blob = await compressImage(f);
        added.push({
          key: `${Date.now()}-${Math.random()}`,
          blob,
          preview: URL.createObjectURL(blob),
        });
      }
      setPhotos((list) => [...list, ...added].slice(0, MAX_PHOTOS));
    } catch (e) {
      setMessage({
        kind: "err",
        text: e instanceof Error ? e.message : "Could not add that photo.",
      });
    } finally {
      setPhotoBusy(false);
    }
  }

  function removePhoto(key: string) {
    setPhotos((list) => {
      const p = list.find((x) => x.key === key);
      if (p) URL.revokeObjectURL(p.preview);
      return list.filter((x) => x.key !== key);
    });
  }

  useEffect(() => {
    getJsonCached<{ reasons: Reason[] }>("/api/reasons", "reasons")
      .then((r) => setReasons(r.data.reasons))
      .catch(() => {});
    getJsonCached<{ groups: Group[]; enabled: boolean }>(
      "/api/groups",
      "groups",
    )
      .then((r) => {
        setGroups(r.data.groups);
        setGroupsEnabled(r.data.enabled);
      })
      .catch(() => {});
  }, []);

  function setPct(n: number) {
    const v = Math.min(100, Math.max(0, Math.round(n)));
    setPercent(v);
    setPctText(String(v));
  }

  const loadProjects = useCallback(async () => {
    const r = await getJsonCached<{ projects: Project[] }>(
      "/api/projects",
      "projects",
    );
    setProjects(r.data.projects);
    if (r.cachedAt === null) setListsFrom(null);
    noteCached(r.cachedAt);
  }, []);

  /** While online, save every building's elevation list too, so they can be opened with no signal. */
  const prefetchElevations = useCallback(async (list: Building[]) => {
    for (const b of list) {
      const key = `elevations:${b.id}`;
      const saved = loadList(key);
      if (saved && Date.now() - saved.at < 30 * 60_000) continue; // saved in the last 30 min
      try {
        const r = await getJsonCached(
          `/api/elevations?buildingId=${b.id}`,
          key,
        );
        if (r.cachedAt !== null) return; // lost signal: stop
      } catch {
        return;
      }
    }
  }, []);

  const loadBuildings = useCallback(
    async (pid: string) => {
      const r = await getJsonCached<{ buildings: Building[] }>(
        `/api/buildings?projectId=${pid}`,
        `buildings:${pid}`,
      );
      setBuildings(r.data.buildings);
      noteCached(r.cachedAt);
      if (r.cachedAt === null)
        prefetchElevations(r.data.buildings).catch(() => {});
      return r.data.buildings;
    },
    [prefetchElevations],
  );

  const loadElevations = useCallback(async (bid: string) => {
    const r = await getJsonCached<{ elevations: Elevation[] }>(
      `/api/elevations?buildingId=${bid}`,
      `elevations:${bid}`,
    );
    setElevations(r.data.elevations);
    noteCached(r.cachedAt);
    return r.data.elevations;
  }, []);

  // ---------- Draft: keep the report being filled in, even if the iPad reloads the app ----------
  // While restoring, the saved draft lives here; each step below puts its part back once its list loads.
  const restoring = useRef<Draft | null>(null);
  useEffect(() => {
    if (coMode && initial?.projectId) {
      // Opened from Report → "+ Change order for this elevation": pick the same project / building / elevation
      restoring.current = {
        projectId: initial.projectId,
        buildingId: initial.buildingId ?? null,
        elevationId: initial.elevationId ?? "",
        percent: 0,
        pctText: "0",
        reasonChoice: "",
        reasonOther: "",
        description: "",
        groupIds: [],
        extraPeople: "",
        crewSize: "",
        crewSizeTouched: false,
        savedAt: Date.now(),
      };
      return;
    }
    restoring.current = formMode ? null : loadDraft(); // the draft belongs to the Report tab
  }, []);

  // 1. Projects
  useEffect(() => {
    loadProjects()
      .catch(showError)
      .finally(() => setLoading(null));
  }, [loadProjects]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draft: once projects are loaded, pick the saved project again.
  useEffect(() => {
    const d = restoring.current;
    if (!d || projectId || projects.length === 0) return;
    if (projects.some((p) => p.id === d.projectId)) setProjectId(d.projectId);
    else {
      restoring.current = null;
      clearDraft();
    }
  }, [projects]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. Buildings for the chosen project
  useEffect(() => {
    setBuildings([]);
    setBuildingId(null);
    if (!projectId) return;
    setLoading("buildings");
    loadBuildings(projectId)
      .then((list) => {
        // Draft: pick the saved building again
        const d = restoring.current;
        if (!d || d.projectId !== projectId) return;
        if (d.buildingId && list.some((b) => b.id === d.buildingId))
          setBuildingId(d.buildingId);
        else restoring.current = null;
      })
      .catch(showError)
      .finally(() => setLoading(null));
  }, [projectId, loadBuildings]); // eslint-disable-line react-hooks/exhaustive-deps

  // 3. Elevations for the chosen building
  useEffect(() => {
    setElevations([]);
    setElevationId("");
    if (!buildingId) return;
    setLoading("elevations");
    loadElevations(buildingId)
      .then((list) => {
        // Draft: pick the saved elevation again
        const d = restoring.current;
        if (!d || d.buildingId !== buildingId) return;
        if (d.elevationId && list.some((e) => e.id === d.elevationId))
          setElevationId(d.elevationId);
        else restoring.current = null;
      })
      .catch(showError)
      .finally(() => setLoading(null));
  }, [buildingId, loadElevations]); // eslint-disable-line react-hooks/exhaustive-deps

  // Start at the elevation's current value, with no reason picked.
  useEffect(() => {
    // Draft: put back what was filled in (%, reason, description, group, photos).
    const d = restoring.current;
    if (coMode && d && elevation && d.elevationId === elevation.id) {
      restoring.current = null; // opened from Report → "+ Change order": picks are back, fill crews below
    } else if (d && elevation && d.elevationId === elevation.id) {
      restoring.current = null;
      setPercent(d.percent);
      setPctText(d.pctText);
      setReasonChoice(d.reasonChoice);
      setReasonOther(d.reasonOther);
      setDescription(d.description);
      setCrewSlots(toSlots((d.groupIds ?? []).filter(Boolean)));
      setCountsFor((d.groupIds ?? []).filter(Boolean), d.groupCounts);
      setPeople(toPeople(d.extraPeople ?? ""));
      setNewCrews(d.newCrews ?? []);
      loadDraftPhotos().then((blobs) => {
        if (blobs.length === 0) return;
        setPhotos(
          blobs.slice(0, MAX_PHOTOS).map((blob, i) => ({
            key: `draft-${Date.now()}-${i}`,
            blob,
            preview: URL.createObjectURL(blob),
          })),
        );
      });
      setMessage({ kind: "ok", text: "Picked up where you left off." });
      return;
    }
    const start = elevation?.percent ?? 0;
    setPercent(start);
    setPctText(String(start));
    setReasonChoice("");
    setReasonOther("");
    setDescription("");
    clearPhotos();
    // Crews: the ones already on this elevation (last assignment / report), otherwise the last ones
    // picked on this phone. Change orders: only the elevation's crews (empty for a building/project).
    const onElevation = (
      elevation?.groupIds ?? (elevation?.groupId ? [elevation.groupId] : [])
    ).map(norm);
    const startCrews = onElevation.length
      ? onElevation
      : coMode
        ? []
        : lastGroups();
    setCrewsFromElevation(coMode && onElevation.length > 0);
    setCrewSlots(toSlots(startCrews));
    setCountsFor(startCrews);
    setPeople([]);
    setNewCrews([]);
    setCrewQuery("");
  }, [elevation?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draft: save everything as it's filled in (a few lines of text on the phone; photos separately).
  useEffect(() => {
    if (formMode) return; // only the Report tab keeps a draft
    if (restoring.current) return; // don't overwrite the draft while it's being put back
    if (!projectId) return;
    saveDraft({
      projectId,
      buildingId,
      elevationId,
      percent,
      pctText,
      reasonChoice,
      reasonOther,
      description,
      groupIds,
      groupCounts: counts,
      extraPeople,
      newCrews,
      crewSize: String(crewSize),
      crewSizeTouched: false,
    });
  }, [
    projectId,
    buildingId,
    elevationId,
    percent,
    pctText,
    reasonChoice,
    reasonOther,
    description,
    groupIds,
    counts,
    extraPeople,
    newCrews,
  ]);
  useEffect(() => {
    if (formMode || restoring.current) return;
    saveDraftPhotos(photos.map((p) => p.blob)).catch(() => {});
  }, [photos]);

  /** Reload everything shown (after reports were sent, or the connection came back). */
  const refreshAll = useCallback(async () => {
    await Promise.all([
      loadProjects(),
      projectId ? loadBuildings(projectId) : null,
      buildingId ? loadElevations(buildingId) : null,
      loadToday(),
    ]);
  }, [
    loadProjects,
    loadBuildings,
    loadElevations,
    loadToday,
    projectId,
    buildingId,
  ]);

  /** Show a saved report on this phone right away (new %, ✓ marks), and keep it in the saved list. */
  function applyLocally(
    elevId: string,
    bid: string | null,
    pct: number,
    gids?: string[],
  ) {
    const update = (e: Elevation) =>
      e.id === elevId
        ? {
            ...e,
            percent: pct,
            submittedBy: supervisorName,
            lastEdited: new Date().toISOString(),
            groupIds: gids && gids.length ? gids : e.groupIds,
            groupId: gids && gids.length ? gids[0] : e.groupId || null,
          }
        : e;
    setElevations((list) => list.map(update));
    if (bid) {
      const key = `elevations:${bid}`;
      const saved = loadList<{ elevations: Elevation[] }>(key);
      if (saved)
        saveList(key, { elevations: saved.data.elevations.map(update) });
    }
  }

  // ---------- Outbox: send waiting reports ----------
  const flushing = useRef(false);
  const reloadOutbox = useCallback(async () => {
    setOutbox(await outboxAll());
    setStorageFull(await storageNearlyFull());
  }, []);

  const flush = useCallback(async () => {
    if (flushing.current) return;
    const items = await outboxAll();
    setOutbox(items);
    const waiting = items.filter((i) => i.status === "waiting").length;
    if (waiting === 0 || !navigator.onLine) return;
    flushing.current = true;
    setSendState({ done: 0, total: waiting });
    try {
      const r = await flushOutbox((done, total) =>
        setSendState({ done, total }),
      );
      setSignedOut(r.stopped === "signed-out");
      if (r.sent > 0) {
        setMessage({
          kind: "ok",
          text: `Sent ${r.sent} waiting report${r.sent === 1 ? "" : "s"}.`,
        });
        await refreshAll().catch(() => {});
      }
    } finally {
      flushing.current = false;
      setSendState(null);
      await reloadOutbox();
    }
  }, [refreshAll, reloadOutbox]);

  // Send when the app opens, when the signal comes back, when the app is reopened, and every 30 s.
  useEffect(() => {
    setOnline(navigator.onLine);
    const goOnline = () => {
      setOnline(true);
      flush();
      refreshAll().catch(() => {});
    };
    const goOffline = () => setOnline(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") flush();
    };
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", onVisible);
    const t = setInterval(flush, 30_000);
    flush();
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(t);
    };
  }, [flush, refreshAll]);

  async function retryFailed(item: OutboxItem) {
    await outboxPut({ ...item, status: "waiting", error: undefined });
    await flush();
  }

  async function discardFailed(item: OutboxItem) {
    if (!window.confirm("Discard this report? It won't be saved.")) return;
    await outboxDelete(item.id);
    await reloadOutbox();
    refreshAll().catch(() => {});
  }

  const projectOptions: Option[] = useMemo(
    () =>
      projects
        // Assign tab: only projects that still have elevations at 0%
        .filter((p) => !assignMode || (p.notStarted ?? 0) > 0)
        .map((p) => ({
          id: p.id,
          label: p.name,
          tag:
            p.percent !== null ? `${p.percent}% completed` : "No progress yet",
          ...countMark(
            doneByProject.get(norm(p.id))?.size ?? 0,
            p.bldgTotal ?? p.total,
            "bldg.",
          ),
        })),
    [projects, doneByProject, assignMode],
  );
  const buildingOptions: Option[] = useMemo(
    () =>
      buildings
        .filter((b) => !assignMode || (b.notStarted ?? 0) > 0)
        .map((b) => ({
          id: b.id,
          // Amenities (Cabana, Clubhouse…) show their type as the name; regular buildings show "B1" + type bubble.
          label: isAmenity(b.type)
            ? b.type.trim()
            : b.number !== null
              ? `B${b.number}`
              : buildingLabel(b.name),
          middle:
            b.type && !isAmenity(b.type)
              ? b.type.replace(/^bldg\s+/i, "")
              : undefined,
          tag: b.percent !== null ? `${b.percent}% completed` : "No elevations",
          ...countMark(
            doneByBuilding.get(norm(b.id))?.size ?? 0,
            b.elevationCount,
            "elev.",
          ),
        })),
    [buildings, doneByBuilding, assignMode],
  );
  const elevationOptions: Option[] = useMemo(
    () =>
      elevations
        .filter((e) => !assignMode || (e.percent ?? 0) <= 0)
        .map((e) => ({
          id: e.id,
          label: e.code || e.name,
          // crews that last worked on it: "Group A" or "Group A +1"
          middle: (() => {
            const names = (e.groupIds ?? (e.groupId ? [e.groupId] : []))
              .map(groupName)
              .filter(Boolean);
            return names.length
              ? names.length > 1
                ? `${names[0]} +${names.length - 1}`
                : names[0]
              : undefined;
          })(),
          tag: `Currently ${e.percent ?? 0}%`,
          done: doneToday.has(norm(e.id)),
        })),
    [elevations, doneToday, groups, assignMode], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const isDecrease = elevation !== null && pctText !== "" && percent < current;
  const chosenReason = reasons.find((r) => r.name === reasonChoice) ?? null;
  const reasonText = isOtherReason(reasonChoice)
    ? reasonOther.trim()
      ? `${reasonChoice}: ${reasonOther.trim()}`
      : ""
    : reasonChoice;
  const reasonOk = !isDecrease || reasonText !== "";
  const photosOk = photos.length > 0; // every progress report needs a photo
  // At least one crew or extra person (once crews are set up in Notion)
  const peopleOk =
    !groupsEnabled ||
    groupIds.length > 0 ||
    newCrews.length > 0 ||
    countNames(extraPeople) > 0;
  const groupOk = peopleOk;
  // Assignment: record the crews on the elevation without changing progress (no photo needed)
  const canAssign =
    elevation !== null && peopleOk && countsOk && !saving && !photoBusy;
  const canSave =
    elevation !== null &&
    pctText !== "" &&
    percent > 0 && // 0% isn't a report: crews before work starts go on the Assign tab
    percent !== current &&
    reasonOk &&
    photosOk &&
    groupOk &&
    countsOk &&
    !saving &&
    !photoBusy;

  // ---------- Change orders tab ----------
  const [crewsFromElevation, setCrewsFromElevation] = useState(false); // crews pre-filled from the elevation
  type ChangeOrder = {
    id: string;
    title: string;
    status: string;
    buildingIds: string[];
    elevationIds: string[];
    labor: number | null;
    time: number | null;
    materials: string;
    createdAt: string | null;
  };
  const [coTitle, setCoTitle] = useState("");
  const [coTime, setCoTime] = useState("");
  const [coMaterials, setCoMaterials] = useState("");
  const [coNotes, setCoNotes] = useState("");
  const [changeOrders, setChangeOrders] = useState<ChangeOrder[]>([]);
  const [coLoading, setCoLoading] = useState(false);
  const loadChangeOrders = useCallback(async (pid: string) => {
    setCoLoading(true);
    try {
      const res = await fetch(
        `/api/change-orders?projectId=${encodeURIComponent(pid)}`,
        { cache: "no-store" },
      );
      const d = await res.json().catch(() => ({}));
      if (res.ok) setChangeOrders(d.changeOrders ?? []);
    } catch {
      /* no signal: keep what's shown */
    } finally {
      setCoLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!coMode) return;
    setChangeOrders([]);
    if (projectId) loadChangeOrders(projectId);
  }, [coMode, projectId, loadChangeOrders]);
  const canSubmitCo =
    coMode && !!projectId && coTitle.trim() !== "" && countsOk && !saving;
  // What the change order is for: one elevation, a whole building, or the whole project
  const coScope = (() => {
    const proj = projects.find((p) => p.id === projectId)?.name ?? "";
    const b = buildings.find((x) => x.id === buildingId);
    const bName = b
      ? b.number !== null
        ? `B${b.number}`
        : buildingLabel(b.name)
      : "";
    if (elevation)
      return {
        kind: "Elevation",
        text: [bName, elevation.code || elevation.name]
          .filter(Boolean)
          .join(" · "),
      };
    if (b) return { kind: "Building", text: `${bName} (whole building)` };
    return { kind: "Project", text: `${proj} (whole project)` };
  })();

  async function submitChangeOrder() {
    if (!projectId || !canSubmitCo) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/change-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          buildingId: buildingId || undefined,
          elevationIds: elevation ? [elevation.id] : [],
          title: coTitle.trim(),
          time: coTime.trim() === "" ? null : Number(coTime),
          materials: coMaterials.trim() || undefined,
          notes: coNotes.trim() || undefined,
          groupIds,
          groupCounts: Object.fromEntries(
            groupIds.map((id) => [id, countFor(id)]),
          ),
          extraPeople: extraPeople.trim() || undefined,
          newCrews: newCrews.map((c) => ({
            name: c.name,
            count: newCrewCount(c),
          })),
          crewSize: crewSize > 0 ? crewSize : null,
        }),
      });
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      const d = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(d.error || "Couldn't save the change order.");
      setMessage({
        kind: "ok",
        text: `Change order submitted for ${coScope.kind.toLowerCase()} (${coScope.text}): ${coTitle.trim()} · Requested`,
      });
      setCoTitle("");
      setCoTime("");
      setCoMaterials("");
      setCoNotes("");
      setPeople([]);
      setNewCrews([]);
      loadChangeOrders(projectId);
    } catch (e) {
      setMessage({
        kind: "err",
        text:
          typeof navigator !== "undefined" && navigator.onLine === false
            ? "No signal. Change orders need a connection to submit. Try again when you're back online."
            : e instanceof Error
              ? e.message
              : "Couldn't save the change order.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function save(mode: "Progress" | "Assignment" = "Progress") {
    const assignment = mode === "Assignment";
    if (!elevation || (assignment ? !canAssign : !canSave)) return;
    setSaving(true);
    setMessage(null);

    const payload: ReportPayload = {
      reportId: newReportId(),
      changedAt: new Date().toISOString(),
      elevationId: elevation.id,
      percent: assignment ? current : percent,
      photos: photos.map((p) => p.blob),
      description: description.trim() || undefined,
      groupIds,
      groupCounts: Object.fromEntries(groupIds.map((id) => [id, countFor(id)])),
      extraPeople: extraPeople.trim() || undefined,
      newCrews: newCrews.map((c) => ({ name: c.name, count: newCrewCount(c) })),
      crewSize: crewSize > 0 ? crewSize : null,
      reportType: mode,
      ...(!assignment && isDecrease
        ? {
            reason: reasonChoice,
            reasonId: chosenReason?.id || undefined,
            reasonOther: isOtherReason(reasonChoice)
              ? reasonOther.trim()
              : undefined,
          }
        : {}),
    };
    const label = elevation.code || elevation.name;
    try {
      if (groupIds.length)
        localStorage.setItem(LAST_GROUP_KEY, JSON.stringify(groupIds));
      // Remember each crew's "How many" for next time on this phone
      localStorage.setItem(
        LAST_COUNTS_KEY,
        JSON.stringify({
          ...lastCounts(),
          ...Object.fromEntries(
            groupIds.map((id) => [id, String(countFor(id))]),
          ),
        }),
      );
    } catch {
      /* ignore */
    }
    const clearForm = () => {
      setReasonChoice("");
      setReasonOther("");
      setDescription("");
      setPeople([]);
      setNewCrews([]);
      clearPhotos();
    };
    const crewsText = [
      ...groupIds.map(groupName).filter(Boolean),
      ...newCrews.map((c) => c.name),
      ...(extraPeople.trim() ? [extraPeople.trim()] : []),
    ].join(", ");

    /** No signal (or signed out): keep the report on this phone and send it later. */
    async function keepForLater(why: "offline" | "signed-out") {
      const opt = buildingOptions.find((o) => o.id === buildingId);
      await outboxPut({
        id: payload.reportId,
        createdAt: payload.changedAt,
        elevationId: payload.elevationId,
        percent: payload.percent,
        from: current,
        reason: payload.reason,
        reasonId: payload.reasonId,
        reasonOther: payload.reasonOther,
        description: payload.description,
        groupIds: payload.groupIds,
        groupCounts: payload.groupCounts,
        extraPeople: payload.extraPeople,
        newCrews: payload.newCrews,
        crewSize: payload.crewSize,
        reportType: payload.reportType,
        photos: payload.photos,
        project: project?.name ?? "",
        projectId: projectId,
        building: opt?.label ?? "",
        buildingId: buildingId,
        elevation: label,
        status: "waiting",
      });
      applyLocally(
        payload.elevationId,
        buildingId,
        payload.percent,
        payload.groupIds,
      );
      await reloadOutbox();
      clearForm();
      if (why === "signed-out") setSignedOut(true);
      setMessage({
        kind: "ok",
        text:
          why === "offline"
            ? `No signal: ${label} (${assignment ? "assignment" : `${percent}%`}) is saved on this phone and will send automatically when you're back online.`
            : `Your sign-in expired: ${label} (${assignment ? "assignment" : `${percent}%`}) is saved on this phone and will send after you sign in again.`,
      });
    }

    try {
      await sendReport(payload);
      applyLocally(
        payload.elevationId,
        buildingId,
        payload.percent,
        payload.groupIds,
      );
      // Refresh project % and building % (keeps the current selection).
      await Promise.all([
        loadProjects(),
        projectId ? loadBuildings(projectId) : null,
        loadToday(),
      ]).catch(() => {});
      setMessage({
        kind: "ok",
        text: assignment
          ? `Assignment saved: ${label} · ${crewsText}`
          : `Saved: ${label} is now ${percent}%.`,
      });
      clearForm();
    } catch (e) {
      try {
        if (e instanceof OfflineError) await keepForLater("offline");
        else if (e instanceof SignedOutError) await keepForLater("signed-out");
        else
          setMessage({
            kind: "err",
            text: e instanceof Error ? e.message : "Save failed.",
          });
      } catch {
        setMessage({
          kind: "err",
          text: "No signal, and this report couldn't be saved on the phone. Try again.",
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    const waiting = (await outboxAll()).length;
    if (
      waiting > 0 &&
      !window.confirm(
        `${waiting} report${waiting === 1 ? " hasn't" : "s haven't"} been sent yet. ` +
          "Signing out deletes them from this phone. Sign out anyway?",
      )
    ) {
      return;
    }
    await clearPhoneData();
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
    router.refresh();
  }

  const waitingReports = outbox.filter((o) => o.status === "waiting");
  const failedReports = outbox.filter((o) => o.status === "failed");

  return (
    <main className="shell">
      <div className="topbar">
        <div className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/icon-192.png" alt="" width={32} height={32} />
          <h1>Ops Report</h1>
        </div>
        <div className="who">
          {supervisorName} ·{" "}
          <button className="btn link" onClick={logout}>
            Sign out
          </button>
        </div>
      </div>

      {[canReport, canAssignCrews, changeOrdersEnabled, canManage].filter(
        Boolean,
      ).length > 1 && (
        <nav className="tabs">
          {canReport &&
            (mode === "report" ? (
              <span className="tab active">Report</span>
            ) : (
              <Link className="tab" href="/">
                Report
              </Link>
            ))}
          {canAssignCrews &&
            (assignMode ? (
              <span className="tab active">Assign</span>
            ) : (
              <Link className="tab" href="/assign">
                Assign
              </Link>
            ))}
          {changeOrdersEnabled &&
            (coMode ? (
              <span className="tab active">Change orders</span>
            ) : (
              <Link className="tab" href="/change-orders">
                Change orders
              </Link>
            ))}
          {canManage && (
            <Link className="tab" href="/manager">
              Manager view
            </Link>
          )}
          {canBizDev && (
            <Link className="tab" href="/bizdev">
              BizDev
            </Link>
          )}
        </nav>
      )}

      {/* ---------- No signal ---------- */}
      {(!online || listsFrom !== null) && (
        <div className="offline-banner">
          <strong>No signal.</strong>{" "}
          {listsFrom !== null
            ? `Showing lists saved ${savedAt(listsFrom)}. `
            : "Showing saved lists. "}
          Reports you save will send automatically when you&apos;re back online.
        </div>
      )}

      {/* ---------- Reports waiting on this phone ---------- */}
      {(waitingReports.length > 0 || failedReports.length > 0) && (
        <div className="card outbox">
          {waitingReports.length > 0 && (
            <div className="outbox-head">
              <span className="outbox-title">
                📤 {waitingReports.length} report
                {waitingReports.length === 1 ? "" : "s"} waiting to send
              </span>
              <button
                type="button"
                className="btn-tool"
                onClick={() => flush()}
                disabled={!!sendState || !online}
              >
                {sendState
                  ? `Sending ${Math.min(sendState.done + 1, sendState.total)} of ${sendState.total}…`
                  : "Send now"}
              </button>
            </div>
          )}
          {signedOut && (
            <div className="hint outbox-warn">
              Your sign-in expired. <a href="/login">Sign in again</a> to send
              them.
            </div>
          )}
          {storageFull && (
            <div className="hint outbox-warn">
              This phone is almost out of space for waiting reports. Send them
              as soon as you have signal.
            </div>
          )}
          {failedReports.map((f) => (
            <div key={f.id} className="outbox-failed">
              <div>
                <strong>
                  {f.building ? `${f.building} - ` : ""}
                  {f.elevation}
                </strong>{" "}
                {f.from}% → {f.percent}% <Delta from={f.from} to={f.percent} />
                <div className="hint">Couldn&apos;t send: {f.error}</div>
              </div>
              <div className="outbox-actions">
                <button
                  type="button"
                  className="btn-tool"
                  onClick={() => retryFailed(f)}
                  disabled={!online}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className="btn-tool"
                  onClick={() => discardFailed(f)}
                >
                  Discard
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {assignMode && (
        <>
          <div className="toolbar toolbar-end">
            <button
              type="button"
              className="btn-tool"
              onClick={() => {
                const next = !anyOpen; // all closed → open all; otherwise close all
                setCrewsOpen(next);
                setFmOpen(next);
              }}
            >
              {anyOpen ? "⊟ Collapse all" : "⊞ Expand all"}
            </button>
          </div>
        </>
      )}
      {/* Assign tab: the crew steps sit inside one box; Report tab: no box (display: contents) */}
      <div className={assignMode ? "assign-box" : "no-box"}>
        {assignMode && (
          <button
            type="button"
            className="assign-toggle"
            onClick={() => setCrewsOpen((o) => !o)}
            aria-expanded={crewsOpen}
          >
            <span className="section-caret" aria-hidden="true">
              {crewsOpen ? "▾" : "▸"}
            </span>
            <h2 className="page-title assign-title">
              Assign crews to elevations
            </h2>
          </button>
        )}
        {(!assignMode || crewsOpen) && (
          <>
            <div className="card">
              <label className="field">
                <span className="step">1</span>Project
              </label>
              <SearchSelect
                options={projectOptions}
                value={projectId}
                onChange={(id) => {
                  setMessage(null);
                  setProjectId(id);
                }}
                placeholder={
                  loading === "projects"
                    ? "Loading projects…"
                    : "Search projects"
                }
                disabled={loading === "projects"}
                emptyText="No project matches"
              />
              {assignMode &&
                loading !== "projects" &&
                projects.length > 0 &&
                projectOptions.length === 0 && (
                  <div className="hint">
                    No projects with elevations still at 0%.
                  </div>
                )}
              {loading !== "projects" && projects.length === 0 && (
                <div className="hint">
                  No projects assigned to you yet. Ask your PM to add you to a
                  project as Field Manager.
                </div>
              )}
            </div>

            {projectId && (
              <div className="card" ref={buildingCard}>
                <label className="field">
                  <span className="step">2</span>Building
                  {coMode && <span className="optional"> (optional)</span>}
                </label>
                <PickList
                  options={buildingOptions}
                  value={buildingId}
                  onChange={(id) => {
                    setMessage(null);
                    setBuildingId(id);
                  }}
                  loading={loading === "buildings"}
                  loadingText="Loading buildings…"
                  emptyText="No buildings linked to this project"
                />
              </div>
            )}

            {buildingId && (
              <div className="card" ref={elevationCard}>
                <label className="field">
                  <span className="step">3</span>Elevation
                  {coMode && <span className="optional"> (optional)</span>}
                </label>
                <PickList
                  options={elevationOptions}
                  value={elevationId || null}
                  onChange={(id) => {
                    setMessage(null);
                    setElevationId(id);
                  }}
                  loading={loading === "elevations"}
                  loadingText="Loading elevations…"
                  emptyText="No elevations for this building"
                />
                {elevation &&
                  (elevation.submittedBy || elevation.lastEdited) && (
                    <div className="hint">
                      {elevation.submittedBy
                        ? `Last reported by ${elevation.submittedBy}`
                        : "Last edited"}
                      {elevation.lastEdited
                        ? ` · ${timeAgo(elevation.lastEdited, now)}`
                        : ""}
                    </div>
                  )}
              </div>
            )}

            {(coMode ? !!projectId : !!elevation) && (
              <div className="card" ref={completionCard}>
                {coMode ? (
                  <label className="field">
                    <span className="step">4</span>Change order
                  </label>
                ) : assignMode ? (
                  <label className="field">
                    <span className="step">4</span>Assign crews
                  </label>
                ) : (
                  <label className="field" htmlFor="pct">
                    <span className="step">4</span>Completion
                  </label>
                )}
                {!formMode && (
                  <div className="pct-row">
                    <div className="range-wrap">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={STEP}
                        value={percent}
                        onChange={(e) => setPct(Number(e.target.value))}
                        disabled={!elevation}
                        aria-label="Completion percent slider"
                      />
                      <div className="ticks" aria-hidden="true">
                        {[
                          0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65,
                          70, 75, 80, 85, 90, 95, 100,
                        ].map((n) => (
                          <span
                            key={n}
                            className={n % 20 ? "minor" : ""}
                            style={{ left: `${n}%` }}
                          >
                            {n % 20 ? "" : n}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="pct-input">
                      <input
                        id="pct"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        value={pctText}
                        disabled={!elevation}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => {
                          // digits only, no leading zeros, max 100
                          let raw = e.target.value
                            .replace(/\D/g, "")
                            .replace(/^0+(?=\d)/, "");
                          if (raw !== "" && Number(raw) > 100) raw = "100";
                          setPctText(raw);
                          setPercent(raw === "" ? current : Number(raw));
                        }}
                        onBlur={() =>
                          setPct(pctText === "" ? current : percent)
                        }
                        onKeyDown={(e) => {
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setPct(percent + STEP);
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setPct(percent - STEP);
                          }
                        }}
                      />
                      <span className="pct-sign">%</span>
                      <div className="pct-steppers">
                        <button
                          type="button"
                          aria-label="Increase 5%"
                          disabled={!elevation || percent >= 100}
                          onClick={() => setPct(percent + STEP)}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          aria-label="Decrease 5%"
                          disabled={!elevation || percent <= 0}
                          onClick={() => setPct(percent - STEP)}
                        >
                          ▼
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {/* Preview of the change before saving: "40% → 50% +10%" */}
                {!formMode &&
                  elevation &&
                  pctText !== "" &&
                  percent !== current && (
                    <div className="pct-preview">
                      {current}% → <strong>{percent}%</strong>{" "}
                      <Delta from={current} to={percent} />
                    </div>
                  )}
                {!formMode && elevation && percent === 0 && (
                  <div className="hint photo-required">
                    Reports start above 0%. To put crews on an elevation before
                    work starts, use the Assign tab.
                  </div>
                )}
                {elevation &&
                  (elevation.submittedBy || elevation.lastEdited) && (
                    <div className="hint">
                      {elevation.submittedBy
                        ? `Last reported by ${elevation.submittedBy}`
                        : "Last edited"}
                      {elevation.lastEdited
                        ? ` · ${timeAgo(elevation.lastEdited, now)}`
                        : ""}
                    </div>
                  )}

                {!formMode && isDecrease && (
                  <div className="reason-box">
                    <div className="reason-title">
                      Lowering from {current}% to {percent}%. Why?
                    </div>
                    <div
                      className="reason-list"
                      role="radiogroup"
                      aria-label="Reason for lowering"
                    >
                      {reasons.map((r) => (
                        <label
                          key={r.id || r.name}
                          className={`reason-opt${reasonChoice === r.name ? " on" : ""}`}
                        >
                          <input
                            type="radio"
                            name="down-reason"
                            value={r.name}
                            checked={reasonChoice === r.name}
                            onChange={() => setReasonChoice(r.name)}
                          />
                          {r.name}
                        </label>
                      ))}
                    </div>
                    {isOtherReason(reasonChoice) && (
                      <input
                        type="text"
                        className="reason-other"
                        placeholder="Describe the reason"
                        maxLength={200}
                        value={reasonOther}
                        onChange={(e) => setReasonOther(e.target.value)}
                        autoFocus
                      />
                    )}
                    {!reasonOk && (
                      <div className="hint">Pick a reason to save.</div>
                    )}
                  </div>
                )}

                {!formMode && elevation && (
                  <div className="photos">
                    <div className="photos-head">
                      <span className="photos-title">Photos (at least 1)</span>
                    </div>
                    <div className="photo-row">
                      {photos.map((p) => (
                        <div key={p.key} className="photo-thumb">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={p.preview} alt="" />
                          <button
                            type="button"
                            aria-label="Remove photo"
                            onClick={() => removePhoto(p.key)}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                      {photos.length < MAX_PHOTOS && (
                        <label
                          className={`photo-add${photoBusy ? " busy" : ""}`}
                        >
                          <input
                            type="file"
                            accept="image/*"
                            multiple
                            onChange={(e) => {
                              addPhotos(e.target.files);
                              e.target.value = "";
                            }}
                            disabled={photoBusy || saving}
                          />
                          <span>{photoBusy ? "…" : "📷"}</span>
                          <small>{photoBusy ? "Adding" : "Add photo"}</small>
                        </label>
                      )}
                      {photos.length >= MAX_PHOTOS && (
                        <div className="photo-max">
                          Max {MAX_PHOTOS} photos added
                        </div>
                      )}
                    </div>
                    {!photosOk && (
                      <div className="hint photo-required">
                        Add at least 1 photo to save this report.
                      </div>
                    )}
                  </div>
                )}
                {coMode && (
                  <div className="co-fields">
                    <div className="co-scope-line">
                      <span
                        className={`tag co-scope co-scope-${coScope.kind.toLowerCase()}`}
                      >
                        {coScope.kind}
                      </span>
                      <span className="co-scope-text">{coScope.text}</span>
                    </div>
                    <div className="hint" style={{ marginTop: 4 }}>
                      {elevation
                        ? "This change order is for one elevation. Clear the elevation above to make it for the building or project."
                        : "Pick a building and elevation above to make it for one elevation."}
                    </div>
                    <label className="field crew-sub" htmlFor="co-title">
                      What&apos;s the change?
                    </label>
                    <input
                      id="co-title"
                      type="text"
                      value={coTitle}
                      onChange={(e) => setCoTitle(e.target.value)}
                      placeholder="Add trim around north windows"
                      maxLength={200}
                      disabled={saving}
                    />
                    <label className="field crew-sub" htmlFor="co-time">
                      Time <span className="optional">(days)</span>
                    </label>
                    <input
                      id="co-time"
                      type="text"
                      inputMode="decimal"
                      className="co-time"
                      value={coTime}
                      onChange={(e) =>
                        setCoTime(
                          e.target.value.replace(/[^\d.]/g, "").slice(0, 5),
                        )
                      }
                      placeholder="1"
                      disabled={saving}
                    />
                    <label className="field crew-sub" htmlFor="co-materials">
                      Materials{" "}
                      <span className="optional">(if any are needed)</span>
                    </label>
                    <input
                      id="co-materials"
                      type="text"
                      value={coMaterials}
                      onChange={(e) => setCoMaterials(e.target.value)}
                      placeholder="2 boxes trim, 1 tube caulk"
                      maxLength={500}
                      disabled={saving}
                    />
                  </div>
                )}
                {groupsEnabled && (
                  <div className="group-box">
                    <label className="field" htmlFor="crew-search">
                      {coMode ? (
                        <>
                          Crews <span className="optional">(optional)</span>
                        </>
                      ) : (
                        "Worked by"
                      )}
                    </label>
                    {coMode && crewsFromElevation && (
                      <div
                        className="hint"
                        style={{ marginTop: 0, marginBottom: 6 }}
                      >
                        Filled in from the crews already on this elevation.
                        Change them if needed.
                      </div>
                    )}

                    {/* One search box for crews and people: type to find one, or add a new name */}
                    <div className="combo crew-search">
                      <input
                        id="crew-search"
                        type="text"
                        value={crewQuery}
                        onChange={(e) => {
                          setCrewQuery(e.target.value);
                          setCrewOpen(true);
                        }}
                        onFocus={() => setCrewOpen(true)}
                        onBlur={() => setTimeout(() => setCrewOpen(false), 150)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setCrewOpen(false);
                          if (e.key === "Enter") {
                            e.preventDefault();
                            const first =
                              crewMatches.crews[0] ?? crewMatches.people[0];
                            if (typed && first) pickGroup(first.id);
                          }
                        }}
                        placeholder="Search or add a crew / person…"
                        autoComplete="off"
                        disabled={saving}
                        maxLength={80}
                      />
                      {crewOpen && (
                        <ul className="combo-list crew-list" role="listbox">
                          {crewMatches.crews.length > 0 && (
                            <li className="crew-list-head">Crews</li>
                          )}
                          {crewMatches.crews.map((g) => (
                            <li
                              key={g.id}
                              role="option"
                              aria-selected={false}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                pickGroup(g.id);
                              }}
                            >
                              <span>{g.name}</span>
                              <span className="crew-badge crew">Crew</span>
                            </li>
                          ))}
                          {crewMatches.people.length > 0 && (
                            <li className="crew-list-head">
                              Individual workers
                            </li>
                          )}
                          {crewMatches.people.map((g) => (
                            <li
                              key={g.id}
                              role="option"
                              aria-selected={false}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                pickGroup(g.id);
                              }}
                            >
                              <span>{cleanName(g.name)}</span>
                              <span className="crew-badge person">Person</span>
                            </li>
                          ))}
                          {!typedTaken && (
                            <>
                              <li className="crew-list-head">
                                Not on the list?
                              </li>
                              <li
                                className="crew-new"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  addNew("crew");
                                }}
                              >
                                <span>
                                  + Add &ldquo;{typed}&rdquo; as a new crew
                                </span>
                              </li>
                              <li
                                className="crew-new"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  addNew("person");
                                }}
                              >
                                <span>
                                  + Add &ldquo;{typed}&rdquo; as a new person
                                </span>
                              </li>
                            </>
                          )}
                          {crewMatches.crews.length +
                            crewMatches.people.length ===
                            0 &&
                            typedTaken && (
                              <li className="combo-empty">
                                {typed
                                  ? "Already added."
                                  : "Nothing left to pick."}
                              </li>
                            )}
                        </ul>
                      )}
                    </div>

                    {/* ---- Crews picked: each needs "How many" ---- */}
                    {(crewIds.length > 0 || newCrews.length > 0) && (
                      <div className="crew-section">
                        <div className="crew-section-head">
                          <span className="crew-badge crew">Crews</span>
                          <span className="crew-head-count"># of workers</span>
                        </div>
                        {crewIds.map((id) => (
                          <div key={id} className="crew-row">
                            <span className="crew-name">{groupName(id)}</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              className={`crew-count${countFor(id) === 0 ? " missing" : ""}`}
                              value={counts[id] ?? ""}
                              onChange={(e) =>
                                setCounts((c) => ({
                                  ...c,
                                  [id]: e.target.value
                                    .replace(/\D/g, "")
                                    .slice(0, 3),
                                }))
                              }
                              placeholder="#"
                              disabled={saving}
                              aria-label={`How many people in ${groupName(id)}`}
                            />
                            <button
                              type="button"
                              className="row-remove"
                              onClick={() => removeGroup(id)}
                              disabled={saving}
                              aria-label="Remove crew"
                              title="Remove"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                        {newCrews.map((c, i) => (
                          <div key={`n${i}`} className="crew-row">
                            <span className="crew-name">
                              {c.name} <span className="crew-new-tag">new</span>
                            </span>
                            <input
                              type="text"
                              inputMode="numeric"
                              className={`crew-count${newCrewCount(c) === 0 ? " missing" : ""}`}
                              value={c.count}
                              onChange={(e) => {
                                const v = e.target.value
                                  .replace(/\D/g, "")
                                  .slice(0, 3);
                                setNewCrews((l) =>
                                  l.map((x, k) =>
                                    k === i ? { ...x, count: v } : x,
                                  ),
                                );
                              }}
                              placeholder="#"
                              disabled={saving}
                              aria-label={`How many people in ${c.name}`}
                            />
                            <button
                              type="button"
                              className="row-remove"
                              onClick={() => removeNewCrew(i)}
                              disabled={saving}
                              aria-label="Remove crew"
                              title="Remove"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* ---- Individual workers picked: 1 person each ---- */}
                    {(personIds.length > 0 || people.length > 0) && (
                      <div className="crew-section">
                        <div className="crew-section-head">
                          <span className="crew-badge person">
                            Individual workers
                          </span>
                          <span className="crew-section-note">
                            1 person each
                          </span>
                        </div>
                        {personIds.map((id) => (
                          <div key={id} className="crew-row">
                            <span className="crew-name">
                              {cleanName(groupName(id))}
                            </span>
                            <button
                              type="button"
                              className="row-remove"
                              onClick={() => removeGroup(id)}
                              disabled={saving}
                              aria-label="Remove person"
                              title="Remove"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                        {people.map((name, i) => (
                          <div key={`p${i}`} className="crew-row">
                            <span className="crew-name">
                              {name} <span className="crew-new-tag">new</span>
                            </span>
                            <button
                              type="button"
                              className="row-remove"
                              onClick={() => removePerson(i)}
                              disabled={saving}
                              aria-label="Remove person"
                              title="Remove"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="crew-size-line">
                      Total people: <strong>{crewSize}</strong>
                    </div>
                    {!coMode && !peopleOk && (
                      <div className="hint photo-required">
                        Pick a crew or an individual worker.
                      </div>
                    )}
                    {peopleOk && !countsOk && (
                      <div className="hint photo-required">
                        Enter the # of workers for each crew.
                      </div>
                    )}
                  </div>
                )}
                {!formMode && elevation && (
                  <div className="description-box">
                    <label className="field" htmlFor="report-description">
                      Description <span className="optional">(optional)</span>
                    </label>
                    <textarea
                      id="report-description"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      maxLength={1000}
                      rows={3}
                      placeholder="Notes about this report…"
                      disabled={saving}
                    />
                  </div>
                )}
                {coMode && (
                  <div className="description-box">
                    <label className="field" htmlFor="co-notes">
                      Notes <span className="optional">(optional)</span>
                    </label>
                    <textarea
                      id="co-notes"
                      value={coNotes}
                      onChange={(e) => setCoNotes(e.target.value)}
                      maxLength={1500}
                      rows={3}
                      placeholder="Anything else the PM should know…"
                      disabled={saving}
                    />
                  </div>
                )}
                {!coMode && !assignMode && elevation && changeOrdersEnabled && (
                  <a
                    className="co-shortcut"
                    href={`/change-orders?project=${projectId}${buildingId ? `&building=${buildingId}` : ""}&elevation=${elevation.id}`}
                  >
                    + Change order for this elevation
                  </a>
                )}
                <div style={{ marginTop: 16 }}>
                  {coMode ? (
                    <>
                      <button
                        className="btn"
                        onClick={submitChangeOrder}
                        disabled={!canSubmitCo}
                      >
                        {saving ? "Saving…" : "Submit change order"}
                      </button>
                      <div className="hint">
                        Saves as Requested. Crews are optional.
                      </div>
                    </>
                  ) : assignMode ? (
                    <>
                      <button
                        className="btn"
                        onClick={() => save("Assignment")}
                        disabled={!canAssign}
                      >
                        {saving ? "Saving…" : "Submit assignment"}
                      </button>
                      <div className="hint">
                        Records which crews are on this elevation. Progress
                        doesn&apos;t change and no photo is needed.
                      </div>
                    </>
                  ) : (
                    <button
                      className="btn"
                      onClick={() => save("Progress")}
                      disabled={!canSave}
                    >
                      {saving
                        ? photos.length
                          ? "Uploading photos…"
                          : "Saving…"
                        : "Save report"}
                    </button>
                  )}
                </div>
                {message && (
                  <div className={`msg ${message.kind}`}>{message.text}</div>
                )}
              </div>
            )}

            {coMode && projectId && (
              <div className="card">
                <label className="field">Change orders on this project</label>
                {coLoading && <div className="hint">Loading…</div>}
                {!coLoading && changeOrders.length === 0 && (
                  <div className="hint">None yet.</div>
                )}
                <ul className="co-list">
                  {changeOrders.map((co) => {
                    const b = buildings.find(
                      (x) => norm(x.id) === co.buildingIds[0],
                    );
                    const where = [
                      b
                        ? b.number !== null
                          ? `B${b.number}`
                          : buildingLabel(b.name)
                        : "Whole project",
                      co.elevationIds.length
                        ? co.elevationIds
                            .map((id) =>
                              elevations.find((e) => norm(e.id) === id),
                            )
                            .map((e) => (e ? e.code || e.name : null))
                            .filter(Boolean)
                            .join(", ") ||
                          `${co.elevationIds.length} elevation${co.elevationIds.length === 1 ? "" : "s"}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <li key={co.id} className="co-row">
                        <div className="co-main">
                          <span className="co-title">
                            <span
                              className={`tag co-scope co-scope-${co.elevationIds.length ? "elevation" : co.buildingIds.length ? "building" : "project"}`}
                            >
                              {co.elevationIds.length
                                ? "Elevation"
                                : co.buildingIds.length
                                  ? "Building"
                                  : "Project"}
                            </span>{" "}
                            {co.title || "Untitled"}
                          </span>
                          <span className="co-where">
                            {where}
                            {co.labor ? ` · ${co.labor} workers` : ""}
                            {co.time
                              ? ` · ${co.time} day${co.time === 1 ? "" : "s"}`
                              : ""}
                            {co.createdAt
                              ? ` · ${timeAgo(co.createdAt, now)}`
                              : ""}
                          </span>
                        </div>
                        <span
                          className={`tag co-status co-${co.status.toLowerCase().replace(/[^a-z]+/g, "-")}`}
                        >
                          {co.status}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      {todayAll.length > 0 && (
        <div className="card today">
          <button
            type="button"
            className="today-head today-toggle"
            onClick={() => setTodayOpen((o) => !o)}
            aria-expanded={todayOpen}
          >
            <span className="today-title">Changes Today</span>
            <span className="section-caret" aria-hidden="true">
              {todayOpen ? "▾" : "▸"}
            </span>
            <span className="chip">
              {doneToday.size} elevation{doneToday.size === 1 ? "" : "s"} ·{" "}
              {todayAll.length} report
              {todayAll.length === 1 ? "" : "s"}
            </span>
          </button>
          {todayOpen &&
            todayGroups.map((g) => (
              <div key={g.key} className="today-group">
                <div className="today-project">{g.project}</div>
                {g.buildings.map((bg) => (
                  <div key={bg.key} className="today-building">
                    <div className="today-building-name">{bg.building}</div>
                    <ul className="today-list">
                      {bg.items.map((t) => (
                        <li
                          key={t.id}
                          className={`${t.latest ? "latest" : "earlier"}${t.pending ? " pending" : ""}`}
                        >
                          <span className="today-name">
                            {t.elevation}
                            {t.pending && (
                              <span className="tag pending-tag">Waiting</span>
                            )}
                          </span>
                          <span className="today-change">
                            {t.reportType === "Assignment" ? (
                              <span className="tag assign-tag">Assignment</span>
                            ) : (
                              <>
                                {t.from ?? 0}% → <strong>{t.to ?? 0}%</strong>{" "}
                                <Delta from={t.from} to={t.to} />
                              </>
                            )}
                          </span>
                          <span className="today-time">{timeOf(t.at)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            ))}
        </div>
      )}
      {assignMode && showFieldManagers && (
        <FieldManagers open={fmOpen} onToggle={() => setFmOpen((o) => !o)} />
      )}

      <ReportIssue page="Report" />
      {/* Room to scroll the elevation list into view on phones; goes away once an elevation is picked. */}
      {buildingId && !elevationId && (
        <div className="scroll-room" aria-hidden="true" />
      )}
    </main>
  );
}
