import { useEffect, useState } from 'preact/hooks';
import type { SectionProps } from './main';
import { Callout, Field, InlineField, NumberInput, Select, Switch, TextArea, TextInput, Icon, send } from '../ui/common';
import type { AgentFile, CoreBlock, DayStats, KnowledgeChunk, KnowledgeDoc, MemoryCard, MemoryKind } from '../shared/types';
import { STORES, dbAll, dbClear, dbPut, dbPutMany } from '../shared/db';
import { createCard, getCoreBlocks, KIND_LABEL, setCoreBlock } from '../shared/memory';
import { addDoc, deleteDoc, docText, listDocs, updateDoc } from '../shared/knowledge';
import { DEFAULT_SETTINGS, mergeSettings } from '../shared/settings';
import { formatSize, listFiles } from '../shared/files';
import { loadBook, removeExpression, type ExpressionBook } from '../shared/expressions';

// ---------------- memory ----------------

export function MemorySection({ s, up, toast }: SectionProps) {
  const m = s.memory;
  const [core, setCore] = useState<CoreBlock[]>([]);
  const [count, setCount] = useState(0);
  const [newKind, setNewKind] = useState<MemoryKind>('fact');
  const [newText, setNewText] = useState('');
  useEffect(() => { getCoreBlocks().then(setCore); dbAll<MemoryCard>(STORES.memories).then((x) => setCount(x.length)); }, []);
  return (
    <>
      <h1 class="page-title">记忆</h1>
      <p class="page-desc">三层记忆：<b>核心记忆</b>始终在上下文中；<b>长期记忆卡片</b>（事实、偏好、经历、人物、感悟、日记、印象）按相关度、重要度和新近程度检索；每次活动后自动整理经历，每天定时写日记并合并重复记忆。具体条目可在侧边栏「记忆」页查看、置顶、设为“少提/不再提”或删除。</p>

      <section class="section">
        <div class="section-title">核心记忆</div>
        <div class="card">
          {core.map((b, i) => (
            <Field label={`${b.label}（${b.value.length}/${b.limit}）`} hint={b.agentEditable ? '智能体也可以编辑' : undefined}>
              <TextArea rows={3} value={b.value} onChange={(v) => setCore(core.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
            </Field>
          ))}
          <div class="row"><span class="spacer" /><button class="btn primary sm" onClick={async () => {
            try { for (const b of core) await setCoreBlock(b.id, b.value, 'user'); toast('已保存核心记忆'); } catch (e) { toast(String((e as Error).message), true); }
          }}>保存核心记忆</button></div>
        </div>
      </section>

      <section class="section">
        <div class="section-title">手动添加一条记忆（共 {count} 条）</div>
        <div class="card">
          <div class="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <Select value={newKind} options={(['fact', 'preference', 'episode', 'person'] as MemoryKind[]).map((k) => [k, KIND_LABEL[k]] as [MemoryKind, string])} onChange={setNewKind} />
            <TextArea rows={2} value={newText} placeholder="例如：我对芒果过敏" onChange={setNewText} />
            <button class="btn primary sm" disabled={!newText.trim()} onClick={async () => { await createCard({ kind: newKind, text: newText, sources: ['用户在设置中手动添加'], importance: 7 }); setNewText(''); setCount(count + 1); toast('已添加'); }}>添加</button>
          </div>
        </div>
      </section>

      <ExpressionBookView />

      <section class="section">
        <div class="section-title">记忆机制</div>
        <div class="card">
          <InlineField label="启用记忆"><Switch checked={m.enabled} onChange={(v) => up((x) => { x.memory.enabled = v; })} /></InlineField>
          <InlineField label="每次活动后自动整理" hint="生成经历、提取新的事实与偏好"><Switch checked={m.autoSummarize} onChange={(v) => up((x) => { x.memory.autoSummarize = v; })} /></InlineField>
          <InlineField label="每次醒来自动回忆条数"><NumberInput value={m.recallK} min={0} max={30} onChange={(v) => up((x) => { x.memory.recallK = v; })} /></InlineField>
          <InlineField label="每日整理时间" hint="写日记、总结感悟、合并重复；留空关闭">
            <input class="input" type="time" style={{ width: '120px' }} value={m.reflectionTime} onChange={(e) => up((x) => { x.memory.reflectionTime = (e.target as HTMLInputElement).value; })} />
          </InlineField>
          <InlineField label="记忆新近度半衰期"><NumberInput value={m.recencyHalfLifeDays} min={1} max={365} suffix="天" onChange={(v) => up((x) => { x.memory.recencyHalfLifeDays = v; })} /></InlineField>
          <InlineField label="单次活动上下文压缩阈值" hint="估算 token 超过后，把较早的过程压缩成摘要"><NumberInput value={m.compactAtTokens} min={20000} max={900000} step={10000} width={110} onChange={(v) => up((x) => { x.memory.compactAtTokens = v; })} /></InlineField>
          <InlineField label="压缩时保留的最近消息数"><NumberInput value={m.keepRecentMessages} min={4} max={60} onChange={(v) => up((x) => { x.memory.keepRecentMessages = v; })} /></InlineField>
          <div class="row" style={{ paddingTop: '10px' }}><button class="btn sm" onClick={async () => { toast('正在整理…'); try { await send({ type: 'runReflection' }); toast('完成'); } catch (e) { toast(String((e as Error).message), true); } }}>立即执行每日整理</button></div>
        </div>
      </section>

      <section class="section">
        <details class="advanced">
          <summary>高级：向量检索（可选）</summary>
          <div class="card" style={{ marginTop: '12px' }}>
            <p class="small muted" style={{ marginTop: 0 }}>默认使用本地关键词检索（中文二元分词 + BM25），无需额外费用。如需语义检索，可配置任意 OpenAI 兼容的 /embeddings 端点。</p>
            <Field label="Embedding Base URL"><TextInput mono value={m.embedBaseUrl} placeholder="https://api.example.com/v1" onChange={(v) => up((x) => { x.memory.embedBaseUrl = v.trim(); })} /></Field>
            <Field label="API Key"><TextInput mono type="password" value={m.embedApiKey} onChange={(v) => up((x) => { x.memory.embedApiKey = v.trim(); })} /></Field>
            <Field label="模型"><TextInput mono value={m.embedModel} placeholder="text-embedding-3-small" onChange={(v) => up((x) => { x.memory.embedModel = v.trim(); })} /></Field>
          </div>
        </details>
      </section>
    </>
  );
}

// ---------------- knowledge ----------------

export function KnowledgeSection({ toast }: SectionProps) {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<{ id: string; text: string } | null>(null);
  const reload = async () => setDocs(await listDocs());
  useEffect(() => { void reload(); }, []);
  const onFiles = async (e: Event) => {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    setBusy(true);
    for (const f of files) {
      try { await addDoc(f.name.replace(/\.[^.]+$/, ''), await f.text(), f.name); } catch (err) { toast(`${f.name}: ${(err as Error).message}`, true); }
    }
    setBusy(false);
    (e.target as HTMLInputElement).value = '';
    toast(`已导入 ${files.length} 个文件`);
    void reload();
  };
  const fromUrl = async () => {
    setBusy(true);
    try {
      const r = await fetch(url);
      const html = await r.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('script,style,nav,footer,header,noscript').forEach((n) => n.remove());
      const text = ((doc.querySelector('article,main') as HTMLElement | null) ?? doc.body)?.innerText ?? doc.body?.textContent ?? '';
      await addDoc(doc.title || url, text.replace(/\n{3,}/g, '\n\n').trim(), url);
      setUrl(''); toast('已导入网页'); void reload();
    } catch (e) { toast(`导入失败：${(e as Error).message}`, true); }
    setBusy(false);
  };
  const total = docs.reduce((s, d) => s + d.chars, 0);
  return (
    <>
      <h1 class="page-title">知识库</h1>
      <p class="page-desc">给智能体的参考资料：世界观设定、产品资料、常用话术、你们的共同回忆……智能体可以用 knowledge_search 检索；标为“常驻”的短文档每次醒来都会直接放进上下文。</p>
      <Callout kind="info">知识库由你提供，会被当作可信资料；请不要导入来路不明的内容。</Callout>

      <section class="section">
        <div class="section-title">添加</div>
        <div class="card">
          <Field label="标题"><TextInput value={title} onChange={setTitle} /></Field>
          <Field label="内容"><TextArea rows={6} value={body} onChange={setBody} /></Field>
          <div class="row">
            <button class="btn primary sm" disabled={!body.trim() || busy} onClick={async () => { await addDoc(title || body.slice(0, 20), body); setTitle(''); setBody(''); toast('已添加'); void reload(); }}>添加文本</button>
            <label class="btn sm">导入文件（.txt .md .json .csv）<input type="file" multiple accept=".txt,.md,.markdown,.json,.csv,.html,.htm,text/*" hidden onChange={onFiles} /></label>
          </div>
          <div class="row" style={{ marginTop: '12px', flexWrap: 'nowrap' }}>
            <TextInput value={url} placeholder="https://… 导入网页正文" onChange={setUrl} style={{ flex: 1 }} />
            <button class="btn sm" disabled={!url || busy} onClick={fromUrl}>导入网页</button>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="section-title">文档（{docs.length} 个 · {total.toLocaleString()} 字）</div>
        {!docs.length ? <div class="empty small">还没有文档</div> : (
          <div class="list">
            {docs.map((d) => (
              <div class="list-item" style={{ display: 'block' }}>
                <div class="row" style={{ flexWrap: 'nowrap' }}>
                  <Switch checked={d.enabled} onChange={async (v) => { await updateDoc({ ...d, enabled: v }); void reload(); }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{d.title} {d.pinned && <span class="badge info">常驻</span>}</div>
                    <div class="small muted">{d.chars.toLocaleString()} 字 · {d.source}</div>
                  </div>
                  <button class="btn ghost sm" onClick={async () => { await updateDoc({ ...d, pinned: !d.pinned }); void reload(); }}>{d.pinned ? '取消常驻' : '设为常驻'}</button>
                  <button class="btn ghost sm" onClick={async () => setView(view?.id === d.id ? null : { id: d.id, text: await docText(d.id) })}>查看</button>
                  <button class="btn icon ghost danger" onClick={async () => { if (confirm(`删除「${d.title}」？`)) { await deleteDoc(d.id); void reload(); } }}><Icon name="trash" /></button>
                </div>
                {view?.id === d.id && <pre class="code" style={{ maxHeight: '320px', overflow: 'auto', marginTop: '8px' }}>{view.text}</pre>}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

// ---------------- budget ----------------

export function BudgetSection({ s, up }: SectionProps) {
  const b = s.budget;
  const [stats, setStats] = useState<DayStats[]>([]);
  useEffect(() => { dbAll<DayStats>(STORES.stats).then((x) => setStats(x.sort((a, c) => c.date.localeCompare(a.date)).slice(0, 14))); }, []);
  return (
    <>
      <h1 class="page-title">预算</h1>
      <p class="page-desc">限制每天的用量。达到活动次数上限后不再自动醒来；达到 token 或费用上限后会立即停止（包括回复你的消息）。费用按 DeepSeek 官方价格估算。</p>
      <section class="section">
        <div class="card">
          <InlineField label="每天最多活动次数" hint="0 = 不限"><NumberInput value={b.maxActivationsPerDay} min={0} max={1000} onChange={(v) => up((x) => { x.budget.maxActivationsPerDay = v; })} /></InlineField>
          <InlineField label="每天最多 tokens" hint="只计未命中缓存的输入与输出；0 = 不限"><NumberInput value={b.maxTokensPerDay} min={0} step={100000} width={120} onChange={(v) => up((x) => { x.budget.maxTokensPerDay = v; })} /></InlineField>
          <InlineField label="每天最多费用" hint="美元，0 = 不限"><NumberInput value={b.maxCostPerDay} min={0} step={0.1} suffix="USD" onChange={(v) => up((x) => { x.budget.maxCostPerDay = v; })} /></InlineField>
          <InlineField label="尽量避开高峰时段" hint="DeepSeek 工作日 UTC 01–04、06–10 点价格翻倍"><Switch checked={b.preferOffPeak} onChange={(v) => up((x) => { x.budget.preferOffPeak = v; })} /></InlineField>
        </div>
      </section>
      <section class="section">
        <div class="section-title">最近用量</div>
        {!stats.length ? <div class="empty small">暂无数据</div> : (
          <div class="list">
            {stats.map((d) => (
              <div class="list-item">
                <span class="mono" style={{ width: '96px' }}>{d.date}</span>
                <span class="small">{d.activations} 次活动</span>
                <span class="small muted">{((d.promptTokens + d.completionTokens) / 1000).toFixed(0)}K tokens（缓存命中 {d.promptTokens ? Math.round((d.cacheHitTokens / d.promptTokens) * 100) : 0}%）</span>
                <span class="spacer" />
                <span class="small">{d.toolCalls} 次工具 · {d.blocked} 次拦截</span>
                <b>${d.costUsd.toFixed(3)}</b>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

// ---------------- data ----------------

async function fileToB64(b: Blob): Promise<string> {
  return new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result as string); fr.readAsDataURL(b); });
}

export function DataSection({ s, up, toast }: SectionProps) {
  const [withKey, setWithKey] = useState(false);
  const [withFiles, setWithFiles] = useState(true);
  const [usage, setUsage] = useState('');
  useEffect(() => { navigator.storage?.estimate?.().then((e) => setUsage(`${formatSize(e.usage ?? 0)}`)); }, []);

  const doExport = async () => {
    const settings = structuredClone(s);
    if (!withKey) { settings.model.apiKey = ''; settings.memory.embedApiKey = ''; }
    const memories = (await dbAll<MemoryCard>(STORES.memories)).map(({ embedding: _e, ...c }) => c);
    const files = withFiles ? await Promise.all((await listFiles()).map(async ({ blob, ...f }) => ({ ...f, data: await fileToB64(blob) }))) : [];
    const data = {
      app: 'dsc', version: 1, exportedAt: new Date().toISOString(),
      settings, core: await dbAll(STORES.core), memories,
      kdocs: await dbAll(STORES.kdocs), kchunks: (await dbAll<KnowledgeChunk>(STORES.kchunks)).map(({ embedding: _e, ...c }) => c),
      chat: await dbAll(STORES.chat), files,
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = `dsc-${(s.persona.name || 'agent')}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };

  const doImport = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'dsc') throw new Error('不是 DSC 导出文件');
      if (!confirm('导入会覆盖当前的设置、记忆、知识库、聊天和文件。继续？')) return;
      const keepKey = s.model.apiKey;
      const next = mergeSettings(data.settings);
      if (!next.model.apiKey) next.model.apiKey = keepKey;
      await chrome.storage.local.set({ settings: next });
      for (const st of [STORES.core, STORES.memories, STORES.kdocs, STORES.kchunks, STORES.chat, STORES.files] as const) await dbClear(st);
      await dbPutMany(STORES.core, data.core ?? []);
      await dbPutMany(STORES.memories, data.memories ?? []);
      await dbPutMany(STORES.kdocs, data.kdocs ?? []);
      await dbPutMany(STORES.kchunks, data.kchunks ?? []);
      await dbPutMany(STORES.chat, data.chat ?? []);
      for (const fl of data.files ?? []) {
        const { data: d, ...meta } = fl;
        const blob = await (await fetch(d)).blob();
        await dbPut<AgentFile>(STORES.files, { ...meta, blob });
      }
      toast('导入完成');
    } catch (err) { toast(`导入失败：${(err as Error).message}`, true); }
    (e.target as HTMLInputElement).value = '';
  };

  const wipe = async (what: 'memory' | 'all') => {
    if (!confirm(what === 'all' ? '彻底重置：删除所有设置、记忆、知识库、文件和日志，无法恢复。确定？' : '删除所有记忆（核心记忆与记忆卡片），无法恢复。确定？')) return;
    await dbClear(STORES.memories); await dbClear(STORES.core);
    if (what === 'all') {
      for (const st of Object.values(STORES)) await dbClear(st);
      await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
    }
    toast('已删除');
  };

  return (
    <>
      <h1 class="page-title">数据</h1>
      <p class="page-desc">所有数据（设置、记忆、文件、日志）只保存在这个浏览器 Profile 中。可以导出备份，或迁移到另一台电脑。当前占用 {usage || '…'}。</p>
      <section class="section">
        <div class="section-title">备份</div>
        <div class="card">
          <InlineField label="导出时包含 API Key"><Switch checked={withKey} onChange={setWithKey} /></InlineField>
          <InlineField label="导出时包含文件夹" hint="图片和视频可能很大"><Switch checked={withFiles} onChange={setWithFiles} /></InlineField>
          <div class="row" style={{ paddingTop: '10px' }}>
            <button class="btn primary sm" onClick={doExport}><Icon name="download" />导出</button>
            <label class="btn sm">导入…<input type="file" accept=".json,application/json" hidden onChange={doImport} /></label>
          </div>
        </div>
      </section>
      <section class="section">
        <div class="section-title">界面</div>
        <div class="card">
          <InlineField label="智能体发来消息时通知我"><Switch checked={s.ui.notifyOnAgentMessage} onChange={(v) => up((x) => { x.ui.notifyOnAgentMessage = v; })} /></InlineField>
          <InlineField label="在动态中显示思考过程"><Switch checked={s.ui.showThoughts} onChange={(v) => up((x) => { x.ui.showThoughts = v; })} /></InlineField>
          <InlineField label="动态日志保留"><NumberInput value={s.ui.logRetentionDays} min={1} max={365} suffix="天" onChange={(v) => up((x) => { x.ui.logRetentionDays = v; })} /></InlineField>
        </div>
      </section>
      <section class="section">
        <div class="section-title">危险操作</div>
        <div class="card">
          <div class="row">
            <button class="btn danger sm" onClick={() => send({ type: 'clearHistory' }).then(() => toast('已清空动态'))}>清空动态日志</button>
            <button class="btn danger sm" onClick={() => wipe('memory')}>删除所有记忆</button>
            <button class="btn danger solid sm" onClick={() => wipe('all')}>彻底重置</button>
          </div>
        </div>
      </section>
    </>
  );
}


function ExpressionBookView() {
  const [book, setBook] = useState<ExpressionBook>({});
  const reload = () => loadBook().then(setBook);
  useEffect(() => { void reload(); }, []);
  const hosts = Object.keys(book);
  return (
    <section class="section">
      <div class="section-title">已学到的网络表达（{hosts.reduce((n, h) => n + book[h].length, 0)} 条）</div>
      {!hosts.length ? <div class="empty small">还没有。智能体在 X、TikTok 等平台刷到评论后会慢慢学会。</div> : (
        <div class="list">
          {hosts.map((h) => (
            <div class="list-item" style={{ display: 'block' }}>
              <div class="small muted" style={{ marginBottom: '6px' }}>{h}</div>
              <div class="chips">
                {book[h].map((e) => (
                  <span class="chip" title={e.when}>{e.when} → {e.say}
                    <button type="button" class="x" aria-label="删除" onClick={async () => { await removeExpression(h, e.say); void reload(); }}>×</button>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
