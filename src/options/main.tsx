import '../ui/theme.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Icon, send, useSettings, useToast } from '../ui/common';
import { ModelSection, PersonaSection } from './sections-basic';
import { ScheduleSection } from './sections-schedule';
import { SitesSection, ToolsSection, SafetySection } from './sections-capability';
import { MemorySection, KnowledgeSection, BudgetSection, DataSection } from './sections-data';
import type { Settings } from '../shared/settings';

export interface SectionProps { s: Settings; up: (fn: (s: Settings) => void) => void; toast: (m: string, danger?: boolean) => void }

const NAV: Array<[string, string, string, (p: SectionProps) => any]> = [
  ['model', '模型与API', 'cpu', ModelSection],
  ['persona', '人设', 'user', PersonaSection],
  ['schedule', '作息安排', 'clock', ScheduleSection],
  ['sites', '网站与技能', 'globe', SitesSection],
  ['tools', '工具与权限', 'tool', ToolsSection],
  ['safety', '安全审核', 'shield', SafetySection],
  ['memory', '记忆', 'brain', MemorySection],
  ['knowledge', '知识库', 'book', KnowledgeSection],
  ['budget', '预算', 'wallet', BudgetSection],
  ['data', '数据', 'database', DataSection],
];

function App() {
  const [s, up, loaded] = useSettings();
  const [toast, show] = useToast();
  const [sec, setSec] = useState(() => location.hash.slice(1) || 'model');
  useEffect(() => { const on = () => setSec(location.hash.slice(1) || 'model'); addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); }, []);
  useEffect(() => { if (loaded && !s.onboarded && !s.model.apiKey) setSec('model'); }, [loaded]);
  const cur = NAV.find((n) => n[0] === sec) ?? NAV[0];
  const Comp = cur[3];
  return (
    <div class="app app-options">
      <nav class="nav">
        <div class="topbar-title" style={{ padding: '4px 10px 16px' }}>
          <span style={{ fontSize: '17px' }}>DSC</span>
          <span>浏览器里的智能体</span>
        </div>
        {NAV.map(([id, label, icon]) => (
          <a class={`nav-item${id === cur[0] ? ' active' : ''}`} href={`#${id}`} onClick={() => setSec(id)}>
            <Icon name={icon} />{label}
          </a>
        ))}
        <div class="spacer" />
        <div class="small muted" style={{ padding: '8px 10px' }}>设置会自动保存</div>
      </nav>
      <main class="main">
        <div class="page">
          {loaded && s.paused && (
            <div class="callout info" style={{ marginBottom: '20px', alignItems: 'center' }}>
              <div style={{ flex: 1 }}>
                <b>{s.persona.name || '智能体'}目前处于暂停状态。</b>
                {s.model.apiKey ? '设置好人设与作息后，点击“开始运行”，它就会按作息自己醒来活动。' : '先填写 API Key，再设置人设与作息。'}
              </div>
              <button class="btn primary sm" disabled={!s.model.apiKey} onClick={async () => { await send({ type: 'setPaused', paused: false }); up((x) => { x.paused = false; x.onboarded = true; }); show('已开始运行'); }}>开始运行</button>
            </div>
          )}
          {loaded ? <Comp s={s} up={up} toast={show} /> : <div class="empty">加载中…</div>}
        </div>
      </main>
      {toast}
    </div>
  );
}

render(<App />, document.getElementById('root')!);
