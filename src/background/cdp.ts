/**
 * Chrome DevTools Protocol helpers via chrome.debugger.
 * Trusted input (mouse/keyboard), screenshots that work on background tabs, focus emulation.
 *
 * Note: Chrome shows a "DSC started debugging this browser" infobar while attached. In a dedicated
 * profile you can launch Chrome with --silent-debugger-extension-api to hide it.
 */

const attached = new Set<number>();

// ---------------- native JS dialogs (alert / confirm / prompt / beforeunload "Leave site?") ----------------
// They live outside the DOM, block the page (scripts injected into it hang) and can't be clicked.
// We see them through CDP and either handle them automatically or surface them to the agent.

export interface PageDialog { type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; url: string; defaultPrompt?: string; ts: number }

const openDialogs = new Map<number, PageDialog>();
const dialogWaiters = new Map<number, Array<() => void>>();

/** resolves when a native dialog opens on the tab */
function dialogOpened(tabId: number): { promise: Promise<'dialog'>; cancel: () => void } {
  let fn: () => void = () => {};
  const promise = new Promise<'dialog'>((resolve) => {
    fn = () => resolve('dialog');
    dialogWaiters.set(tabId, [...(dialogWaiters.get(tabId) ?? []), fn]);
  });
  return { promise, cancel: () => dialogWaiters.set(tabId, (dialogWaiters.get(tabId) ?? []).filter((x) => x !== fn)) };
}
const dialogNotes = new Map<number, string[]>();
let autoHandle = { leave: true, alert: true };

export function setDialogPolicy(p: { leave: boolean; alert: boolean }) { autoHandle = p; }

chrome.debugger.onEvent.addListener((src, method, params: any) => {
  const tabId = src.tabId;
  if (tabId === undefined) return;
  if (method === 'Page.javascriptDialogOpening') {
    const d: PageDialog = { type: params.type, message: String(params.message ?? '').slice(0, 500), url: params.url ?? '', defaultPrompt: params.defaultPrompt, ts: Date.now() };
    openDialogs.set(tabId, d);
    for (const w of dialogWaiters.get(tabId) ?? []) w();
    dialogWaiters.delete(tabId);
    const auto = (d.type === 'beforeunload' && autoHandle.leave) || (d.type === 'alert' && autoHandle.alert);
    if (auto) {
      // accept = "Leave" for beforeunload, "OK" for alert
      setTimeout(() => {
        void handleDialog(tabId, true).then(() => {
          const note = d.type === 'beforeunload' ? '页面弹出了“离开网站？未保存的更改可能丢失”，已自动选择离开（未发送的草稿会丢失）' : `页面弹出了提示框「${d.message}」，已自动点确定`;
          dialogNotes.set(tabId, [...(dialogNotes.get(tabId) ?? []), note]);
        }).catch(() => {});
      }, 150);
    }
  } else if (method === 'Page.javascriptDialogClosed') {
    openDialogs.delete(tabId);
  }
});

export function pendingDialog(tabId: number): PageDialog | undefined { return openDialogs.get(tabId); }

/** notes about dialogs handled automatically since the last call */
export function takeDialogNotes(tabId: number): string[] {
  const n = dialogNotes.get(tabId) ?? [];
  dialogNotes.delete(tabId);
  return n;
}

export async function handleDialog(tabId: number, accept: boolean, promptText?: string) {
  await chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept, ...(promptText !== undefined ? { promptText } : {}) });
  openDialogs.delete(tabId);
}

chrome.debugger.onDetach.addListener((src) => {
  if (src.tabId !== undefined) { attached.delete(src.tabId); openDialogs.delete(src.tabId); }
});
chrome.tabs.onRemoved.addListener((id) => { attached.delete(id); openDialogs.delete(id); dialogNotes.delete(id); });

export async function attach(tabId: number): Promise<void> {
  if (attached.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    if (!/already attached/i.test(msg)) throw new Error(`无法控制该标签页（${msg}）。chrome:// 页面与应用商店页面不可操作。`);
  }
  attached.add(tabId);
  // pages in a background window think they're focused → no paused feeds / lazy rendering issues
  await send(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send(tabId, 'Page.enable').catch(() => {});
}

export async function detach(tabId: number) {
  if (!attached.has(tabId)) return;
  // never leave a page frozen behind a dialog when we let go of it
  if (openDialogs.has(tabId)) await handleDialog(tabId, openDialogs.get(tabId)!.type !== 'confirm').catch(() => {});
  attached.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

export async function detachAll() {
  for (const id of [...attached]) await detach(id);
}

export async function send<T = any>(tabId: number, method: string, params?: Record<string, unknown>): Promise<T> {
  if (!attached.has(tabId)) await attach(tabId);
  // input events don't return while a native dialog they triggered is open (e.g. a click that
  // calls confirm()) — return as soon as a dialog appears so the agent can handle it
  if (method.startsWith('Input.')) {
    if (openDialogs.has(tabId)) throw new Error('页面上有未处理的弹窗，请先用 handle_dialog 处理');
    const w = dialogOpened(tabId);
    try {
      const r = await Promise.race([chrome.debugger.sendCommand({ tabId }, method, params), w.promise]);
      return (r === 'dialog' ? undefined : r) as T;
    } finally { w.cancel(); }
  }
  return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function mouseMove(tabId: number, x: number, y: number) {
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
}

export async function click(tabId: number, x: number, y: number, opts: { button?: 'left' | 'right'; clickCount?: number } = {}) {
  const button = opts.button ?? 'left';
  const clickCount = opts.clickCount ?? 1;
  await mouseMove(tabId, x, y);
  await sleep(30 + Math.random() * 60);
  for (let i = 1; i <= clickCount; i++) {
    await send(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: i, buttons: button === 'left' ? 1 : 2 });
    await sleep(40 + Math.random() * 50);
    await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: i, buttons: 0 });
    if (openDialogs.has(tabId)) return; // the click opened a dialog
  }
}

export async function wheel(tabId: number, x: number, y: number, deltaY: number, deltaX = 0) {
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
}

/** insert text as if typed (IME-style commit) — works for contenteditable editors (Telegram, X, Draft.js, Lexical) */
export async function insertText(tabId: number, text: string) {
  await send(tabId, 'Input.insertText', { text });
}

/** human-ish typing in small bursts */
export async function typeText(tabId: number, text: string, opts: { newline?: 'shift-enter' | 'enter' | 'insert' } = {}) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // insert in chunks of a few chars so editors that listen to input events behave
    for (let j = 0; j < line.length; j += 12) {
      await insertText(tabId, line.slice(j, j + 12));
      await sleep(20 + Math.random() * 40);
    }
    if (i < lines.length - 1) {
      const nl = opts.newline ?? 'shift-enter';
      if (nl === 'insert') await insertText(tabId, '\n');
      else await pressKey(tabId, nl === 'enter' ? 'Enter' : 'Shift+Enter');
    }
  }
}

const KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
};

/** press a key or combo, e.g. "Enter", "Ctrl+A", "Shift+Enter", "j" */
export async function pressKey(tabId: number, combo: string) {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  const keyName = parts.pop() ?? '';
  let modifiers = 0;
  for (const m of parts.map((p) => p.toLowerCase())) {
    if (m === 'alt') modifiers |= 1;
    else if (m === 'ctrl' || m === 'control') modifiers |= 2;
    else if (m === 'meta' || m === 'cmd' || m === 'command') modifiers |= 4;
    else if (m === 'shift') modifiers |= 8;
  }
  let def = KEYS[keyName.toLowerCase()];
  if (!def) {
    if (keyName.length === 1) {
      const up = keyName.toUpperCase();
      const isLetter = /[a-z]/i.test(keyName);
      const isDigit = /\d/.test(keyName);
      def = { key: keyName, code: isLetter ? `Key${up}` : isDigit ? `Digit${keyName}` : '', keyCode: up.charCodeAt(0), text: keyName };
    } else if (/^f\d{1,2}$/i.test(keyName)) {
      const n = Number(keyName.slice(1));
      def = { key: `F${n}`, code: `F${n}`, keyCode: 111 + n };
    } else throw new Error(`未知按键: ${keyName}`);
  }
  // with ctrl/meta, don't send text (otherwise "Ctrl+A" would type "a")
  const text = modifiers & (1 | 2 | 4) ? undefined : def.text;
  const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, nativeVirtualKeyCode: def.keyCode, modifiers };
  await send(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text });
  await send(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

export interface Shot { dataUrl: string; width: number; height: number; cssWidth: number; cssHeight: number; scale: number }

/** capture viewport screenshot (works for background tabs), downscaled to maxWidth css px */
export async function screenshot(tabId: number, opts: { quality?: number; maxWidth?: number; clip?: { x: number; y: number; w: number; h: number } } = {}): Promise<Shot> {
  const metrics = await send<any>(tabId, 'Page.getLayoutMetrics');
  const vv = metrics.cssVisualViewport ?? metrics.visualViewport ?? { clientWidth: 1280, clientHeight: 800 };
  const cssWidth = Math.round(opts.clip?.w ?? vv.clientWidth);
  const cssHeight = Math.round(opts.clip?.h ?? vv.clientHeight);
  const maxW = opts.maxWidth ?? 1280;
  const scale = Math.min(1, maxW / cssWidth);
  const params: Record<string, unknown> = { format: 'jpeg', quality: opts.quality ?? 60, captureBeyondViewport: false };
  if (opts.clip) params.clip = { x: opts.clip.x + (vv.pageX ?? 0), y: opts.clip.y + (vv.pageY ?? 0), width: opts.clip.w, height: opts.clip.h, scale };
  else params.clip = { x: vv.pageX ?? 0, y: vv.pageY ?? 0, width: vv.clientWidth, height: vv.clientHeight, scale };
  const res = await withTimeout(send<{ data: string }>(tabId, 'Page.captureScreenshot', params), 15000, '截图超时（窗口可能被最小化）');
  return {
    dataUrl: `data:image/jpeg;base64,${res.data}`,
    width: Math.round(cssWidth * scale),
    height: Math.round(cssHeight * scale),
    cssWidth,
    cssHeight,
    scale,
  };
}

export async function evaluate(tabId: number, expression: string): Promise<unknown> {
  const r = await send<any>(tabId, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true, timeout: 10000 });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'JS error');
  return r.result?.value;
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(msg)), ms);
    p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
  });
}

/** for diagnostics / e2e: current dialog state without consuming notes */
export function dialogState() {
  return { open: [...openDialogs.entries()].map(([tabId, d]) => ({ tabId, ...d })), notes: [...dialogNotes.entries()].map(([tabId, n]) => ({ tabId, n })) };
}
