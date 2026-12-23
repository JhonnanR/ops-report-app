import "server-only";
import { config } from "./config";

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type NotionPage = {
  id: string;
  last_edited_time?: string;
  parent?: { type: string; database_id?: string };
  properties: Record<string, any>;
};

/*
 * Notion allows about 3 requests per second per integration. When the app asks for more
 * (e.g. the Manager view loads several lists at once), Notion answers 429 "rate_limited".
 * So: at most a few requests run at the same time, and a 429 is retried after a short wait.
 */
const MAX_AT_ONCE = 3;
const MAX_RETRIES = 4;
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (running >= MAX_AT_ONCE)
    await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await run();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function notion(path: string, init: { method: string; body?: unknown }) {
  for (let attempt = 0; ; attempt++) {
    const res = await slot(() =>
      fetch(`${NOTION_API}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${config.notionToken}`,
          "Notion-Version": NOTION_VERSION,
          "Content-Type": "application/json",
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
      }),
    );
    // Too many requests (or Notion briefly busy): wait and try again
    if (
      (res.status === 429 || res.status === 502 || res.status === 503) &&
      attempt < MAX_RETRIES
    ) {
      const after = Number(res.headers.get("retry-after"));
      const wait =
        Number.isFinite(after) && after > 0
          ? Math.min(after, 8) * 1000
          : 600 * 2 ** attempt;
      await res.text().catch(() => "");
      await sleep(wait + Math.random() * 250);
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Notion ${init.method} ${path} failed (${res.status}): ${text}`,
      );
    }
    return res.json();
  }
}

/*
 * Short memory of recent answers from Notion, so the same lists aren't fetched again and again
 * (each screen loads projects, buildings, elevations…, and several people use the app at once).
 * Any save from the app (update / create) clears it, so the person saving sees fresh data.
 */
const LIST_TTL = 45_000; // database lists: 45 seconds
const PAGE_TTL = 120_000; // single pages (names used in labels): 2 minutes
const memory = new Map<
  string,
  { at: number; ttl: number; value: Promise<any> }
>();

function remember<T>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
): Promise<T> {
  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as Promise<T>;
  const value = load().catch((e) => {
    memory.delete(key); // don't remember failures
    throw e;
  });
  memory.set(key, { at: Date.now(), ttl, value });
  if (memory.size > 2000) memory.delete(memory.keys().next().value as string); // keep it small
  return value;
}

/** Forget everything remembered (called after every save). */
export function forgetCache() {
  memory.clear();
}

/** Query every page of a database (follows pagination). Remembered for 45 seconds. */
export function queryAll(
  databaseId: string,
  body: { filter?: unknown; sorts?: unknown } = {},
  maxPages = 20,
): Promise<NotionPage[]> {
  return remember(
    `q:${databaseId}:${maxPages}:${JSON.stringify(body)}`,
    LIST_TTL,
    () => queryAllFresh(databaseId, body, maxPages),
  );
}

async function queryAllFresh(
  databaseId: string,
  body: { filter?: unknown; sorts?: unknown },
  maxPages: number,
): Promise<NotionPage[]> {
  const results: NotionPage[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const data = await notion(`/databases/${databaseId}/query`, {
      method: "POST",
      body: {
        ...body,
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      },
    });
    results.push(...data.results);
    if (!data.has_more) break;
    cursor = data.next_cursor;
  }
  return results;
}

/** Query one page of results (for "Load more" lists). */
export async function queryPage(
  databaseId: string,
  body: { filter?: unknown; sorts?: unknown },
  cursor?: string | null,
  pageSize = 50,
): Promise<{ results: NotionPage[]; nextCursor: string | null }> {
  const data = await notion(`/databases/${databaseId}/query`, {
    method: "POST",
    body: {
      ...body,
      page_size: pageSize,
      ...(cursor ? { start_cursor: cursor } : {}),
    },
  });
  return {
    results: data.results,
    nextCursor: data.has_more ? data.next_cursor : null,
  };
}

/** A database's columns (schema), keyed by column name. Each column has its stable `id`. */
export function getDatabaseProps(databaseId: string): Promise<Record<string, any>> {
  // Columns rarely change: remembered for 2 minutes
  return remember(`d:${databaseId}`, PAGE_TTL, async () => {
    const db = await notion(`/databases/${databaseId}`, { method: "GET" });
    return db.properties ?? {};
  });
}

/** One page. Remembered for 2 minutes (used mostly for names in labels). */
export function getPage(pageId: string): Promise<NotionPage> {
  return remember(`p:${pageId.replace(/-/g, "")}`, PAGE_TTL, () =>
    notion(`/pages/${pageId}`, { method: "GET" }),
  );
}

/** One page, always straight from Notion (for values about to be changed, like an elevation's %). */
export function getPageFresh(pageId: string): Promise<NotionPage> {
  return notion(`/pages/${pageId}`, { method: "GET" });
}

export async function updatePage(
  pageId: string,
  properties: Record<string, unknown>,
) {
  try {
    return await notion(`/pages/${pageId}`, {
      method: "PATCH",
      body: { properties },
    });
  } finally {
    forgetCache();
  }
}

/** Add a new row to a database. */
export async function createPage(
  databaseId: string,
  properties: Record<string, unknown>,
): Promise<NotionPage> {
  try {
    return await notion(`/pages`, {
      method: "POST",
      body: { parent: { database_id: databaseId }, properties },
    });
  } finally {
    forgetCache();
  }
}

/**
 * Upload one file to Notion (Direct Upload, up to 20 MB on paid plans / 5 MB on free).
 * Returns the file_upload ID, which must be attached to a page within 1 hour.
 */
export async function uploadFile(
  file: Blob,
  filename: string,
): Promise<string> {
  const created = await notion(`/file_uploads`, {
    method: "POST",
    body: { filename, content_type: file.type || "image/jpeg" },
  });
  const form = new FormData();
  form.append("file", file, filename);
  const res = await fetch(`${NOTION_API}/file_uploads/${created.id}/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.notionToken}`,
      "Notion-Version": NOTION_VERSION,
    },
    body: form,
    cache: "no-store",
  });
  if (!res.ok)
    throw new Error(
      `Notion file upload failed (${res.status}): ${await res.text()}`,
    );
  return created.id as string;
}

/* ---------- property readers ---------- */

function sameId(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return decodeURIComponent(a) === decodeURIComponent(b);
  } catch {
    return false;
  }
}

/**
 * Find a property on a page by its Notion property ID (preferred) or its name.
 * Notion returns properties keyed by name, but each one carries its stable `id`.
 */
export function findProp(page: NotionPage, key: string): any | undefined {
  for (const p of Object.values(page.properties)) {
    if (p && typeof p.id === "string" && sameId(p.id, key)) return p;
  }
  return page.properties[key];
}

export function readText(page: NotionPage, key: string): string {
  const p = findProp(page, key);
  if (!p) return "";
  const parts =
    p.type === "title" ? p.title : p.type === "rich_text" ? p.rich_text : null;
  if (parts)
    return parts
      .map((t: any) => t.plain_text)
      .join("")
      .trim();
  if (p.type === "email") return p.email ?? "";
  if (p.type === "select") return p.select?.name ?? "";
  if (p.type === "status") return p.status?.name ?? "";
  if (p.type === "multi_select")
    return (p.multi_select ?? []).map((o: any) => o.name).join(", ");
  if (p.type === "formula") {
    const f = p.formula ?? {};
    if (f.type === "string") return (f.string ?? "").trim();
    if (f.type === "number" && f.number !== null) return String(f.number);
  }
  return "";
}

export function readNumber(page: NotionPage, key: string): number | null {
  const p = findProp(page, key);
  return p?.type === "number" ? p.number : null;
}

export function readDate(page: NotionPage, key: string): string | null {
  const p = findProp(page, key);
  return p?.type === "date" ? (p.date?.start ?? null) : null;
}

/** Files & media column → list of { name, url }. Notion file links expire after ~1 hour. */
export function readFiles(
  page: NotionPage,
  key: string,
): { name: string; url: string }[] {
  const p = findProp(page, key);
  if (p?.type !== "files") return [];
  return (p.files ?? [])
    .map((f: any) => ({
      name: f.name ?? "",
      url: f.file?.url ?? f.external?.url ?? "",
    }))
    .filter((f: { url: string }) => f.url);
}

export function readRelationIds(page: NotionPage, key: string): string[] {
  const p = findProp(page, key);
  return p?.type === "relation" ? p.relation.map((r: any) => r.id) : [];
}

/** Notion user ids from a Person column. */
export function readPeopleIds(page: NotionPage, key: string): string[] {
  const p = findProp(page, key);
  return p?.type === "people" ? (p.people ?? []).map((u: any) => u.id) : [];
}

/** Notion page IDs are 32 hex chars, optionally dashed. Reject anything else. */
export function isNotionId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{32}$/i.test(id.replace(/-/g, ""));
}
