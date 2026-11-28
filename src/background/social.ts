/**
 * 互动节奏: classify public social actions (follow / reply / post / like) from the action about to
 * run and enforce per-hour / per-day caps and minimum gaps. Site-agnostic heuristics on the target
 * element's accessible label; tuned for X, TikTok, Telegram-style UIs.
 */
import type { SocialAction, Settings } from '../shared/settings';
import { kvGet, kvSet } from '../shared/db';
import { INITIATIVE_TIERS } from '../shared/settings';
import { hmToMin, zonedParts } from '../shared/text';

export const SOCIAL_LABEL: Record<SocialAction, string> = { follow: '关注', reply: '回复/评论', post: '发帖', like: '点赞', chat: '私聊消息' };

/** private messaging surfaces: Telegram/WhatsApp/Discord/Messenger web, X/Instagram DMs */
export function isPrivateChat(url: string): boolean {
  return /^https?:\/\/([^/]*\.)?(web\.telegram\.org|web\.whatsapp\.com|discord\.com\/channels\/@me|messenger\.com)/i.test(url) ||
    /^https?:\/\/([^/]*\.)?(x|twitter)\.com\/(messages|i\/chat)/i.test(url) || /instagram\.com\/direct\//i.test(url) || /tiktok\.com\/messages/i.test(url);
}

/** the element's own label (strip "(所在区域: …)" context and the "[n] role" prefix) */
function labelOf(desc: string): string {
  const own = desc.split(' (所在区域')[0];
  const m = own.match(/"([^"]*)"/);
  return (m ? m[1] : own).trim();
}

/**
 * Decide which social action a tool call performs, or null.
 *  - follow: a "Follow"/"关注" button (not "Following"/"已关注"/"Unfollow")
 *  - like:   a "Like"/"喜欢"/"点赞" button (not already liked)
 *  - reply:  the *submit* button of a reply composer ("Reply"/"回复"/"评论"/"发送评论") — not the
 *            per-post "163 Replies. Reply" button that merely opens the composer
 *  - post:   the submit button of a new-post composer ("Post"/"发帖"/"发布"/"Tweet")
 *  - typing with submit=true into a comment / message box counts as reply
 */
export function classifySocial(tool: string, args: any, targetDesc: string, url = ''): SocialAction | null {
  const a = classifyRaw(tool, args, targetDesc, url);
  // sending something inside a private chat is a chat message, not a public reply/post
  if ((a === 'reply' || a === 'post') && isPrivateChat(url)) return 'chat';
  return a;
}

function classifyRaw(tool: string, args: any, targetDesc: string, url: string): SocialAction | null {
  const label = labelOf(targetDesc || '');
  const l = label.toLowerCase();
  if (tool === 'click') {
    if (!label) return null;
    if (/(following|unfollow|已关注|取消关注|正在关注|互相关注)/i.test(label)) return null;
    if (/^(follow|关注)(\s*@?\S*)?$/i.test(label) || /^follow @/i.test(label) || /^\+?\s*关注/.test(label)) return 'follow';
    if (/(liked|unlike|已赞|取消点赞|已喜欢)/i.test(label)) return null;
    if (/^(\d[\d.,kKmM万]*\s+likes?\.\s*)?like$/i.test(l) || /^(赞|点赞|喜欢)$/.test(label)) return 'like';
    if (/replies?\.\s*reply$/i.test(l) || /\d/.test(label)) return null; // opens composer / counters
    if (/^(reply|回复|评论|发送评论|发表评论|comment|post reply)$/i.test(label)) return 'reply';
    if (/^(send|发送)$/i.test(label)) return isPrivateChat(url) ? 'chat' : null; // unknown chat apps: don't throttle
    if (/^(post|post all|tweet|发帖|发布|发推|发表)$/i.test(label)) {
      // on X a "Post" button inside a status page reply box is a reply
      return /\/status\/\d+/.test(url) ? 'reply' : 'post';
    }
    return null;
  }
  if (tool === 'type' && args?.submit) {
    if (/(comment|评论|reply|回复)/i.test(targetDesc)) return 'reply';
    if (/(message|消息|写点什么|发送消息)/i.test(targetDesc)) return 'reply';
    return null;
  }
  return null;
}

interface LogEntry { a: SocialAction; ts: number }

async function log(): Promise<LogEntry[]> {
  return kvGet<LogEntry[]>('socialLog', []);
}

export async function recordSocial(a: SocialAction) {
  const now = Date.now();
  const l = (await log()).filter((x) => now - x.ts < 2 * 86400_000);
  l.push({ a, ts: now });
  await kvSet('socialLog', l);
}

export interface SocialUsage { action: SocialAction; hour: number; day: number; lastTs?: number }

export async function socialUsage(dayStart: number): Promise<SocialUsage[]> {
  const now = Date.now();
  const l = await log();
  return (Object.keys(SOCIAL_LABEL) as SocialAction[]).map((action) => {
    const mine = l.filter((x) => x.a === action);
    return { action, hour: mine.filter((x) => now - x.ts < 3600_000).length, day: mine.filter((x) => x.ts >= dayStart).length, lastTs: mine.at(-1)?.ts };
  });
}

/** null = allowed, otherwise the reason (shown to the agent) */
export function checkQuota(s: Settings, u: SocialUsage, now = Date.now()): string | null {
  if (!s.social.enabled) return null;
  const lim = s.social.limits[u.action];
  const name = SOCIAL_LABEL[u.action];
  if (lim.perDay > 0 && u.day >= lim.perDay) return `今天的${name}次数已经用完（${u.day}/${lim.perDay}），今天不要再${name}了`;
  if (lim.perHour > 0 && u.hour >= lim.perHour) return `这一小时${name}得太多了（${u.hour}/${lim.perHour}），先缓一缓`;
  const gap = s.social.minGapMin[u.action];
  if (gap > 0 && u.lastTs && now - u.lastTs < gap * 60_000) {
    const wait = Math.ceil((gap * 60_000 - (now - u.lastTs)) / 60_000);
    return `距离上一次${name}太近了，至少再等 ${wait} 分钟`;
  }
  return null;
}

/** line for the activation context so the agent can pace itself before hitting a wall */
export function quotaSummary(s: Settings, usage: SocialUsage[]): string {
  if (!s.social.enabled) return '';
  const parts = usage
    .map((u) => {
      const lim = s.social.limits[u.action];
      if (!lim.perDay && !lim.perHour) return '';
      const d = lim.perDay ? `今天 ${u.day}/${lim.perDay}` : '';
      const h = lim.perHour ? `本小时 ${u.hour}/${lim.perHour}` : '';
      return `${SOCIAL_LABEL[u.action]}: ${[d, h].filter(Boolean).join('，')}`;
    })
    .filter(Boolean);
  return parts.length ? `互动节奏（用户设定的上限，超出会被拦下；不必用满）:\n${parts.join('\n')}` : '';
}

/** what kind of writing is happening in this text box (for the replyer's scene) */
export function sceneOf(url: string, targetDesc: string): SocialAction | null {
  if (isPrivateChat(url)) return 'chat';
  const own = targetDesc.split(' (所在区域')[0];
  if (/(comment|评论|reply|回复)/i.test(own) || /\/status\/\d+/.test(url) || /\/video\/\d+/.test(url)) return 'reply';
  if (/(post text|what('|’)s happening|what is happening|有什么新鲜事|发帖|分享你的想法|tweet)/i.test(own)) return 'post';
  return null;
}

// ---------------- own recent posts (avoid repeating yourself) ----------------

export interface OwnPost { ts: number; scene: SocialAction | 'other'; url: string; text: string }

export async function ownPosts(): Promise<OwnPost[]> { return kvGet<OwnPost[]>('ownPosts', []); }

export async function recordOwnPost(p: OwnPost) {
  const list = (await ownPosts()).filter((x) => Date.now() - x.ts < 14 * 86400_000);
  list.push({ ...p, text: p.text.slice(0, 400) });
  await kvSet('ownPosts', list.slice(-30));
}

function bigrams(t: string): Set<string> {
  const s = t.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** character-bigram Jaccard similarity (works for CJK and latin) */
export function similarity(a: string, b: string): number {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

export function mostSimilar(text: string, posts: OwnPost[]): { post?: OwnPost; score: number } {
  let best: { post?: OwnPost; score: number } = { score: 0 };
  for (const p of posts) {
    const sc = similarity(text, p.text);
    if (sc > best.score) best = { post: p, score: sc };
  }
  return best;
}

// ---------------- already-interacted threads / users ----------------

export interface Interaction { key: string; user?: string; ts: number }

/** a stable key for "the thing being replied to": the status URL, else a hash of its visible text */
export function threadKey(url: string, area: string): string | undefined {
  const m = url.match(/^(https?:\/\/[^/]+\/[^?#]*?\/(status|video|p|post)\/[\w-]+)/i);
  if (m) return m[1].toLowerCase();
  // without a permalink we need enough surrounding text to identify the item; otherwise don't guess
  // (a constant key would block every later reply on the whole site)
  const t = area.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (t.length < 20) return undefined;
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (Math.imul(31, h) + t.charCodeAt(i)) | 0;
  return `${new URL(url || 'about:blank').host}#${(h >>> 0).toString(36)}`;
}

export function firstHandle(area: string): string | undefined {
  return area.match(/@([A-Za-z0-9_]{2,30})/)?.[1]?.toLowerCase();
}

export async function interactions(): Promise<Interaction[]> {
  const now = Date.now();
  return (await kvGet<Interaction[]>('interactions', [])).filter((x) => now - x.ts < 2 * 86400_000);
}

export async function recordInteraction(i: Interaction) {
  const list = await interactions();
  list.push(i);
  await kvSet('interactions', list.slice(-500));
}

/** null = ok; otherwise why this public reply would be a repeat */
export function repeatReason(list: Interaction[], key: string, user: string | undefined, now = Date.now()): string | null {
  const day = list.filter((x) => now - x.ts < 86400_000);
  if (day.some((x) => x.key === key)) return '你在 24 小时内已经回复过这条了，别重复回复同一条';
  if (user && day.filter((x) => x.user === user).length >= 2) return `24 小时内你已经公开回复 @${user} 两次了，先别再找他`;
  return null;
}

// ---------------- platform risk signals (rate limits, captchas) ----------------

const RISK = /(rate limit exceeded|you are over the (daily )?limit|too many requests|temporarily (limited|restricted|locked)|unusual activity|verify (that )?you('re| are) (a )?human|complete the (security )?(check|captcha)|操作(过于|太)频繁|访问过于频繁|账号存在异常|请完成安全验证|滑块验证|请拖动滑块)/i;

export function riskSignal(text: string): string | null {
  const m = text.match(RISK);
  return m ? m[0] : null;
}

export async function platformCooldownUntil(host: string): Promise<number> {
  const map = await kvGet<Record<string, number>>('platformCooldown', {});
  return map[host] ?? 0;
}

export async function setPlatformCooldown(host: string, ms: number) {
  const map = await kvGet<Record<string, number>>('platformCooldown', {});
  map[host] = Date.now() + ms;
  await kvSet('platformCooldown', map);
}

// ---------------- topic rotation ----------------

/** pick up to n topics, least recently suggested first, and mark them used */
export async function nextTopics(topics: string[], n = 2): Promise<string[]> {
  if (!topics.length) return [];
  const used = await kvGet<Record<string, number>>('topicUsage', {});
  const picked = [...topics].sort((a, b) => (used[a] ?? 0) - (used[b] ?? 0) || Math.random() - 0.5).slice(0, n);
  for (const t of picked) used[t] = Date.now();
  await kvSet('topicUsage', used);
  return picked;
}

// ---------------- initiative: starting a conversation with the user unprompted ----------------


export function inQuietHours(s: Settings, now = Date.now()): boolean {
  const { quietStart: a, quietEnd: b } = s.social;
  if (!a || !b || a === b) return false;
  const z = zonedParts(new Date(now), s.persona.timezone);
  const m = z.hour * 60 + z.minute;
  const A = hmToMin(a), B = hmToMin(b);
  return A < B ? m >= A && m < B : m >= A || m < B;
}

export async function initiativeLog(): Promise<number[]> {
  return (await kvGet<number[]>('initiatives', [])).filter((t) => Date.now() - t < 86400_000);
}

export async function recordInitiative() {
  const l = await initiativeLog();
  l.push(Date.now());
  await kvSet('initiatives', l);
}

/** null = may start a conversation now; otherwise why not */
export function initiativeBlock(s: Settings, log: number[], now = Date.now()): string | null {
  const tier = INITIATIVE_TIERS[s.social.initiative] ?? INITIATIVE_TIERS.occasional;
  if (tier.perDay === 0) return '用户设置了不让你主动找他聊天，等他来找你';
  if (inQuietHours(s, now)) return `现在是用户的休息时间（${s.social.quietStart}–${s.social.quietEnd}），别主动发消息打扰`;
  const day = log.filter((t) => now - t < 86400_000);
  if (day.length >= tier.perDay) return `过去 24 小时你已经主动找过用户 ${day.length} 次了，今天就到这儿`;
  const last = Math.max(0, ...day);
  if (last && now - last < tier.gapMin * 60_000) return `距离上次主动找用户才 ${Math.round((now - last) / 60000)} 分钟，至少隔 ${tier.gapMin} 分钟`;
  return null;
}
