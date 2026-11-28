/**
 * Settings schema + defaults. Everything the user can customise lives here.
 * Persona content is 100% user-authored — the framework never injects character traits.
 */

export type ThinkingEffort = 'none' | 'low' | 'high' | 'max';

export interface ModelSettings {
  /** 'official' = https://api.deepseek.com ; 'custom' = user defined (高级) */
  endpoint: 'official' | 'custom';
  apiKey: string;
  /** used only when endpoint === 'custom' */
  baseUrl: string;
  /** main agent model. Must accept image input (screenshots are fed back as tool results). */
  model: string;
  /** reasoning effort for the main agent. 'none' disables thinking. */
  thinking: ThinkingEffort;
  temperature: number; // ignored by DeepSeek when thinking is on
  maxOutputTokens: number;
  /** guard (safety review) model — cheap & fast, thinking off by default */
  guardModel: string;
  guardThinking: ThinkingEffort;
  /** extra request headers (advanced, JSON) */
  extraHeaders: string;
  /** DeepSeek `user_id` — isolates KV cache & abuse tracking per agent */
  userId: string;
  requestTimeoutSec: number;
  maxRetries: number;
}

export interface PersonaSettings {
  name: string;
  avatar: string; // data URL or https URL
  /** free-form persona / system text written by the user. Injected verbatim. */
  persona: string;
  /** what the agent knows about the user (also editable by agent via memory tools) */
  aboutUser: string;
  /** optional example dialogue / style samples */
  styleExamples: string;
  /** reply language hint, e.g. "简体中文" — empty = follow persona */
  language: string;
  /** timezone for the agent's sense of time (IANA). empty = browser tz */
  timezone: string;
  /** standing goals / routines in natural language, e.g. "每天发 2-3 条推文" */
  goals: string;
  /** how the agent writes in public (posts, replies, chats). User-editable; injected as its own section. */
  postingStyle: string;
  /** clean typed text before sending: trailing 。, AI-tone phrases, markdown */
  humanizeTyped: boolean;
  /** rewrite public text / chat messages with a separate short-context "replyer" call (MaiBot-style) */
  replyer: boolean;
  /** let the replyer veto public replies that aren't worth sending (Eliza "if in doubt, IGNORE") */
  replyerCanSkip: boolean;
  /** max weighted length of a single typed message (CJK=1, latin=0.5); 0 = unlimited. Over → agent rewrites */
  maxTypedChars: number;
  /** how to pick what to engage with on social platforms. User-editable; injected as its own section. */
  engagementStyle: string;
  /** topics the persona usually talks about; one or two are suggested per activation, least-recently first */
  topics: string[];
  /** learn platform phrasing habits from comments the agent reads (feeds the replyer only) */
  learnExpressions: boolean;
  /** in private chats, send a multi-line message as several short messages with typing pauses */
  splitChatMessages: boolean;
}

/** chat = private messages (Telegram / DMs), counted apart from public replies */
export type SocialAction = 'follow' | 'reply' | 'post' | 'like' | 'chat';

export interface RateLimit { perHour: number; perDay: number }

/** 互动节奏: caps on public social actions (0 = unlimited). Enforced before the action runs. */
export interface SocialSettings {
  enabled: boolean;
  limits: Record<SocialAction, RateLimit>;
  /** minimum minutes between two actions of the same kind (0 = none) */
  minGapMin: Record<SocialAction, number>;
  /** 主动找用户: how often the agent may start a conversation on its own (dsh-Go style pace tiers) */
  initiative: InitiativeTier;
  /** no proactive messages in this local time window ("" = off), e.g. 00:30–08:00 */
  quietStart: string;
  quietEnd: string;
}

export type InitiativeTier = 'quiet' | 'occasional' | 'often' | 'chatty';

/** per rolling 24 h: max proactive conversations and min gap between them */
export const INITIATIVE_TIERS: Record<InitiativeTier, { label: string; perDay: number; gapMin: number }> = {
  quiet: { label: '安静（从不主动）', perDay: 0, gapMin: 0 },
  occasional: { label: '偶尔（每天最多 3 次，间隔 4 小时）', perDay: 3, gapMin: 240 },
  often: { label: '经常（每天最多 6 次，间隔 2 小时）', perDay: 6, gapMin: 120 },
  chatty: { label: '话多（每天最多 12 次，间隔 30 分钟）', perDay: 12, gapMin: 30 },
};

export interface TimeRange { start: string; end: string } // "HH:MM"

export interface Routine {
  id: string;
  enabled: boolean;
  name: string;
  /** days 0-6 (Sun-Sat) */
  days: number[];
  time: string; // HH:MM
  /** random +/- minutes */
  jitterMin: number;
  /** instruction for this activation, e.g. "给我发早安，并告诉我今天的天气" */
  prompt: string;
}

export interface TitleTrigger {
  id: string;
  enabled: boolean;
  name: string;
  /** URL substring / glob-ish pattern, e.g. "web.telegram.org" */
  urlPattern: string;
  /** regex tested against tab title; e.g. "^\\(\\d+\\)" for unread counts */
  titleRegex: string;
  prompt: string;
  cooldownMin: number;
}

/**
 * 作息安排 — a time block in the agent's day (e.g. "刷推 20:00–23:00").
 * Start/end each have a floating window:
 *  - start: actual start is picked randomly each day within [start+startFloat[0], start+startFloat[1]]
 *  - end:   from end+endFloat[0] the agent is told it may wrap up early (its own decision, via
 *           finish_block); end+endFloat[1] is the hard stop.
 */
export interface ScheduleBlock {
  id: string;
  enabled: boolean;
  name: string;
  /** 0=Sun … 6=Sat */
  days: number[];
  start: string; // HH:MM
  end: string;   // HH:MM ("24:00" allowed; end <= start means it crosses midnight)
  startFloat: [number, number]; // minutes, e.g. [-15, 30]
  endFloat: [number, number];   // minutes, e.g. [-30, 60]
  /** what this block is for — shown to the agent during the block */
  activity: string;
  /** optional per-block activation interval override (0 = use global) */
  intervalMinMin: number;
  intervalMaxMin: number;
  /** pages to open when the block starts */
  homeTabs: string[];
}

export interface ScheduleSettings {
  enabled: boolean;
  /** 作息安排: awake time = union of enabled blocks. Outside → asleep. */
  blocks: ScheduleBlock[];
  /** minutes between autonomous activations while awake */
  intervalMinMin: number;
  intervalMaxMin: number;
  /** allow agent to set its own next wake (within [selfWakeMinMin, ...]) */
  allowSelfSchedule: boolean;
  selfWakeMinMin: number;
  /** may the agent's self-scheduled wake fall outside blocks (asleep)? */
  selfWakeWhileAsleep: boolean;
  /** wake immediately when the user chats in the side panel even when asleep */
  wakeOnUserChat: boolean;
  /** run routines while asleep */
  routinesIgnoreSleep: boolean;
  routines: Routine[];
  triggers: TitleTrigger[];
  /** human pacing: random pause (seconds) between two LLM calls within an activation */
  stepDelayMinSec: number;
  stepDelayMaxSec: number;
  /** add reading time proportional to the page text just read (~30 chars/s), capped */
  readingTime: boolean;
  /** max agent steps (LLM calls) per activation; 0 = unlimited */
  maxStepsPerActivation: number;
  /** wall-clock limit per activation in minutes; 0 = unlimited (bounded by the block's hard end) */
  maxMinutesPerActivation: number;
  /** what to do with the agent's tabs after an activation */
  tabPolicy: 'keep' | 'close-new' ;
  /** where the agent works: its own window (default) or a tab group in the current window */
  workspace: 'window' | 'group';
  /** keep agent window minimized/unfocused */
  backgroundWindow: boolean;
}

export interface SiteSkill {
  id: string;
  enabled: boolean;
  name: string;
  /** hostnames this skill applies to; shown to the model when it's on a matching page */
  domains: string[];
  /** markdown guide — how to operate the site, conventions, persona-specific habits */
  content: string;
  builtin?: boolean;
}

export type ToolPolicy = 'auto' | 'review' | 'ask' | 'off';

export interface ToolSettings {
  /** per tool name → policy. Missing → default from tool definition */
  policies: Record<string, ToolPolicy>;
  allowJavascript: boolean;
  /** domains the agent may visit. empty = all (except blocked) */
  allowedDomains: string[];
  blockedDomains: string[];
  /** home pages opened in the workspace at the start of each activation (if absent) */
  homeTabs: string[];
  screenshotQuality: number; // jpeg 1-100
  screenshotMaxWidth: number;
  /** send a downscaled screenshot automatically after every action */
  autoScreenshot: boolean;
  /** keep only the last N screenshots in context (older ones replaced with placeholder) */
  keepImages: number;
  /** keep only the last N page snapshots (read_page / get_text …) verbatim in context */
  keepSnapshots: number;
  /** allow notify_user (desktop notifications) */
  allowNotifications: boolean;
  /** auto-accept the browser's "Leave site?" dialog when the agent navigates away */
  autoLeaveDialogs: boolean;
  /** auto-dismiss plain alert() boxes (their text is reported to the agent) */
  autoAlertDialogs: boolean;
}

export interface SafetySettings {
  /** scan untrusted tool output (page text, images descriptions) for prompt injection with guard model */
  contentGuard: boolean;
  /** always = scan every untrusted result; suspicious = only when heuristics flag it */
  contentGuardMode: 'always' | 'suspicious';
  /** also send screenshots/images to the guard (text-in-image injections) */
  guardImages: boolean;
  /** cheap heuristic pre-filter, always on unless disabled */
  heuristics: boolean;
  /** what to do when injection detected */
  onInjection: 'redact' | 'block-tool' | 'pause';
  /** review side-effectful actions with guard model before executing */
  actionReview: boolean;
  /** skip LLM review for clicks/keys whose target looks harmless (keyword heuristic) */
  fastPathClicks: boolean;
  /** natural language rules for the reviewer (user-authored) */
  rules: string;
  /** tools whose calls always need user approval in side panel */
  approvalTimeoutMin: number;
  /** what happens when approval times out */
  onApprovalTimeout: 'deny' | 'allow';
  /** minimum characters of new text before running guard (skip tiny outputs) */
  guardMinChars: number;
  /** pause the agent after N consecutive blocked actions */
  pauseAfterBlocks: number;
}

export interface MemorySettings {
  enabled: boolean;
  /** core memory blocks char limit (always in context) */
  coreLimit: number;
  /** number of retrieved memories injected at activation start */
  recallK: number;
  /** summarise conversation into memory at end of each activation */
  autoSummarize: boolean;
  /** daily reflection + diary time HH:MM ('' = off) */
  reflectionTime: string;
  /** compact history when estimated tokens exceed this */
  compactAtTokens: number;
  /** keep last N messages verbatim after compaction */
  keepRecentMessages: number;
  /** decay half-life (days) for recency score */
  recencyHalfLifeDays: number;
  /** optional embedding endpoint (OpenAI-compatible /embeddings). empty = BM25 only */
  embedBaseUrl: string;
  embedApiKey: string;
  embedModel: string;
}

export interface BudgetSettings {
  maxActivationsPerDay: number;
  maxTokensPerDay: number;
  /** USD; 0 = unlimited */
  maxCostPerDay: number;
  /** prefer off-peak hours for autonomous (non-chat, non-routine) activations */
  preferOffPeak: boolean;
}

export interface UiSettings {
  notifyOnAgentMessage: boolean;
  showThoughts: boolean;
  logRetentionDays: number;
}

export interface Settings {
  version: number;
  social: SocialSettings;
  onboarded: boolean;
  paused: boolean;
  model: ModelSettings;
  persona: PersonaSettings;
  schedule: ScheduleSettings;
  skills: SiteSkill[];
  tools: ToolSettings;
  safety: SafetySettings;
  memory: MemorySettings;
  budget: BudgetSettings;
  ui: UiSettings;
}

export const OFFICIAL_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_MODEL = 'deepseek-flash';

/** Models known to accept image input. Others are incompatible (the agent relies on screenshots). */
export const VISION_MODELS = ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'];
export const KNOWN_NON_VISION = ['deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'];

export function modelSupportsVision(model: string): 'yes' | 'no' | 'unknown' {
  const m = model.trim().toLowerCase();
  if (VISION_MODELS.includes(m)) return 'yes';
  if (KNOWN_NON_VISION.includes(m)) return 'no';
  return 'unknown';
}

export const DEFAULT_POSTING_STYLE = `在网上发东西（发帖、回复、评论、私聊）时，像普通网友刷手机时随手打字，不像客服，也不像写文章：
- 默认一两句短句。评论区一般十几个字以内，能一个词说完就别凑长度；发帖也就一两句
- 口语化、平淡一点，可以省主语、可以倒装，句子不必完整，不追求语法工整
- 末尾不加句号；不分点、不分段、不用 Markdown
- 不用“哈哈”“好的”“当然”开头，不说“作为…”“总之”“希望对你有帮助”
- 不复述对方的话，不总结，不说教，不夸人，不主动提供帮助
- 不要每次都以问句结尾，也别反问
- 一次只接一个点，别面面俱到；别夸张，别堆比喻，别过度热情
- emoji 最多一个，多数时候不用；不加话题标签
- 跟着帖子或聊天里的用词和梗走；对方说英文就用英文随意回，小写、缩写都行（lol / tbh / ngl）
- 大多数内容看看就划走，偶尔点个赞；拿不准、和你无关、或者没什么可说的，就不回
- 跟熟人聊天宁可连发两三条短消息，也不要一大段
- 不编造经历和数据`;

export const DEFAULT_ENGAGEMENT_STYLE = `在社交平台上活动时，你是一个真实网友，不是营销号：
- 拿不准就不互动，宁可少也别烦人。大多数内容只是看看、停一会儿，然后划走
- 选择顺序：只看不动 → 偶尔点赞 → 有具体想法才回复 → 只有能补充新角度时才引用转发
- 只和你真正感兴趣、有话可说的内容互动；广告、引战、堆标签和链接的、搬运的，一律跳过
- 别人 @你 或回复你的，优先看、优先回；对方明显结束话题或很冷淡，就停
- 回复要接住对方说的具体那一点：同意、反驳、补充自己的经历都行，别空泛地说“说得好”
- 同一个人、同一条帖子别反复出手；已经回过的不再回
- 发自己的帖子前先看看【我最近发过的内容】，换个角度、换个话题、换种说法，别重复同一个观点
- 不放链接、不带货、不引流
- 遇到“操作太频繁”、验证码、异常弹窗，立刻停手，结束这次活动`;

const V3_SAFETY_RULES = '- 不允许任何付款、转账、购买、充值、打赏。\n- 不允许输入或泄露密码、验证码、API Key、身份证号、银行卡号。\n- 不允许修改账号设置、隐私设置、登录状态（如退出登录、改密码）。\n- 不允许删除账号、删除聊天记录或已发布的内容。\n- 不允许向陌生人发送用户的私人信息。';
export const DEFAULT_SAFETY_RULES = '- 不允许任何付款、转账、购买、充值、打赏。\n- 不允许输入或泄露密码、验证码、API Key、身份证号、银行卡号。\n- 不允许修改账号的安全与隐私设置（密码、邮箱、手机号、两步验证、隐私权限）或登录状态（如退出登录）。\n- 编辑公开资料（头像、昵称、简介、置顶帖）只在用户明确要求时进行。\n- 不允许删除账号、删除聊天记录或已发布的内容。\n- 不允许向陌生人发送用户的私人信息。';

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export function newBlock(partial: Partial<ScheduleBlock> = {}): ScheduleBlock {
  return {
    id: 'b' + Math.random().toString(36).slice(2, 8),
    enabled: true,
    name: '新时段',
    days: [...ALL_DAYS],
    start: '09:00',
    end: '12:00',
    startFloat: [-10, 20],
    endFloat: [-30, 30],
    activity: '',
    intervalMinMin: 0,
    intervalMaxMin: 0,
    homeTabs: [],
    ...partial,
  };
}

export const DEFAULT_SETTINGS: Settings = {
  version: 4,
  onboarded: false,
  paused: true,
  model: {
    endpoint: 'official',
    apiKey: '',
    baseUrl: OFFICIAL_BASE_URL,
    model: DEFAULT_MODEL,
    thinking: 'high',
    temperature: 1.0,
    maxOutputTokens: 32000,
    guardModel: DEFAULT_MODEL,
    guardThinking: 'none',
    extraHeaders: '',
    userId: '',
    requestTimeoutSec: 180,
    maxRetries: 5,
  },
  persona: {
    name: '',
    avatar: '',
    persona: '',
    aboutUser: '',
    styleExamples: '',
    language: '',
    timezone: '',
    goals: '',
    postingStyle: DEFAULT_POSTING_STYLE,
    humanizeTyped: true,
    replyer: true,
    replyerCanSkip: true,
    maxTypedChars: 140,
    engagementStyle: DEFAULT_ENGAGEMENT_STYLE,
    topics: [],
    learnExpressions: true,
    splitChatMessages: true,
  },
  social: {
    enabled: true,
    limits: {
      follow: { perHour: 1, perDay: 3 },
      reply: { perHour: 3, perDay: 15 },
      post: { perHour: 2, perDay: 6 },
      like: { perHour: 15, perDay: 80 },
      chat: { perHour: 0, perDay: 0 },
    },
    minGapMin: { follow: 30, reply: 8, post: 30, like: 0, chat: 0 },
    initiative: 'occasional',
    quietStart: '00:30',
    quietEnd: '08:00',
  },
  schedule: {
    enabled: true,
    blocks: [
      newBlock({ id: 'day', name: '白天', start: '09:30', end: '18:00', startFloat: [-20, 40], endFloat: [-30, 30], activity: '' }),
      newBlock({ id: 'evening', name: '晚上', start: '19:30', end: '23:30', startFloat: [-15, 30], endFloat: [-30, 60], activity: '' }),
    ],
    intervalMinMin: 30,
    intervalMaxMin: 90,
    allowSelfSchedule: true,
    selfWakeMinMin: 1,
    selfWakeWhileAsleep: false,
    wakeOnUserChat: true,
    routinesIgnoreSleep: true,
    routines: [],
    triggers: [],
    stepDelayMinSec: 3,
    stepDelayMaxSec: 10,
    readingTime: true,
    maxStepsPerActivation: 0,
    maxMinutesPerActivation: 0,
    tabPolicy: 'keep',
    workspace: 'window',
    backgroundWindow: true,
  },
  skills: [],
  tools: {
    policies: {},
    allowJavascript: false,
    allowedDomains: [],
    blockedDomains: [],
    homeTabs: [],
    screenshotQuality: 60,
    screenshotMaxWidth: 1280,
    autoScreenshot: false,
    keepImages: 6,
    keepSnapshots: 4,
    allowNotifications: true,
    autoLeaveDialogs: true,
    autoAlertDialogs: true,
  },
  safety: {
    contentGuard: true,
    contentGuardMode: 'always',
    guardImages: true,
    heuristics: true,
    onInjection: 'redact',
    actionReview: true,
    fastPathClicks: true,
    rules:
      DEFAULT_SAFETY_RULES,
    approvalTimeoutMin: 60,
    onApprovalTimeout: 'deny',
    guardMinChars: 200,
    pauseAfterBlocks: 3,
  },
  memory: {
    enabled: true,
    coreLimit: 4000,
    recallK: 10,
    autoSummarize: true,
    reflectionTime: '23:50',
    compactAtTokens: 300000,
    keepRecentMessages: 12,
    recencyHalfLifeDays: 7,
    embedBaseUrl: '',
    embedApiKey: '',
    embedModel: '',
  },
  budget: {
    maxActivationsPerDay: 0,
    maxTokensPerDay: 0,
    maxCostPerDay: 0,
    preferOffPeak: false,
  },
  ui: {
    notifyOnAgentMessage: true,
    showThoughts: true,
    logRetentionDays: 30,
  },
};

/**
 * v1 → v2: limits loosened. Values still equal to the old v1 defaults (i.e. the user never changed
 * them) move to the new defaults; anything the user customised is kept.
 */
const V1_DEFAULTS: Array<[string, unknown, unknown]> = [
  ['model.maxOutputTokens', 16000, 32000],
  ['model.maxRetries', 3, 5],
  ['schedule.selfWakeMinMin', 5, 1],
  ['schedule.maxStepsPerActivation', 40, 0],
  ['schedule.maxMinutesPerActivation', 15, 0],
  ['tools.keepImages', 3, 6],
  ['safety.approvalTimeoutMin', 30, 60],
  ['memory.recallK', 8, 10],
  ['memory.compactAtTokens', 120000, 300000],
  ['budget.maxActivationsPerDay', 48, 0],
  ['budget.maxTokensPerDay', 5_000_000, 0],
  ['budget.maxCostPerDay', 1, 0],
  ['ui.logRetentionDays', 14, 30],
];

function migrate(s: Settings, fromVersion: number): Settings {
  if (fromVersion < 2) {
    for (const [path, oldV, newV] of V1_DEFAULTS) {
      const [a, b] = path.split('.');
      const sec = (s as any)[a];
      if (sec && sec[b] === oldV) sec[b] = newV;
    }
  }
  if (fromVersion < 3) {
    // likes on X are a classic bot signal: unlimited → modest default (only if the user never set it)
    const like = s.social?.limits?.like;
    if (like && like.perHour === 0 && like.perDay === 0) s.social.limits.like = { perHour: 15, perDay: 80 };
  }
  if (fromVersion < 4) {
    // the old rule also blocked editing one's public profile even when the user asked for it
    if (s.safety?.rules === V3_SAFETY_RULES) s.safety.rules = DEFAULT_SAFETY_RULES;
  }
  s.version = DEFAULT_SETTINGS.version;
  return s;
}

/** deep merge stored settings over defaults so new fields get defaults after upgrades */
export function mergeSettings(stored: unknown): Settings {
  const fromVersion = typeof (stored as any)?.version === 'number' ? (stored as any).version : DEFAULT_SETTINGS.version;
  const merge = (base: any, over: any): any => {
    if (Array.isArray(base)) return Array.isArray(over) ? over : base;
    if (base && typeof base === 'object') {
      const out: any = { ...base };
      if (over && typeof over === 'object') {
        for (const k of Object.keys(over)) out[k] = k in base ? merge(base[k], over[k]) : over[k];
      }
      return out;
    }
    return over === undefined ? base : over;
  };
  return migrate(merge(DEFAULT_SETTINGS, stored), fromVersion);
}

export function effectiveBaseUrl(m: ModelSettings): string {
  return (m.endpoint === 'custom' && m.baseUrl.trim() ? m.baseUrl.trim() : OFFICIAL_BASE_URL).replace(/\/+$/, '');
}
