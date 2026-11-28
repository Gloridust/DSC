/** Core data types shared by background + UI. */

// ---------- LLM messages (OpenAI / DeepSeek chat-completions shape) ----------

export type TextPart = { type: 'text'; text: string };
export type ImagePart = { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' | 'original' } };
export type ContentPart = TextPart | ImagePart;

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; reasoning_content?: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string | ContentPart[] };

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

// ---------- Agent tools (pi-agent-core inspired) ----------

export interface ToolResultContent {
  content: ContentPart[];
  /** structured details for UI/logs, never sent to the model */
  details?: unknown;
  isError?: boolean;
  /** ends the activation after this tool batch */
  terminate?: boolean;
  /** content comes from the outside world (web pages etc.) and must pass the content guard */
  untrusted?: boolean;
}

export type ToolGroup = 'browser' | 'files' | 'memory' | 'knowledge' | 'system';

/** risk level drives default policy: read → auto, act → review, sensitive → ask */
export type ToolRisk = 'read' | 'act' | 'sensitive';

export interface AgentTool<P = any> {
  name: string;
  label: string;
  group: ToolGroup;
  risk: ToolRisk;
  description: string;
  parameters: Record<string, unknown>; // JSON schema
  /** one-line human summary of a call, for approvals/feed */
  summarize?: (p: P) => string;
  execute: (callId: string, params: P, ctx: ToolContext) => Promise<ToolResultContent>;
}

export interface ToolContext {
  signal: AbortSignal;
  activationId: string;
  /** progress updates shown in feed */
  update: (text: string) => void;
}

// ---------- Activity feed ----------

export type FeedKind = 'activation' | 'thought' | 'text' | 'tool' | 'result' | 'guard' | 'error' | 'system' | 'message' | 'approval';

export interface FeedItem {
  id: string;
  ts: number;
  activationId?: string;
  kind: FeedKind;
  title: string;
  body?: string;
  /** thumbnail data URL for screenshots */
  image?: string;
  level?: 'info' | 'warn' | 'danger' | 'ok';
  data?: unknown;
}

// ---------- Chat between user and agent (side panel) ----------

export interface ChatMessage {
  id: string;
  ts: number;
  from: 'user' | 'agent';
  text: string;
  /** user messages: consumed by an activation yet? */
  read?: boolean;
}

// ---------- Memory ----------

export type MemoryKind = 'fact' | 'preference' | 'episode' | 'reflection' | 'diary' | 'person' | 'impression';
export type MemoryStatus = 'current' | 'past' | 'withdrawn';

export interface MemoryCard {
  id: string;
  kind: MemoryKind;
  status: MemoryStatus;
  /** subject — e.g. 'user', 'self', or a person/handle name */
  about: string;
  text: string;
  keywords: string[];
  importance: number; // 1-10
  pinned: boolean;
  /** user control: normal / less (rarely recall) / never (never recall) */
  recall: 'normal' | 'less' | 'never';
  /** verbatim quotes / provenance (e.g. "user in chat 2026-11-28") */
  sources: string[];
  createdAt: number;
  updatedAt: number;
  lastAccessed: number;
  accessCount: number;
  expiresAt?: number;
  embedding?: number[];
}

export interface CoreBlock {
  id: string; // 'user' | 'self' | 'now' | custom
  label: string;
  value: string;
  limit: number;
  /** agent may edit via tools */
  agentEditable: boolean;
  updatedAt: number;
}

// ---------- Knowledge base ----------

export interface KnowledgeDoc {
  id: string;
  title: string;
  source: string; // filename / url / 'manual'
  /** always inject into context (small docs only) */
  pinned: boolean;
  enabled: boolean;
  createdAt: number;
  chars: number;
}

export interface KnowledgeChunk {
  id: string;
  docId: string;
  idx: number;
  text: string;
  terms: string[];
  embedding?: number[];
}

// ---------- Agent file system ----------

export type FileKind = 'text' | 'image' | 'video' | 'audio' | 'other';

export interface AgentFile {
  id: string;
  /** virtual absolute path, e.g. /saved/x/2026-11-28/cat.jpg */
  path: string;
  name: string;
  mime: string;
  size: number;
  kind: FileKind;
  /** where it came from (page url / media url) */
  source?: string;
  note?: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  /** small preview data URL (images / video poster) */
  thumb?: string;
  blob: Blob;
}

// ---------- Runtime state ----------

export type AgentStatus = 'sleeping' | 'idle' | 'active' | 'paused' | 'error' | 'unconfigured';

export interface ActivationReason {
  type: 'schedule' | 'self' | 'routine' | 'trigger' | 'user' | 'manual' | 'reflection';
  detail?: string;
  prompt?: string;
}

export interface RuntimeState {
  status: AgentStatus;
  activationId?: string;
  activationStartedAt?: number;
  reason?: ActivationReason;
  nextWakeAt?: number;
  nextWakeReason?: string;
  lastActivationAt?: number;
  lastError?: string;
  consecutiveBlocks: number;
  workspaceWindowId?: number;
  workspaceGroupId?: number;
  agentTabIds: number[];
  /** key (blockId@ymd) of the block the last activation ran in */
  lastBlockKey?: string;
}

export interface DayStats {
  date: string; // YYYY-MM-DD local
  activations: number;
  promptTokens: number;
  cacheHitTokens: number;
  completionTokens: number;
  costUsd: number;
  toolCalls: number;
  blocked: number;
}

// ---------- Approvals ----------

export interface ApprovalRequest {
  id: string;
  ts: number;
  activationId: string;
  tool: string;
  summary: string;
  args: unknown;
  reviewerNote?: string;
  /** small screenshot of what the agent was looking at */
  image?: string;
  status: 'pending' | 'allowed' | 'denied' | 'expired';
}

// ---------- UI <-> background protocol ----------

export type UiRequest =
  | { type: 'getState' }
  | { type: 'wakeNow'; prompt?: string }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'stopActivation' }
  | { type: 'chat'; text: string }
  | { type: 'resolveApproval'; id: string; decision: 'allow' | 'deny' | 'always' }
  | { type: 'testApi' }
  | { type: 'reschedule' }
  | { type: 'runReflection' }
  | { type: 'clearHistory' };

export interface UiStateSnapshot {
  runtime: RuntimeState;
  today: DayStats;
  approvals: ApprovalRequest[];
}

export type BgEvent =
  | { type: 'state'; state: UiStateSnapshot }
  | { type: 'feed'; item: FeedItem }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'memoryChanged' };
