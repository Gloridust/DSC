/**
 * Agent loop — a compact port of the pi-agent-core design (MIT, earendil-works/pi):
 *  - transcript of LLM messages; assistant messages are appended verbatim (incl. reasoning_content,
 *    which DeepSeek requires to be passed back when tools are used)
 *  - tool errors never break the loop: unknown tool / bad args / blocked / thrown → tool result with error
 *  - beforeToolCall (block / approve) and afterToolCall (rewrite result) hooks
 *  - steering queue: messages injected after the current tool batch (e.g. user chats mid-activation)
 *  - tool results may `terminate` the run
 *  - abort via AbortSignal
 *
 * Robustness additions: JSON-argument repair, truncated (length) tool calls are failed instead of run,
 * repeated-action detection, step/deadline wrap-up nudges, empty-response nudge, image pruning,
 * in-run compaction.
 */
import type { AgentTool, ContentPart, LlmMessage, ToolCall, ToolResultContent } from '../shared/types';
import type { ChatResult } from './llm';

export interface LoopEventMap {
  assistant: { content: string; reasoning: string; toolCalls: ToolCall[]; result: ChatResult };
  tool_start: { call: ToolCall; tool?: AgentTool; args: any };
  tool_end: { call: ToolCall; tool?: AgentTool; args: any; result: ToolResultContent; durationMs: number };
  notice: { text: string };
}
export type LoopEvent = { [K in keyof LoopEventMap]: { type: K } & LoopEventMap[K] }[keyof LoopEventMap];

export interface LoopConfig {
  llm: (messages: LlmMessage[], signal: AbortSignal) => Promise<ChatResult>;
  tools: AgentTool[];
  maxSteps: number;
  /** epoch ms; a function so time spent waiting for the user can be excluded */
  deadline: () => number;
  /** block = don't run (agent gets the reason); soft = expected pacing, not a failure */
  beforeToolCall?: (call: ToolCall, tool: AgentTool, args: any, messages: LlmMessage[]) => Promise<{ block?: string; soft?: boolean } | void>;
  afterToolCall?: (call: ToolCall, tool: AgentTool, args: any, result: ToolResultContent) => Promise<ToolResultContent>;
  drainSteering?: () => LlmMessage[];
  /** human pacing between steps; receives this step's tool results; resolves early on abort */
  pace?: (results: ToolResultContent[], signal: AbortSignal, hasSteering: () => boolean) => Promise<void>;
  /** peek (without draining) whether user messages are waiting */
  hasSteering?: () => boolean;
  /** returns a replacement transcript when compaction is needed */
  compact?: (messages: LlmMessage[], signal: AbortSignal) => Promise<LlmMessage[] | null>;
  onEvent?: (e: LoopEvent) => void | Promise<void>;
  toolContext: (call: ToolCall) => { activationId: string; update: (t: string) => void };
}

export type LoopEnd = { reason: 'done' | 'terminated' | 'max_steps' | 'deadline' | 'aborted' | 'error'; error?: string; summary?: string; steps: number };

/** tolerant JSON parse for tool arguments */
export function parseArgs(raw: string): { ok: true; value: any } | { ok: false; error: string } {
  const s = (raw ?? '').trim();
  if (!s) return { ok: true, value: {} };
  try { return { ok: true, value: JSON.parse(s) }; } catch { /* repair below */ }
  let t = s.replace(/^```(?:json)?\s*|```$/g, '');
  // trailing commas, single quotes are rare; try closing unbalanced braces/brackets
  t = t.replace(/,\s*([}\]])/g, '$1');
  const opens = (t.match(/{/g) ?? []).length - (t.match(/}/g) ?? []).length;
  const opensB = (t.match(/\[/g) ?? []).length - (t.match(/]/g) ?? []).length;
  if ((t.match(/"/g) ?? []).length % 2 === 1) t += '"';
  t += ']'.repeat(Math.max(0, opensB)) + '}'.repeat(Math.max(0, opens));
  try { return { ok: true, value: JSON.parse(t) }; } catch (e) { return { ok: false, error: `参数不是合法 JSON: ${(e as Error).message}` }; }
}

/** minimal JSON-schema check: required fields + primitive types; coerces "42" → 42 */
export function validateArgs(tool: AgentTool, args: any): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return '参数必须是对象';
  const schema = tool.parameters as any;
  for (const r of schema.required ?? []) if (args[r] === undefined || args[r] === null || args[r] === '') return `缺少必填参数 ${r}`;
  for (const [k, def] of Object.entries<any>(schema.properties ?? {})) {
    const v = args[k];
    if (v === undefined || v === null) { delete args[k]; continue; }
    if ((def.type === 'integer' || def.type === 'number') && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) args[k] = def.type === 'integer' ? Math.round(Number(v)) : Number(v);
    if (def.type === 'boolean' && typeof v === 'string') args[k] = v === 'true';
    if (def.type === 'array' && typeof v === 'string') args[k] = [v];
    if (def.type === 'string' && typeof v === 'number') args[k] = String(v);
    if (def.enum && !def.enum.includes(args[k])) return `参数 ${k} 只能是 ${def.enum.join(' / ')}`;
  }
  return null;
}

function countImages(messages: LlmMessage[]): number {
  let n = 0;
  for (const m of messages) if (Array.isArray((m as any).content)) for (const p of (m as any).content as ContentPart[]) if (p.type === 'image_url') n++;
  return n;
}

/** replace all but the newest `keep` images with a placeholder (batched, to limit prefix-cache breaks) */
export function pruneImages(messages: LlmMessage[], keep: number, force = false) {
  const total = countImages(messages);
  if (total <= keep || (!force && total <= keep + 3)) return;
  let toRemove = total - keep;
  for (const m of messages) {
    if (toRemove <= 0) break;
    const c = (m as any).content;
    if (!Array.isArray(c)) continue;
    (m as any).content = (c as ContentPart[]).map((p) => {
      if (p.type === 'image_url' && toRemove > 0) { toRemove--; return { type: 'text', text: '[较早的截图/图片已移除以节省上下文]' }; }
      return p;
    });
  }
}

/** tools whose results are bulky page dumps that go stale as soon as the page changes */
const SNAPSHOT_TOOLS = new Set(['read_page', 'get_text', 'find', 'run_js', 'fs_read', 'knowledge_search', 'tabs_list']);

/**
 * Replace all but the newest `keep` bulky page snapshots with a one-line stub. Stale snapshots are
 * the main source of context growth and their [refs] are invalid anyway. Only called at compaction
 * time (see runLoop) so the prefix cache is broken once, not every step.
 */
export function pruneSnapshots(messages: LlmMessage[], keep: number, minChars = 1200, force = false) {
  const nameOf = new Map<string, string>();
  for (const m of messages) if (m.role === 'assistant') for (const tc of m.tool_calls ?? []) nameOf.set(tc.id, tc.function.name);
  const idx: number[] = [];
  messages.forEach((m, i) => {
    if (m.role !== 'tool' || !SNAPSHOT_TOOLS.has(nameOf.get(m.tool_call_id) ?? '')) return;
    const text = typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
    if (text.length >= minChars && !text.startsWith('[较早的')) idx.push(i);
  });
  if (idx.length <= keep || (!force && idx.length <= keep + 4)) return;
  for (const i of idx.slice(0, idx.length - keep)) {
    const m = messages[i] as Extract<LlmMessage, { role: 'tool' }>;
    const text = typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
    const head = text.replace(/<untrusted_content[^>]*>\s*/, '').split('\n').find((l) => l.trim()) ?? '';
    m.content = `[较早的页面内容已省略（${nameOf.get(m.tool_call_id)}，原 ${text.length} 字，其中的元素编号已失效）${head ? '：' + head.slice(0, 120) : ''}]`;
  }
}

export async function runLoop(messages: LlmMessage[], cfg: LoopConfig, signal: AbortSignal): Promise<LoopEnd> {
  const byName = new Map(cfg.tools.map((t) => [t.name, t]));
  let steps = 0;
  let emptyNudges = 0;
  let wrapNudged = false;
  const recentCalls: string[] = [];
  const emit = async (e: LoopEvent) => { try { await cfg.onEvent?.(e); } catch { /* ui errors never break the loop */ } };

  while (true) {
    if (signal.aborted) return { reason: 'aborted', steps };
    if (steps >= cfg.maxSteps) return { reason: 'max_steps', steps };
    if (Date.now() > cfg.deadline()) return { reason: 'deadline', steps };

    // nudge to wrap up near the limits
    const minsLeft = (cfg.deadline() - Date.now()) / 60000;
    if (!wrapNudged && ((Number.isFinite(cfg.maxSteps) && steps >= cfg.maxSteps - 3) || minsLeft < 1.5)) {
      wrapNudged = true;
      messages.push({ role: 'user', content: '[系统提示] 本次活动的步数/时间快用完了。请尽快收尾：保存需要记住的事，然后调用 end_activation（或 finish_block）。' });
      await emit({ type: 'notice', text: '已提醒智能体收尾' });
    }

    if (cfg.compact) {
      const next = await cfg.compact(messages, signal);
      if (next) { messages.splice(0, messages.length, ...next); await emit({ type: 'notice', text: '上下文已压缩' }); }
    }
    // NOTE: history is append-only between compactions. Rewriting old messages (e.g. dropping stale
    // screenshots/snapshots every step) would break DeepSeek's prefix cache, and cache hits are ~50x
    // cheaper than misses — so trimming only happens inside cfg.compact, when we rewrite anyway.

    let res: ChatResult;
    try {
      res = await cfg.llm(messages, signal);
    } catch (e) {
      if (signal.aborted) return { reason: 'aborted', steps };
      return { reason: 'error', error: String((e as Error).message ?? e), steps };
    }
    steps++;

    const assistant: LlmMessage = { role: 'assistant', content: res.content || null, reasoning_content: res.reasoning || '' };
    if (res.toolCalls.length) (assistant as any).tool_calls = res.toolCalls;
    messages.push(assistant);
    await emit({ type: 'assistant', content: res.content, reasoning: res.reasoning, toolCalls: res.toolCalls, result: res });

    if (!res.toolCalls.length) {
      const steer = cfg.drainSteering?.() ?? [];
      if (steer.length) { messages.push(...steer); continue; }
      if (!res.content.trim() && emptyNudges < 1) {
        emptyNudges++;
        messages.push({ role: 'user', content: '[系统提示] 你没有输出任何内容。如果想继续，就调用工具；如果这次没什么要做的，就调用 end_activation。' });
        continue;
      }
      if (res.finishReason === 'length') {
        messages.push({ role: 'user', content: '[系统提示] 你的输出被截断了，请简短一些继续。' });
        continue;
      }
      return { reason: 'done', steps };
    }

    let terminate = false;
    let summary: string | undefined;
    const batch: ToolResultContent[] = [];
    for (const call of res.toolCalls) {
      const tool = byName.get(call.function.name);
      const started = Date.now();
      let result: ToolResultContent;
      let args: any = {};
      if (res.finishReason === 'length') {
        result = { content: [{ type: 'text', text: '输出被截断，工具调用参数不完整，未执行。请重试（参数更短一些）。' }], isError: true };
      } else if (!tool) {
        result = { content: [{ type: 'text', text: `没有名为 ${call.function.name} 的工具。可用工具: ${[...byName.keys()].join(', ')}` }], isError: true };
      } else {
        const parsed = parseArgs(call.function.arguments);
        if (!parsed.ok) result = { content: [{ type: 'text', text: parsed.error }], isError: true };
        else {
          args = parsed.value;
          const bad = validateArgs(tool, args);
          if (bad) result = { content: [{ type: 'text', text: `参数错误: ${bad}` }], isError: true };
          else {
            // repeated identical action detection
            const sig = `${tool.name}:${JSON.stringify(args)}`;
            recentCalls.push(sig);
            if (recentCalls.length > 6) recentCalls.shift();
            const repeats = recentCalls.filter((x) => x === sig).length;
            await emit({ type: 'tool_start', call, tool, args });
            const gate = await cfg.beforeToolCall?.(call, tool, args, messages).catch((e) => ({ block: `审查出错: ${(e as Error).message}`, soft: false }));
            if (gate && gate.block) {
              result = { content: [{ type: 'text', text: `动作未执行：${gate.block}` }], isError: true, details: { blocked: true, soft: !!gate.soft } };
            } else {
              try {
                const ctx = cfg.toolContext(call);
                result = await tool.execute(call.id, args, { signal, activationId: ctx.activationId, update: ctx.update });
              } catch (e) {
                if (signal.aborted) return { reason: 'aborted', steps };
                result = { content: [{ type: 'text', text: `执行失败: ${(e as Error).message ?? e}` }], isError: true };
              }
              if (repeats >= 3 && tool.risk !== 'read') {
                result.content.push({ type: 'text', text: '[系统提示] 你已经连续多次执行完全相同的操作，似乎没有效果。换一种方法（例如先 screenshot 看清楚），或者放弃这件事。' });
              }
            }
            if (cfg.afterToolCall) {
              try { result = await cfg.afterToolCall(call, tool, args, result); } catch (e) {
                if (signal.aborted) return { reason: 'aborted', steps };
                result = { content: [{ type: 'text', text: `安全审查失败，内容已丢弃: ${(e as Error).message}` }], isError: true };
              }
            }
          }
        }
      }
      batch.push(result);
      if (result.terminate) { terminate = true; summary = (result.details as any)?.summary ?? summary; }
      messages.push({ role: 'tool', tool_call_id: call.id, content: result.content.length === 1 && result.content[0].type === 'text' ? result.content[0].text : result.content });
      await emit({ type: 'tool_end', call, tool, args, result, durationMs: Date.now() - started });
      if (signal.aborted) return { reason: 'aborted', steps };
    }
    if (terminate) return { reason: 'terminated', steps, summary };
    // act like a person: pause before the next decision (skipped when the user is waiting)
    if (cfg.pace) await cfg.pace(batch, signal, () => cfg.hasSteering?.() ?? false);
    if (signal.aborted) return { reason: 'aborted', steps };
    const steer = cfg.drainSteering?.() ?? [];
    if (steer.length) messages.push(...steer);
  }
}

/**
 * Human-like pause between steps: base random delay plus reading time for fresh page text
 * (~30 chars/s, capped at 2× the max delay). Returns early on abort or when the user is waiting.
 */
export function paceDelayMs(results: ToolResultContent[], minSec: number, maxSec: number, reading: boolean, rand = Math.random()): number {
  const lo = Math.max(0, minSec), hi = Math.max(lo, maxSec);
  let ms = (lo + rand * (hi - lo)) * 1000;
  if (reading) {
    let chars = 0;
    for (const r of results) {
      if (!r.untrusted || r.isError) continue;
      for (const p of r.content) if (p.type === 'text') chars += p.text.replace(/<\/?untrusted_content[^>]*>|\[\d+\][^\n]*\n?/g, '').replace(/\s+/g, '').length;
    }
    ms += Math.min((chars / 30) * 1000, hi * 2 * 1000);
  }
  return Math.round(ms);
}

export async function sleepInterruptible(ms: number, signal: AbortSignal, interrupt: () => boolean): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (signal.aborted || interrupt()) return;
    await new Promise((r) => setTimeout(r, Math.min(500, end - Date.now())));
  }
}
