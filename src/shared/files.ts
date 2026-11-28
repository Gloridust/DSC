/** Agent's private virtual file system (IndexedDB blobs). Shared by background + UI. */
import type { AgentFile, FileKind } from './types';
import { STORES, dbAll, dbByIndex, dbDelete, dbGet, dbPut, uid } from './db';

export function normPath(p: string): string {
  let s = ('/' + p.trim()).replace(/\\/g, '/').replace(/\/+/g, '/');
  const parts: string[] = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg.replace(/[<>:"|?*\x00-\x1f]/g, '_'));
  }
  s = '/' + parts.join('/');
  return s;
}

export function kindOf(mime: string, name = ''): FileKind {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('text/') || /json|xml|markdown/.test(mime) || /\.(md|txt|json|csv)$/i.test(name)) return 'text';
  return 'other';
}

export function extFor(mime: string): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'text/plain': 'txt', 'text/markdown': 'md',
  };
  return map[mime] ?? (mime.split('/')[1]?.split(';')[0] || 'bin');
}

export async function listFiles(): Promise<AgentFile[]> {
  const all = await dbAll<AgentFile>(STORES.files);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getFileByPath(path: string): Promise<AgentFile | undefined> {
  const [f] = await dbByIndex<AgentFile>(STORES.files, 'path', normPath(path));
  return f;
}

export async function getFile(id: string) { return dbGet<AgentFile>(STORES.files, id); }

/** writes (overwrites same path). If path is a directory-ish (ends with /), a name is generated. */
export async function writeFile(input: { path: string; blob: Blob; source?: string; note?: string; tags?: string[]; thumb?: string; mime?: string }): Promise<AgentFile> {
  const mime = input.mime || input.blob.type || 'application/octet-stream';
  let path = input.path.endsWith('/') ? `${input.path}${Date.now().toString(36)}.${extFor(mime)}` : input.path;
  path = normPath(path);
  if (!/\.[a-z0-9]{1,5}$/i.test(path)) path += '.' + extFor(mime);
  const existing = await getFileByPath(path);
  const now = Date.now();
  const f: AgentFile = {
    id: existing?.id ?? uid('file_'),
    path,
    name: path.split('/').pop()!,
    mime,
    size: input.blob.size,
    kind: kindOf(mime, path),
    source: input.source ?? existing?.source,
    note: input.note ?? existing?.note,
    tags: input.tags ?? existing?.tags ?? [],
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    thumb: input.thumb,
    blob: input.blob,
  };
  await dbPut(STORES.files, f);
  return f;
}

export async function deleteFile(id: string) { await dbDelete(STORES.files, id); }

export async function moveFile(id: string, newPath: string): Promise<AgentFile | undefined> {
  const f = await getFile(id);
  if (!f) return;
  const target = normPath(newPath.endsWith('/') ? newPath + f.name : newPath);
  const clash = await getFileByPath(target);
  if (clash && clash.id !== id) throw new Error(`目标已存在: ${target}`);
  f.path = target;
  f.name = target.split('/').pop()!;
  f.updatedAt = Date.now();
  await dbPut(STORES.files, f);
  return f;
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}
