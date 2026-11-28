/**
 * The agent's workspace: a dedicated (unfocused) window or a tab group. The agent only drives
 * tabs that belong to its workspace, so it never hijacks the user's own tabs.
 */
import { getState, setState } from './state';
import { loadSettings } from '../shared/db';
import * as cdp from './cdp';

let currentTabId: number | undefined;

async function alive(tabId: number): Promise<chrome.tabs.Tab | null> {
  try { return await chrome.tabs.get(tabId); } catch { return null; }
}

export async function agentTabs(): Promise<chrome.tabs.Tab[]> {
  const st = await getState();
  const tabs: chrome.tabs.Tab[] = [];
  for (const id of st.agentTabIds) {
    const t = await alive(id);
    if (t) tabs.push(t);
  }
  // pick up tabs the agent's pages opened themselves (window.open / target=_blank) in its window
  if (st.workspaceWindowId !== undefined) {
    try {
      const inWin = await chrome.tabs.query({ windowId: st.workspaceWindowId });
      for (const t of inWin) if (t.id !== undefined && !tabs.some((x) => x.id === t.id)) tabs.push(t);
    } catch { /* window gone */ }
  }
  const ids = tabs.map((t) => t.id!).filter((x) => x !== undefined);
  if (ids.join() !== st.agentTabIds.join()) await setState({ agentTabIds: ids });
  return tabs;
}

export async function isAgentTab(tabId: number) {
  return (await agentTabs()).some((t) => t.id === tabId);
}

async function ensureWindow(): Promise<number | undefined> {
  const s = await loadSettings();
  const st = await getState();
  if (s.schedule.workspace !== 'window') return undefined;
  if (st.workspaceWindowId !== undefined) {
    try {
      const w = await chrome.windows.get(st.workspaceWindowId);
      if (w.state === 'minimized') await chrome.windows.update(w.id!, { state: 'normal', focused: false });
      return w.id;
    } catch { /* recreate */ }
  }
  const w = await chrome.windows.create({ url: 'about:blank', focused: !s.schedule.backgroundWindow, width: 1280, height: 860, type: 'normal' });
  if (!w) throw new Error('无法创建智能体窗口');
  const tabIds = (w.tabs ?? []).map((t) => t.id!).filter(Boolean);
  await setState({ workspaceWindowId: w.id, agentTabIds: tabIds });
  return w.id;
}

async function groupTab(tabId: number) {
  const s = await loadSettings();
  if (s.schedule.workspace !== 'group') return;
  const st = await getState();
  try {
    if (st.workspaceGroupId !== undefined) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: st.workspaceGroupId });
      return;
    }
  } catch { /* group gone */ }
  const gid = await chrome.tabs.group({ tabIds: [tabId] });
  await chrome.tabGroups.update(gid, { title: s.persona.name || 'Agent', color: 'blue', collapsed: true });
  await setState({ workspaceGroupId: gid });
}

export async function openTab(url: string, activate = true): Promise<chrome.tabs.Tab> {
  const winId = await ensureWindow();
  const tabs = await agentTabs();
  // reuse a blank tab
  const blank = tabs.find((t) => t.url === 'about:blank' || t.pendingUrl === 'about:blank' || t.url === 'chrome://newtab/');
  let tab: chrome.tabs.Tab;
  if (blank?.id !== undefined) tab = (await chrome.tabs.update(blank.id, { url, active: winId !== undefined })) ?? blank;
  else tab = await chrome.tabs.create({ url, windowId: winId, active: winId !== undefined ? activate : false });
  const st = await getState();
  if (!st.agentTabIds.includes(tab.id!)) await setState({ agentTabIds: [...st.agentTabIds, tab.id!] });
  await groupTab(tab.id!);
  currentTabId = tab.id;
  await waitForLoad(tab.id!);
  return (await alive(tab.id!)) ?? tab;
}

export async function closeTab(tabId: number) {
  const st = await getState();
  await cdp.detach(tabId);
  await chrome.tabs.remove(tabId).catch(() => {});
  await setState({ agentTabIds: st.agentTabIds.filter((x) => x !== tabId) });
  if (currentTabId === tabId) currentTabId = undefined;
}

/** current tab without side effects (undefined if the agent has no tabs) */
export async function peekCurrentTab(): Promise<chrome.tabs.Tab | undefined> {
  const tabs = await agentTabs();
  return tabs.find((x) => x.id === currentTabId) ?? tabs.find((t) => t.active) ?? tabs[0];
}

/** current tab the agent is looking at (creates one if none) */
export async function currentTab(): Promise<chrome.tabs.Tab> {
  const tabs = await agentTabs();
  if (currentTabId !== undefined) {
    const t = tabs.find((x) => x.id === currentTabId);
    if (t) return t;
  }
  const active = tabs.find((t) => t.active) ?? tabs[0];
  if (active) { currentTabId = active.id; return active; }
  return openTab('about:blank');
}

export async function switchTab(tabId: number) {
  if (!(await isAgentTab(tabId))) throw new Error(`标签页 ${tabId} 不属于智能体工作区`);
  currentTabId = tabId;
  const s = await loadSettings();
  // in its own window we can bring the tab to front (needed for rendering-dependent sites like video)
  if (s.schedule.workspace === 'window') await chrome.tabs.update(tabId, { active: true });
}

export async function waitForLoad(tabId: number, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = await alive(tabId);
    if (!t) return;
    if (t.status === 'complete') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  // let SPAs settle
  await new Promise((r) => setTimeout(r, 800));
}

/** at activation start: make sure home tabs are open */
export async function prepare(homeTabs: string[]) {
  const tabs = await agentTabs();
  for (const url of homeTabs) {
    let host = '';
    try { host = new URL(url).host; } catch { continue; }
    if (!tabs.some((t) => (t.url ?? '').includes(host))) await openTab(url, false);
  }
}

/** after activation */
export async function cleanup(policy: 'keep' | 'close-new', homeTabs: string[]) {
  await cdp.detachAll();
  if (policy !== 'close-new') return;
  const tabs = await agentTabs();
  const keepHosts = homeTabs.map((u) => { try { return new URL(u).host; } catch { return ''; } }).filter(Boolean);
  for (const t of tabs) {
    if (t.id === undefined) continue;
    if (keepHosts.some((h) => (t.url ?? '').includes(h))) continue;
    if (tabs.length <= 1) break;
    await closeTab(t.id);
  }
}

export function setCurrent(tabId: number) { currentTabId = tabId; }
