/**
 * Scheduler: 作息安排 blocks with floating start/end, autonomous wake intervals, the agent's own
 * self-scheduled wakes, routines (fixed-time tasks), daily reflection and budgets.
 * Uses chrome.alarms so it survives service-worker shutdowns.
 */
import type { Settings, ScheduleBlock } from '../shared/settings';
import type { ActivationReason } from '../shared/types';
import { kvGet, kvSet, loadSettings } from '../shared/db';
import { hmToMin, tzOf, zonedParts } from '../shared/text';
import { getState, getToday, setState } from './state';
import { isPeak } from './llm';

// ---------------- time-zone math ----------------

function offsetMs(at: number, tz: string): number {
  const p = zonedParts(new Date(at), tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute);
  return asUtc - Math.floor(at / 60000) * 60000;
}

/** local wall-clock (ymd + minutes since midnight, may exceed 1440) → epoch ms */
export function localToUtc(ymd: string, minutes: number, tz: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, 0) + minutes * 60000;
  let t = naive - offsetMs(naive, tz);
  t = naive - offsetMs(t, tz); // second pass handles DST edges
  return t;
}

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function weekdayOf(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** deterministic per (block, day) random in [0,1) so the floating start is stable within a day */
function seeded(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}

const rand = (a: number, b: number) => a + Math.random() * Math.max(0, b - a);

// ---------------- blocks ----------------

export interface BlockOccurrence {
  block: ScheduleBlock;
  key: string; // blockId@ymd
  ymd: string;
  nominalStart: number;
  start: number;   // actual (floated) start
  softEnd: number; // agent may wrap up from here
  end: number;     // nominal end
  hardEnd: number; // hard stop
}

export function occurrence(block: ScheduleBlock, ymd: string, tz: string): BlockOccurrence {
  const sMin = hmToMin(block.start);
  let eMin = hmToMin(block.end === '24:00' ? '24:00' : block.end);
  if (block.end === '24:00') eMin = 1440;
  if (eMin <= sMin) eMin += 1440; // crosses midnight
  const [sf0, sf1] = block.startFloat;
  const [ef0, ef1] = block.endFloat;
  const startOffset = Math.round(sf0 + seeded(block.id + ymd) * (sf1 - sf0));
  const nominalStart = localToUtc(ymd, sMin, tz);
  const end = localToUtc(ymd, eMin, tz);
  const start = Math.min(nominalStart + startOffset * 60000, end - 5 * 60000);
  return {
    block, ymd, key: `${block.id}@${ymd}`,
    nominalStart,
    start,
    softEnd: Math.max(start, end + Math.min(0, ef0) * 60000),
    end,
    hardEnd: Math.max(start + 5 * 60000, end + Math.max(0, ef1) * 60000),
  };
}

/** occurrences overlapping [from - 1 day, from + days] */
export function occurrences(s: Settings, from: number, days = 8): BlockOccurrence[] {
  const tz = tzOf(s.persona.timezone);
  const today = zonedParts(new Date(from), tz).ymd;
  const out: BlockOccurrence[] = [];
  for (let i = -1; i <= days; i++) {
    const ymd = addDays(today, i);
    const wd = weekdayOf(ymd);
    for (const b of s.schedule.blocks) {
      if (!b.enabled || !b.days.includes(wd)) continue;
      out.push(occurrence(b, ymd, tz));
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

async function finishedKeys(): Promise<Record<string, number>> {
  return kvGet<Record<string, number>>('finishedBlocks', {});
}

export async function markBlockFinished(key: string) {
  const f = await finishedKeys();
  f[key] = Date.now();
  // keep only last ~60 entries
  const entries = Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, 60);
  await kvSet('finishedBlocks', Object.fromEntries(entries));
}

export async function currentBlock(s: Settings, now = Date.now()): Promise<{ occ: BlockOccurrence; phase: 'normal' | 'wrapup' } | null> {
  const fin = await finishedKeys();
  const cur = occurrences(s, now, 1).filter((o) => o.start <= now && now < o.hardEnd && !fin[o.key]);
  if (!cur.length) return null;
  // if overlapping, prefer the one that started most recently
  const occ = cur.sort((a, b) => b.start - a.start)[0];
  return { occ, phase: now >= occ.softEnd ? 'wrapup' : 'normal' };
}

export async function nextBlockStart(s: Settings, now = Date.now()): Promise<BlockOccurrence | null> {
  const fin = await finishedKeys();
  return occurrences(s, now).find((o) => o.start > now && !fin[o.key]) ?? null;
}

export async function isAwake(s: Settings, at = Date.now()): Promise<boolean> {
  if (!s.schedule.blocks.some((b) => b.enabled)) return true; // no blocks defined → always awake
  return !!(await currentBlock(s, at));
}

// ---------------- budget ----------------

export const billableTokens = (t: { promptTokens: number; cacheHitTokens: number; completionTokens: number }) =>
  Math.max(0, t.promptTokens - t.cacheHitTokens) + t.completionTokens;

export async function budgetExceeded(s: Settings): Promise<string | null> {
  const t = await getToday();
  if (s.budget.maxActivationsPerDay > 0 && t.activations >= s.budget.maxActivationsPerDay) return `今日活动次数已达上限 ${s.budget.maxActivationsPerDay}`;
  // cache hits are ~50x cheaper and dominate long agent runs, so they don't count against the token budget
  if (s.budget.maxTokensPerDay > 0 && billableTokens(t) >= s.budget.maxTokensPerDay) return '今日 token 用量已达上限';
  if (s.budget.maxCostPerDay > 0 && t.costUsd >= s.budget.maxCostPerDay) return `今日费用已达上限 $${s.budget.maxCostPerDay}`;
  return null;
}

/** epoch ms of local midnight today (agent timezone) */
export async function dayStart(s: Settings, now = Date.now()): Promise<number> {
  const tz = tzOf(s.persona.timezone);
  return localToUtc(zonedParts(new Date(now), tz).ymd, 0, tz);
}

// ---------------- self wake ----------------

interface SelfWake { at: number; reason: string }

export async function setSelfWake(minutes?: number, at?: string, reason = ''): Promise<{ ok: boolean; at?: number; error?: string }> {
  const s = await loadSettings();
  const now = Date.now();
  let t: number;
  if (at && /^\d{1,2}:\d{2}$/.test(at)) {
    const tz = tzOf(s.persona.timezone);
    const ymd = zonedParts(new Date(now), tz).ymd;
    t = localToUtc(ymd, hmToMin(at), tz);
    if (t <= now) t = localToUtc(addDays(ymd, 1), hmToMin(at), tz);
  } else if (typeof minutes === 'number' && minutes > 0) {
    t = now + minutes * 60000;
  } else return { ok: false, error: '需要 minutes 或 at' };
  if (t < now + s.schedule.selfWakeMinMin * 60000) t = now + s.schedule.selfWakeMinMin * 60000;
  if (t > now + 7 * 86400_000) return { ok: false, error: '最多只能安排 7 天以内' };
  if (!s.schedule.selfWakeWhileAsleep && !(await isAwake(s, t))) {
    const nb = await nextBlockStart(s, t - 1);
    return { ok: false, error: `那个时间你在休息（不在作息安排内）。${nb ? `下一个时段「${nb.block.name}」约在 ${new Date(nb.start).toLocaleString()} 开始。` : ''}请选择作息时间内的时间。` };
  }
  await kvSet<SelfWake | null>('selfWake', { at: t, reason });
  return { ok: true, at: t };
}

export async function takeSelfWake(): Promise<SelfWake | null> {
  const w = await kvGet<SelfWake | null>('selfWake', null);
  if (w && w.at <= Date.now() + 60000) { await kvSet('selfWake', null); return w; }
  return null;
}

// ---------------- planning ----------------

export interface WakePlan { at: number; reason: string; kind: 'schedule' | 'self' }

export async function planNextWake(s: Settings, now = Date.now()): Promise<WakePlan | null> {
  if (s.paused || !s.schedule.enabled || !s.model.apiKey) return null;
  const self = await kvGet<SelfWake | null>('selfWake', null);
  const budget = await budgetExceeded(s);
  if (budget) {
    // try again tomorrow morning (stats reset by date)
    const tz = tzOf(s.persona.timezone);
    const tomorrow = addDays(zonedParts(new Date(now), tz).ymd, 1);
    return { at: localToUtc(tomorrow, 5, tz), reason: `${budget}，明天再继续`, kind: 'schedule' };
  }

  let plan: WakePlan | null = null;
  const noBlocks = !s.schedule.blocks.some((b) => b.enabled);
  const cur = noBlocks ? null : await currentBlock(s, now);
  const gMin = s.schedule.intervalMinMin, gMax = Math.max(gMin, s.schedule.intervalMaxMin);

  if (noBlocks) {
    plan = { at: now + rand(gMin, gMax) * 60000, reason: '例行醒来', kind: 'schedule' };
  } else if (cur) {
    const b = cur.occ.block;
    const iMin = b.intervalMinMin > 0 ? b.intervalMinMin : gMin;
    const iMax = b.intervalMaxMin > 0 ? Math.max(iMin, b.intervalMaxMin) : gMax;
    let t = now + rand(iMin, iMax) * 60000;
    if (t >= cur.occ.hardEnd) {
      // make sure the agent gets one chance inside the flexible wrap-up window
      if (now < cur.occ.softEnd) t = cur.occ.softEnd + rand(0, Math.min(15, (cur.occ.hardEnd - cur.occ.softEnd) / 60000 / 2)) * 60000;
      else t = Infinity;
    }
    if (t !== Infinity) plan = { at: t, reason: `「${b.name}」时段中${t >= cur.occ.softEnd ? '（弹性收尾期）' : ''}`, kind: 'schedule' };
  }
  if (!plan) {
    const nb = await nextBlockStart(s, now);
    if (nb) plan = { at: nb.start, reason: `「${nb.block.name}」时段开始`, kind: 'schedule' };
  }

  if (plan && s.budget.preferOffPeak && isPeak(new Date(plan.at))) {
    // shift into the next off-peak minute if that's still within the current block
    let t = plan.at;
    for (let i = 0; i < 48 && isPeak(new Date(t)); i++) t += 5 * 60000;
    if (cur && t < cur.occ.hardEnd) plan = { ...plan, at: t, reason: plan.reason + '（避开高峰）' };
  }

  // the agent's own reminder is an *extra* wake-up: it never cancels the regular rhythm of the
  // current block (otherwise one far-away reminder would silence the agent for hours)
  if (self && self.at > now - 60000 && (!plan || self.at <= plan.at)) {
    plan = { at: Math.max(self.at, now + 30000), reason: self.reason || '你给自己定的提醒', kind: 'self' };
  }
  return plan;
}

/**
 * Plan the next wake-up and set the alarm.
 *
 * `force: false` (service-worker restarts, maintenance, routines) keeps an already-planned future
 * wake-up. MV3 workers are torn down after ~30 s idle and restarted by any event (e.g. any tab's title
 * changing); re-randomising "now + 10–30 min" on every restart kept pushing the wake-up into the
 * future so routine wake-ups never fired. Only a new, *earlier* self-reminder may move it.
 * `force: true` (activation finished, settings changed, user asked) plans from scratch.
 */
export async function reschedule(opts: { force?: boolean } = {}): Promise<WakePlan | null> {
  const s = await loadSettings();
  const plan = await planNextWake(s);
  const existing = await chrome.alarms.get('wake');
  const keep = !opts.force && plan && existing && existing.scheduledTime > Date.now() + 2000 &&
    !(plan.kind === 'self' && plan.at < existing.scheduledTime - 30_000);
  if (keep) {
    // nothing to do; the planned wake-up stands
  } else if (plan) {
    await chrome.alarms.clear('wake');
    await chrome.alarms.create('wake', { when: Math.max(Date.now() + 5000, plan.at) });
    await setState({ nextWakeAt: plan.at, nextWakeReason: plan.reason });
  } else {
    await chrome.alarms.clear('wake');
    await setState({ nextWakeAt: undefined, nextWakeReason: s.paused ? '已暂停' : !s.model.apiKey ? '未配置 API Key' : '无作息安排' });
  }
  const st = await getState();
  if (st.status !== 'active' && st.status !== 'paused' && st.status !== 'unconfigured') {
    await setState({ status: (await isAwake(s)) ? 'idle' : 'sleeping' });
  }
  await scheduleRoutines(s);
  await scheduleReflection(s);
  return plan;
}

// ---------------- routines & reflection ----------------

export function nextAt(hm: string, days: number[], tz: string, from = Date.now(), jitterMin = 0): number | null {
  const z = tzOf(tz);
  const today = zonedParts(new Date(from), z).ymd;
  for (let i = 0; i <= 8; i++) {
    const ymd = addDays(today, i);
    if (days.length && !days.includes(weekdayOf(ymd))) continue;
    const t = localToUtc(ymd, hmToMin(hm), z) + (jitterMin ? rand(-jitterMin, jitterMin) * 60000 : 0);
    if (t > from + 30000) return t;
  }
  return null;
}

async function scheduleRoutines(s: Settings) {
  const existing = (await chrome.alarms.getAll()).filter((a) => a.name.startsWith('routine:'));
  const want = new Set(s.schedule.routines.filter((r) => r.enabled).map((r) => 'routine:' + r.id));
  for (const a of existing) if (!want.has(a.name)) await chrome.alarms.clear(a.name);
  for (const r of s.schedule.routines) {
    if (!r.enabled) continue;
    const name = 'routine:' + r.id;
    const cur = existing.find((a) => a.name === name);
    if (cur && cur.scheduledTime > Date.now()) continue; // keep jittered time stable
    const t = nextAt(r.time, r.days, s.persona.timezone, Date.now(), r.jitterMin);
    if (t) await chrome.alarms.create(name, { when: t });
  }
}

async function scheduleReflection(s: Settings) {
  if (!s.memory.enabled || !s.memory.reflectionTime) { await chrome.alarms.clear('reflection'); return; }
  const a = await chrome.alarms.get('reflection');
  if (a && a.scheduledTime > Date.now()) return;
  const t = nextAt(s.memory.reflectionTime, [], s.persona.timezone);
  if (t) await chrome.alarms.create('reflection', { when: t });
}

/** text for the activation context describing where the agent is in its day */
export async function scheduleNote(s: Settings, now = Date.now()): Promise<{ text: string; occ?: BlockOccurrence; firstInBlock: boolean }> {
  const fmt = (t: number) => {
    const p = zonedParts(new Date(t), s.persona.timezone);
    return p.hm;
  };
  if (!s.schedule.blocks.some((b) => b.enabled)) return { text: '作息: 未设置时段（全天可活动）', firstInBlock: false };
  const cur = await currentBlock(s, now);
  const nb = await nextBlockStart(s, now);
  const st = await getState();
  if (!cur) {
    return { text: `作息: 当前不在任何时段内（休息时间）。${nb ? `下一个时段「${nb.block.name}」约 ${fmt(nb.start)} 开始。` : ''}被叫醒处理完事情后就可以继续休息。`, firstInBlock: false };
  }
  const o = cur.occ;
  const first = st.lastBlockKey !== o.key;
  const lines = [
    `作息: 当前时段「${o.block.name}」${fmt(o.nominalStart)}–${fmt(o.end)}${o.block.activity ? `，安排: ${o.block.activity}` : ''}`,
  ];
  if (first) lines.push(`这是今天这个时段的第一次活动。`);
  if (cur.phase === 'wrapup') {
    lines.push(`现在处于弹性收尾期（${fmt(o.softEnd)}–${fmt(o.hardEnd)}）。你可以自己决定：如果觉得今天这段已经够了（例如没什么有意思的内容、也没人找你），就调用 finish_block 提前结束这个时段去休息；如果还想继续，最晚到 ${fmt(o.hardEnd)}。`);
  } else {
    lines.push(`弹性收尾期从 ${fmt(o.softEnd)} 开始，最晚 ${fmt(o.hardEnd)} 结束。`);
  }
  if (nb) lines.push(`之后的时段: 「${nb.block.name}」约 ${fmt(nb.start)}。`);
  return { text: lines.join('\n'), occ: o, firstInBlock: first };
}

// ---------------- activation deadline ----------------

/** when an activation must wrap up. 0 limits = unlimited, but scheduled activations still end at
 * their block's hard end, and activations with no bound at all get a 2-hour safety net. */
const SAFETY_NET_MS = 2 * 3600_000;
export function activationDeadline(s: Settings, reason: ActivationReason, startedAt: number, blockHardEnd: number | undefined, waited: () => number): () => number {
  return () => {
    let t = s.schedule.maxMinutesPerActivation > 0 ? startedAt + s.schedule.maxMinutesPerActivation * 60_000 : Infinity;
    // user / routine / trigger / manual activations are not cut short by the block end
    if ((reason.type === 'schedule' || reason.type === 'self') && blockHardEnd) t = Math.min(t, Math.max(blockHardEnd, startedAt + 5 * 60_000));
    if (t === Infinity) t = startedAt + SAFETY_NET_MS;
    return t + waited();
  };
}

