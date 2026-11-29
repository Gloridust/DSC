/** Runtime state (persisted in chrome.storage.session-like kv so it survives SW restarts) + daily stats. */
import type { DayStats, RuntimeState } from '../shared/types';
import { STORES, dbGet, dbPut, kvGet, kvSet, loadSettings } from '../shared/db';
import { zonedParts } from '../shared/text';

let cache: RuntimeState | null = null;

const DEFAULT: RuntimeState = { status: 'idle', consecutiveBlocks: 0, agentTabIds: [] };

export async function getState(): Promise<RuntimeState> {
  if (!cache) cache = { ...DEFAULT, ...(await kvGet<RuntimeState>('runtime', DEFAULT)) };
  return cache;
}

/**
 * The service worker is restarted by every browser event (any tab's title change…), and each restart
 * re-asserts the status. Skip the IndexedDB write when nothing actually changes.
 */
export async function setState(patch: Partial<RuntimeState>): Promise<RuntimeState> {
  const s = await getState();
  const changed = Object.entries(patch).some(([k, v]) => JSON.stringify((s as any)[k]) !== JSON.stringify(v));
  if (!changed) return s;
  Object.assign(s, patch);
  await kvSet('runtime', s);
  return s;
}

export async function todayKey(): Promise<string> {
  const s = await loadSettings();
  return zonedParts(new Date(), s.persona.timezone).ymd;
}

export async function getToday(): Promise<DayStats> {
  const date = await todayKey();
  return (await dbGet<DayStats>(STORES.stats, date)) ?? { date, activations: 0, promptTokens: 0, cacheHitTokens: 0, completionTokens: 0, costUsd: 0, toolCalls: 0, blocked: 0 };
}

export async function bumpToday(patch: Partial<Omit<DayStats, 'date'>>): Promise<DayStats> {
  const t = await getToday();
  for (const [k, v] of Object.entries(patch)) (t as any)[k] = ((t as any)[k] ?? 0) + (v as number);
  await dbPut(STORES.stats, t);
  return t;
}
