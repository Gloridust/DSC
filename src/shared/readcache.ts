/**
 * "Unchanged page" cache for read_page / get_text. Scoped to one activation and cleared whenever the
 * agent's copy of earlier page text may be gone (compaction) or altered (guard redaction), so we
 * never answer "same as before" when the agent no longer has "before".
 */
const lastRead = new Map<string, number>();
let scope = '';

function hash(t: string): number {
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (Math.imul(31, h) + t.charCodeAt(i)) | 0;
  return h;
}

/** true if `body` equals what this activation last read under `key` (and records it) */
export function readUnchanged(activationId: string, key: string, body: string): boolean {
  if (activationId !== scope) { lastRead.clear(); scope = activationId; }
  const h = hash(body);
  const same = lastRead.get(key) === h;
  lastRead.set(key, h);
  return same;
}

export function resetReadCache() { lastRead.clear(); }
