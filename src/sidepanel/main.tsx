import '../ui/theme.css';
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AgentFile, ApprovalRequest, BgEvent, ChatMessage, CoreBlock, FeedItem, MemoryCard } from '../shared/types';
import { STORES, dbLatest } from '../shared/db';
import { allCards, deleteCard, getCoreBlocks, KIND_LABEL, recall, updateCard } from '../shared/memory';
import { deleteFile, formatSize, listFiles } from '../shared/files';
import { Avatar, Icon, STATUS_LABEL, fmtRel, fmtTime, send, statusDot, useBackground, useSettings, useToast } from '../ui/common';

type Tab = 'feed' | 'chat' | 'approvals' | 'memory' | 'files';

const KIND_CLASS: Record<string, string> = {
  thought: 'thought', tool: 'tool', result: 'result', text: 'message', guard: 'guard', error: 'error', activation: 'system', system: 'system', message: 'message', approval: 'guard',
};
const KIND_TEXT: Record<string, string> = {
  thought: '思考', tool: '动作', result: '结果', text: '自言自语', guard: '安全', error: '错误', activation: '', system: '', message: '消息', approval: '审批',
};

function App() {
  const [tab, setTab] = useState<Tab>('feed');
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [memTick, setMemTick] = useState(0);
  const [settings] = useSettings();
  const [toast, showToast] = useToast();

  const state = useBackground((e: BgEvent) => {
    if (e.type === 'feed') setFeed((f) => upsert(f, e.item).slice(-400));
    else if (e.type === 'chat') setChat((c) => upsert(c, e.message));
    else if (e.type === 'approval') setApprovals((a) => (e.request.status === 'pending' ? upsert(a, e.request) : a.filter((x) => x.id !== e.request.id)));
    else if (e.type === 'memoryChanged') setMemTick((t) => t + 1);
  });

  useEffect(() => {
    dbLatest<FeedItem>(STORES.feed, 'ts', 200).then((x) => setFeed(x.reverse()));
    dbLatest<ChatMessage>(STORES.chat, 'ts', 200).then((x) => setChat(x.reverse()));
  }, []);
  useEffect(() => { if (state) setApprovals(state.approvals); }, [state?.approvals.length]);
  useEffect(() => { if (approvals.length && tab === 'feed') setTab('approvals'); }, [approvals.length]);

  const rt = state?.runtime;
  const name = settings.persona.name || '我的智能体';
  const active = rt?.status === 'active';
  const paused = settings.paused;

  const statusLine = !rt ? '连接中…' : active
    ? `活动中 · ${rt.activationStartedAt ? fmtRel(rt.activationStartedAt) : ''}开始`
    : rt.status === 'unconfigured' ? '尚未配置 API Key'
    : paused ? '已暂停'
    : rt.nextWakeAt ? `${STATUS_LABEL[rt.status] ?? ''} · ${fmtRel(rt.nextWakeAt)}醒来` : STATUS_LABEL[rt.status] ?? '';

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) showToast(ok); } catch (e) { showToast(String((e as Error).message), true); }
  };

  return (
    <div class="app app-sidepanel">
      <header class="topbar">
        <Avatar src={settings.persona.avatar} name={name} status={statusDot(rt?.status)} />
        <div class="topbar-title">
          <span>{name}</span>
          <span title={rt?.nextWakeReason ?? ''}>{statusLine}</span>
        </div>
        {active ? (
          <button class="btn icon ghost" title="停止本次活动" onClick={() => act(() => send({ type: 'stopActivation' }), '已发送停止')}><Icon name="stop" /></button>
        ) : (
          <button class="btn icon ghost" title="立即唤醒" disabled={rt?.status === 'unconfigured'} onClick={() => act(() => send({ type: 'wakeNow' }), '正在唤醒')}><Icon name="bolt" /></button>
        )}
        <button class="btn icon ghost" title={paused ? '恢复自动活动' : '暂停自动活动'} onClick={() => act(() => send({ type: 'setPaused', paused: !paused }), paused ? '已恢复' : '已暂停')}>
          <Icon name={paused ? 'play' : 'pause'} />
        </button>
        <button class="btn icon ghost" title="设置" onClick={() => chrome.runtime.openOptionsPage()}><Icon name="gear" /></button>
      </header>

      <div style={{ padding: '8px 12px 0' }}>
        <div class="tabs">
          {([['feed', '动态'], ['chat', '聊天'], ['approvals', '待审批'], ['memory', '记忆'], ['files', '文件']] as Array<[Tab, string]>).map(([k, l]) => (
            <button class={`tab${tab === k ? ' active' : ''}`} onClick={() => setTab(k)}>
              {l}
              {k === 'approvals' && approvals.length > 0 && <span class="count">{approvals.length}</span>}
              {k === 'chat' && chat.some((m) => m.from === 'agent' && m.ts > Date.now() - 600000) && tab !== 'chat' && <span class="count">•</span>}
            </button>
          ))}
        </div>
      </div>

      {rt?.status === 'unconfigured' && (
        <div style={{ padding: '12px 12px 0' }}>
          <div class="callout info">
            <div>
              <b>欢迎！</b>先在设置中填写 DeepSeek API Key 与人设，你的智能体就会开始在浏览器里生活。
              <div style={{ marginTop: '8px' }}><button class="btn primary sm" onClick={() => chrome.runtime.openOptionsPage()}>打开设置</button></div>
            </div>
          </div>
        </div>
      )}

      <main class="scroll">
        {tab === 'feed' && <Feed items={feed} onClear={() => act(async () => { await send({ type: 'clearHistory' }); setFeed([]); }, '已清空')} />}
        {tab === 'chat' && <Chat messages={chat} name={name} avatar={settings.persona.avatar} onSend={(t) => act(() => send({ type: 'chat', text: t }))} />}
        {tab === 'approvals' && <Approvals items={approvals} onResolve={(id, d) => act(() => send({ type: 'resolveApproval', id, decision: d }), d === 'deny' ? '已拒绝' : '已允许')} />}
        {tab === 'memory' && <Memory tick={memTick} />}
        {tab === 'files' && <Files />}
      </main>

      <footer class="footer">
        <div class="stat"><span class="stat-value">{state?.today.activations ?? 0}</span><span class="stat-label">今日活动</span></div>
        <div class="stat"><span class="stat-value">{fmtTokens((state?.today.promptTokens ?? 0) + (state?.today.completionTokens ?? 0))}</span><span class="stat-label">tokens</span></div>
        <div class="stat"><span class="stat-value">${fmtCost(state?.today.costUsd ?? 0)}</span><span class="stat-label">费用</span></div>
        <div class="stat" title="今天输入 token 中命中 DeepSeek 前缀缓存的比例（命中部分便宜约 50 倍）"><span class="stat-value">{state?.today.promptTokens ? `${Math.round((state.today.cacheHitTokens / state.today.promptTokens) * 100)}%` : '—'}</span><span class="stat-label">缓存命中</span></div>
        <div class="stat"><span class="stat-value">{state?.today.blocked ?? 0}</span><span class="stat-label">拦截</span></div>
      </footer>
      {toast}
    </div>
  );
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

const fmtCost = (n: number) => (n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2));
const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));

// ---------------- feed ----------------

function Feed({ items, onClear }: { items: FeedItem[]; onClear: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const [filter, setFilter] = useState<'all' | 'important'>('all');
  const [zoom, setZoom] = useState<string | null>(null);
  const shown = useMemo(() => (filter === 'all' ? items : items.filter((i) => !['thought', 'result', 'system'].includes(i.kind) || i.level === 'danger')), [items, filter]);
  useEffect(() => {
    const el = ref.current?.closest('.scroll');
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [shown.length, stick]);
  useEffect(() => {
    const el = ref.current?.closest('.scroll');
    if (!el) return;
    const on = () => setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
    el.addEventListener('scroll', on);
    return () => el.removeEventListener('scroll', on);
  }, []);

  if (!items.length) return <div class="empty"><Icon name="sparkle" size={28} /><div>还没有动态</div><div class="small muted">智能体醒来后，它的每一步都会显示在这里。</div></div>;
  return (
    <div ref={ref}>
      <div class="toolbar" style={{ padding: '8px 12px 0' }}>
        <div class="tabs" style={{ width: 'auto' }}>
          <button class={`tab${filter === 'all' ? ' active' : ''}`} onClick={() => setFilter('all')}>全部</button>
          <button class={`tab${filter === 'important' ? ' active' : ''}`} onClick={() => setFilter('important')}>仅重要</button>
        </div>
        <span class="spacer" />
        <button class="btn ghost sm" onClick={onClear}>清空</button>
      </div>
      <div class="feed">
        {shown.map((it) => <FeedRow item={it} onZoom={setZoom} />)}
      </div>
      {zoom && (
        <div class="lightbox" onClick={() => setZoom(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
          <img src={zoom} style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: '10px' }} />
        </div>
      )}
    </div>
  );
}

function FeedRow({ item, onZoom }: { item: FeedItem; onZoom: (s: string) => void }) {
  const cls = KIND_CLASS[item.kind] ?? 'system';
  if (cls === 'system') {
    return (
      <div class={`feed-item system`}>
        <div class="feed-meta"><span>{item.title}</span><time>{fmtTime(item.ts)}</time></div>
        {item.body && <div class="feed-body">{item.body}</div>}
      </div>
    );
  }
  const long = (item.body?.length ?? 0) > 280 || item.kind === 'result';
  return (
    <div class={`feed-item ${cls}`}>
      <div class="feed-meta">
        <b>{KIND_TEXT[item.kind]}</b>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
        <time>{fmtTime(item.ts)}</time>
      </div>
      {item.body && (long ? (
        <details class="collapse"><summary class="small muted">{item.kind === 'result' ? '展开结果' : item.body.slice(0, 120) + '…'}</summary><pre class="code">{item.body}</pre></details>
      ) : (
        <div class="feed-body" style={{ whiteSpace: 'pre-wrap' }}>{item.body}</div>
      ))}
      {item.image && <img class="thumb" src={item.image} onClick={() => onZoom(item.image!)} />}
    </div>
  );
}

// ---------------- chat ----------------

function Chat({ messages, name, avatar, onSend }: { messages: ChatMessage[]; name: string; avatar: string; onSend: (t: string) => void }) {
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages.length]);
  const submit = () => { const t = draft.trim(); if (!t) return; onSend(t); setDraft(''); };
  return (
    <div class="col" style={{ minHeight: '100%' }}>
      <div class="chat" style={{ flex: 1 }}>
        {!messages.length && <div class="empty"><Avatar src={avatar} name={name} lg /><div>和 {name} 打个招呼吧</div><div class="small muted">这里的消息会直接叫醒它。</div></div>}
        {messages.map((m) => (
          <div class={`bubble ${m.from === 'user' ? 'me' : 'agent'}`}>
            <span style={{ whiteSpace: 'pre-wrap' }}>{m.text}</span>
            <span class="small">{fmtTime(m.ts)}{m.from === 'user' && m.read === false ? ' · 未读' : ''}</span>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div class="composer">
        <textarea class="textarea" rows={1} value={draft} placeholder={`给 ${name} 发消息…`} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } }} />
        <button class="btn primary" onClick={submit} disabled={!draft.trim()}><Icon name="send" /></button>
      </div>
    </div>
  );
}

// ---------------- approvals ----------------

function Approvals({ items, onResolve }: { items: ApprovalRequest[]; onResolve: (id: string, d: 'allow' | 'deny' | 'always') => void }) {
  if (!items.length) return <div class="empty"><Icon name="shield" size={28} /><div>没有待审批的操作</div><div class="small muted">需要你确认的敏感操作会出现在这里。</div></div>;
  return (
    <div class="col" style={{ padding: '12px', gap: '12px' }}>
      {items.map((a) => (
        <div class="approval-card">
          <div class="feed-meta"><b>请求确认</b><span>{a.tool}</span><time>{fmtTime(a.ts)}</time></div>
          <div style={{ fontWeight: 600, margin: '4px 0 6px' }}>{a.summary}</div>
          {a.reviewerNote && <div class="callout info small">审查员：{a.reviewerNote}</div>}
          {a.image && <img class="thumb" src={a.image} style={{ marginTop: '8px' }} />}
          <details class="collapse"><summary class="small muted">参数</summary><pre class="code">{JSON.stringify(a.args, null, 2)}</pre></details>
          <div class="approval-actions">
            <button class="btn danger" onClick={() => onResolve(a.id, 'deny')}>拒绝</button>
            <span class="spacer" />
            <button class="btn ghost sm" title="以后这个工具不再询问" onClick={() => onResolve(a.id, 'always')}>总是允许此工具</button>
            <button class="btn primary" onClick={() => onResolve(a.id, 'allow')}>允许</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------- memory ----------------

function Memory({ tick }: { tick: number }) {
  const [q, setQ] = useState('');
  const [cards, setCards] = useState<MemoryCard[]>([]);
  const [core, setCore] = useState<CoreBlock[]>([]);
  const [kind, setKind] = useState<string>('all');
  const reload = async () => {
    setCore(await getCoreBlocks());
    if (q.trim()) setCards(await recall(q, { k: 50, includePast: true, touch: false }));
    else setCards((await allCards()).sort((a, b) => b.updatedAt - a.updatedAt));
  };
  useEffect(() => { void reload(); }, [tick, q]);
  const shown = cards.filter((c) => kind === 'all' || c.kind === kind);
  return (
    <div class="col" style={{ padding: '12px', gap: '12px' }}>
      <div class="list">
        {core.map((b) => (
          <div class="list-item" style={{ display: 'block' }}>
            <div class="small muted">{b.label}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{b.value || <span class="muted">（空）</span>}</div>
          </div>
        ))}
      </div>
      <input class="input" placeholder="搜索记忆…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
      <div class="chips">
        {['all', 'fact', 'preference', 'episode', 'person', 'reflection', 'diary', 'impression'].map((k) => (
          <button class={`chip${kind === k ? ' active' : ''}`} style={kind === k ? { background: 'var(--accent)', color: 'var(--on-accent)' } : undefined} onClick={() => setKind(k)}>{k === 'all' ? '全部' : KIND_LABEL[k as keyof typeof KIND_LABEL]}</button>
        ))}
      </div>
      {!shown.length && <div class="empty small">没有记忆</div>}
      {shown.length > 0 && (
        <div class="list">
          {shown.slice(0, 200).map((c) => (
            <div class="list-item" style={{ display: 'block' }}>
              <div class="row" style={{ gap: '6px', marginBottom: '4px' }}>
                <span class="badge info">{KIND_LABEL[c.kind]}</span>
                {c.status !== 'current' && <span class="badge muted">{c.status === 'past' ? '已过去' : '已撤回'}</span>}
                {c.pinned && <span class="badge ok">置顶</span>}
                {c.recall !== 'normal' && <span class="badge warn">{c.recall === 'less' ? '少提' : '不再提'}</span>}
                <span class="small muted">重要度 {c.importance} · {fmtTime(c.createdAt)}</span>
              </div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{c.text}</div>
              {c.sources.length > 0 && <div class="small muted" style={{ marginTop: '4px' }}>来源：{c.sources[0]}</div>}
              <div class="row" style={{ gap: '4px', marginTop: '6px' }}>
                <button class="btn ghost sm" onClick={async () => { await updateCard(c.id, { pinned: !c.pinned }); void reload(); }}>{c.pinned ? '取消置顶' : '置顶'}</button>
                <button class="btn ghost sm" onClick={async () => { await updateCard(c.id, { recall: c.recall === 'normal' ? 'less' : c.recall === 'less' ? 'never' : 'normal' }); void reload(); }}>
                  {c.recall === 'normal' ? '少提' : c.recall === 'less' ? '不再提' : '恢复'}
                </button>
                <span class="spacer" />
                <button class="btn ghost sm danger" onClick={async () => { if (confirm('删除这条记忆？')) { await deleteCard(c.id); void reload(); } }}>删除</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- files ----------------

function Files() {
  const [files, setFiles] = useState<AgentFile[]>([]);
  const [sel, setSel] = useState<AgentFile | null>(null);
  const [q, setQ] = useState('');
  const reload = async () => setFiles(await listFiles());
  useEffect(() => { void reload(); const t = setInterval(reload, 5000); return () => clearInterval(t); }, []);
  const shown = files.filter((f) => !q || `${f.path} ${f.note ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const open = (f: AgentFile) => window.open(URL.createObjectURL(f.blob), '_blank');
  const download = (f: AgentFile) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f.blob);
    a.download = f.name;
    a.click();
  };
  const total = files.reduce((s, f) => s + f.size, 0);
  return (
    <div class="col" style={{ padding: '12px', gap: '12px' }}>
      <div class="row">
        <input class="input" style={{ flex: 1 }} placeholder="搜索文件…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <span class="small muted">{files.length} 个 · {formatSize(total)}</span>
      </div>
      {!shown.length && <div class="empty"><Icon name="folder" size={28} /><div>文件夹是空的</div><div class="small muted">智能体保存的文字、图片、视频会出现在这里。</div></div>}
      <div class="file-grid">
        {shown.map((f) => (
          <button class={`file-tile${sel?.id === f.id ? ' selected' : ''}`} onClick={() => setSel(sel?.id === f.id ? null : f)}>
            <div class="preview">
              {f.thumb ? <img src={f.thumb} /> : f.kind === 'text' ? <div class="excerpt">{f.note || f.name}</div> : <Icon name="folder" size={28} />}
              {f.kind === 'video' && <span class="tag">视频</span>}
            </div>
            <div class="name">{f.name}</div>
            <div class="meta">{formatSize(f.size)} · {fmtTime(f.createdAt)}</div>
          </button>
        ))}
      </div>
      {sel && (
        <div class="card">
          <div class="mono small" style={{ wordBreak: 'break-all' }}>{sel.path}</div>
          {sel.note && <div style={{ marginTop: '6px' }}>{sel.note}</div>}
          {sel.source && <div class="small muted" style={{ marginTop: '6px', wordBreak: 'break-all' }}>来源：{sel.source}</div>}
          <div class="row" style={{ marginTop: '10px' }}>
            <button class="btn sm" onClick={() => open(sel)}><Icon name="external" />打开</button>
            <button class="btn sm" onClick={() => download(sel)}><Icon name="download" />下载</button>
            <span class="spacer" />
            <button class="btn sm danger" onClick={async () => { if (confirm(`删除 ${sel.name}？`)) { await deleteFile(sel.id); setSel(null); void reload(); } }}><Icon name="trash" />删除</button>
          </div>
        </div>
      )}
    </div>
  );
}

render(<App />, document.getElementById('root')!);
