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
import { dialogState } from './cdp';
import { blobToDataUrl } from './images';

// --------------- lifecycle ---------------

chrome.runtime.onInstalled.addListener(async (d) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await chrome.alarms.create('maintenance', { periodInMinutes: 30 });
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
  await boot();
});

chrome.runtime.onStartup.addListener(() => void boot());

let booting: Promise<void> | null = null;
/** idempotent: onInstalled / onStartup / module load may all call it in the same worker */
function boot(): Promise<void> {
  booting ??= doBoot().finally(() => setTimeout(() => { booting = null; }, 5000));
  return booting;
}

async function doBoot() {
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
    await reschedule({ force: true });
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
      await reschedule({ force: true });
      await pushState();
      return { ok: true };
    case 'stopActivation': await stopActivation(); return { ok: true };
    case 'chat': await onUserChat(msg.text); return { ok: true };
    case 'resolveApproval': await resolveApproval(msg.id, msg.decision); await pushState(); return { ok: true };
    case 'reschedule': await reschedule({ force: true }); await pushState(); return { ok: true };
    case 'runReflection': await dailyReflection(); return { ok: true };
    case 'clearHistory': await dbClear(STORES.feed); return { ok: true };
    case 'testApi': return testApi();
  }
}

/** a real, decodable test image generated at runtime (blue square with a white circle) */
async function testImage(): Promise<string> {
  const c = new OffscreenCanvas(128, 128);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#4D6BFE';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(64, 64, 32, 0, Math.PI * 2);
  ctx.fill();
  return blobToDataUrl(await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }));
}

export interface ApiTestStep { name: string; ok: boolean; detail: string; ms: number }

/** two-step check so failures are attributed correctly: (1) key + model, (2) image input */
async function testApi(): Promise<{ ok: boolean; steps: ApiTestStep[] }> {
  const s = await loadSettings();
  const steps: ApiTestStep[] = [];
  const run = async (name: string, fn: () => Promise<string>) => {
    const t0 = Date.now();
    try { steps.push({ name, ok: true, detail: await fn(), ms: Date.now() - t0 }); return true; }
    catch (e) { steps.push({ name, ok: false, detail: String((e as Error).message ?? e), ms: Date.now() - t0 }); return false; }
  };
  const textOk = await run('API Key 与模型', async () => {
    const r = await chat(s.model, { messages: [{ role: 'user', content: '连通性测试，请只回复 OK。' }], thinking: 'none', maxTokens: 16 });
    return `${r.model} 已响应`;
  });
  if (textOk) {
    await run('图片输入', async () => {
      const img = await testImage();
      const r = await chat(s.model, {
        messages: [{ role: 'user', content: [{ type: 'text', text: '这张图片的背景主要是什么颜色？只回答颜色。' }, { type: 'image_url', image_url: { url: img, detail: 'low' } }] }],
        thinking: 'none',
        maxTokens: 16,
      });
      const ans = r.content.trim();
      if (!/蓝|blue/i.test(ans)) throw new Error(`模型没有正确识别测试图片（回答：「${ans || '空'}」），可能不支持图片输入`);
      return `模型看到了图片（回答：「${ans}」）`;
    });
  }
  return { ok: steps.every((x) => x.ok), steps };
}

void boot();

// debugging / e2e hook (service-worker scope only; unreachable from web pages)
(globalThis as any).__dscDebug = { ALL_TOOLS, dialogs: dialogState, reschedule };
