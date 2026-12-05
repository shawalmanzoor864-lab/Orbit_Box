import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AngleFrame, CapturedObjectSummary } from '../src/types.ts';

/**
 * Storage backends:
 *  - Vercel Blob  -> used when BLOB_READ_WRITE_TOKEN is set (persistent, works on Vercel)
 *  - Local disk   -> used otherwise (./.data locally / on Render; /tmp on Vercel = NOT persistent)
 */

const useBlob = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const onVercel = Boolean(process.env.VERCEL);

export const storageKind: 'blob' | 'disk' | 'ephemeral' = useBlob
  ? 'blob'
  : onVercel
    ? 'ephemeral'
    : 'disk';

const DATA_DIR = onVercel
  ? path.join(os.tmpdir(), 'orbitbox-data')
  : path.resolve(process.cwd(), '.data');
const FRAMES_DIR = path.join(DATA_DIR, 'frames');
const INDEX_FILE = path.join(DATA_DIR, 'objects.json');

const safe = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '');

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FRAMES_DIR)) fs.mkdirSync(FRAMES_DIR, { recursive: true });
}

/* ---------------- Vercel Blob helpers ---------------- */

const INDEX_PATH = 'orbitbox/index.json';
const framesPath = (id: string) => `orbitbox/frames/${safe(id)}.json`;

const loadBlob = () => import('@vercel/blob');

async function blobReadJson<T>(pathname: string): Promise<T | null> {
  const { list } = await loadBlob();
  const { blobs } = await list({ prefix: pathname, limit: 5 });
  const hit = blobs.find((b: { pathname: string }) => b.pathname === pathname);
  if (!hit) return null;
  // Query string busts the CDN cache so we always read the latest overwrite.
  const res = await fetch(`${hit.url}?v=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

async function blobWriteJson(pathname: string, data: unknown) {
  const { put } = await loadBlob();
  await put(pathname, JSON.stringify(data), {
    access: 'public',
    contentType: 'application/json',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 60,
  });
}

/* ---------------- Public API ---------------- */

export async function readIndexRaw(): Promise<CapturedObjectSummary[] | null> {
  if (useBlob) {
    return blobReadJson<CapturedObjectSummary[]>(INDEX_PATH);
  }
  ensureDirs();
  if (!fs.existsSync(INDEX_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')) as CapturedObjectSummary[];
  } catch {
    return null;
  }
}

export async function writeIndex(items: CapturedObjectSummary[]): Promise<void> {
  if (useBlob) {
    await blobWriteJson(INDEX_PATH, items);
    return;
  }
  ensureDirs();
  fs.writeFileSync(INDEX_FILE, JSON.stringify(items, null, 2));
}

export async function readFrames(id: string): Promise<AngleFrame[]> {
  if (useBlob) {
    return (await blobReadJson<AngleFrame[]>(framesPath(id))) ?? [];
  }
  ensureDirs();
  const filePath = path.join(FRAMES_DIR, `${safe(id)}.json`);
  if (!fs.existsSync(filePath)) return [];
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as AngleFrame[];
  } catch {
    return [];
  }
}

export async function writeFrames(id: string, frames: AngleFrame[]): Promise<void> {
  if (useBlob) {
    await blobWriteJson(framesPath(id), frames);
    return;
  }
  ensureDirs();
  fs.writeFileSync(path.join(FRAMES_DIR, `${safe(id)}.json`), JSON.stringify(frames));
}

export async function deleteFrames(id: string): Promise<void> {
  if (useBlob) {
    const { list, del } = await loadBlob();
    const { blobs } = await list({ prefix: framesPath(id), limit: 5 });
    const urls = blobs.filter((b: { pathname: string }) => b.pathname === framesPath(id)).map((b: { url: string }) => b.url);
    if (urls.length > 0) await del(urls);
    return;
  }
  const filePath = path.join(FRAMES_DIR, `${safe(id)}.json`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
}
