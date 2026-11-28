import type { ContentPart, ToolResultContent } from '../../shared/types';
import type { Settings } from '../../shared/settings';

export const text = (t: string, extra: Partial<ToolResultContent> = {}): ToolResultContent => ({ content: [{ type: 'text', text: t }], ...extra });
export const fail = (t: string, extra: Partial<ToolResultContent> = {}): ToolResultContent => ({ content: [{ type: 'text', text: t }], isError: true, ...extra });
export const withImage = (t: string, dataUrl: string, extra: Partial<ToolResultContent> = {}): ToolResultContent => ({
  content: [{ type: 'text', text: t }, { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } } as ContentPart],
  ...extra,
});

/** call a helper on the injected DOM agent in the given tab */
export async function dom<T = any>(tabId: number, method: string, ...args: unknown[]): Promise<T> {
  const probe = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!(globalThis as any).__dsc });
  if (!probe[0]?.result) await chrome.scripting.executeScript({ target: { tabId }, files: ['content/dom-agent.js'] });
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (m: string, a: unknown[]) => (globalThis as any).__dsc[m](...a),
    args: [method, args],
  });
  return res?.result as T;
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

const matchDomain = (host: string, pattern: string) => {
  const p = pattern.trim().toLowerCase().replace(/^\*\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return !!p && (host === p || host.endsWith('.' + p));
};

/** null = allowed, string = reason */
export function domainBlocked(url: string, s: Settings): string | null {
  if (/^(about:blank|data:|blob:)/.test(url)) return null;
  if (/^(chrome|chrome-extension|edge|devtools|view-source|file):/i.test(url)) return '不允许访问浏览器内部页面或本地文件';
  const host = hostOf(url);
  if (!host) return '无效的网址';
  if (s.tools.blockedDomains.some((d) => matchDomain(host, d))) return `域名 ${host} 在禁止列表中`;
  if (s.tools.allowedDomains.length && !s.tools.allowedDomains.some((d) => matchDomain(host, d))) return `域名 ${host} 不在允许列表中`;
  return null;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function strParam(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v) throw new Error(`缺少参数 ${name}`);
  return v;
}
