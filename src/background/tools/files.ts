/**
 * File tools: the agent's own file system. Save text / images / videos found while browsing,
 * then attach them to posts or chats (upload_file) or export to the user's Downloads.
 */
import type { AgentTool } from '../../shared/types';
import { deleteFile, formatSize, getFileByPath, listFiles, moveFile, normPath, writeFile } from '../../shared/files';
import { blobToDataUrl, normalizeImage, thumbnail } from '../images';
import { dom, fail, sleep, text, withImage } from './common';
import * as ws from '../workspace';
import * as cdp from '../cdp';
import { loadSettings } from '../../shared/db';
import { clip, zonedParts } from '../../shared/text';

const MAX_BYTES = 80 * 1024 * 1024;

async function today() {
  const s = await loadSettings();
  return zonedParts(new Date(), s.persona.timezone).ymd;
}

/** find best downloadable media url for an element (img / video) in the page */
async function mediaUrlFor(tabId: number, ref: number): Promise<{ url: string; kind: string; poster?: string; pageUrl: string; candidates: string[] } | { error: string }> {
  await dom(tabId, 'imageInfo', ref); // ensures ref exists + scrolls
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (r: number) => {
      const api = (globalThis as any).__dsc;
      const info = api.imageInfo(r);
      if (!info?.ok) return { error: info?.error ?? 'ref not found' };
      // locate the element again through elementAt of its center
      const cx = info.rect.x + info.rect.w / 2, cy = info.rect.y + info.rect.h / 2;
      let el: Element | null = document.elementFromPoint(cx, cy);
      let video: HTMLVideoElement | null = null;
      for (let e = el; e && !video; e = e.parentElement) {
        if (e.tagName === 'VIDEO') video = e as HTMLVideoElement;
        else video = e.querySelector?.('video') ?? null;
        if (e === document.body) break;
      }
      const candidates: string[] = [];
      if (video) {
        const srcs = [video.currentSrc, video.src, ...Array.from(video.querySelectorAll('source')).map((s) => (s as HTMLSourceElement).src)].filter(Boolean);
        for (const s of srcs) if (/^https?:/.test(s)) candidates.push(s);
        // blob/MSE players: look in resource timing for media files
        const res = performance.getEntriesByType('resource').map((e) => e.name);
        for (const n of res.reverse()) if (/\.(mp4|webm|mov)(\?|$)/i.test(n) && !candidates.includes(n)) candidates.push(n);
        const hls = res.find((n) => /\.m3u8(\?|$)/i.test(n));
        return { url: candidates[0] ?? '', kind: 'video', poster: video.poster, pageUrl: location.href, candidates: candidates.slice(0, 5), hls: hls ?? '' };
      }
      return { url: info.src, kind: 'image', pageUrl: location.href, candidates: [info.src] };
    },
    args: [ref],
  });
  return res?.result as any;
}

/** fetch from service worker (host permissions bypass CORS); fall back to page-context fetch */
async function fetchBlob(url: string, tabId?: number): Promise<Blob> {
  try {
    const r = await fetch(url, { credentials: 'include' });
    if (r.ok) {
      const b = await r.blob();
      if (b.size > MAX_BYTES) throw new Error(`文件过大 (${formatSize(b.size)})`);
      return b;
    }
  } catch (e) {
    if (String(e).includes('过大')) throw e;
  }
  if (tabId === undefined) throw new Error('下载失败');
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (u: string, max: number) => {
      const r = await fetch(u, { credentials: 'include' });
      if (!r.ok) return { error: `HTTP ${r.status}` };
      const b = await r.blob();
      if (b.size > max) return { error: 'too large' };
      return await new Promise<{ dataUrl: string }>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve({ dataUrl: fr.result as string }); fr.readAsDataURL(b); });
    },
    args: [url, MAX_BYTES],
  });
  const out = res?.result as any;
  if (!out || out.error) throw new Error(`下载失败: ${out?.error ?? 'unknown'}`);
  return (await fetch(out.dataUrl)).blob();
}

export const fileTools: AgentTool[] = [
  {
    name: 'fs_list',
    label: '列出文件',
    group: 'files',
    risk: 'read',
    description: '列出你的私人文件（路径、类型、大小、备注）。可按目录前缀或关键词过滤。',
    parameters: { type: 'object', properties: { dir: { type: 'string' }, query: { type: 'string' } }, required: [] },
    async execute(_id, p: { dir?: string; query?: string }) {
      let files = await listFiles();
      if (p.dir) { const d = normPath(p.dir); files = files.filter((f) => f.path.startsWith(d === '/' ? '/' : d + '/')); }
      if (p.query) { const q = p.query.toLowerCase(); files = files.filter((f) => `${f.path} ${f.note ?? ''} ${f.tags.join(' ')}`.toLowerCase().includes(q)); }
      if (!files.length) return text('没有文件。');
      return text(files.slice(0, 100).map((f) => `${f.path}  [${f.kind} ${formatSize(f.size)}]${f.note ? '  ' + clip(f.note, 80) : ''}`).join('\n') + (files.length > 100 ? `\n…共 ${files.length} 个` : ''));
    },
  },
  {
    name: 'fs_read',
    label: '读取文件',
    group: 'files',
    risk: 'read',
    description: '读取文件：文本返回内容；图片直接给你看；视频返回封面和信息。',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(_id, p: { path: string }) {
      const f = await getFileByPath(p.path);
      if (!f) return fail(`文件不存在: ${p.path}`);
      const meta = `${f.path} [${f.mime} ${formatSize(f.size)}]${f.source ? '\n来源: ' + f.source : ''}${f.note ? '\n备注: ' + f.note : ''}`;
      if (f.kind === 'text') return text(`${meta}\n---\n${clip(await f.blob.text(), 20000)}`, { untrusted: !!f.source });
      if (f.kind === 'image') {
        const img = await normalizeImage(f.blob, 1400, 0.8);
        return withImage(meta, img.dataUrl, { untrusted: true });
      }
      if (f.kind === 'video' && f.thumb) return withImage(meta + '\n（视频封面）', f.thumb, { untrusted: true });
      return text(meta);
    },
  },
  {
    name: 'fs_write',
    label: '写入文本文件',
    group: 'files',
    risk: 'read',
    description: '保存文本到文件（笔记、草稿、摘抄、文案）。同路径会覆盖。append=true 追加到末尾。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '如 /drafts/tweet.md' }, content: { type: 'string' }, append: { type: 'boolean' }, note: { type: 'string' }, source: { type: 'string' } },
      required: ['path', 'content'],
    },
    summarize: (p) => `写入 ${p.path}`,
    async execute(_id, p: { path: string; content: string; append?: boolean; note?: string; source?: string }) {
      let body = p.content;
      if (p.append) { const old = await getFileByPath(p.path); if (old) body = (await old.blob.text()) + '\n' + body; }
      const mime = /\.md$/i.test(p.path) ? 'text/markdown' : 'text/plain';
      const f = await writeFile({ path: p.path, blob: new Blob([body], { type: mime }), mime, note: p.note, source: p.source });
      return text(`已保存 ${f.path}（${formatSize(f.size)}）`);
    },
  },
  {
    name: 'fs_save_media',
    label: '保存图片/视频',
    group: 'files',
    risk: 'read',
    description:
      '把页面上的图片或视频（ref）或某个媒体网址保存到你的文件夹。默认保存到 /saved/<站点>/<日期>/。部分流媒体视频（HLS）无法直接下载，此时会告知你，可改为保存截图和帖子链接。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'integer' },
        url: { type: 'string' },
        path: { type: 'string', description: '可选：目标路径或以 / 结尾的目录' },
        note: { type: 'string', description: '备注：内容是什么、为什么保存、原帖作者/链接' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: [],
    },
    summarize: (p) => `保存媒体${p.ref ? ` [${p.ref}]` : ''} ${p.path ?? ''}`,
    async execute(_id, p: { ref?: number; url?: string; path?: string; note?: string; tags?: string[] }, ctx) {
      const t = await ws.currentTab();
      let url = p.url ?? '';
      let poster: string | undefined;
      let pageUrl = t.url ?? '';
      let tried: string[] = [];
      if (p.ref) {
        const m = await mediaUrlFor(t.id!, p.ref);
        if ('error' in m) return fail(m.error);
        url = m.url; poster = m.poster; pageUrl = m.pageUrl; tried = m.candidates;
        if (!url) {
          return fail(`这个视频是流媒体（HLS/MSE），无法直接下载。${(m as any).hls ? '检测到 m3u8 播放列表。' : ''}建议：用 fs_save_screenshot 保存画面，并用 fs_write 记下帖子链接 ${pageUrl}`);
        }
      }
      if (!url) return fail('需要 ref 或 url');
      ctx.update(`下载 ${clip(url, 80)}`);
      let blob: Blob | undefined;
      let lastErr = '';
      for (const u of [url, ...tried.filter((x) => x !== url)]) {
        try { blob = await fetchBlob(u, t.id); url = u; break; } catch (e) { lastErr = String((e as Error).message); }
      }
      if (!blob) return fail(`下载失败：${lastErr}`);
      let host = 'web';
      try { host = new URL(pageUrl || url).hostname.replace(/^www\./, ''); } catch { /* */ }
      const dir = `/saved/${host}/${await today()}/`;
      let thumb: string | undefined;
      if (blob.type.startsWith('image/')) thumb = await thumbnail(await blobToDataUrl(blob), 320);
      else if (poster) { try { thumb = await thumbnail(await blobToDataUrl(await fetchBlob(poster, t.id)), 320); } catch { /* */ } }
      if (!thumb && p.ref) {
        try {
          const info = await dom<any>(t.id!, 'imageInfo', p.ref);
          if (info?.ok) { await sleep(120); thumb = await thumbnail((await cdp.screenshot(t.id!, { quality: 60, maxWidth: 480, clip: info.rect })).dataUrl, 320); }
        } catch { /* */ }
      }
      const f = await writeFile({ path: p.path ? (p.path.endsWith('/') ? p.path : p.path) : dir, blob, source: `${pageUrl} | ${url}`, note: p.note, tags: p.tags, thumb });
      return text(`已保存 ${f.path}（${f.kind}, ${formatSize(f.size)}）`);
    },
  },
  {
    name: 'fs_save_screenshot',
    label: '保存截图',
    group: 'files',
    risk: 'read',
    description: '把当前页面（或某个元素 ref）的截图保存为图片文件。',
    parameters: { type: 'object', properties: { ref: { type: 'integer' }, path: { type: 'string' }, note: { type: 'string' } }, required: [] },
    async execute(_id, p: { ref?: number; path?: string; note?: string }) {
      const t = await ws.currentTab();
      let clipRect;
      if (p.ref) {
        const info = await dom<any>(t.id!, 'locate', p.ref);
        if (!info?.ok) return fail(info?.error ?? '找不到元素');
        await sleep(150);
        clipRect = info.rect;
      }
      const shot = await cdp.screenshot(t.id!, { quality: 85, maxWidth: 1600, clip: clipRect });
      const blob = await (await fetch(shot.dataUrl)).blob();
      let host = 'web';
      try { host = new URL(t.url ?? '').hostname.replace(/^www\./, ''); } catch { /* */ }
      const f = await writeFile({ path: p.path ?? `/saved/${host}/${await today()}/`, blob, source: t.url, note: p.note, thumb: await thumbnail(shot.dataUrl, 320) });
      return text(`已保存截图 ${f.path}`);
    },
  },
  {
    name: 'fs_move',
    label: '移动/重命名文件',
    group: 'files',
    risk: 'read',
    description: '移动或重命名文件。',
    parameters: { type: 'object', properties: { path: { type: 'string' }, to: { type: 'string' } }, required: ['path', 'to'] },
    async execute(_id, p: { path: string; to: string }) {
      const f = await getFileByPath(p.path);
      if (!f) return fail('文件不存在');
      const m = await moveFile(f.id, p.to);
      return text(`已移动到 ${m?.path}`);
    },
  },
  {
    name: 'fs_delete',
    label: '删除文件',
    group: 'files',
    risk: 'act',
    description: '删除一个文件。',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    summarize: (p) => `删除文件 ${p.path}`,
    async execute(_id, p: { path: string }) {
      const f = await getFileByPath(p.path);
      if (!f) return fail('文件不存在');
      await deleteFile(f.id);
      return text(`已删除 ${f.path}`);
    },
  },
  {
    name: 'upload_file',
    label: '上传/附加文件',
    group: 'files',
    risk: 'act',
    description:
      '把你的文件附加到网页上（发帖配图、聊天发图片/视频/文件）。ref 指向上传按钮、文件输入框或输入框；会优先找页面中的 <input type=file>，找不到时以“粘贴”方式放入输入框。完成后请截图确认附件已出现，再点发送。',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: '一个或多个文件路径' },
        ref: { type: 'integer', description: '上传按钮 / 文件输入 / 编辑框的编号' },
        method: { type: 'string', enum: ['auto', 'input', 'paste', 'drop'] },
      },
      required: ['paths'],
    },
    summarize: (p) => `附加文件 ${(p.paths ?? []).join(', ')}`,
    async execute(_id, p: { paths: string[]; ref?: number; method?: 'auto' | 'input' | 'paste' | 'drop' }) {
      const t = await ws.currentTab();
      const payload: Array<{ name: string; mime: string; dataUrl: string }> = [];
      for (const path of p.paths) {
        const f = await getFileByPath(path);
        if (!f) return fail(`文件不存在: ${path}`);
        payload.push({ name: f.name, mime: f.mime, dataUrl: await blobToDataUrl(f.blob) });
      }
      if (p.ref) await dom(t.id!, 'locate', p.ref).catch(() => {});
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: t.id! },
        func: async (files: Array<{ name: string; mime: string; dataUrl: string }>, ref: number | null, method: string) => {
          const api = (globalThis as any).__dsc;
          const objs: File[] = [];
          for (const f of files) {
            const b = await (await fetch(f.dataUrl)).blob();
            objs.push(new File([b], f.name, { type: f.mime }));
          }
          const dt = new DataTransfer();
          for (const o of objs) dt.items.add(o);
          let target: Element | null = null;
          if (ref != null && api) {
            const info = api.locate(ref);
            if (info?.ok) target = document.elementFromPoint(info.rect.x + info.rect.w / 2, info.rect.y + info.rect.h / 2);
          }
          const mimeOk = (inp: HTMLInputElement) => !inp.accept || objs.every((o) => inp.accept.split(',').some((a) => { a = a.trim(); return !a || a === '*/*' || o.type === a || (a.endsWith('/*') && o.type.startsWith(a.slice(0, -1))) || o.name.toLowerCase().endsWith(a.toLowerCase()); }));
          const findInput = (): HTMLInputElement | null => {
            if (target) {
              if (target instanceof HTMLInputElement && target.type === 'file') return target;
              const own = target.closest('label')?.querySelector('input[type=file]') ?? (target.closest('form,[role=dialog],[role=group]') ?? document).querySelector('input[type=file]');
              if (own) return own as HTMLInputElement;
            }
            const all = Array.from(document.querySelectorAll('input[type=file]')) as HTMLInputElement[];
            return all.find(mimeOk) ?? all[0] ?? null;
          };
          if (method === 'auto' || method === 'input') {
            const inp = findInput();
            if (inp) {
              inp.files = dt.files;
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              inp.dispatchEvent(new Event('change', { bubbles: true }));
              return { ok: true, how: 'input', accept: inp.accept };
            }
            if (method === 'input') return { ok: false, error: '页面上没有找到文件输入框' };
          }
          const el = (target?.closest('[contenteditable=true],textarea,input') ?? document.activeElement ?? target ?? document.body) as HTMLElement;
          el.focus?.();
          if (method === 'drop') {
            for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
            return { ok: true, how: 'drop' };
          }
          el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
          return { ok: true, how: 'paste' };
        },
        args: [payload, p.ref ?? null, p.method ?? 'auto'],
      });
      const r = res?.result as any;
      if (!r?.ok) return fail(r?.error ?? '附加失败');
      await sleep(1200);
      const shot = await cdp.screenshot(t.id!, { quality: 55, maxWidth: 960 }).catch(() => null);
      const msg = `已通过 ${r.how} 方式附加 ${payload.length} 个文件。请确认预览中出现了附件，然后再点击发送。`;
      return shot ? withImage(msg, shot.dataUrl, { untrusted: true }) : text(msg);
    },
  },
  {
    name: 'fs_export',
    label: '导出到下载目录',
    group: 'files',
    risk: 'act',
    description: '把文件导出到用户电脑的“下载”文件夹（DSC/ 子目录）。',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    summarize: (p) => `导出 ${p.path} 到下载目录`,
    async execute(_id, p: { path: string }) {
      const f = await getFileByPath(p.path);
      if (!f) return fail('文件不存在');
      const url = await blobToDataUrl(f.blob);
      const id = await chrome.downloads.download({ url, filename: `DSC${f.path}`, saveAs: false, conflictAction: 'uniquify' });
      return text(`已开始导出（download #${id}）`);
    },
  },
];
