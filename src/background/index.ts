/** Service worker entry: wires alarms, UI messaging, triggers and lifecycle. */
import type { UiRequest } from '../shared/types';
import { STORES, dbClear, loadSettings, patchSettings } from '../shared/db';
import { registerPort, feed, pruneFeed } from './bus';
import { getState, setState } from './state';
import { onUserChat, pushState, snapshotState, stopActivation, wake, isRunning } from './runtime';
import { isAwake, reschedule, takeSelfWake } from './scheduler';
import { dailyReflection } from './jobs';
import { expireStale, resolveApproval } from './approvals';
import { chat } from './llm';
import { ALL_TOOLS } from './tools';

// --------------- lifecycle ---------------

chrome.runtime.onInstalled.addListener(async (d) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await chrome.alarms.create('maintenance', { periodInMinutes: 30 });
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
  await boot();
});

chrome.runtime.onStartup.addListener(() => void boot());

async function boot() {
  const st = await getState();
  if (st.status === 'active' && !isRunning()) {
    // the service worker was killed mid-activation
    await setState({ status: 'idle', activationId: undefined });
    await feed({ kind: 'system', title: '上一次活动被中断（浏览器关闭或扩展重载）', level: 'warn' });
  }
  const s = await loadSettings();
  if (!s.model.apiKey) await setState({ status: 'unconfigured' });
  else if (s.paused) await setState({ status: 'paused' });
  await expireStale().catch(() => {});
  if (!(await chrome.alarms.get('maintenance'))) await chrome.alarms.create('maintenance', { periodInMinutes: 30 });
  await reschedule();
  await pushState();
}

// --------------- alarms ---------------

chrome.alarms.onAlarm.addListener(async (a) => {
  try {
    if (a.name === 'wake') {
      const self = await takeSelfWake();
      if (self) await wake({ type: 'self', prompt: self.reason });
      else {
        const st = await getState();
        await wake({ type: 'schedule', detail: st.nextWakeReason });
      }
    } else if (a.name.startsWith('routine:')) {
      const s = await loadSettings();
      const r = s.schedule.routines.find((x) => 'routine:' + x.id === a.name);
      if (r?.enabled) {
        if (s.paused) return;
        if (!s.schedule.routinesIgnoreSleep && !(await isAwake(s))) { await reschedule(); return; }
        await wake({ type: 'routine', detail: r.name, prompt: r.prompt });
      }
      await reschedule();
    } else if (a.name === 'reflection') {
      await dailyReflection();
      await reschedule();
    } else if (a.name === 'maintenance') {
      const s = await loadSettings();
      await pruneFeed(s.ui.logRetentionDays);
      if (!(await chrome.alarms.get('wake')) && !isRunning()) await reschedule();
    }
  } catch (e) {
    await feed({ kind: 'error', title: `定时任务出错 (${a.name})`, body: String((e as Error).message) });
  }
});

// --------------- settings changes ---------------

let resTimer: ReturnType<typeof setTimeout> | undefined;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  clearTimeout(resTimer);
  resTimer = setTimeout(async () => {
    const s = await loadSettings();
    const st = await getState();
    if (!s.model.apiKey) await setState({ status: 'unconfigured' });
    else if (s.paused && st.status !== 'active') await setState({ status: 'paused' });
    else if (!s.paused && (st.status === 'paused' || st.status === 'unconfigured')) await setState({ status: 'idle' });
    await reschedule();
    await pushState();
  }, 500);
});

// --------------- title-change triggers (e.g. unread badge "(3) Telegram") ---------------

const lastTrigger = new Map<string, number>();
chrome.tabs.onUpdated.addListener(async (_tabId, info, tab) => {
  if (!info.title) return;
  const s = await loadSettings();
  if (s.paused || !s.schedule.triggers.length) return;
  for (const t of s.schedule.triggers) {
    if (!t.enabled || !t.urlPattern || !(tab.url ?? '').includes(t.urlPattern)) continue;
    let re: RegExp;
    try { re = new RegExp(t.titleRegex); } catch { continue; }
    if (!re.test(info.title)) continue;
    const last = lastTrigger.get(t.id) ?? 0;
    if (Date.now() - last < t.cooldownMin * 60_000) continue;
    lastTrigger.set(t.id, Date.now());
    void wake({ type: 'trigger', detail: `${t.name}: ${info.title}`, prompt: t.prompt || `标签页标题变为「${info.title}」` });
  }
});

// --------------- notifications ---------------

chrome.notifications?.onClicked.addListener(async () => {
  const w = await chrome.windows.getLastFocused().catch(() => undefined);
  if (w?.id !== undefined) chrome.sidePanel.open({ windowId: w.id }).catch(() => {});
});

// --------------- UI messaging ---------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ui' || port.sender?.id !== chrome.runtime.id) return;
  registerPort(port);
  void snapshotState().then((state) => port.postMessage({ type: 'state', state }));
});

const fromExtensionPage = (sender: chrome.runtime.MessageSender) =>
  sender.id === chrome.runtime.id && (sender.url ?? '').startsWith(`chrome-extension://${chrome.runtime.id}/`);

chrome.runtime.onMessage.addListener((msg: UiRequest, sender, sendResponse) => {
  // approvals and commands are accepted only from our own extension pages — never from web content
  if (!fromExtensionPage(sender)) return false;
  handle(msg).then(sendResponse, (e) => sendResponse({ error: String((e as Error).message ?? e) }));
  return true;
});

async function handle(msg: UiRequest): Promise<unknown> {
  switch (msg.type) {
    case 'getState': return snapshotState();
    case 'wakeNow': void wake({ type: 'manual', prompt: msg.prompt }); return { ok: true };
    case 'setPaused':
      await patchSettings((s) => { s.paused = msg.paused; });
      if (msg.paused) await stopActivation('用户暂停');
      await setState({ status: msg.paused ? 'paused' : 'idle' });
      await reschedule();
      await pushState();
      return { ok: true };
    case 'stopActivation': await stopActivation(); return { ok: true };
    case 'chat': await onUserChat(msg.text); return { ok: true };
    case 'resolveApproval': await resolveApproval(msg.id, msg.decision); await pushState(); return { ok: true };
    case 'reschedule': await reschedule(); await pushState(); return { ok: true };
    case 'runReflection': await dailyReflection(); return { ok: true };
    case 'clearHistory': await dbClear(STORES.feed); return { ok: true };
    case 'testApi': return testApi();
  }
}

async function testApi() {
  const s = await loadSettings();
  const t0 = Date.now();
  // 1×1 white png → checks image input support
  const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const r = await chat(s.model, {
    messages: [{ role: 'user', content: [{ type: 'text', text: '这是连通性测试。请只回复“OK”。' }, { type: 'image_url', image_url: { url: px, detail: 'low' } }] }],
    thinking: 'none',
    maxTokens: 20,
  });
  return { ok: true, reply: r.content.trim(), model: r.model, ms: Date.now() - t0, usage: r.usage };
}

void boot();

// debugging / e2e hook (service-worker scope only; unreachable from web pages)
(globalThis as any).__dscDebug = { ALL_TOOLS };
