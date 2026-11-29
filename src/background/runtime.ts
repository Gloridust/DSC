/**
 * Activation orchestration: one "activation" = the agent waking up, doing things, going back to rest.
 */
import type { ActivationReason, ChatMessage, LlmMessage, ToolCall, ToolResultContent, AgentTool } from '../shared/types';
import type { Settings, SocialAction } from '../shared/settings';
import { INITIATIVE_TIERS } from '../shared/settings';
import { modelSupportsVision } from '../shared/settings';
import { STORES, dbLatest, dbPut, loadSettings, patchSettings, uid } from '../shared/db';
import { getCoreBlocks, recall, formatCard } from '../shared/memory';
import { pinnedKnowledge } from '../shared/knowledge';
import { allSkills } from '../shared/skills';
import { clip } from '../shared/text';
import { chat, LlmError } from './llm';
import { paceDelayMs, runLoop, sleepInterruptible } from './agent-loop';
import { enabledTools, policyOf, toolSpecs } from './tools';
import { buildActivationContext, buildSystemPrompt } from './prompt';
import { broadcast, feed } from './bus';
import { bumpToday, getState, getToday, setState } from './state';
import * as ws from './workspace';
import * as cdp from './cdp';
import { looksHarmless, reviewAction, screenResult } from './guard';
import { requestApproval, pendingApprovals } from './approvals';
import { activationDeadline, budgetExceeded, dayStart, isAwake, reschedule, scheduleNote } from './scheduler';
import { recordOwnPost, type OwnPost, initiativeBlock, initiativeLog, recordInitiative, checkQuota, classifySocial, firstHandle, interactions, nextTopics, ownPosts, platformCooldownUntil, quotaSummary, recordInteraction, recordSocial, repeatReason, riskSignal, setPlatformCooldown, SOCIAL_LABEL, socialUsage, threadKey } from './social';
import { describeTarget, prepareTyped } from './tools/browser';
import { resetReadCache } from '../shared/readcache';
import { compactIfNeeded, consolidateActivation, learnExpressions, recentActivity } from './jobs';
import { dialogMessage, dom } from './tools/common';
import { thumbnail } from './images';

interface Running {
  id: string;
  ctrl: AbortController;
  steering: LlmMessage[];
  consumedChatIds: string[];
  stopReason?: string;
  /** ms spent waiting for user approvals (not counted against the time limit) */
  waitedMs: number;
  waitingSince?: number;
  /** social actions that passed the quota check, recorded once they succeed */
  pendingSocial: Map<string, { action: SocialAction; key?: string; user?: string }>;
  /** woke up on its own with nobody waiting → any message to the user starts a conversation */
  proactive: boolean;
  initiativeUsed: boolean;
  /** public text typed but not yet sent (recorded as an own post when a Post/Reply click succeeds) */
  lastTyped?: OwnPost;
  groupHintShown?: boolean;
  pendingInitiative?: string;
}

let running: Running | null = null;

export const isRunning = () => !!running;

export async function snapshotState() {
  return { runtime: await getState(), today: await getToday(), approvals: await pendingApprovals() };
}

export async function pushState() {
  broadcast({ type: 'state', state: await snapshotState() });
}

const REASON_TEXT: Record<ActivationReason['type'], string> = {
  schedule: '例行醒来', self: '自己定的提醒', routine: '定时日程', trigger: '网页事件', user: '用户消息', manual: '手动唤醒', reflection: '每日整理',
};

async function unreadChats(): Promise<ChatMessage[]> {
  return (await dbLatest<ChatMessage>(STORES.chat, 'ts', 30)).filter((m) => m.from === 'user' && !m.read).reverse();
}

/** user typed in the side panel */
export async function onUserChat(text: string) {
  const msg: ChatMessage = { id: uid('c'), ts: Date.now(), from: 'user', text, read: false };
  await dbPut(STORES.chat, msg);
  broadcast({ type: 'chat', message: msg });
  if (running) {
    running.proactive = false; // the user is here now — answering is never "starting a conversation"
    running.steering.push({ role: 'user', content: `[用户在侧边栏对你说]\n${text}` });
    running.consumedChatIds.push(msg.id);
    await feed({ activationId: running.id, kind: 'system', title: '用户消息已转达给正在活动的智能体' });
    return;
  }
  const s = await loadSettings();
  if (s.schedule.wakeOnUserChat) void wake({ type: 'user', prompt: text });
}

export async function stopActivation(reason = '用户停止') {
  if (running) { running.stopReason = reason; running.ctrl.abort(); }
}

export async function wake(reason: ActivationReason): Promise<void> {
  const s = await loadSettings();
  if (running) {
    if (reason.type !== 'user') await feed({ kind: 'system', title: `跳过唤醒（${REASON_TEXT[reason.type]}）：正在活动中` });
    return;
  }
  if (!s.model.apiKey.trim()) {
    await setState({ status: 'unconfigured' });
    await pushState();
    return;
  }
  const manualish = reason.type === 'user' || reason.type === 'manual';
  if (s.paused && !manualish) return;
  const budget = await budgetExceeded(s);
  if (budget && !(manualish && !/费用|token/.test(budget))) {
    await feed({ kind: 'system', title: `未唤醒：${budget}`, level: 'warn' });
    if (reason.type === 'user') await feed({ kind: 'error', title: '预算已用完，无法回复用户消息。可以在设置 → 预算中调整。' });
    await reschedule({ force: true });
    return;
  }
  if (reason.type === 'schedule' && !(await isAwake(s))) { await reschedule({ force: true }); return; }

  cdp.setDialogPolicy({ leave: s.tools.autoLeaveDialogs, alert: s.tools.autoAlertDialogs });
  const run: Running = { id: uid('act_'), ctrl: new AbortController(), steering: [], consumedChatIds: [], waitedMs: 0, pendingSocial: new Map(), proactive: false, initiativeUsed: false };
  running = run;
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20_000);
  // deadline is set once the schedule context is known; the loop wraps up gracefully at the deadline,
  // this timer is only the hard backstop (deadline + 2 min) and pauses while the user is deciding
  let deadline = () => Infinity;
  const hardTimer = setInterval(() => {
    if (run.waitingSince) return;
    if (Date.now() > deadline() + 2 * 60_000) { run.stopReason = '超过单次活动时长上限'; run.ctrl.abort(); }
  }, 10_000);
  let messages: LlmMessage[] = [];
  let endSummary: string | undefined;
  let endReason = '';
  const startedAt = Date.now();

  try {
    await setState({ status: 'active', activationId: run.id, activationStartedAt: startedAt, reason, lastError: undefined });
    await bumpToday({ activations: 1 });
    await pushState();
    await feed({ activationId: run.id, kind: 'activation', title: `醒来了 · ${REASON_TEXT[reason.type]}`, body: reason.detail || reason.prompt ? clip(`${reason.detail ?? ''} ${reason.prompt ?? ''}`.trim(), 300) : undefined });

    if (modelSupportsVision(s.model.model) === 'no') {
      await feed({ activationId: run.id, kind: 'error', level: 'warn', title: `模型 ${s.model.model} 不支持图片输入，截图类工具将无法工作。请在设置中改用 deepseek-flash。` });
    }

    // ---- schedule context & workspace ----
    const sched = await scheduleNote(s);
    deadline = activationDeadline(s, reason, startedAt, sched.occ?.hardEnd, () => run.waitedMs);
    const homeTabs = [...s.tools.homeTabs, ...(sched.firstInBlock && sched.occ ? sched.occ.block.homeTabs : [])];
    try { await ws.prepare(homeTabs); } catch (e) { await feed({ activationId: run.id, kind: 'error', title: '打开主页失败', body: String((e as Error).message) }); }

    // ---- context ----
    const skills = await allSkills();
    const tools = enabledTools(s);
    const unread = await unreadChats();
    run.consumedChatIds.push(...unread.map((m) => m.id));
    // nobody is waiting (no unread side-panel chat, no unread badge like "(3) Telegram") → messages are proactive
    const badge = (await ws.agentTabs()).some((t) => /^\(\d+\)/.test(t.title ?? ''));
    run.proactive = (reason.type === 'schedule' || reason.type === 'self') && !unread.length && !badge;
    const chatHistory = (await dbLatest<ChatMessage>(STORES.chat, 'ts', 16)).reverse();
    const recallQuery = [reason.prompt, ...unread.map((m) => m.text), sched.occ?.block.activity, s.persona.goals].filter(Boolean).join('\n');
    const recalled = s.memory.enabled ? (await recall(recallQuery, { k: s.memory.recallK })).map(formatCard) : [];
    const ctx = buildActivationContext({
      s, reason,
      lastActivationAt: (await getState()).lastActivationAt,
      core: s.memory.enabled ? await getCoreBlocks() : [],
      recalled,
      recentActivity: await recentActivity(6),
      chat: chatHistory,
      pinnedKnowledge: await pinnedKnowledge(4000),
      tabs: await ws.agentTabs(),
      maxSteps: s.schedule.maxStepsPerActivation,
      endsAt: deadline(),
    });
    let pace = quotaSummary(s, await socialUsage(await dayStart(s)));
    if (run.proactive) {
      const why = initiativeBlock(s, await initiativeLog());
      const tier = INITIATIVE_TIERS[s.social.initiative] ?? INITIATIVE_TIERS.occasional;
      pace += `${pace ? '\n' : ''}主动找用户聊天：${why ? `现在不行——${why}` : `可以，但不是必须（${tier.label}）`}。对方没回很正常，不要追问、不要抱怨。`;
    }
    const recentOwn = (await ownPosts()).filter((x) => x.scene !== 'chat').slice(-8);
    const topics = await nextTopics(s.persona.topics, 2);
    const extra = [
      recentOwn.length ? `<my_recent_posts note="你最近在网上发过的内容，别重复">\n${recentOwn.map((x) => `- [${x.scene === 'post' ? '发帖' : x.scene === 'reply' ? '回复' : '发言'}] ${clip(x.text, 140)}`).join('\n')}\n</my_recent_posts>` : '',
      topics.length ? `<topic_suggestions note="想发东西时可以从这里挑，不是任务">\n${topics.join('、')}\n</topic_suggestions>` : '',
    ].filter(Boolean).join('\n\n');
    messages = [
      { role: 'system', content: buildSystemPrompt(s, skills) },
      { role: 'user', content: `${ctx}\n\n<schedule>\n${sched.text}\n</schedule>${pace ? `\n\n<social_pace>\n${pace}\n</social_pace>` : ''}${extra ? `\n\n${extra}` : ''}` },
    ];

    const end = await runLoop(messages, {
      tools,
      maxSteps: s.schedule.maxStepsPerActivation > 0 ? s.schedule.maxStepsPerActivation : Infinity,
      deadline,
      llm: async (msgs, signal) => {
        const r = await chat(s.model, { messages: msgs, tools: toolSpecs(tools), signal });
        await bumpToday({ promptTokens: r.usage.prompt_tokens, completionTokens: r.usage.completion_tokens, cacheHitTokens: r.usage.prompt_cache_hit_tokens ?? 0, costUsd: r.costUsd });
        // hard budget check between steps
        const b = await budgetExceeded(s);
        if (b && /费用|token/.test(b)) { run.stopReason = b; run.ctrl.abort(); }
        return r;
      },
      beforeToolCall: (call, tool, args, msgs) => gate(s, run, call, tool, args, msgs),
      afterToolCall: async (call, tool, args, result) => {
        await bumpToday({ toolCalls: 1 });
        // tab-group mode: agent tabs are background tabs in the user's window, which Chrome barely
        // renders → slow or timed-out screenshots. Tell the user once per activation.
        if (s.schedule.workspace === 'group' && result.isError && !run.groupHintShown &&
          /截图超时/.test(result.content.map((c: any) => c.text ?? '').join(''))) {
          run.groupHintShown = true;
          await feed({ activationId: run.id, kind: 'system', level: 'warn', title: '截图超时：在“标签组”模式下，智能体的标签页是后台标签，浏览器几乎不渲染，截图和看视频会很慢或失败。建议在 设置 → 作息安排 → 单次活动 里把工作区改成“独立窗口”。' });
        }
        if (tool.name === 'type' && !result.isError) {
          const typed = (result.details as any)?.typed as OwnPost | undefined;
          if (typed) run.lastTyped = typed;
        }
        // native dialogs: report auto-handled ones and any that is still open
        const dtab = await ws.peekCurrentTab().catch(() => undefined);
        if (dtab?.id !== undefined) {
          const notes = cdp.takeDialogNotes(dtab.id);
          const open = cdp.pendingDialog(dtab.id);
          if (notes.length || open) {
            // dialog text is written by the page → untrusted (gets wrapped + screened below)
            result = { ...result, content: [...result.content, { type: 'text', text: [...notes, open ? dialogMessage(open) : ''].filter(Boolean).join('\n') }], untrusted: true };
            await feed({ activationId: run.id, kind: 'system', title: open ? `页面弹窗：${open.message || open.type}` : notes.join('；') });
          }
        }
        if (run.pendingInitiative === call.id) {
          run.pendingInitiative = undefined;
          if (!result.isError) { run.initiativeUsed = true; await recordInitiative(); }
        }
        const social = run.pendingSocial.get(call.id);
        if (social) {
          run.pendingSocial.delete(call.id);
          if (!result.isError) {
            await recordSocial(social.action);
            if (social.key) await recordInteraction({ key: social.key, user: social.user, ts: Date.now() });
            if (tool.name === 'click' && (social.action === 'reply' || social.action === 'post') && run.lastTyped) {
              await recordOwnPost({ ...run.lastTyped, ts: Date.now() });
              run.lastTyped = undefined;
            }
          }
        }
        // platform risk signals (rate limit / captcha) → stop interacting on that site for a while
        if (result.untrusted && dtab?.url) {
          const sig = riskSignal(result.content.filter((c) => c.type === 'text').map((c: any) => c.text).join('\n'));
          if (sig) {
            const host = new URL(dtab.url).host;
            await setPlatformCooldown(host, 2 * 3600_000);
            await feed({ activationId: run.id, kind: 'guard', level: 'warn', title: `${host} 出现风控信号「${sig}」，2 小时内暂停在该网站互动` });
            result = { ...result, content: [...result.content, { type: 'text', text: `[系统提示] 页面上出现了“${sig}”这类限流/验证提示。立刻停止在这个网站上的互动（2 小时内的互动会被拦下），不要尝试绕过验证；可以结束这次活动。` }] };
          }
        }
        const tab = await ws.peekCurrentTab().catch(() => undefined);
        // errors can carry page text too (e.g. "页面上弹出了…「alert text」") → treat as untrusted
        if (result.isError && /页面上弹出了浏览器原生的/.test(result.content.map((c: any) => c.text ?? '').join(''))) result = { ...result, untrusted: true };
        const g = await screenResult(tool, args, result, s, run.ctrl.signal, tab?.url ?? 'unknown');
        if (g.flagged) {
          resetReadCache(); // the agent saw a redacted copy; never answer "unchanged" against it
          await feed({ activationId: run.id, kind: 'guard', level: 'danger', title: `拦截到疑似提示词注入（${tool.label}）`, body: `${g.note ?? ''}\n来源: ${tab?.url ?? ''}` });
          if (g.pause) { run.stopReason = '检测到提示词注入，已按设置暂停'; setTimeout(() => run.ctrl.abort(), 0); }
        } else if (g.note) {
          await feed({ activationId: run.id, kind: 'guard', level: 'info', title: '安全审查', body: g.note });
        }
        return g.result;
      },
      drainSteering: () => run.steering.splice(0),
      hasSteering: () => run.steering.length > 0,
      pace: async (results, signal, userWaiting) => {
        if (s.schedule.stepDelayMaxSec <= 0 && !s.schedule.readingTime) return;
        await sleepInterruptible(paceDelayMs(results, s.schedule.stepDelayMinSec, s.schedule.stepDelayMaxSec, s.schedule.readingTime), signal, userWaiting);
      },
      compact: s.memory.compactAtTokens > 0 ? (msgs, signal) => compactIfNeeded(msgs, s, signal) : undefined,
      toolContext: (call) => ({ activationId: run.id, update: (t) => void feed({ activationId: run.id, kind: 'system', title: t, data: { callId: call.id } }) }),
      onEvent: async (e) => {
        if (e.type === 'assistant') {
          if (e.reasoning && s.ui.showThoughts) await feed({ activationId: run.id, kind: 'thought', title: '', body: clip(e.reasoning, 4000) });
          if (e.content.trim()) await feed({ activationId: run.id, kind: 'text', title: '', body: clip(e.content, 4000) });
        } else if (e.type === 'tool_start' && e.tool) {
          await feed({ activationId: run.id, id: 'f' + e.call.id, kind: 'tool', title: e.tool.summarize?.(e.args) ?? e.tool.label, body: clip(JSON.stringify(e.args), 600), data: { tool: e.tool.name } });
        } else if (e.type === 'tool_end') {
          const soft = (e.result.details as any)?.soft === true;
          await feed({ activationId: run.id, kind: 'result', title: `${e.tool?.label ?? e.call.function.name}${e.result.isError ? (soft ? ' · 按节奏暂缓' : ' 失败') : ''} · ${(e.durationMs / 1000).toFixed(1)}s`, body: resultPreview(e.result), image: await resultThumb(e.result), level: e.result.isError ? (soft ? 'info' : 'warn') : undefined, data: { tool: e.call.function.name } });
        } else if (e.type === 'notice') {
          await feed({ activationId: run.id, kind: 'system', title: e.text });
        }
      },
    }, run.ctrl.signal);

    endSummary = end.summary;
    endReason = run.stopReason ?? ({ done: '自然结束', terminated: '主动结束', max_steps: '达到步数上限', deadline: '达到时长上限', aborted: '被中止', error: '出错' } as const)[end.reason];
    if (end.reason === 'error') throw new LlmError(end.error ?? 'unknown');
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    endReason = `出错：${msg}`;
    await setState({ lastError: msg });
    await feed({ activationId: run.id, kind: 'error', level: 'danger', title: '活动出错', body: msg });
    if (e instanceof LlmError && (e.status === 401 || e.status === 402)) {
      await patchSettings((x) => { x.paused = true; });
      chrome.notifications?.create({ type: 'basic', iconUrl: 'icons/icon128.png', title: 'DSC 已暂停', message: e.status === 401 ? 'API Key 无效，请到设置中检查。' : 'DeepSeek 账户余额不足。' });
    }
  } finally {
    clearInterval(keepAlive);
    clearInterval(hardTimer);
    running = null;
    try {
      // mark consumed chats as read
      const recent = await dbLatest<ChatMessage>(STORES.chat, 'ts', 50);
      for (const m of recent) if (run.consumedChatIds.includes(m.id) && !m.read) await dbPut(STORES.chat, { ...m, read: true });
      const st = await getState();
      await ws.cleanup(s.schedule.tabPolicy, s.tools.homeTabs).catch(() => {});
      await cdp.detachAll().catch(() => {});
      const summary = messages.length > 2 ? await consolidateActivation(messages, endSummary, REASON_TEXT[reason.type]) : endSummary ?? '';
      if (messages.length > 2) await learnExpressions(messages).catch(() => 0);
      const sched = await scheduleNote(s).catch(() => null);
      await setState({ status: st.lastError && endReason.startsWith('出错') ? 'error' : 'idle', activationId: undefined, lastActivationAt: Date.now(), lastBlockKey: sched?.occ?.key ?? st.lastBlockKey, consecutiveBlocks: 0 });
      await feed({ activationId: run.id, kind: 'activation', title: `休息了 · ${endReason} · ${Math.round((Date.now() - startedAt) / 1000)}s`, body: summary || undefined, level: endReason.startsWith('出错') ? 'danger' : 'ok' });
    } catch (e) {
      await feed({ kind: 'error', title: '活动收尾失败', body: String((e as Error).message) });
    }
    await reschedule({ force: true }).catch(() => {});
    await pushState();
  }
}

function resultPreview(r: ToolResultContent): string {
  const t = r.content.filter((p) => p.type === 'text').map((p: any) => p.text as string).join('\n').replace(/<\/?untrusted_content[^>]*>/g, '');
  return clip(t, 1200);
}

async function resultThumb(r: ToolResultContent): Promise<string | undefined> {
  const img = r.content.find((p) => p.type === 'image_url') as any;
  return img ? (await thumbnail(img.image_url.url, 360)) || undefined : undefined;
}

/** policy gate: auto / review (LLM reviewer) / ask (user approval) */
async function gate(s: Settings, run: Running, call: ToolCall, tool: AgentTool, args: any, msgs: LlmMessage[]): Promise<{ block?: string; soft?: boolean } | void> {
  const policy = policyOf(tool, s);
  if (policy === 'off') return { block: '该工具已被用户禁用' };

  const tab = await ws.peekCurrentTab().catch(() => undefined);
  let targetDesc = '';
  if (tab?.id !== undefined && (tool.name === 'click' || tool.name === 'type' || tool.name === 'select_option')) targetDesc = await describeTarget(tab.id, args);

  // 互动节奏: rate-limit follows / replies / posts / likes regardless of the tool policy
  const social = classifySocial(tool.name, args, targetDesc, tab?.url ?? '');
  if (social) {
    const host = (() => { try { return new URL(tab?.url ?? '').host; } catch { return ''; } })();
    const until = host ? await platformCooldownUntil(host) : 0;
    let over: string | null = until > Date.now() ? `${host} 刚出现过限流/验证提示，${Math.ceil((until - Date.now()) / 60000)} 分钟内不要在这里互动` : null;
    if (!over) over = checkQuota(s, (await socialUsage(await dayStart(s))).find((u) => u.action === social)!);
    const area = (targetDesc.match(/\(所在区域: (.*)\)$/) ?? [])[1] ?? '';
    const key = social === 'reply' ? threadKey(tab?.url ?? '', area) : undefined;
    const user = social === 'reply' ? firstHandle(area) : undefined;
    if (!over && key) over = repeatReason(await interactions(), key, user);
    if (over) {
      await feed({ activationId: run.id, kind: 'guard', level: 'info', title: `互动节奏：拦下了一次${SOCIAL_LABEL[social]}`, body: over });
      return { block: `${over}。这不是错误，换点别的事做，或者结束这次活动。`, soft: true };
    }
    run.pendingSocial.set(call.id, { action: social, key, user });
  }
  // 主动找用户: the first message to the user in a proactive activation must fit the pace tier.
  // Not for urgent notices (login / captcha / payment stops) or replies to a message just received.
  const toUser = (tool.name === 'send_message' && !args?.urgent) || (social === 'chat' && !args?.replying);
  if (toUser && run.proactive && !run.initiativeUsed) {
    const why = initiativeBlock(s, await initiativeLog());
    if (why) {
      run.pendingSocial.delete(call.id);
      await feed({ activationId: run.id, kind: 'guard', level: 'info', title: '互动节奏：这次先不主动找用户', body: why });
      return { block: `${why}。这不是错误，做点别的或者结束这次活动。`, soft: true };
    }
    run.pendingInitiative = call.id;
  }
  // finalise the text to be typed (replyer rewrite, cleanup, length, repeat check) BEFORE review /
  // approval, so the reviewer and the user judge exactly what will be sent
  if (tool.name === 'type' && tab) {
    const prep = await prepareTyped(s, tab, args, targetDesc, run.ctrl.signal);
    if (prep.skip || prep.error) {
      run.pendingSocial.delete(call.id);
      if (run.pendingInitiative === call.id) run.pendingInitiative = undefined;
      return { block: (prep.skip ?? prep.error)!, soft: true };
    }
    args.text = prep.text;
    Object.defineProperty(args, '__prepared', { value: prep, enumerable: false });
  }
  if (policy === 'auto') return;

  const summary = (tool.summarize?.(args) ?? tool.label) + (targetDesc ? ` → ${clip(targetDesc.split(' (所在区域')[0], 100)}` : '');

  let decision: 'allow' | 'deny' | 'ask' = policy === 'ask' ? 'ask' : 'allow';
  let note = '';
  if (policy === 'review') {
    if (!s.safety.actionReview) return;
    if (s.safety.fastPathClicks && looksHarmless(tool.name, args, targetDesc)) return;
    const r = await reviewAction({ s, tool, args, summary, targetDesc, page: { url: tab?.url ?? '', title: tab?.title ?? '' }, transcript: msgs, signal: run.ctrl.signal });
    decision = r.decision;
    note = r.reason;
    await feed({ activationId: run.id, kind: 'guard', level: decision === 'allow' ? 'ok' : decision === 'deny' ? 'danger' : 'warn', title: `审查${decision === 'allow' ? '通过' : decision === 'deny' ? '拒绝' : '→ 请用户确认'}：${summary}`, body: note });
  }

  if (decision === 'ask') {
    let image: string | undefined;
    if (tab?.id !== undefined) {
      try { image = await thumbnail((await cdp.screenshot(tab.id, { quality: 50, maxWidth: 800 })).dataUrl, 480); } catch { /* */ }
    }
    await setState({ status: 'active' });
    run.waitingSince = Date.now();
    const d = await requestApproval({ activationId: run.id, tool: tool.name, summary, args, reviewerNote: note || undefined, image }, run.ctrl.signal);
    run.waitedMs += Date.now() - run.waitingSince;
    run.waitingSince = undefined;
    if (d === 'allow') return;
    if (d === 'timeout' && s.safety.onApprovalTimeout === 'allow') return;
    decision = 'deny';
    note = d === 'timeout' ? '用户没有及时确认' : '用户拒绝了这个操作';
  }

  if (decision === 'deny') {
    await bumpToday({ blocked: 1 });
    const st = await getState();
    const n = st.consecutiveBlocks + 1;
    await setState({ consecutiveBlocks: n });
    if (s.safety.pauseAfterBlocks > 0 && n >= s.safety.pauseAfterBlocks) {
      run.stopReason = `连续 ${n} 次操作被拒绝，已停止本次活动`;
      setTimeout(() => run.ctrl.abort(), 0);
    }
    return { block: `${note || '安全审查拒绝'}。不要尝试用其他方式完成同一件事。` };
  }
  await setState({ consecutiveBlocks: 0 });
}
