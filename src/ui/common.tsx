/** Shared UI helpers: settings hook, background connection, small components, icons. */
import { useEffect, useRef, useState, useCallback } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { BgEvent, UiRequest, UiStateSnapshot } from '../shared/types';
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from '../shared/settings';

// ---------------- background ----------------

export function send<T = any>(msg: UiRequest): Promise<T> {
  return chrome.runtime.sendMessage(msg).then((r: any) => {
    if (r && r.error) throw new Error(r.error);
    return r as T;
  });
}

export function useBackground(onEvent?: (e: BgEvent) => void) {
  const [state, setState] = useState<UiStateSnapshot | null>(null);
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    let port: chrome.runtime.Port | null = null;
    let closed = false;
    const connect = () => {
      port = chrome.runtime.connect({ name: 'ui' });
      port.onMessage.addListener((e: BgEvent) => {
        if (e.type === 'state') setState(e.state);
        cb.current?.(e);
      });
      // service worker restarts drop the port → reconnect
      port.onDisconnect.addListener(() => { if (!closed) setTimeout(connect, 800); });
    };
    connect();
    send<UiStateSnapshot>({ type: 'getState' }).then(setState).catch(() => {});
    return () => { closed = true; port?.disconnect(); };
  }, []);
  return state;
}

// ---------------- settings ----------------

export function useSettings(): [Settings, (fn: (s: Settings) => void) => void, boolean] {
  const [s, setS] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const pending = useRef<Settings | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    chrome.storage.local.get('settings').then(({ settings }) => { setS(mergeSettings(settings)); setLoaded(true); });
    const l = (ch: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && ch.settings && !pending.current) setS(mergeSettings(ch.settings.newValue));
    };
    chrome.storage.onChanged.addListener(l);
    return () => chrome.storage.onChanged.removeListener(l);
  }, []);
  const update = useCallback((fn: (s: Settings) => void) => {
    setS((prev) => {
      const next: Settings = structuredClone(prev);
      fn(next);
      pending.current = next;
      clearTimeout(timer.current);
      timer.current = setTimeout(async () => {
        const v = pending.current;
        if (v) await chrome.storage.local.set({ settings: v });
        pending.current = null;
      }, 350);
      return next;
    });
  }, []);
  return [s, update, loaded];
}

// ---------------- small components ----------------

export function Switch({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label class="switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span class="slider" />
    </label>
  );
}

export function Field({ label, hint, children }: { label: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="field">
      <div class="field-label">{label}</div>
      {children}
      {hint && <div class="field-hint">{hint}</div>}
    </div>
  );
}

export function InlineField({ label, hint, children }: { label: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="field-inline">
      <div>
        <span class="field-label">{label}</span>
        {hint && <span class="field-hint">{hint}</span>}
      </div>
      <div>{children}</div>
    </div>
  );
}

export function NumberInput({ value, onChange, min, max, step, width = 88, suffix }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; width?: number; suffix?: string }) {
  return (
    <span class="row" style={{ gap: '6px', flexWrap: 'nowrap' }}>
      <input
        class="input number"
        type="number"
        style={{ width: `${width}px` }}
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step ?? 1}
        onChange={(e) => {
          let v = Number((e.target as HTMLInputElement).value);
          if (!Number.isFinite(v)) v = 0;
          if (min !== undefined) v = Math.max(min, v);
          if (max !== undefined) v = Math.min(max, v);
          onChange(v);
        }}
      />
      {suffix && <span class="muted small">{suffix}</span>}
    </span>
  );
}

export function TextInput(props: { value: string; onChange: (v: string) => void; placeholder?: string; type?: string; style?: Record<string, string | number>; mono?: boolean }) {
  return (
    <input
      class={`input${props.mono ? ' mono' : ''}`}
      type={(props.type ?? 'text') as any}
      value={props.value}
      placeholder={props.placeholder}
      style={props.style}
      onInput={(e) => props.onChange((e.target as HTMLInputElement).value)}
    />
  );
}

export function TextArea(props: { value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; lg?: boolean; mono?: boolean }) {
  return (
    <textarea
      class={`textarea${props.lg ? ' lg' : ''}${props.mono ? ' mono' : ''}`}
      rows={props.rows ?? 4}
      value={props.value}
      placeholder={props.placeholder}
      onInput={(e) => props.onChange((e.target as HTMLTextAreaElement).value)}
    />
  );
}

export function Select<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: Array<[T, string]> }) {
  return (
    <select class="select" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value as T)}>
      {options.map(([v, l]) => <option value={v}>{l}</option>)}
    </select>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: Array<[T, string]> }) {
  return (
    <div class="tabs" role="tablist">
      {options.map(([v, l]) => (
        <button type="button" class={`tab${v === value ? ' active' : ''}`} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

/** editable chip list (domains, urls) */
export function Chips({ values, onChange, placeholder }: { values: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const parts = draft.split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean);
    if (parts.length) onChange(Array.from(new Set([...values, ...parts])));
    setDraft('');
  };
  return (
    <div class="col" style={{ gap: '8px' }}>
      {values.length > 0 && (
        <div class="chips">
          {values.map((v) => (
            <span class="chip">
              {v}
              <button type="button" class="x" aria-label="移除" onClick={() => onChange(values.filter((x) => x !== v))}>×</button>
            </span>
          ))}
        </div>
      )}
      <div class="row" style={{ flexWrap: 'nowrap' }}>
        <input class="input" value={draft} placeholder={placeholder} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <button type="button" class="btn sm" onClick={add}>添加</button>
      </div>
    </div>
  );
}

export function Callout({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'danger'; children: ComponentChildren }) {
  return <div class={`callout ${kind}`}>{children}</div>;
}

export function Avatar({ src, name, status, lg }: { src?: string; name?: string; status?: string; lg?: boolean }) {
  const initial = (name || 'D').trim().slice(0, 1).toUpperCase();
  return (
    <span class={`avatar${lg ? ' lg' : ''}`}>
      {src ? <img src={src} alt="" /> : initial}
      {status && <span class={`status-dot ${status}`} />}
    </span>
  );
}

export function useToast(): [ComponentChildren, (msg: string, danger?: boolean) => void] {
  const [t, setT] = useState<{ msg: string; danger?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((msg: string, danger?: boolean) => {
    setT({ msg, danger });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setT(null), 2600);
  }, []);
  return [t ? <div class={`toast${t.danger ? ' danger' : ''}`}>{t.msg}</div> : null, show];
}

// ---------------- formatting ----------------

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export function fmtRel(ts: number): string {
  const diff = ts - Date.now();
  const a = Math.abs(diff) / 1000;
  const v = a < 60 ? `${Math.round(a)} 秒` : a < 3600 ? `${Math.round(a / 60)} 分钟` : a < 86400 ? `${(a / 3600).toFixed(1).replace(/\.0$/, '')} 小时` : `${Math.round(a / 86400)} 天`;
  return diff > 0 ? `${v}后` : `${v}前`;
}

export const STATUS_LABEL: Record<string, string> = {
  sleeping: '休息中', idle: '待机', active: '活动中', paused: '已暂停', error: '出错', unconfigured: '未配置',
};

export const statusDot = (st?: string) => (st === 'active' ? 'active' : st === 'paused' ? 'paused' : st === 'error' || st === 'unconfigured' ? 'error' : 'sleeping');

// ---------------- icons (inline stroke svg, currentColor) ----------------

const P: Record<string, string> = {
  cpu: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM9 9h6v6H9z',
  user: 'M20 21a8 8 0 1 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  tool: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
  shield: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1',
  book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5M8 7h7',
  wallet: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v10a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14h.01',
  database: 'M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3zM4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M6 6h12v12H6z',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
  send: 'M4 12l16-8-6 16-3-7z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  plus: 'M12 5v14M5 12h14',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  check: 'M5 12l5 5 9-10',
  x: 'M6 6l12 12M18 6L6 18',
  calendar: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 2v4M16 2v4',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
};

export function Icon({ name, size = 16 }: { name: keyof typeof P | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={P[name] ?? P.sparkle} />
    </svg>
  );
}
