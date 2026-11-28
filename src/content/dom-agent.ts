/**
 * DOM agent — injected into pages (ISOLATED world) via chrome.scripting.
 * Exposes `globalThis.__dsc` with read/locate helpers. All *input* (click/type/keys)
 * is done from the background through CDP so that events are trusted (isTrusted=true),
 * which sites like Telegram Web / X / TikTok require.
 *
 * The snapshot format is a compact, indented outline designed to be cheap in tokens:
 *   [12] button "发送"
 *   [13] textbox "Message" value="hi"
 *   - heading "Chats"
 *   - text "昨天 22:10 晚安～"
 */

type Rect = { x: number; y: number; w: number; h: number };

interface SnapshotOpts {
  mode?: 'interactive' | 'full';
  /** only include things inside (or near) the viewport */
  viewportOnly?: boolean;
  maxChars?: number;
  /** restrict snapshot to a subtree rooted at a ref */
  rootRef?: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __dsc: DscApi | undefined;
}

interface DscApi {
  version: number;
  /** random id of this document instance: refs are only valid within the same document */
  docId: string;
  snapshot(opts?: SnapshotOpts): { url: string; title: string; text: string; refCount: number; scroll: { y: number; maxY: number; vh: number } };
  locate(ref: number): { ok: true; rect: Rect; tag: string; editable: boolean } | { ok: false; error: string };
  focus(ref: number): boolean;
  clearValue(ref: number): boolean;
  selectOption(ref: number, value: string): { ok: boolean; error?: string; selected?: string };
  pageText(maxChars?: number): { url: string; title: string; text: string; docId: string };
  find(query: string, limit?: number): Array<{ ref: number; line: string }>;
  imageInfo(ref: number): { ok: boolean; src?: string; alt?: string; rect?: Rect; error?: string };
  scrollInfo(): { y: number; maxY: number; vh: number };
  scrollElement(ref: number | null, dy: number): { ok: boolean; y?: number };
  elementAt(x: number, y: number): string;
  describe(ref: number): string;
  videoInfo(ref: number | null): { ok: boolean; error?: string; ref?: number; rect?: Rect; duration?: number; currentTime?: number; paused?: boolean; muted?: boolean; caption?: string };
}

const VERSION = 5;

if (!globalThis.__dsc || globalThis.__dsc.version !== VERSION) {
  let nextRef = 1;
  const docId = Math.random().toString(36).slice(2, 10);
  const refToEl = new Map<number, WeakRef<Element>>();
  const elToRef = new WeakMap<Element, number>();

  const refOf = (el: Element): number => {
    let r = elToRef.get(el);
    if (r === undefined) {
      r = nextRef++;
      elToRef.set(el, r);
      refToEl.set(r, new WeakRef(el));
    }
    return r;
  };
  const elOf = (ref: number): Element | null => {
    const el = refToEl.get(ref)?.deref() ?? null;
    if (el && !el.isConnected) return null;
    return el;
  };

  const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'VIDEO', 'AUDIO', 'LABEL']);
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'combobox', 'slider', 'spinbutton', 'treeitem', 'gridcell',
  ]);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH', 'META', 'LINK', 'HEAD']);
  const TEXT_BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'PRE', 'FIGCAPTION', 'DT', 'DD', 'CAPTION', 'TIME', 'SPAN', 'DIV', 'ARTICLE', 'SECTION']);

  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

  const isVisible = (el: Element): boolean => {
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
    if (Number(st.opacity) === 0 && !(el as HTMLElement).matches?.('input,textarea,select')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  const inViewport = (el: Element, margin = 200): boolean => {
    const r = el.getBoundingClientRect();
    return r.bottom > -margin && r.top < innerHeight + margin && r.right > -margin && r.left < innerWidth + margin;
  };

  const isEditable = (el: Element): boolean => {
    const h = el as HTMLElement;
    if (h.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      const t = (el as HTMLInputElement).type;
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color', 'hidden'].includes(t);
    }
    return false;
  };

  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    const tag = el.tagName;
    switch (tag) {
      case 'A': return (el as HTMLAnchorElement).href ? 'link' : 'text';
      case 'BUTTON': case 'SUMMARY': return 'button';
      case 'TEXTAREA': return 'textbox';
      case 'SELECT': return 'combobox';
      case 'IMG': return 'img';
      case 'VIDEO': return 'video';
      case 'AUDIO': return 'audio';
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': return 'heading';
      case 'INPUT': {
        const t = (el as HTMLInputElement).type;
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'range') return 'slider';
        if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
        if (t === 'file') return 'file';
        if (t === 'search') return 'searchbox';
        return 'textbox';
      }
    }
    if ((el as HTMLElement).isContentEditable) return 'textbox';
    return '';
  };

  const isInteractive = (el: Element): boolean => {
    if (INTERACTIVE_TAGS.has(el.tagName)) {
      if (el.tagName === 'A' && !(el as HTMLAnchorElement).href) return false;
      if (el.tagName === 'LABEL') return false;
      return true;
    }
    const role = el.getAttribute('role');
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    if ((el as HTMLElement).isContentEditable && el.getAttribute('contenteditable') !== null) return true;
    if (el.hasAttribute('onclick') || el.getAttribute('tabindex') === '0') return true;
    try {
      if (getComputedStyle(el).cursor === 'pointer') {
        const p = el.parentElement;
        // only count the outermost pointer element to avoid duplicate nested entries
        if (!p || getComputedStyle(p).cursor !== 'pointer') return true;
      }
    } catch { /* ignore */ }
    return false;
  };

  const nameOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return norm(aria);
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const t = labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      if (norm(t)) return norm(t);
    }
    if (el.tagName === 'IMG') return norm((el as HTMLImageElement).alt || el.getAttribute('title'));
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      const input = el as HTMLInputElement;
      const id = input.id;
      if (id) {
        const lab = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (lab && norm(lab.textContent)) return norm(lab.textContent);
      }
      return norm(input.placeholder || el.getAttribute('title') || input.name || (input.type === 'submit' ? input.value : ''));
    }
    const title = el.getAttribute('title');
    const text = norm((el as HTMLElement).innerText ?? el.textContent);
    if (text) return text;
    if (title) return norm(title);
    const img = el.querySelector('img[alt]');
    if (img) return norm(img.getAttribute('alt'));
    const ph = el.getAttribute('data-placeholder') || el.getAttribute('aria-placeholder');
    return norm(ph);
  };

  const describe = (el: Element, role: string): string => {
    const ref = refOf(el);
    const name = clip(nameOf(el), 120);
    let line = `[${ref}] ${role || el.tagName.toLowerCase()}`;
    if (name) line += ` "${name}"`;
    if (isEditable(el)) {
      const v = (el as HTMLElement).isContentEditable ? norm((el as HTMLElement).innerText) : (el as HTMLInputElement).value;
      if (v && v !== name) line += ` value="${clip(norm(v), 80)}"`;
      if (document.activeElement === el) line += ' (focused)';
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const checked = (el as HTMLInputElement).checked ?? el.getAttribute('aria-checked') === 'true';
      line += checked ? ' [x]' : ' [ ]';
    }
    if (el.tagName === 'SELECT') {
      const s = el as HTMLSelectElement;
      const opts = Array.from(s.options).slice(0, 15).map((o) => o.text.trim());
      line += ` selected="${s.selectedOptions[0]?.text ?? ''}" options=${JSON.stringify(opts)}`;
    }
    if (el.tagName === 'A') {
      const href = (el as HTMLAnchorElement).getAttribute('href') ?? '';
      if (href && !href.startsWith('javascript:')) line += ` → ${clip(href, 80)}`;
    }
    if (el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled) line += ' (disabled)';
    if (el.getAttribute('aria-expanded')) line += ` expanded=${el.getAttribute('aria-expanded')}`;
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current')) line += ' (selected)';
    if (el.tagName === 'VIDEO') {
      const v = el as HTMLVideoElement;
      line += v.paused ? ' (paused)' : ' (playing)';
      if (Number.isFinite(v.duration)) line += ` ${Math.round(v.currentTime)}/${Math.round(v.duration)}s`;
    }
    return line;
  };

  /** direct text of an element (excluding text inside children that will be listed on their own) */
  const ownText = (el: Element): string => {
    let s = '';
    for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) s += n.textContent;
    return norm(s);
  };

  function* children(el: Element | ShadowRoot | Document): Generator<Element> {
    const host = el as Element;
    if ((host as Element).shadowRoot) yield* Array.from((host as Element).shadowRoot!.children);
    for (const c of Array.from(el.children)) yield c;
    if ((host as HTMLIFrameElement).tagName === 'IFRAME') {
      try {
        const d = (host as HTMLIFrameElement).contentDocument;
        if (d?.body) yield d.body;
      } catch { /* cross-origin */ }
    }
  }

  const snapshot: DscApi['snapshot'] = (opts = {}) => {
    const mode = opts.mode ?? 'full';
    const viewportOnly = opts.viewportOnly ?? true;
    const maxChars = opts.maxChars ?? 12000;
    const out: string[] = [];
    let size = 0;
    let truncated = false;
    const seenText = new Set<string>();

    const push = (depth: number, line: string) => {
      if (truncated) return;
      const l = '  '.repeat(Math.min(depth, 8)) + line;
      if (size + l.length > maxChars) { truncated = true; return; }
      out.push(l);
      size += l.length + 1;
    };

    const walk = (el: Element, depth: number) => {
      if (truncated) return;
      if (SKIP_TAGS.has(el.tagName.toUpperCase())) return;
      if (el.getAttribute('aria-hidden') === 'true') return;
      if (!isVisible(el)) {
        // keep descending into display:contents
        if (getComputedStyle(el).display !== 'contents') return;
      }
      if (viewportOnly && el !== document.body && !inViewport(el, 400)) {
        // element (and its subtree) is far away; fixed/sticky children may still be visible but rarely matter
        const r = el.getBoundingClientRect();
        if (r.height < innerHeight * 3) return;
      }
      const role = roleOf(el);
      const interactive = isInteractive(el);
      let nextDepth = depth;

      if (interactive) {
        push(depth, describe(el, role));
        nextDepth = depth + 1;
        // interactive leaf-ish elements: don't repeat their text
        if (['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'option', 'menuitem', 'tab'].includes(role)) {
          // still allow nested interactive children (e.g. a link card with buttons inside)
          for (const c of children(el)) if (c.querySelector?.('a[href],button,input,textarea,[role=button],[contenteditable]') || isInteractive(c)) walk(c, nextDepth);
          return;
        }
      } else if (role === 'img' || el.tagName === 'IMG') {
        const r = el.getBoundingClientRect();
        if (r.width >= 40 && r.height >= 40) push(depth, `[${refOf(el)}] img "${clip(nameOf(el), 100)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
        return;
      } else if (mode === 'full') {
        const tag = el.tagName;
        const t = role === 'heading' ? norm((el as HTMLElement).innerText) : ownText(el);
        if (t && (TEXT_BLOCK_TAGS.has(tag) || t.length > 1) && !seenText.has(t)) {
          seenText.add(t);
          push(depth, `- ${role === 'heading' ? 'heading ' : ''}${JSON.stringify(clip(t, 300))}`);
        }
        if (role === 'heading') return;
      }
      for (const c of children(el)) walk(c, nextDepth);
    };

    let root: Element = document.body;
    if (opts.rootRef) {
      const r = elOf(opts.rootRef);
      if (r) root = r;
    }
    if (root) walk(root, 0);
    const scroll = scrollInfo();
    let text = out.join('\n');
    if (truncated) text += '\n…(truncated — scroll, use find(), or snapshot a subtree with root_ref)';
    return { url: location.href, title: document.title, text, refCount: nextRef - 1, scroll, docId } as any;
  };

  const scrollInfo = () => {
    const se = document.scrollingElement ?? document.documentElement;
    return { y: Math.round(se.scrollTop), maxY: Math.max(0, Math.round(se.scrollHeight - innerHeight)), vh: innerHeight };
  };

  const locate: DscApi['locate'] = (ref) => {
    const el = elOf(ref);
    if (!el) return { ok: false, error: `ref ${ref} not found (page changed?) — take a new snapshot` };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
    const r = el.getBoundingClientRect();
    // account for iframe offset when element lives in a same-origin iframe
    let ox = 0, oy = 0;
    let win: Window | null = el.ownerDocument.defaultView;
    while (win && win !== window && win.frameElement) {
      const fr = win.frameElement.getBoundingClientRect();
      ox += fr.left; oy += fr.top;
      win = win.parent;
    }
    return { ok: true, rect: { x: r.left + ox, y: r.top + oy, w: r.width, h: r.height }, tag: el.tagName.toLowerCase(), editable: isEditable(el) };
  };

  const focus: DscApi['focus'] = (ref) => {
    const el = elOf(ref) as HTMLElement | null;
    if (!el) return false;
    el.focus();
    if (el.isContentEditable) {
      const sel = getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    return true;
  };

  const clearValue: DscApi['clearValue'] = (ref) => {
    const el = elOf(ref) as HTMLElement | null;
    if (!el) return false;
    el.focus();
    if (el.isContentEditable) {
      const sel = getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.execCommand('delete');
    } else if ('value' in el) {
      (el as HTMLInputElement).select();
      document.execCommand('delete');
      if ((el as HTMLInputElement).value) {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    return true;
  };

  const selectOption: DscApi['selectOption'] = (ref, value) => {
    const el = elOf(ref);
    if (!el || el.tagName !== 'SELECT') return { ok: false, error: 'ref is not a <select>' };
    const s = el as HTMLSelectElement;
    const opt = Array.from(s.options).find((o) => o.value === value || o.text.trim() === value);
    if (!opt) return { ok: false, error: `option "${value}" not found` };
    s.value = opt.value;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, selected: opt.text };
  };

  const pageText: DscApi['pageText'] = (maxChars = 20000) => {
    const main = document.querySelector('main, article, [role=main]') as HTMLElement | null;
    const base = main && norm(main.innerText).length > 200 ? main : document.body;
    let text = (base?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > maxChars) text = text.slice(0, maxChars) + '\n…(truncated)';
    return { url: location.href, title: document.title, text, docId };
  };

  const find: DscApi['find'] = (query, limit = 20) => {
    const q = query.toLowerCase();
    const results: Array<{ ref: number; line: string }> = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let n: Node | null = walker.currentNode;
    while ((n = walker.nextNode()) && results.length < limit) {
      const el = n as Element;
      if (SKIP_TAGS.has(el.tagName.toUpperCase())) continue;
      const interactive = isInteractive(el) || el.tagName === 'IMG';
      const hay = (interactive ? nameOf(el) : ownText(el)).toLowerCase();
      const attrs = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('data-testid') ?? ''}`.toLowerCase();
      if ((hay && hay.includes(q)) || attrs.includes(q)) {
        if (!isVisible(el)) continue;
        // prefer the interactive ancestor if the match is plain text inside one
        let target: Element = el;
        if (!interactive) {
          const anc = el.closest('a[href],button,[role=button],[role=link],[role=tab],[role=menuitem],[role=option]');
          if (anc) target = anc;
        }
        results.push({ ref: refOf(target), line: describe(target, roleOf(target)) });
      }
    }
    // dedupe
    const seen = new Set<number>();
    return results.filter((r) => (seen.has(r.ref) ? false : (seen.add(r.ref), true)));
  };

  const imageInfo: DscApi['imageInfo'] = (ref) => {
    const el = elOf(ref);
    if (!el) return { ok: false, error: `ref ${ref} not found` };
    let src = '';
    if (el.tagName === 'IMG') src = (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src;
    else if (el.tagName === 'VIDEO') src = (el as HTMLVideoElement).poster;
    else {
      const img = el.querySelector('img');
      if (img) src = img.currentSrc || img.src;
      else {
        const bg = getComputedStyle(el).backgroundImage.match(/url\("?(.*?)"?\)/);
        if (bg) src = bg[1];
      }
    }
    el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
    const r = el.getBoundingClientRect();
    return { ok: true, src, alt: nameOf(el), rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
  };

  const scrollElement: DscApi['scrollElement'] = (ref, dy) => {
    if (ref == null) {
      scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior });
      return { ok: true, y: Math.round(scrollY) };
    }
    const el = elOf(ref);
    if (!el) return { ok: false };
    // find nearest scrollable ancestor
    let cur: Element | null = el;
    while (cur && !(cur.scrollHeight > cur.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(cur).overflowY))) cur = cur.parentElement;
    (cur ?? document.scrollingElement)?.scrollBy({ top: dy, behavior: 'instant' as ScrollBehavior });
    return { ok: true, y: Math.round((cur ?? document.scrollingElement)?.scrollTop ?? 0) };
  };

  const elementAt: DscApi['elementAt'] = (x, y) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return 'nothing';
    let t: Element | null = el;
    while (t && !isInteractive(t)) t = t.parentElement;
    return describe(t ?? el, roleOf(t ?? el));
  };

  const describeRef: DscApi['describe'] = (ref) => {
    const el = elOf(ref);
    if (!el) return '';
    let ctx = '';
    // nearby context (e.g. which tweet / which chat) helps the safety reviewer
    const article = el.closest('article,[role=article],[role=listitem],li,[role=dialog],form');
    if (article) ctx = clip(norm((article as HTMLElement).innerText), 160);
    return describe(el, roleOf(el)) + (ctx ? ` (所在区域: ${ctx})` : '');
  };

  /** the video to watch: by ref, else the largest one visible in the viewport */
  const videoInfo: DscApi['videoInfo'] = (ref) => {
    let v: HTMLVideoElement | null = null;
    if (ref != null) {
      const el = elOf(ref);
      v = el ? ((el.tagName === 'VIDEO' ? el : el.querySelector('video')) as HTMLVideoElement | null) : null;
      if (!v) return { ok: false, error: `[${ref}] 不是视频，也不包含视频` };
    } else {
      let best = 0;
      for (const cand of Array.from(document.querySelectorAll('video'))) {
        const r = cand.getBoundingClientRect();
        const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
        const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        if (w * h > best) { best = w * h; v = cand; }
      }
      if (!v) return { ok: false, error: '视口里没有视频' };
    }
    const r = v.getBoundingClientRect();
    // nearby text (author / caption / music) helps the model understand what it watched
    const box = v.closest('article,[data-e2e*=item],[class*=item],section,li') as HTMLElement | null;
    const caption = box ? clip(norm(box.innerText), 300) : '';
    return { ok: true, ref: refOf(v), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, duration: Number.isFinite(v.duration) ? v.duration : undefined, currentTime: v.currentTime, paused: v.paused, muted: v.muted, caption };
  };

  globalThis.__dsc = { version: VERSION, docId, videoInfo, snapshot, locate, focus, clearValue, selectOption, pageText, find, imageInfo, scrollInfo, scrollElement, elementAt, describe: describeRef };
}

export {};
