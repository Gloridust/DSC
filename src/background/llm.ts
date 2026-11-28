/**
 * DeepSeek (OpenAI-compatible) chat-completions client.
 * - streaming SSE parser (skips `: keep-alive` comments)
 * - thinking mode: `thinking:{type}` + `reasoning_effort`; reasoning_content is returned so the
 *   caller can pass it back verbatim (required by DeepSeek when tools are present)
 * - retries on 429/5xx with exponential backoff
 * - usage → cost (off-peak / peak pricing)
 */
import type { LlmMessage, ToolCall, Usage } from '../shared/types';
import { effectiveBaseUrl, type ModelSettings, type ThinkingEffort } from '../shared/settings';

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatRequest {
  messages: LlmMessage[];
  tools?: ToolSpec[];
  model?: string;
  thinking?: ThinkingEffort;
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onDelta?: (d: { reasoning?: string; content?: string }) => void;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: Usage;
  model: string;
  costUsd: number;
}

export class LlmError extends Error {
  constructor(message: string, public status?: number, public retryable = false) { super(message); }
}

// USD per 1M tokens, [off-peak, peak]
const PRICING: Record<string, { hit: [number, number]; miss: [number, number]; out: [number, number] }> = {
  'deepseek-flash': { hit: [0.003, 0.006], miss: [0.15, 0.3], out: [0.6, 1.2] },
  'deepseek-v4-pro': { hit: [0.022, 0.044], miss: [0.66, 1.32], out: [1.98, 3.96] },
};

/** DeepSeek peak: Mon–Fri 01:00–04:00 and 06:00–10:00 UTC */
export function isPeak(d = new Date()): boolean {
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

export function costOf(model: string, u: Usage, at = new Date()): number {
  const p = PRICING[model] ?? PRICING['deepseek-flash'];
  const i = isPeak(at) ? 1 : 0;
  const hit = u.prompt_cache_hit_tokens ?? 0;
  const miss = u.prompt_cache_miss_tokens ?? Math.max(0, u.prompt_tokens - hit);
  return (hit * p.hit[i] + miss * p.miss[i] + u.completion_tokens * p.out[i]) / 1e6;
}

function headers(m: ModelSettings): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${m.apiKey.trim()}` };
  if (m.extraHeaders.trim()) {
    try { Object.assign(h, JSON.parse(m.extraHeaders)); } catch { /* ignore bad json */ }
  }
  return h;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); rej(new LlmError('aborted')); }, { once: true });
  });

export async function chat(settings: ModelSettings, req: ChatRequest): Promise<ChatResult> {
  if (!settings.apiKey.trim()) throw new LlmError('未设置 API Key', 401);
  const model = req.model || settings.model;
  const effort = req.thinking ?? settings.thinking;
  const body: Record<string, unknown> = {
    model,
    messages: req.messages,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: req.maxTokens ?? settings.maxOutputTokens,
  };
  if (effort === 'none') {
    body.thinking = { type: 'disabled' };
    body.temperature = req.temperature ?? settings.temperature;
  } else {
    body.thinking = { type: 'enabled' };
    body.reasoning_effort = effort;
  }
  if (req.tools?.length) { body.tools = req.tools; body.tool_choice = 'auto'; }
  if (req.json) body.response_format = { type: 'json_object' };
  if (settings.userId.trim()) body.user_id = settings.userId.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 512);

  const url = `${effectiveBaseUrl(settings)}/chat/completions`;
  let attempt = 0;
  for (;;) {
    try {
      return await once(url, settings, body, model, req);
    } catch (e) {
      const err = e instanceof LlmError ? e : new LlmError(String((e as Error)?.message ?? e), undefined, true);
      if (req.signal?.aborted || err.message === 'aborted') throw new LlmError('aborted');
      if (!err.retryable || attempt >= settings.maxRetries) throw err;
      attempt++;
      await sleep(Math.min(30000, 1500 * 2 ** attempt + Math.random() * 1000), req.signal);
    }
  }
}

async function once(url: string, settings: ModelSettings, body: Record<string, unknown>, model: string, req: ChatRequest): Promise<ChatResult> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  req.signal?.addEventListener('abort', onAbort, { once: true });
  // idle timeout: reset whenever bytes arrive
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), settings.requestTimeoutSec * 1000); };
  arm();
  try {
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers: headers(settings), body: JSON.stringify(body), signal: ctrl.signal });
    } catch (e) {
      if (req.signal?.aborted) throw new LlmError('aborted');
      throw new LlmError(`网络错误: ${(e as Error).message}`, undefined, true);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = text;
      try { msg = JSON.parse(text)?.error?.message ?? text; } catch { /* keep text */ }
      const hint: Record<number, string> = { 401: 'API Key 无效', 402: '余额不足', 422: '参数错误', 429: '请求过于频繁 / 并发超限', 503: '服务繁忙' };
      throw new LlmError(`${res.status} ${hint[res.status] ?? ''} ${msg}`.trim(), res.status, res.status === 429 || res.status >= 500);
    }
    if (!res.body) throw new LlmError('empty response body', res.status, true);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let content = '';
    let reasoning = '';
    let finishReason = '';
    let usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const calls: ToolCall[] = [];
    let done = false;

    while (!done) {
      const { value, done: rdone } = await reader.read();
      if (rdone) break;
      arm();
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line || line.startsWith(':')) continue; // keep-alive comment
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { done = true; break; }
        let chunk: any;
        try { chunk = JSON.parse(data); } catch { continue; }
        if (chunk.error) throw new LlmError(chunk.error.message ?? 'stream error', undefined, true);
        if (chunk.usage) usage = chunk.usage;
        const ch = chunk.choices?.[0];
        if (!ch) continue;
        const d = ch.delta ?? {};
        if (d.reasoning_content) { reasoning += d.reasoning_content; req.onDelta?.({ reasoning: d.reasoning_content }); }
        if (d.content) { content += d.content; req.onDelta?.({ content: d.content }); }
        if (Array.isArray(d.tool_calls)) {
          for (const tc of d.tool_calls) {
            const i = tc.index ?? calls.length;
            if (!calls[i]) calls[i] = { id: tc.id ?? '', type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) calls[i].id = tc.id;
            if (tc.function?.name) calls[i].function.name += tc.function.name;
            if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
          }
        }
        if (ch.finish_reason) finishReason = ch.finish_reason;
      }
    }
    if (finishReason === 'insufficient_system_resource') throw new LlmError('DeepSeek 资源不足，稍后重试', 503, true);
    const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
    return { content, reasoning, toolCalls, finishReason, usage, model, costUsd: costOf(model, usage) };
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener('abort', onAbort);
  }
}

/** JSON-mode helper with one retry on blank / unparsable output. */
export async function chatJson<T>(settings: ModelSettings, req: Omit<ChatRequest, 'json'>): Promise<{ value: T; result: ChatResult }> {
  let last: ChatResult | undefined;
  for (let i = 0; i < 2; i++) {
    const result = await chat(settings, { ...req, json: true });
    last = result;
    const txt = result.content.trim().replace(/^```(?:json)?|```$/g, '').trim();
    if (!txt) continue;
    try { return { value: JSON.parse(txt) as T, result }; } catch { /* retry */ }
  }
  throw new LlmError(`模型未返回有效 JSON: ${last?.content.slice(0, 200) ?? ''}`);
}
