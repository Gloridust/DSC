/** Knowledge base: user-provided documents, chunked and searchable (BM25 + optional embeddings). */
import type { KnowledgeChunk, KnowledgeDoc } from './types';
import { STORES, dbAll, dbByIndex, dbDelete, dbPut, dbPutMany, loadSettings, uid } from './db';
import { bm25, chunkText, cosine, uniqueTerms } from './text';
import { embed } from './memory';

export async function listDocs(): Promise<KnowledgeDoc[]> {
  return (await dbAll<KnowledgeDoc>(STORES.kdocs)).sort((a, b) => b.createdAt - a.createdAt);
}

export async function addDoc(title: string, text: string, source = 'manual', pinned = false): Promise<KnowledgeDoc> {
  const doc: KnowledgeDoc = { id: uid('k_'), title: title || '未命名', source, pinned, enabled: true, createdAt: Date.now(), chars: text.length };
  const s = await loadSettings();
  const chunks: KnowledgeChunk[] = [];
  const parts = chunkText(text, 800, 120);
  for (let i = 0; i < parts.length; i++) {
    const t = parts[i];
    chunks.push({ id: `${doc.id}_${i}`, docId: doc.id, idx: i, text: t, terms: [...uniqueTerms(doc.title), ...uniqueTerms(t)], embedding: s.memory.embedBaseUrl ? await embed(t, s.memory) : undefined });
  }
  await dbPut(STORES.kdocs, doc);
  await dbPutMany(STORES.kchunks, chunks);
  return doc;
}

export async function updateDoc(doc: KnowledgeDoc) { await dbPut(STORES.kdocs, doc); }

export async function deleteDoc(id: string) {
  const chunks = await dbByIndex<KnowledgeChunk>(STORES.kchunks, 'docId', id);
  for (const c of chunks) await dbDelete(STORES.kchunks, c.id);
  await dbDelete(STORES.kdocs, id);
}

export async function docText(id: string): Promise<string> {
  const chunks = await dbByIndex<KnowledgeChunk>(STORES.kchunks, 'docId', id);
  return chunks.sort((a, b) => a.idx - b.idx).map((c) => c.text).join('\n');
}

export async function searchKnowledge(query: string, k = 5): Promise<Array<{ doc: KnowledgeDoc; chunk: KnowledgeChunk; score: number }>> {
  const docs = (await listDocs()).filter((d) => d.enabled);
  if (!docs.length) return [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  const chunks = (await dbAll<KnowledgeChunk>(STORES.kchunks)).filter((c) => byId.has(c.docId));
  const lex = bm25(query, chunks.map((c) => ({ id: c.id, terms: c.terms })));
  const maxLex = Math.max(1e-9, ...lex.values());
  const q = chunks.some((c) => c.embedding) ? await embed(query) : undefined;
  const scored = chunks.map((c) => {
    const l = (lex.get(c.id) ?? 0) / maxLex;
    const sem = q && c.embedding ? Math.max(0, cosine(q, c.embedding)) : 0;
    return { doc: byId.get(c.docId)!, chunk: c, score: q ? 0.5 * l + 0.5 * sem : l };
  });
  return scored.filter((x) => x.score > 0.05).sort((a, b) => b.score - a.score).slice(0, k);
}

/** pinned docs injected verbatim into the activation context (bounded) */
export async function pinnedKnowledge(maxChars = 4000): Promise<string> {
  const docs = (await listDocs()).filter((d) => d.enabled && d.pinned);
  let out = '';
  for (const d of docs) {
    const t = await docText(d.id);
    const piece = `## ${d.title}\n${t}\n`;
    if (out.length + piece.length > maxChars) { out += `## ${d.title}\n${t.slice(0, Math.max(0, maxChars - out.length - 50))}…\n`; break; }
    out += piece;
  }
  return out.trim();
}
