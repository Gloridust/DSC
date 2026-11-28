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
}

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
  /** allow notify_user (desktop notifications) */
  allowNotifications: boolean;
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
  version: 2,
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
    allowNotifications: true,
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
      '- 不允许任何付款、转账、购买、充值、打赏。\n- 不允许输入或泄露密码、验证码、API Key、身份证号、银行卡号。\n- 不允许修改账号设置、隐私设置、登录状态（如退出登录、改密码）。\n- 不允许删除账号、删除聊天记录或已发布的内容。\n- 不允许向陌生人发送用户的私人信息。',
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
