/** Text helpers: CJK-aware tokenization for local BM25 retrieval, token estimates, time formatting. */

const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'it', 'for', 'on', 'with', 'that', 'this', 'be', 'are', 'was', 'i', 'you',
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '和', '就', '都', '也', '很', '吗', '呢', '吧', '啊']);

/** Latin words (lowercased) + CJK character bigrams (and unigrams for single chars). */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  // latin / digits words
  for (const m of lower.matchAll(/[a-z0-9_@#][a-z0-9_@#'.-]*/g)) {
    const w = m[0].replace(/[.'-]+$/, '');
    if (w.length > 1 && !STOP.has(w)) out.push(w);
  }
  // CJK runs → bigrams
  for (const m of lower.matchAll(/[㐀-鿿豈-﫿぀-ヿ가-힯]+/g)) {
    const run = m[0];
    if (run.length === 1) { if (!STOP.has(run)) out.push(run); continue; }
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
  }
  return out;
}

export function uniqueTerms(text: string): string[] {
  return Array.from(new Set(tokenize(text)));
}

/** rough token estimate: ~1 token per CJK char, ~4 chars per token otherwise */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) if (CJK.test(ch)) cjk++;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

export interface Bm25Doc { id: string; terms: string[] }

/** BM25 over a small in-memory corpus. Returns id → score (only >0). */
export function bm25(query: string, docs: Bm25Doc[], k1 = 1.4, b = 0.75): Map<string, number> {
  const q = uniqueTerms(query);
  const scores = new Map<string, number>();
  if (!q.length || !docs.length) return scores;
  const N = docs.length;
  const avgdl = docs.reduce((s, d) => s + d.terms.length, 0) / N || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d.terms)) df.set(t, (df.get(t) ?? 0) + 1);
  for (const d of docs) {
    const tf = new Map<string, number>();
    for (const t of d.terms) tf.set(t, (tf.get(t) ?? 0) + 1);
    let s = 0;
    for (const t of q) {
      const f = tf.get(t);
      if (!f) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.terms.length) / avgdl)));
    }
    if (s > 0) scores.set(d.id, s);
  }
  return scores;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** split long text into ~size char chunks on paragraph/sentence boundaries */
export function chunkText(text: string, size = 800, overlap = 100): string[] {
  const clean = text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const parts = clean.split(/(?<=\n\n)|(?<=[。！？!?.]\s?)/);
  const chunks: string[] = [];
  let cur = '';
  for (const p of parts) {
    if ((cur + p).length > size && cur) {
      chunks.push(cur.trim());
      cur = cur.slice(Math.max(0, cur.length - overlap));
    }
    cur += p;
    while (cur.length > size * 1.5) { chunks.push(cur.slice(0, size).trim()); cur = cur.slice(size - overlap); }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

// ---------- time ----------

export function tzOf(tz: string): string {
  if (tz) {
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } catch { /* fallthrough */ }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** parts of `date` in timezone */
export function zonedParts(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tzOf(tz), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false,
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(date)) p[x.type] = x.value;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  const hour = Number(p.hour) % 24;
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hour, minute: Number(p.minute), weekday: wd, ymd: `${p.year}-${p.month}-${p.day}`, hm: `${String(hour).padStart(2, '0')}:${p.minute}` };
}

export function formatNow(date: Date, tz: string): string {
  const zp = zonedParts(date, tz);
  const wd = ['日', '一', '二', '三', '四', '五', '六'][zp.weekday];
  return `${zp.ymd} ${zp.hm} 星期${wd} (${tzOf(tz)})`;
}

export function hmToMin(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function relTime(ts: number, now = Date.now()): string {
  const s = Math.round((now - ts) / 1000);
  const fut = s < 0;
  const a = Math.abs(s);
  const v = a < 60 ? `${a}秒` : a < 3600 ? `${Math.round(a / 60)}分钟` : a < 86400 ? `${Math.round(a / 3600)}小时` : `${Math.round(a / 86400)}天`;
  return fut ? `${v}后` : `${v}前`;
}

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
