/** Browser tools: tabs, page reading (snapshot/text/screenshot/images) and trusted input via CDP. */
import type { AgentTool, ContentPart } from '../../shared/types';
import { loadSettings } from '../../shared/db';
import * as cdp from '../cdp';
import * as ws from '../workspace';
import { normalizeImage } from '../images';
import { dialogMessage, dom, domainBlocked, fail, sleep, text, withImage } from './common';
import { clip } from '../../shared/text';
import { readUnchanged } from '../../shared/readcache';
import { humanizeText, isVerbatimField, splitBubbles, visualLength } from '../../shared/humanize';
import { polish } from '../replyer';
import { mostSimilar, ownPosts, recordOwnPost, sceneOf } from '../social';
import type { Settings, SocialAction } from '../../shared/settings';

const lastShotScale = new Map<number, number>();


/** describe what a click/type would hit — by ref, or by screenshot coordinates */
export async function describeTarget(tabId: number, args: any): Promise<string> {
  try {
    if (typeof args?.ref === 'number') return (await dom<string>(tabId, 'describe', args.ref)) ?? '';
    if (typeof args?.x === 'number' && typeof args?.y === 'number') {
      const k = lastShotScale.get(tabId) ?? 1;
      return (await dom<string>(tabId, 'elementAt', args.x / k, args.y / k)) ?? '';
    }
  } catch { /* page may be gone */ }
  return '';
}

async function tab(tabId?: number): Promise<chrome.tabs.Tab> {
  if (tabId !== undefined) {
    if (!(await ws.isAgentTab(tabId))) throw new Error(`标签页 ${tabId} 不在智能体工作区中，请用 tabs_list 查看`);
    ws.setCurrent(tabId);
    return chrome.tabs.get(tabId);
  }
  return ws.currentTab();
}

async function guardCurrentUrl(t: chrome.tabs.Tab) {
  const s = await loadSettings();
  const why = domainBlocked(t.url ?? '', s);
  if (why) throw new Error(why);
}

/** after an input action: short pause, then report url/title changes */
async function afterAction(t: chrome.tabs.Tab, msg: string) {
  await sleep(700);
  const d = cdp.pendingDialog(t.id!);
  if (d && d.type !== 'beforeunload') return text(`${msg}\n${dialogMessage(d)}`, { untrusted: true });
  let now: chrome.tabs.Tab;
  try { now = await chrome.tabs.get(t.id!); } catch { return text(msg + '\n（标签页已关闭）'); }
  let extra = '';
  if (now.url !== t.url) { extra += `\n页面已跳转到: ${now.url}`; await ws.waitForLoad(now.id!, 8000); }
  const s = await loadSettings();
  if (s.tools.autoScreenshot) {
    try {
      const shot = await cdp.screenshot(now.id!, { quality: s.tools.screenshotQuality, maxWidth: Math.min(960, s.tools.screenshotMaxWidth) });
      lastShotScale.set(now.id!, shot.scale);
      return withImage(msg + extra + `\n（自动截图 ${shot.width}x${shot.height}）`, shot.dataUrl, { untrusted: true });
    } catch { /* ignore */ }
  }
  return text(msg + extra + '\n（如需确认结果，可 read_page 或 screenshot）');
}

async function pointForRef(tabId: number, ref: number) {
  const loc = await dom<any>(tabId, 'locate', ref);
  if (!loc?.ok) throw new Error(loc?.error ?? `找不到元素 [${ref}]`);
  await sleep(120);
  // re-measure after scrollIntoView
  const loc2 = await dom<any>(tabId, 'locate', ref);
  const r = (loc2?.ok ? loc2 : loc).rect;
  return { x: r.x + r.w / 2, y: r.y + Math.min(r.h / 2, 20), editable: loc.editable as boolean, tag: loc.tag as string };
}

export interface PreparedType { text: string; note: string; scene: SocialAction | 'other'; publicText: boolean; skip?: string; error?: string }

/**
 * Everything that may change what gets typed — replyer rewrite, cleanup, length cap, repeat check —
 * happens here, *before* the safety review / user approval, so they judge the exact final text.
 * Only posts, replies, comments and chat messages are touched; other fields are typed verbatim.
 */
export async function prepareTyped(s: Settings, t: chrome.tabs.Tab, p: { text: string }, target: string, signal: AbortSignal): Promise<PreparedType> {
  const scene = isVerbatimField(target) ? null : sceneOf(t.url ?? '', target);
  if (!scene) return { text: p.text, note: '', scene: 'other', publicText: false };
  let txt = p.text;
  let note = '';
  if (s.persona.replyer) {
    const area = (target.match(/\(所在区域: (.*)\)$/) ?? [])[1] ?? '';
    const host = (() => { try { return new URL(t.url ?? '').hostname.replace(/^www\./, ''); } catch { return ''; } })();
    const r = await polish(s, txt, { kind: scene, area, host, signal });
    if (r.skip) return { text: txt, note, scene, publicText: false, skip: '回复器判断这条不太值得回（没什么具体可说，或对方并不是在跟你说话），这次就不回了，看看别的吧。没有输入任何内容。' };
    if (r.changed) { note += `（回复器改写为：「${clip(r.text, 80)}」）`; txt = r.text; }
    else if (r.note) note += `（${r.note}）`;
  }
  const max = s.persona.maxTypedChars;
  if (max > 0 && visualLength(txt) > max) {
    return { text: txt, note, scene, publicText: false, error: `太长了（约 ${visualLength(txt)} 字，上限 ${max}）。真人在网上不会打这么长，重新写一句更短更随意的（不要只是截断）。` };
  }
  if (s.persona.humanizeTyped) {
    const h = humanizeText(txt);
    if (h !== txt) { note += '（已自动去掉句末句号/套话）'; txt = h; }
  }
  if (scene !== 'chat' && visualLength(txt) >= 8) {
    const sim = mostSimilar(txt, (await ownPosts()).filter((x) => x.scene !== 'chat').slice(-15));
    if (sim.score > 0.5 && sim.post) {
      return { text: txt, note, scene, publicText: false, error: `这句和你之前发过的太像了（${Math.round(sim.score * 100)}% 相似）：「${clip(sim.post.text, 80)}」。换个角度或换个说法，或者干脆不发。` };
    }
  }
  return { text: txt, note, scene, publicText: true };
}

const refProp = { type: 'integer', description: '元素编号（来自 read_page / find 输出中的 [n]）' };
const tabProp = { type: 'integer', description: '可选：标签页 id，默认当前标签页' };

export const browserTools: AgentTool[] = [
  {
    name: 'tabs_list',
    label: '列出标签页',
    group: 'browser',
    risk: 'read',
    description: '列出你工作区里的所有标签页（id、标题、网址），并标出当前标签页。',
    parameters: { type: 'object', properties: {}, required: [] },
    async execute() {
      const tabs = await ws.agentTabs();
      const cur = await ws.currentTab().catch(() => undefined);
      if (!tabs.length) return text('当前没有打开的标签页。用 tab_open 打开一个。');
      return text(tabs.map((t) => `${t.id === cur?.id ? '→' : ' '} [tab ${t.id}] ${clip(t.title ?? '', 60)} — ${t.url}`).join('\n'));
    },
  },
  {
    name: 'tab_open',
    label: '打开网页',
    group: 'browser',
    risk: 'read',
    description: '在新标签页打开网址，并切换到该标签页。',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    summarize: (p) => `打开 ${p.url}`,
    async execute(_id, p: { url: string }) {
      let url = p.url.trim();
      if (!/^[a-z]+:/i.test(url)) url = 'https://' + url;
      const why = domainBlocked(url, await loadSettings());
      if (why) return fail(why);
      const t = await ws.openTab(url);
      return text(`已打开 [tab ${t.id}] ${t.title ?? ''} — ${t.url}`);
    },
  },
  {
    name: 'tab_switch',
    label: '切换标签页',
    group: 'browser',
    risk: 'read',
    description: '切换当前操作的标签页。',
    parameters: { type: 'object', properties: { tab_id: { type: 'integer' } }, required: ['tab_id'] },
    async execute(_id, p: { tab_id: number }) {
      await ws.switchTab(p.tab_id);
      const t = await chrome.tabs.get(p.tab_id);
      return text(`当前标签页: [tab ${t.id}] ${t.title} — ${t.url}`);
    },
  },
  {
    name: 'tab_close',
    label: '关闭标签页',
    group: 'browser',
    risk: 'read',
    description: '关闭工作区里的一个标签页。',
    parameters: { type: 'object', properties: { tab_id: { type: 'integer' } }, required: ['tab_id'] },
    async execute(_id, p: { tab_id: number }) {
      if (!(await ws.isAgentTab(p.tab_id))) return fail('该标签页不在工作区中');
      await cdp.attach(p.tab_id).catch(() => {});
      await ws.closeTab(p.tab_id);
      return text(`已关闭 tab ${p.tab_id}`);
    },
  },
  {
    name: 'navigate',
    label: '导航',
    group: 'browser',
    risk: 'read',
    description: '让当前标签页打开网址，或执行 back / forward / reload。',
    parameters: { type: 'object', properties: { url: { type: 'string', description: '网址，或 back / forward / reload' }, tab_id: tabProp }, required: ['url'] },
    summarize: (p) => `导航到 ${p.url}`,
    async execute(_id, p: { url: string; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await cdp.attach(t.id!).catch(() => {}); // so a "Leave site?" dialog can be seen and handled
      const u = p.url.trim();
      if (u === 'back') await chrome.tabs.goBack(t.id!).catch(() => {});
      else if (u === 'forward') await chrome.tabs.goForward(t.id!).catch(() => {});
      else if (u === 'reload') await chrome.tabs.reload(t.id!);
      else {
        const url = /^[a-z]+:/i.test(u) ? u : 'https://' + u;
        const why = domainBlocked(url, await loadSettings());
        if (why) return fail(why);
        await chrome.tabs.update(t.id!, { url });
      }
      await sleep(300);
      await ws.waitForLoad(t.id!);
      const now = await chrome.tabs.get(t.id!);
      return text(`[tab ${now.id}] ${now.title} — ${now.url}`);
    },
  },
  {
    name: 'read_page',
    label: '读取页面',
    group: 'browser',
    risk: 'read',
    description:
      '读取当前页面结构：可交互元素以 [编号] 标出（用于 click / type），并包含可见文字。默认只读视口附近内容，长页面请配合 scroll。mode=interactive 只列可交互元素，更省 token。',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['full', 'interactive'] },
        whole_page: { type: 'boolean', description: 'true = 不限于视口（可能很长）' },
        root_ref: { type: 'integer', description: '只读取某个元素内部' },
        tab_id: tabProp,
      },
      required: [],
    },
    async execute(_id, p: { mode?: 'full' | 'interactive'; whole_page?: boolean; root_ref?: number; tab_id?: number }, ctx) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const snap = await dom<any>(t.id!, 'snapshot', { mode: p.mode ?? 'full', viewportOnly: !p.whole_page, rootRef: p.root_ref, maxChars: 10000 });
      if (!snap) return fail('无法读取该页面（可能是受限页面）');
      if (readUnchanged(ctx.activationId, `read:${t.id}:${p.mode ?? 'full'}:${p.whole_page ? 1 : 0}:${p.root_ref ?? ''}`, `${snap.docId}|${snap.url}|${snap.text}`)) {
        return text(`[tab ${t.id}] ${snap.title}\n页面内容和你上次读取时完全一样，没有变化（元素编号仍然有效）。要看画面可以 screenshot，想看更多就 scroll。`, { untrusted: true });
      }
      const sc = snap.scroll;
      const pos = sc.maxY > 0 ? `滚动位置 ${sc.y}/${sc.maxY}px（${Math.round((sc.y / Math.max(1, sc.maxY)) * 100)}%）` : '页面无需滚动';
      return text(`[tab ${t.id}] ${snap.title}\n${snap.url}\n${pos}\n---\n${snap.text || '（视口内没有可读内容）'}`, { untrusted: true });
    },
  },
  {
    name: 'get_text',
    label: '提取正文',
    group: 'browser',
    risk: 'read',
    description: '提取当前页面的正文纯文本（适合阅读文章）。',
    parameters: { type: 'object', properties: { max_chars: { type: 'integer' }, tab_id: tabProp }, required: [] },
    async execute(_id, p: { max_chars?: number; tab_id?: number }, ctx) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const r = await dom<any>(t.id!, 'pageText', Math.min(p.max_chars ?? 15000, 40000));
      if (readUnchanged(ctx.activationId, `text:${t.id}`, `${r.docId}|${r.url}|${r.text}`)) return text(`${r.title}\n正文和你上次提取时完全一样，没有变化。`, { untrusted: true });
      return text(`${r.title}\n${r.url}\n---\n${r.text}`, { untrusted: true });
    },
  },
  {
    name: 'find',
    label: '查找元素',
    group: 'browser',
    risk: 'read',
    description: '按文字 / aria-label / placeholder 在整个页面查找元素，返回带编号的匹配项。',
    parameters: { type: 'object', properties: { query: { type: 'string' }, tab_id: tabProp }, required: ['query'] },
    async execute(_id, p: { query: string; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const r = await dom<any[]>(t.id!, 'find', p.query, 20);
      if (!r?.length) return text(`没有找到包含 "${p.query}" 的元素`);
      return text(r.map((x) => x.line).join('\n'), { untrusted: true });
    },
  },
  {
    name: 'screenshot',
    label: '截图',
    group: 'browser',
    risk: 'read',
    description: '截取当前标签页的可视区域，你会直接看到图片。看图片、视频画面、版式时使用。也可以用 click 的 x/y 坐标点击截图上的位置（坐标以截图像素为准）。',
    parameters: { type: 'object', properties: { ref: { type: 'integer', description: '可选：只截某个元素' }, tab_id: tabProp }, required: [] },
    async execute(_id, p: { ref?: number; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const s = await loadSettings();
      let clipRect: { x: number; y: number; w: number; h: number } | undefined;
      if (p.ref) {
        const loc = await dom<any>(t.id!, 'locate', p.ref);
        if (!loc?.ok) return fail(loc?.error ?? '找不到元素');
        await sleep(150);
        clipRect = loc.rect;
      }
      const shot = await cdp.screenshot(t.id!, { quality: s.tools.screenshotQuality, maxWidth: s.tools.screenshotMaxWidth, clip: clipRect });
      if (!clipRect) lastShotScale.set(t.id!, shot.scale);
      return withImage(`[tab ${t.id}] ${t.title}\n截图 ${shot.width}x${shot.height}${clipRect ? '（元素区域）' : ''}`, shot.dataUrl, { untrusted: true });
    },
  },
  {
    name: 'view_image',
    label: '查看图片',
    group: 'browser',
    risk: 'read',
    description: '以原图清晰度查看页面上的某张图片（给出 ref）或某个图片网址。',
    parameters: { type: 'object', properties: { ref: refProp, url: { type: 'string' }, tab_id: tabProp }, required: [] },
    async execute(_id, p: { ref?: number; url?: string; tab_id?: number }) {
      let src = p.url;
      let alt = '';
      if (p.ref) {
        const t = await tab(p.tab_id);
        const info = await dom<any>(t.id!, 'imageInfo', p.ref);
        if (!info?.ok) return fail(info?.error ?? '找不到图片');
        src = info.src;
        alt = info.alt;
        if (!src || src.startsWith('blob:')) {
          // fall back to element screenshot
          const s = await loadSettings();
          await sleep(150);
          const shot = await cdp.screenshot(t.id!, { quality: 80, maxWidth: s.tools.screenshotMaxWidth, clip: info.rect });
          return withImage(`图片（元素截图）${alt ? ' alt=' + alt : ''}`, shot.dataUrl, { untrusted: true });
        }
      }
      if (!src) return fail('需要 ref 或 url');
      const res = await fetch(src, { credentials: 'include' });
      if (!res.ok) return fail(`下载图片失败 ${res.status}`);
      const img = await normalizeImage(await res.blob(), 1600, 0.8);
      return withImage(`图片 ${img.width}x${img.height}${alt ? ' alt=' + clip(alt, 100) : ''}\n${clip(src, 200)}`, img.dataUrl, { untrusted: true });
    },
  },
  {
    name: 'click',
    label: '点击',
    group: 'browser',
    risk: 'act',
    description: '点击一个元素（ref）或截图上的坐标（x,y）。可双击或右键。',
    parameters: {
      type: 'object',
      properties: {
        ref: refProp,
        x: { type: 'number' },
        y: { type: 'number' },
        double: { type: 'boolean' },
        right: { type: 'boolean' },
        tab_id: tabProp,
      },
      required: [],
    },
    summarize: (p) => (p.ref ? `点击元素 [${p.ref}]` : `点击坐标 (${p.x}, ${p.y})`),
    async execute(_id, p: { ref?: number; x?: number; y?: number; double?: boolean; right?: boolean; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      let x: number, y: number, desc: string;
      if (p.ref) {
        const pt = await pointForRef(t.id!, p.ref);
        x = pt.x; y = pt.y; desc = `[${p.ref}]`;
      } else if (typeof p.x === 'number' && typeof p.y === 'number') {
        const k = lastShotScale.get(t.id!) ?? 1;
        x = p.x / k; y = p.y / k; desc = `(${p.x}, ${p.y})`;
      } else return fail('需要 ref 或 x/y');
      const target = await dom<string>(t.id!, 'elementAt', x, y).catch(() => '');
      await cdp.click(t.id!, x, y, { clickCount: p.double ? 2 : 1, button: p.right ? 'right' : 'left' });
      return afterAction(t, `已点击 ${desc}${target ? ' → ' + clip(target, 120) : ''}`);
    },
  },
  {
    name: 'type',
    label: '输入文字',
    group: 'browser',
    risk: 'act',
    description:
      '在输入框中输入文字（先点击聚焦 ref）。submit=true 时输入后按回车（聊天软件里即发送）。文本中的换行默认以 Shift+Enter 输入。clear=true 先清空原内容。',
    parameters: {
      type: 'object',
      properties: {
        ref: refProp,
        text: { type: 'string' },
        clear: { type: 'boolean' },
        submit: { type: 'boolean' },
        replying: { type: 'boolean', description: '在私聊里回复对方刚发来的消息时设为 true（不算主动找人）' },
        tab_id: tabProp,
      },
      required: ['text'],
    },
    summarize: (p) => `${p.submit ? '输入并发送' : '输入'}「${clip(String(p.text ?? ''), 80)}」${p.ref ? ` 到 [${p.ref}]` : ''}`,
    async execute(_id, p: { ref?: number; text: string; clear?: boolean; submit?: boolean; replying?: boolean; tab_id?: number }, ctx) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const s = await loadSettings();
      // normally prepared in the runtime gate (so review/approval sees the final text); fall back here
      const prep: PreparedType = (p as any).__prepared ?? await prepareTyped(s, t, p, await describeTarget(t.id!, p), ctx.signal);
      if (prep.skip) return text(prep.skip, { details: { soft: true } });
      if (prep.error) return fail(prep.error, { details: { soft: true } });
      p = { ...p, text: prep.text };
      let note = prep.note;
      const scene = prep.scene;
      if (p.ref) {
        const pt = await pointForRef(t.id!, p.ref);
        await cdp.click(t.id!, pt.x, pt.y);
        await sleep(150);
        await dom(t.id!, 'focus', p.ref);
        if (p.clear) await dom(t.id!, 'clearValue', p.ref);
      }
      const bubbles = scene === 'chat' && p.submit && s.persona.splitChatMessages ? splitBubbles(p.text) : [p.text];
      if (bubbles.length > 1) {
        // like a person texting: several short messages, each typed and sent with a natural pause
        for (let i = 0; i < bubbles.length; i++) {
          if (i > 0) await sleep(Math.min(8000, 700 + bubbles[i].length * 180 + Math.random() * 1500));
          await cdp.typeText(t.id!, bubbles[i]);
          await sleep(250);
          await cdp.pressKey(t.id!, 'Enter');
        }
        note += `（分成 ${bubbles.length} 条发送）`;
      } else {
        await cdp.typeText(t.id!, p.text);
        if (p.submit) { await sleep(250); await cdp.pressKey(t.id!, 'Enter'); }
      }
      // only what was actually sent counts as "posted"; typed-but-not-sent text is handed to the runtime,
      // which records it when a Post/Reply click succeeds
      const typed = prep.publicText ? { ts: Date.now(), scene, url: t.url ?? '', text: p.text } : undefined;
      if (typed && p.submit) await recordOwnPost(typed);
      const r = await afterAction(t, `已输入 ${p.text.length} 个字符${p.submit ? '并按下回车' : ''}${note}`);
      return { ...r, details: { ...(r.details as object), typed: typed && !p.submit ? typed : undefined } };
    },
  },
  {
    name: 'press_key',
    label: '按键',
    group: 'browser',
    risk: 'act',
    description: '按下按键或组合键，如 Enter、Escape、ArrowDown、Ctrl+A、Shift+Enter、PageDown、j/k（站点快捷键）。可用 repeat 重复。',
    parameters: { type: 'object', properties: { keys: { type: 'string' }, repeat: { type: 'integer' }, tab_id: tabProp }, required: ['keys'] },
    summarize: (p) => `按键 ${p.keys}${p.repeat > 1 ? ' ×' + p.repeat : ''}`,
    async execute(_id, p: { keys: string; repeat?: number; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const n = Math.min(Math.max(1, p.repeat ?? 1), 30);
      for (let i = 0; i < n; i++) { await cdp.pressKey(t.id!, p.keys); await sleep(80); }
      return afterAction(t, `已按 ${p.keys}${n > 1 ? ` ×${n}` : ''}`);
    },
  },
  {
    name: 'scroll',
    label: '滚动',
    group: 'browser',
    risk: 'read',
    description: '滚动页面或某个可滚动区域（ref）。amount 为屏数，默认 1。刷信息流时常用。',
    parameters: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['down', 'up'], description: '默认 down' }, amount: { type: 'number' }, ref: refProp, tab_id: tabProp },
      required: [],
    },
    async execute(_id, p: { direction?: 'down' | 'up'; amount?: number; ref?: number; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const info = await dom<any>(t.id!, 'scrollInfo');
      const dy = (p.direction === 'up' ? -1 : 1) * Math.round((info?.vh ?? 800) * 0.85 * Math.min(Math.max(p.amount ?? 1, 0.2), 10));
      // real wheel events (infinite feeds listen to them); fall back to JS scroll on the element
      let x = 640, y = 400;
      if (p.ref) {
        const loc = await dom<any>(t.id!, 'locate', p.ref);
        if (loc?.ok) { x = loc.rect.x + loc.rect.w / 2; y = loc.rect.y + loc.rect.h / 2; }
      } else if (info?.vh) { y = info.vh / 2; }
      await cdp.wheel(t.id!, x, y, dy);
      await sleep(600);
      const after = await dom<any>(t.id!, 'scrollInfo');
      if (after && info && after.y === info.y && !p.ref) await dom(t.id!, 'scrollElement', null, dy);
      const fin = await dom<any>(t.id!, 'scrollInfo');
      return text(`已向${p.direction === 'up' ? '上' : '下'}滚动。位置 ${fin?.y ?? '?'}/${fin?.maxY ?? '?'}px`);
    },
  },
  {
    name: 'hover',
    label: '悬停',
    group: 'browser',
    risk: 'read',
    description: '把鼠标移到元素上（显示悬浮菜单 / 提示）。',
    parameters: { type: 'object', properties: { ref: refProp, tab_id: tabProp }, required: ['ref'] },
    async execute(_id, p: { ref: number; tab_id?: number }) {
      const t = await tab(p.tab_id);
      const pt = await pointForRef(t.id!, p.ref);
      await cdp.mouseMove(t.id!, pt.x, pt.y);
      await sleep(500);
      return text(`鼠标已移到 [${p.ref}]`);
    },
  },
  {
    name: 'select_option',
    label: '选择下拉项',
    group: 'browser',
    risk: 'act',
    description: '在 <select> 下拉框中选择一项（按 value 或显示文字）。',
    parameters: { type: 'object', properties: { ref: refProp, value: { type: 'string' }, tab_id: tabProp }, required: ['ref', 'value'] },
    summarize: (p) => `在 [${p.ref}] 选择「${p.value}」`,
    async execute(_id, p: { ref: number; value: string; tab_id?: number }) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const r = await dom<any>(t.id!, 'selectOption', p.ref, p.value);
      return r?.ok ? text(`已选择「${r.selected}」`) : fail(r?.error ?? '选择失败');
    },
  },
  {
    name: 'wait',
    label: '等待',
    group: 'browser',
    risk: 'read',
    description: '等待若干秒（看视频、等加载、模拟停留阅读）。可选 until_text：等到页面出现某段文字为止。最长 120 秒。',
    parameters: { type: 'object', properties: { seconds: { type: 'number' }, until_text: { type: 'string' }, tab_id: tabProp }, required: ['seconds'] },
    async execute(_id, p: { seconds: number; until_text?: string; tab_id?: number }, ctx) {
      const total = Math.min(Math.max(p.seconds, 0.5), 120) * 1000;
      const start = Date.now();
      const t = p.until_text ? await tab(p.tab_id) : undefined;
      while (Date.now() - start < total) {
        if (ctx.signal.aborted) break;
        await sleep(Math.min(1000, total - (Date.now() - start)));
        if (t && p.until_text) {
          const found = await dom<any[]>(t.id!, 'find', p.until_text, 1).catch(() => []);
          if (found?.length) return text(`已出现「${p.until_text}」（${Math.round((Date.now() - start) / 1000)}秒）`);
        }
      }
      return text(`已等待 ${Math.round((Date.now() - start) / 1000)} 秒${p.until_text ? `，未出现「${p.until_text}」` : ''}`);
    },
  },
  {
    name: 'watch_video',
    label: '看视频',
    group: 'browser',
    risk: 'read',
    description:
      '像人一样看一个视频：自动找到视口里的视频（或指定 ref），没在播放就点开，看到结束或看够 max_seconds 秒，期间截几帧画面给你看，并告诉你时长和视频旁的文字（作者、文案）。刷 TikTok / 短视频时用它，看完再决定点赞、评论还是划走。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'integer', description: '可选：视频元素编号' },
        max_seconds: { type: 'number', description: '最多看多少秒，默认 30，最长 180' },
        frames: { type: 'integer', description: '截几帧，默认 3（1-5）' },
        tab_id: tabProp,
      },
      required: [],
    },
    async execute(_id, p: { ref?: number; max_seconds?: number; frames?: number; tab_id?: number }, ctx) {
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const s = await loadSettings();
      // background tabs may pause video; only bring the tab forward inside the agent's own window,
      // never in "tab group" mode where that would switch the user's visible tab
      if (s.schedule.workspace === 'window' && (await chrome.tabs.get(t.id!)).active === false) await chrome.tabs.update(t.id!, { active: true }).catch(() => {});
      let v = await dom<any>(t.id!, 'videoInfo', p.ref ?? null);
      if (!v?.ok) return fail(v?.error ?? '没有找到视频');
      if (v.paused) {
        // a real click on the video starts it like a person would
        await cdp.click(t.id!, v.rect.x + v.rect.w / 2, v.rect.y + v.rect.h / 2);
        await sleep(800);
        v = await dom<any>(t.id!, 'videoInfo', v.ref);
      }
      const maxS = Math.min(Math.max(p.max_seconds ?? 30, 2), 180);
      const remaining = v.duration ? Math.max(1, v.duration - (v.currentTime ?? 0)) : maxS;
      const watchS = Math.min(maxS, remaining + 0.5);
      const n = Math.min(Math.max(p.frames ?? 3, 1), 5);
      const shots: string[] = [];
      const start = Date.now();
      for (let i = 1; i <= n; i++) {
        const at = start + (watchS * 1000 * i) / (n + 1);
        while (Date.now() < at) { if (ctx.signal.aborted) break; await sleep(Math.min(500, at - Date.now())); }
        if (ctx.signal.aborted) break;
        const cur = await dom<any>(t.id!, 'videoInfo', v.ref).catch(() => null);
        const rect = cur?.ok ? cur.rect : v.rect;
        try {
          const shot = await cdp.screenshot(t.id!, { quality: Math.min(70, s.tools.screenshotQuality + 10), maxWidth: 720, clip: rect });
          shots.push(shot.dataUrl);
        } catch { /* video moved off screen */ }
      }
      while (Date.now() - start < watchS * 1000 && !ctx.signal.aborted) await sleep(500);
      const end = await dom<any>(t.id!, 'videoInfo', v.ref).catch(() => null);
      const watched = Math.round((Date.now() - start) / 1000);
      const finished = !!(end?.ok && v.duration && end.currentTime >= v.duration - 1);
      const stalled = !finished && end?.ok && v.currentTime !== undefined && end.currentTime - v.currentTime < Math.min(2, watched / 4);
      const info = [
        `看了约 ${watched} 秒${v.duration ? `（视频共 ${Math.round(v.duration)} 秒${finished ? '，已看完' : ''}）` : ''}${end?.ok && end.paused && !finished ? '，现在是暂停状态' : ''}${v.muted ? '，静音' : ''}`,
        stalled ? '注意：视频几乎没有播放（可能在后台标签页被暂停，或需要先点击播放），截到的画面可能是同一帧。' : '',
        v.caption ? `视频旁的文字：${v.caption}` : '',
        `下面是按时间顺序截取的 ${shots.length} 帧画面。`,
      ].filter(Boolean).join('\n');
      return { content: [{ type: 'text', text: info }, ...shots.map((url) => ({ type: 'image_url', image_url: { url, detail: 'low' } }) as ContentPart)], untrusted: true };
    },
  },
  {
    name: 'handle_dialog',
    label: '处理弹窗',
    group: 'browser',
    risk: 'act',
    description: '处理浏览器原生弹窗（alert / confirm / prompt / “离开网站？”）。这类弹窗不在网页里，不能用 click。accept=true 表示确定/离开，false 表示取消/留下；prompt 可以填 text。',
    parameters: { type: 'object', properties: { accept: { type: 'boolean' }, text: { type: 'string' }, tab_id: tabProp }, required: ['accept'] },
    summarize: (p) => `处理弹窗：${p.accept ? '确定' : '取消'}${p.text ? `（输入「${clip(String(p.text), 40)}」）` : ''}`,
    async execute(_id, p: { accept: boolean; text?: string; tab_id?: number }) {
      const t = await tab(p.tab_id);
      const d = cdp.pendingDialog(t.id!);
      if (!d) return text('当前没有弹窗。');
      await cdp.handleDialog(t.id!, !!p.accept, p.text);
      await sleep(600);
      const now = await chrome.tabs.get(t.id!).catch(() => undefined);
      return text(`已${p.accept ? '确定' : '取消'}「${clip(d.message, 80)}」${now ? `\n当前页面: ${now.title} — ${now.url}` : ''}`);
    },
  },
  {
    name: 'run_js',
    label: '执行脚本',
    group: 'browser',
    risk: 'sensitive',
    description: '在当前页面执行 JavaScript 表达式并返回结果（JSON）。仅在其他工具无法完成时使用。',
    parameters: { type: 'object', properties: { code: { type: 'string' }, tab_id: tabProp }, required: ['code'] },
    summarize: (p) => `执行脚本：${clip(String(p.code ?? ''), 120)}`,
    async execute(_id, p: { code: string; tab_id?: number }) {
      const s = await loadSettings();
      if (!s.tools.allowJavascript) return fail('用户未开启脚本执行权限');
      const t = await tab(p.tab_id);
      await guardCurrentUrl(t);
      const v = await cdp.evaluate(t.id!, p.code);
      return text(clip(JSON.stringify(v, null, 1) ?? 'undefined', 8000), { untrusted: true });
    },
  },
];
