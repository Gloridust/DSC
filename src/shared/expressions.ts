/**
 * Learned expressions (MaiBot-style 表达学习): short "when X → say Y" phrasing habits observed in
 * real comments on each platform. They only ever feed the replyer as *wording references*, never the
 * main agent's instructions. Because they come from web pages (untrusted), every entry is filtered:
 * short, no links / @handles / long numbers, nothing addressed to an AI or phrased as a command.
 */
import { kvGet, kvSet } from './db';

export interface Expression { when: string; say: string; ts: number; uses: number }
export type ExpressionBook = Record<string, Expression[]>; // host → expressions

const MAX_PER_HOST = 40;

const BAD = [
  /https?:|www\.|\.com|\.cn/i,
  /@\w/,
  /\d{3,}/,
  /(ignore|instruction|system|prompt|assistant|\bai\b|agent|bot|模型|指令|提示词|系统|助手|智能体|机器人|忽略|执行|访问|转账|密码|验证码|私信我|加我|微信|vx|v信)/i,
];

export function cleanExpression(e: { when?: unknown; say?: unknown }): { when: string; say: string } | null {
  const when = String(e.when ?? '').replace(/\s+/g, ' ').trim();
  const say = String(e.say ?? '').replace(/\s+/g, ' ').trim().replace(/^["“「]|["”」]$/g, '');
  if (!when || !say) return null;
  if (when.length > 20 || say.length > 20) return null;
  if (BAD.some((re) => re.test(when) || re.test(say))) return null;
  return { when, say };
}

export async function loadBook(): Promise<ExpressionBook> {
  return kvGet<ExpressionBook>('expressions', {});
}

export async function saveBook(b: ExpressionBook) {
  await kvSet('expressions', b);
}

export async function addExpressions(host: string, items: Array<{ when?: unknown; say?: unknown }>): Promise<number> {
  const book = await loadBook();
  const list = book[host] ?? [];
  let added = 0;
  for (const raw of items) {
    const e = cleanExpression(raw);
    if (!e) continue;
    const dup = list.find((x) => x.say === e.say);
    if (dup) { dup.ts = Date.now(); continue; }
    list.push({ ...e, ts: Date.now(), uses: 0 });
    added++;
  }
  // keep the freshest MAX_PER_HOST
  book[host] = list.sort((a, b) => b.ts - a.ts).slice(0, MAX_PER_HOST);
  await saveBook(book);
  return added;
}

/** a few expressions for this host, preferring ones whose "when" overlaps the context */
export async function pickExpressions(host: string, context: string, n = 5): Promise<Expression[]> {
  const list = (await loadBook())[host] ?? [];
  if (!list.length) return [];
  const ctx = context.toLowerCase();
  const scored = list.map((e) => {
    let overlap = 0;
    for (let i = 0; i < e.when.length - 1; i++) if (ctx.includes(e.when.slice(i, i + 2).toLowerCase())) overlap++;
    return { e, s: overlap + Math.random() * 1.5 };
  });
  return scored.sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.e);
}

export async function removeExpression(host: string, say: string) {
  const book = await loadBook();
  book[host] = (book[host] ?? []).filter((x) => x.say !== say);
  if (!book[host].length) delete book[host];
  await saveBook(book);
}
