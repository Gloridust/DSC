/**
 * Memory store (shared by background + UI).
 *
 * Layers (inspired by Letta core/archival memory, Generative Agents memory stream, DSH Go 伙伴记忆卡):
 *  - Core blocks: small, always in context (关于用户 / 我的近况 / 约定与计划). Agent-editable.
 *  - Cards: fact / preference / episode / person / reflection / diary / impression, with status
 *    (current / past / withdrawn), importance, keywords, provenance quotes and user recall control.
 *  - Retrieval: local BM25 (CJK bigrams) + optional embeddings, mixed with importance + recency decay.
 */
import type { CoreBlock, MemoryCard, MemoryKind } from './types';
import { STORES, dbAll, dbDelete, dbGet, dbPut, loadSettings, uid } from './db';
import { bm25, cosine, uniqueTerms } from './text';
import type { MemorySettings } from './settings';

export const DEFAULT_CORE: Array<Omit<CoreBlock, 'updatedAt'>> = [
  { id: 'user', label: '关于用户', value: '', limit: 1500, agentEditable: true },
  { id: 'self', label: '我的近况', value: '', limit: 1200, agentEditable: true },
  { id: 'plans', label: '约定与计划', value: '', limit: 1000, agentEditable: true },
];

export async function getCoreBlocks(): Promise<CoreBlock[]> {
  const rows = await dbAll<CoreBlock>(STORES.core);
  const out: CoreBlock[] = [];
  for (const d of DEFAULT_CORE) out.push(rows.find((r) => r.id === d.id) ?? { ...d, updatedAt: 0 });
  for (const r of rows) if (!DEFAULT_CORE.some((d) => d.id === r.id)) out.push(r);
  return out;
}

export async function setCoreBlock(id: string, value: string, by: 'agent' | 'user' = 'agent'): Promise<CoreBlock> {
  const blocks = await getCoreBlocks();
  const b = blocks.find((x) => x.id === id);
  if (!b) throw new Error(`没有名为 ${id} 的核心记忆块（可用: ${blocks.map((x) => x.id).join(', ')}）`);
  if (by === 'agent' && !b.agentEditable) throw new Error('该记忆块只允许用户修改');
  if (value.length > b.limit) throw new Error(`超出长度上限 ${b.limit} 字，请先精简（当前 ${value.length}）`);
  const nb = { ...b, value, updatedAt: Date.now() };
  await dbPut(STORES.core, nb);
  return nb;
}

export async function allCards(): Promise<MemoryCard[]> {
  return dbAll<MemoryCard>(STORES.memories);
}

export async function getCard(id: string) { return dbGet<MemoryCard>(STORES.memories, id); }

export async function putCard(c: MemoryCard) { await dbPut(STORES.memories, c); }

export async function deleteCard(id: string) { await dbDelete(STORES.memories, id); }

export async function embed(text: string, m?: MemorySettings): Promise<number[] | undefined> {
  const ms = m ?? (await loadSettings()).memory;
  if (!ms.embedBaseUrl || !ms.embedModel) return undefined;
  try {
    const r = await fetch(`${ms.embedBaseUrl.replace(/\/+$/, '')}/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ms.embedApiKey}` },
      body: JSON.stringify({ model: ms.embedModel, input: text.slice(0, 4000) }),
    });
    if (!r.ok) return undefined;
    const j = await r.json();
    return j?.data?.[0]?.embedding;
  } catch {
    return undefined;
  }
}

export async function createCard(input: {
  kind: MemoryKind; text: string; about?: string; importance?: number; keywords?: string[]; sources?: string[]; pinned?: boolean; expiresAt?: number;
}): Promise<MemoryCard> {
  const now = Date.now();
  const c: MemoryCard = {
    id: uid('m_'),
    kind: input.kind,
    status: 'current',
    about: input.about ?? 'user',
    text: input.text.trim(),
    keywords: (input.keywords ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 12),
    importance: Math.min(10, Math.max(1, Math.round(input.importance ?? 5))),
    pinned: !!input.pinned,
    recall: 'normal',
    sources: (input.sources ?? []).slice(0, 5),
    createdAt: now,
    updatedAt: now,
    lastAccessed: now,
    accessCount: 0,
    expiresAt: input.expiresAt,
  };
  c.embedding = await embed(`${c.text} ${c.keywords.join(' ')}`);
  await putCard(c);
  return c;
}

export async function updateCard(id: string, patch: Partial<Pick<MemoryCard, 'text' | 'status' | 'importance' | 'keywords' | 'pinned' | 'recall' | 'about' | 'kind'>> & { addSource?: string }) {
  const c = await getCard(id);
  if (!c) throw new Error(`记忆 ${id} 不存在`);
  const { addSource, ...rest } = patch;
  Object.assign(c, rest, { updatedAt: Date.now() });
  if (addSource) c.sources = [...c.sources, addSource].slice(-5);
  if (patch.text || patch.keywords) c.embedding = await embed(`${c.text} ${c.keywords.join(' ')}`);
  await putCard(c);
  return c;
}

export interface RecallOpts { k?: number; kinds?: MemoryKind[]; includePast?: boolean; touch?: boolean }

export async function recall(query: string, opts: RecallOpts = {}): Promise<Array<MemoryCard & { score: number }>> {
  const s = await loadSettings();
  const k = opts.k ?? s.memory.recallK;
  const now = Date.now();
  let cards = (await allCards()).filter((c) => c.recall !== 'never' && c.status !== 'withdrawn' && (opts.includePast || c.status === 'current'));
  cards = cards.filter((c) => !c.expiresAt || c.expiresAt > now);
  if (opts.kinds?.length) cards = cards.filter((c) => opts.kinds!.includes(c.kind));
  if (!cards.length) return [];

  const lex = bm25(query, cards.map((c) => ({ id: c.id, terms: [...uniqueTerms(c.text), ...c.keywords.flatMap((x) => uniqueTerms(x)), ...c.keywords.map((x) => x.toLowerCase())] })));
  const maxLex = Math.max(1e-9, ...lex.values());
  const qEmb = cards.some((c) => c.embedding) && query.trim() ? await embed(query, s.memory) : undefined;
  const halfLife = s.memory.recencyHalfLifeDays * 86400_000;

  const scored = cards.map((c) => {
    const rel = (lex.get(c.id) ?? 0) / maxLex;
    const sem = qEmb && c.embedding ? Math.max(0, cosine(qEmb, c.embedding)) : 0;
    const relevance = qEmb ? 0.5 * rel + 0.5 * sem : rel;
    const recency = Math.pow(0.5, (now - Math.max(c.lastAccessed, c.updatedAt)) / halfLife);
    let score = 0.55 * relevance + 0.25 * (c.importance / 10) + 0.2 * recency;
    if (c.pinned) score += 0.3;
    if (c.recall === 'less') score *= 0.4;
    if (c.status === 'past') score *= 0.6;
    if (!query.trim()) score = 0.5 * (c.importance / 10) + 0.5 * recency + (c.pinned ? 0.3 : 0);
    return { ...c, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, k).filter((c) => c.score > 0.12 || c.pinned);
  if (opts.touch !== false) {
    for (const c of top) {
      const { score: _s, ...card } = c;
      card.lastAccessed = now;
      card.accessCount++;
      await putCard(card);
    }
  }
  return top;
}

export function formatCard(c: MemoryCard): string {
  const d = new Date(c.createdAt);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `(${c.id}) [${c.kind}${c.status !== 'current' ? '/' + c.status : ''}${c.about && c.about !== 'user' ? ' · ' + c.about : ''} · ${date} · 重要度${c.importance}] ${c.text}`;
}

export const KIND_LABEL: Record<MemoryKind, string> = {
  fact: '事实', preference: '偏好', episode: '经历', reflection: '感悟', diary: '日记', person: '人物', impression: '印象',
};
