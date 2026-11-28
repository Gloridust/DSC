/**
 * 互动节奏: classify public social actions (follow / reply / post / like) from the action about to
 * run and enforce per-hour / per-day caps and minimum gaps. Site-agnostic heuristics on the target
 * element's accessible label; tuned for X, TikTok, Telegram-style UIs.
 */
import type { SocialAction, Settings } from '../shared/settings';
import { kvGet, kvSet } from '../shared/db';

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
    if (/^(send|发送)$/i.test(label)) return isPrivateChat(url) ? 'chat' : 'reply';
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
