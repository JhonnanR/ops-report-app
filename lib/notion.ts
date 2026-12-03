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

async function notion(path: string, init: { method: string; body?: unknown }) {
  const res = await fetch(`${NOTION_API}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${config.notionToken}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Notion ${init.method} ${path} failed (${res.status}): ${text}`);
  }
  return res.json();
}

/** Query every page of a database (follows pagination). */
export async function queryAll(
  databaseId: string,
  body: { filter?: unknown; sorts?: unknown } = {},
  maxPages = 20,
): Promise<NotionPage[]> {
  const results: NotionPage[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const data = await notion(`/databases/${databaseId}/query`, {
      method: "POST",
      body: { ...body, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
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
    body: { ...body, page_size: pageSize, ...(cursor ? { start_cursor: cursor } : {}) },
  });
  return { results: data.results, nextCursor: data.has_more ? data.next_cursor : null };
}

/** A database's columns (schema), keyed by column name. Each column has its stable `id`. */
export async function getDatabaseProps(databaseId: string): Promise<Record<string, any>> {
  const db = await notion(`/databases/${databaseId}`, { method: "GET" });
  return db.properties ?? {};
}

export function getPage(pageId: string): Promise<NotionPage> {
  return notion(`/pages/${pageId}`, { method: "GET" });
}

export function updatePage(pageId: string, properties: Record<string, unknown>) {
  return notion(`/pages/${pageId}`, { method: "PATCH", body: { properties } });
}

/** Add a new row to a database. */
export function createPage(databaseId: string, properties: Record<string, unknown>): Promise<NotionPage> {
  return notion(`/pages`, { method: "POST", body: { parent: { database_id: databaseId }, properties } });
}

/**
 * Upload one file to Notion (Direct Upload, up to 20 MB on paid plans / 5 MB on free).
 * Returns the file_upload ID, which must be attached to a page within 1 hour.
 */
export async function uploadFile(file: Blob, filename: string): Promise<string> {
  const created = await notion(`/file_uploads`, {
    method: "POST",
    body: { filename, content_type: file.type || "image/jpeg" },
  });
  const form = new FormData();
  form.append("file", file, filename);
  const res = await fetch(`${NOTION_API}/file_uploads/${created.id}/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.notionToken}`, "Notion-Version": NOTION_VERSION },
    body: form,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Notion file upload failed (${res.status}): ${await res.text()}`);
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
  const parts = p.type === "title" ? p.title : p.type === "rich_text" ? p.rich_text : null;
  if (parts) return parts.map((t: any) => t.plain_text).join("").trim();
  if (p.type === "email") return p.email ?? "";
  if (p.type === "select") return p.select?.name ?? "";
  if (p.type === "status") return p.status?.name ?? "";
  if (p.type === "multi_select") return (p.multi_select ?? []).map((o: any) => o.name).join(", ");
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
export function readFiles(page: NotionPage, key: string): { name: string; url: string }[] {
  const p = findProp(page, key);
  if (p?.type !== "files") return [];
  return (p.files ?? [])
    .map((f: any) => ({ name: f.name ?? "", url: f.file?.url ?? f.external?.url ?? "" }))
    .filter((f: { url: string }) => f.url);
}

export function readRelationIds(page: NotionPage, key: string): string[] {
  const p = findProp(page, key);
  return p?.type === "relation" ? p.relation.map((r: any) => r.id) : [];
}

/** Notion page IDs are 32 hex chars, optionally dashed. Reject anything else. */
export function isNotionId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{32}$/i.test(id.replace(/-/g, ""));
}
