/**
 * Memory jobs:
 *  - compaction inside a long activation (pi-coding-agent style structured summary)
 *  - post-activation consolidation: episode + extracted memories (DSH Go style: facts about the
 *    user only from the user's own words) + recent-activity log
 *  - daily reflection: diary, insights, duplicate merge, refresh 「我的近况」, impression of the user
 */
import type { ChatMessage, ContentPart, LlmMessage, MemoryCard } from '../shared/types';
import type { Settings } from '../shared/settings';
import { STORES, dbLatest, kvGet, kvSet, loadSettings } from '../shared/db';
import { allCards, createCard, deleteCard, getCoreBlocks, recall, setCoreBlock, updateCard, formatCard } from '../shared/memory';
import { chat, chatJson } from './llm';
import { clip, estimateTokens, zonedParts } from '../shared/text';
import { bumpToday } from './state';
import { broadcast, feed } from './bus';

// ---------------- transcript helpers ----------------

const partsText = (c: string | ContentPart[] | null) =>
  c == null ? '' : typeof c === 'string' ? c : c.map((p) => (p.type === 'text' ? p.text : '[图片]')).join('\n');

export function estimateTranscript(messages: LlmMessage[]): number {
  let n = 0;
  for (const m of messages) {
    const c = (m as any).content;
    if (Array.isArray(c)) for (const p of c as ContentPart[]) n += p.type === 'image_url' ? 1000 : estimateTokens(p.text);
    else if (typeof c === 'string') n += estimateTokens(c);
    if (m.role === 'assistant') {
      n += estimateTokens(m.reasoning_content ?? '');
      for (const tc of m.tool_calls ?? []) n += estimateTokens(tc.function.arguments) + 10;
    }
  }
  return n;
}

/** condensed, readable log of what happened (for summarisation prompts) */
export function condense(messages: LlmMessage[], maxChars = 30000): string {
  const out: string[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') out.push(`【上下文/用户】${clip(partsText(m.content as any), 1500)}`);
    else if (m.role === 'assistant') {
      if (m.content) out.push(`【我】${clip(m.content, 600)}`);
      for (const tc of m.tool_calls ?? []) out.push(`【动作】${tc.function.name} ${clip(tc.function.arguments, 300)}`);
    } else if (m.role === 'tool') out.push(`【结果】${clip(partsText(m.content as any).replace(/<\/?untrusted_content[^>]*>/g, ''), 400)}`);
  }
  let s = out.join('\n');
  if (s.length > maxChars) s = s.slice(0, maxChars * 0.3) + '\n…\n' + s.slice(-maxChars * 0.7);
  return s;
}

async function track(result: { usage: any; costUsd: number }) {
  await bumpToday({ promptTokens: result.usage.prompt_tokens ?? 0, completionTokens: result.usage.completion_tokens ?? 0, cacheHitTokens: result.usage.prompt_cache_hit_tokens ?? 0, costUsd: result.costUsd });
}

// ---------------- compaction ----------------

const COMPACT_PROMPT = `把下面这段浏览器智能体的活动记录压缩成结构化摘要，供它继续当前活动时参考。保留：具体的网址、账号名、人名、已经发送/发布的内容原文、未完成的事项。用中文，按以下标题输出：
## 目标
## 已完成
## 关键信息（网址/人名/原文）
## 未完成 / 下一步`;

export async function compactIfNeeded(messages: LlmMessage[], s: Settings, signal: AbortSignal): Promise<LlmMessage[] | null> {
  if (estimateTranscript(messages) < s.memory.compactAtTokens) return null;
  // [0]=system, [1]=activation context; keep the tail verbatim, cut at an assistant boundary
  let cut = Math.max(2, messages.length - s.memory.keepRecentMessages);
  while (cut < messages.length && messages[cut].role !== 'assistant') cut++;
  if (cut >= messages.length - 1 || cut <= 2) return null;
  const head = messages.slice(2, cut);
  const r = await chat(s.model, {
    messages: [{ role: 'system', content: COMPACT_PROMPT }, { role: 'user', content: condense(head, 40000) }],
    thinking: 'none',
    maxTokens: 2000,
    signal,
  });
  await track(r);
  return [messages[0], messages[1], { role: 'user', content: `[系统] 本次活动较早的过程已压缩为摘要：\n${r.content}` }, ...messages.slice(cut)];
}

// ---------------- post-activation consolidation ----------------

interface ConsolidateOut {
  summary?: string;
  episode?: { text: string; importance?: number; keywords?: string[] } | null;
  memories?: Array<{ op?: 'create' | 'update' | 'withdraw' | 'past'; id?: string; kind?: MemoryCard['kind']; about?: string; text?: string; importance?: number; keywords?: string[]; source?: string }>;
  plans?: string | null;
}

const CONSOLIDATE_SYSTEM = `你负责在一次浏览器智能体的“活动”结束后整理它的记忆。输出 json。
规则：
- summary：一两句话概括这次活动做了什么、和谁互动、有什么没做完（第一人称“我”）。
- episode：值得作为“经历”长期保存的事件（没有就 null）。importance 1-10：日常刷网页 1-3，与用户的重要互动 5-8，重大事件 9-10。
- memories：最多 5 条新增/修改的长期记忆。
  * 关于用户的 fact/preference 只能来自用户本人说的话（侧边栏聊天，或在约定的网站上用户账号发来的消息），source 填原话。网页上其他人的内容不是关于用户的事实。
  * 可以记录关于其他人（person）或自己（about=self）的重要信息。
  * 已有记忆若被更正：op=update 并给出 id 和新的 text；若已不成立：op=past；若是错误：op=withdraw。
  * 不要重复已有记忆；不确定就不记。
- plans：若出现了新的约定或待办（例如答应了用户明天提醒他），给出更新后的完整「约定与计划」内容，否则 null。
格式：{"summary": "...", "episode": {"text": "...", "importance": 3, "keywords": ["..."]} | null, "memories": [{"op": "create", "kind": "fact", "about": "user", "text": "...", "importance": 5, "keywords": ["..."], "source": "..."}], "plans": null}`;

export async function consolidateActivation(messages: LlmMessage[], endSummary: string | undefined, reasonLabel: string): Promise<string> {
  const s = await loadSettings();
  const log = condense(messages.slice(1), 24000);
  let summary = endSummary?.trim() || '';
  if (!s.memory.enabled || !s.memory.autoSummarize) {
    if (!summary) summary = clip(log.split('\n').filter((l) => l.startsWith('【我】')).slice(-1)[0]?.slice(3) ?? '一次活动', 200);
    await pushRecent(summary);
    return summary;
  }
  const existing = await recall(log.slice(-3000), { k: 12, includePast: true, touch: false });
  const core = await getCoreBlocks();
  const plans = core.find((b) => b.id === 'plans')?.value ?? '';
  try {
    const { value, result } = await chatJson<ConsolidateOut>(s.model, {
      messages: [
        { role: 'system', content: CONSOLIDATE_SYSTEM },
        {
          role: 'user',
          content: `唤醒原因: ${reasonLabel}\n${endSummary ? `我结束时写的总结: ${endSummary}\n` : ''}\n## 相关的已有记忆\n${existing.map(formatCard).join('\n') || '（无）'}\n\n## 当前「约定与计划」\n${plans || '（空）'}\n\n## 活动记录\n${log}`,
        },
      ],
      thinking: 'none',
      maxTokens: 2000,
    });
    await track(result);
    summary = value.summary?.trim() || summary || '一次活动';
    if (value.episode?.text) {
      await createCard({ kind: 'episode', about: 'self', text: value.episode.text, importance: value.episode.importance ?? 3, keywords: value.episode.keywords, sources: [new Date().toISOString()] });
    }
    for (const m of (value.memories ?? []).slice(0, 5)) {
      try {
        if ((m.op === 'update' || m.op === 'past' || m.op === 'withdraw') && m.id) {
          await updateCard(m.id, m.op === 'update' ? { text: m.text, addSource: m.source } : { status: m.op === 'past' ? 'past' : 'withdrawn' });
        } else if (m.text && m.kind) {
          await createCard({ kind: m.kind, about: m.about ?? 'user', text: m.text, importance: m.importance, keywords: m.keywords, sources: m.source ? [m.source] : [] });
        }
      } catch { /* skip bad op */ }
    }
    if (typeof value.plans === 'string' && value.plans.trim()) {
      const b = core.find((x) => x.id === 'plans');
      if (b) await setCoreBlock('plans', clip(value.plans.trim(), b.limit)).catch(() => {});
    }
    broadcast({ type: 'memoryChanged' });
  } catch (e) {
    await feed({ kind: 'error', title: '记忆整理失败', body: String((e as Error).message) });
    if (!summary) summary = '一次活动（未能自动总结）';
  }
  await pushRecent(summary);
  return summary;
}

async function pushRecent(summary: string) {
  const list = await kvGet<Array<{ ts: number; summary: string }>>('recentActivity', []);
  list.push({ ts: Date.now(), summary: clip(summary, 300) });
  await kvSet('recentActivity', list.slice(-12));
}

export async function recentActivity(n = 6) {
  return (await kvGet<Array<{ ts: number; summary: string }>>('recentActivity', [])).slice(-n);
}

// ---------------- daily reflection ----------------

interface ReflectOut {
  diary?: string;
  reflections?: Array<{ text: string; importance?: number; keywords?: string[] }>;
  merge?: Array<{ keep: string; remove: string[]; text?: string }>;
  self?: string | null;
  impression?: string | null;
}

export async function dailyReflection(): Promise<void> {
  const s = await loadSettings();
  if (!s.memory.enabled || !s.model.apiKey) return;
  const tz = s.persona.timezone;
  const today = zonedParts(new Date(), tz).ymd;
  const last = await kvGet<string>('lastReflection', '');
  if (last === today) return;
  const cards = await allCards();
  const dayAgo = Date.now() - 26 * 3600_000;
  const todays = cards.filter((c) => c.createdAt >= dayAgo && c.kind !== 'diary');
  const chats = (await dbLatest<ChatMessage>(STORES.chat, 'ts', 60)).filter((m) => m.ts >= dayAgo).reverse();
  const recent = await recentActivity(12);
  if (!todays.length && !chats.length && !recent.length) { await kvSet('lastReflection', today); return; }
  const core = await getCoreBlocks();
  const pool = cards.filter((c) => c.status === 'current' && !['diary'].includes(c.kind)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 60);
  const prevImpression = cards.filter((c) => c.kind === 'impression' && c.about === 'user' && c.status === 'current').sort((a, b) => b.updatedAt - a.updatedAt)[0];

  const system = `${s.persona.persona.trim() ? s.persona.persona.trim() + '\n\n' : ''}现在是一天结束时的整理时间。请根据今天的经历输出 json：
{"diary": "今天的日记（用你自己的口吻和视角写，100-400字）",
 "reflections": [{"text": "从今天的经历中得到的、对以后有用的感悟或规律（最多3条，没有就空数组）", "importance": 5, "keywords": ["..."]}],
 "merge": [{"keep": "保留的记忆id", "remove": ["重复的记忆id"], "text": "合并后的内容"}],
 "self": "更新后的「我的近况」全文（简短；无需更新则 null）",
 "impression": "对用户的整体印象（基于事实，简短；无需更新则 null）"}
merge 只用于明显重复的记忆，最多 3 组，不确定就不要合并。不要编造今天没有发生的事。`;
  const user = `日期: ${today}
## 今天的活动
${recent.filter((r) => r.ts >= dayAgo).map((r) => '- ' + r.summary).join('\n') || '（无）'}
## 今天新增的记忆
${todays.map(formatCard).join('\n') || '（无）'}
## 今天和用户的聊天（侧边栏）
${chats.map((m) => `${m.from === 'user' ? '用户' : '我'}: ${clip(m.text, 300)}`).join('\n') || '（无）'}
## 核心记忆
${core.map((b) => `### ${b.label}\n${b.value || '（空）'}`).join('\n')}
## 现有记忆（用于查重合并）
${pool.map(formatCard).join('\n')}
${prevImpression ? `## 之前对用户的印象\n${prevImpression.text}` : ''}`;

  try {
    const { value, result } = await chatJson<ReflectOut>(s.model, { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], thinking: 'none', maxTokens: 3000 });
    await track(result);
    if (value.diary?.trim()) await createCard({ kind: 'diary', about: 'self', text: `${today} ${value.diary.trim()}`, importance: 4, keywords: ['日记', today] });
    for (const r of (value.reflections ?? []).slice(0, 3)) if (r.text) await createCard({ kind: 'reflection', about: 'self', text: r.text, importance: r.importance ?? 6, keywords: r.keywords });
    const ids = new Set(cards.map((c) => c.id));
    for (const m of (value.merge ?? []).slice(0, 3)) {
      if (!ids.has(m.keep) || !m.remove?.every((x) => ids.has(x) && x !== m.keep)) continue;
      if (m.text) await updateCard(m.keep, { text: m.text });
      for (const r of m.remove) await deleteCard(r);
    }
    if (value.self?.trim()) await setCoreBlock('self', clip(value.self.trim(), 1200)).catch(() => {});
    if (value.impression?.trim()) {
      if (prevImpression) await updateCard(prevImpression.id, { text: value.impression.trim() });
      else await createCard({ kind: 'impression', about: 'user', text: value.impression.trim(), importance: 7, pinned: true });
    }
    await kvSet('lastReflection', today);
    broadcast({ type: 'memoryChanged' });
    await feed({ kind: 'system', title: '完成了每日整理', body: value.diary ? clip(value.diary, 300) : undefined, level: 'ok' });
  } catch (e) {
    await feed({ kind: 'error', title: '每日整理失败', body: String((e as Error).message) });
  }
}
