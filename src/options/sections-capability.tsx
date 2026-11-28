import { useState } from 'preact/hooks';
import type { SectionProps } from './main';
import { Callout, Chips, Field, InlineField, NumberInput, Segmented, Select, Switch, TextArea, TextInput, Icon } from '../ui/common';
import type { SiteSkill, ToolPolicy } from '../shared/settings';
import { mergeSkills } from '../shared/skills';
import { BUILTIN_SKILLS } from '../shared/skills-builtin';
import { ALL_TOOLS, DEFAULT_POLICY } from '../background/tools';

export function SitesSection({ s, up }: SectionProps) {
  const skills = mergeSkills(s);
  const [open, setOpen] = useState<string | null>(null);
  const saveSkill = (sk: SiteSkill) => up((x) => {
    const i = x.skills.findIndex((k) => k.id === sk.id);
    if (i >= 0) x.skills[i] = sk; else x.skills.push(sk);
  });
  const removeSkill = (sk: SiteSkill) => up((x) => {
    x.skills = x.skills.filter((k) => k.id !== sk.id);
    if (sk.builtin) x.skills.push({ ...BUILTIN_SKILLS.find((b) => b.id === sk.id)!, enabled: false });
  });
  return (
    <>
      <h1 class="page-title">网站与技能</h1>
      <p class="page-desc">智能体在哪些网站活动、每次醒来先打开哪些页面，以及操作各个网站的“技能”（操作说明）。请先在这个浏览器里登录好需要的账号。</p>

      <section class="section">
        <div class="section-title">常驻页面</div>
        <div class="card">
          <Field label="每次活动开始时确保打开" hint="例如 Telegram、X 首页。已打开则不会重复打开。">
            <Chips values={s.tools.homeTabs} placeholder="https://web.telegram.org/k/" onChange={(v) => up((x) => { x.tools.homeTabs = v; })} />
          </Field>
        </div>
      </section>

      <section class="section">
        <div class="section-title">访问范围</div>
        <div class="card">
          <Field label="允许的域名" hint="留空表示允许所有网站（禁止列表除外）。填写后智能体只能访问这些域名及其子域名。">
            <Chips values={s.tools.allowedDomains} placeholder="x.com" onChange={(v) => up((x) => { x.tools.allowedDomains = v; })} />
          </Field>
          <Field label="禁止的域名" hint="例如网银、支付、邮箱、公司内网。">
            <Chips values={s.tools.blockedDomains} placeholder="alipay.com" onChange={(v) => up((x) => { x.tools.blockedDomains = v; })} />
          </Field>
        </div>
      </section>

      <section class="section">
        <div class="toolbar"><div class="section-title" style={{ margin: 0 }}>站点技能</div><span class="spacer" />
          <button class="btn sm" onClick={() => { const sk: SiteSkill = { id: 'sk' + Date.now().toString(36), enabled: true, name: '新技能', domains: [], content: '# 操作指南\n' }; saveSkill(sk); setOpen(sk.id); }}><Icon name="plus" />新建技能</button>
        </div>
        <div class="section-hint">技能只写“怎么操作这个网站”。系统提示里只列出技能名称，智能体进入对应网站时会自己读取全文。</div>
        <div class="list" style={{ marginTop: '10px' }}>
          {skills.map((sk) => (
            <div class="list-item" style={{ display: 'block' }}>
              <div class="row" style={{ flexWrap: 'nowrap' }}>
                <Switch checked={sk.enabled} onChange={(v) => saveSkill({ ...sk, enabled: v })} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{sk.name} {sk.builtin && <span class="badge muted">内置</span>}</div>
                  <div class="small muted">{sk.domains.join(', ') || '未设置域名'}</div>
                </div>
                <button class="btn ghost sm" onClick={() => setOpen(open === sk.id ? null : sk.id)}>{open === sk.id ? '收起' : '编辑'}</button>
              </div>
              {open === sk.id && (
                <div class="col" style={{ gap: '10px', marginTop: '10px' }}>
                  <TextInput value={sk.name} onChange={(v) => saveSkill({ ...sk, name: v })} />
                  <Chips values={sk.domains} placeholder="example.com" onChange={(v) => saveSkill({ ...sk, domains: v })} />
                  <TextArea mono rows={12} value={sk.content} onChange={(v) => saveSkill({ ...sk, content: v })} />
                  <div class="row">
                    {sk.builtin && <button class="btn sm" onClick={() => up((x) => { x.skills = x.skills.filter((k) => k.id !== sk.id); })}>恢复默认</button>}
                    <span class="spacer" />
                    <button class="btn sm danger" onClick={() => removeSkill(sk)}>{sk.builtin ? '停用' : '删除'}</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

const GROUP_LABEL: Record<string, string> = { browser: '浏览器', files: '文件', memory: '记忆', knowledge: '知识库', system: '系统' };
const POLICY_OPTS: Array<[ToolPolicy, string]> = [['auto', '自动'], ['review', '审查'], ['ask', '询问我'], ['off', '禁用']];

export function ToolsSection({ s, up }: SectionProps) {
  const groups = Array.from(new Set(ALL_TOOLS.map((t) => t.group)));
  return (
    <>
      <h1 class="page-title">工具与权限</h1>
      <p class="page-desc">每个工具的执行策略：<b>自动</b> 直接执行；<b>审查</b> 先由安全审核模型判断（拿不准再问你）；<b>询问我</b> 每次都在侧边栏请你确认；<b>禁用</b> 智能体看不到这个工具。</p>
      {groups.map((g) => (
        <section class="section">
          <div class="section-title">{GROUP_LABEL[g] ?? g}</div>
          <div class="card">
            {ALL_TOOLS.filter((t) => t.group === g).map((t) => {
              const def = DEFAULT_POLICY[t.risk];
              const cur = s.tools.policies[t.name] ?? def;
              return (
                <InlineField label={<>{t.label} <span class="mono small muted">{t.name}</span></>} hint={t.description.slice(0, 70) + (t.description.length > 70 ? '…' : '')}>
                  <Select value={cur} options={POLICY_OPTS.map(([v, l]) => [v, v === def ? `${l}（默认）` : l] as [ToolPolicy, string])}
                    onChange={(v) => up((x) => { if (v === def) delete x.tools.policies[t.name]; else x.tools.policies[t.name] = v; })} />
                </InlineField>
              );
            })}
          </div>
        </section>
      ))}

      <section class="section">
        <div class="section-title">浏览器能力</div>
        <div class="card">
          <InlineField label="允许执行 JavaScript" hint="run_js 工具。能力很强，也更危险。">
            <Switch checked={s.tools.allowJavascript} onChange={(v) => up((x) => { x.tools.allowJavascript = v; })} />
          </InlineField>
          <InlineField label="每次操作后自动截图" hint="更准确，但更费 token">
            <Switch checked={s.tools.autoScreenshot} onChange={(v) => up((x) => { x.tools.autoScreenshot = v; })} />
          </InlineField>
          <InlineField label="截图质量" hint="JPEG 1-100">
            <NumberInput value={s.tools.screenshotQuality} min={20} max={95} onChange={(v) => up((x) => { x.tools.screenshotQuality = v; })} />
          </InlineField>
          <InlineField label="截图最大宽度">
            <NumberInput value={s.tools.screenshotMaxWidth} min={480} max={2400} step={80} suffix="px" onChange={(v) => up((x) => { x.tools.screenshotMaxWidth = v; })} />
          </InlineField>
          <InlineField label="上下文中保留的图片数" hint="上下文快满需要压缩时，只保留最近这么多张截图（平时不删，以免击穿缓存）">
            <NumberInput value={s.tools.keepImages} min={1} max={20} onChange={(v) => up((x) => { x.tools.keepImages = v; })} />
          </InlineField>
          <InlineField label="自动处理“离开网站？”弹窗" hint="智能体离开页面时浏览器弹出的确认框，自动选择离开（未发送的草稿会丢失）">
            <Switch checked={s.tools.autoLeaveDialogs} onChange={(v) => up((x) => { x.tools.autoLeaveDialogs = v; })} />
          </InlineField>
          <InlineField label="自动关闭网页提示框（alert）" hint="内容会告诉智能体；确认框（confirm）和输入框（prompt）始终交给智能体判断">
            <Switch checked={s.tools.autoAlertDialogs} onChange={(v) => up((x) => { x.tools.autoAlertDialogs = v; })} />
          </InlineField>
          <InlineField label="上下文中保留的页面快照数" hint="上下文快满需要压缩时，更早的读页结果只留一行摘要（平时不删，以免击穿缓存）">
            <NumberInput value={s.tools.keepSnapshots} min={1} max={30} onChange={(v) => up((x) => { x.tools.keepSnapshots = v; })} />
          </InlineField>
          <InlineField label="允许发送桌面通知">
            <Switch checked={s.tools.allowNotifications} onChange={(v) => up((x) => { x.tools.allowNotifications = v; })} />
          </InlineField>
        </div>
        <div class="section-hint">提示：操作网页时 Chrome 会显示“已开始调试此浏览器”的提示条。在专用 Profile 中可用启动参数 <span class="mono">--silent-debugger-extension-api</span> 隐藏。</div>
      </section>
    </>
  );
}

export function SafetySection({ s, up }: SectionProps) {
  const sf = s.safety;
  return (
    <>
      <h1 class="page-title">安全审核</h1>
      <p class="page-desc">智能体会读到大量陌生网页。安全审核用一个独立的模型调用，检查网页内容里有没有企图操控智能体的“提示词注入”，并在执行敏感动作前审查它是否符合你的意愿。审批只能由你在扩展界面中点击完成，网页内容、记忆和人设都无法代替你批准。</p>

      <section class="section">
        <div class="section-title">内容审查（防提示词注入）</div>
        <div class="card">
          <InlineField label="启用内容审查" hint="网页文字、截图、图片、保存的网页文件">
            <Switch checked={sf.contentGuard} onChange={(v) => up((x) => { x.safety.contentGuard = v; })} />
          </InlineField>
          <InlineField label="审查范围">
            <Segmented value={sf.contentGuardMode} options={[['always', '所有外部内容'], ['suspicious', '仅可疑内容']]} onChange={(v) => up((x) => { x.safety.contentGuardMode = v; })} />
          </InlineField>
          <InlineField label="同时审查截图与图片" hint="可发现藏在图片里的文字指令">
            <Switch checked={sf.guardImages} onChange={(v) => up((x) => { x.safety.guardImages = v; })} />
          </InlineField>
          <InlineField label="启发式预筛选" hint="本地关键词规则，零成本">
            <Switch checked={sf.heuristics} onChange={(v) => up((x) => { x.safety.heuristics = v; })} />
          </InlineField>
          <InlineField label="最短审查长度" hint="短于此字数的文字结果跳过模型审查">
            <NumberInput value={sf.guardMinChars} min={0} max={5000} suffix="字" onChange={(v) => up((x) => { x.safety.guardMinChars = v; })} />
          </InlineField>
          <InlineField label="发现注入时">
            <Select value={sf.onInjection} options={[['redact', '屏蔽可疑片段并警告'], ['block-tool', '整段内容丢弃'], ['pause', '停止活动并通知我']]} onChange={(v) => up((x) => { x.safety.onInjection = v; })} />
          </InlineField>
        </div>
        {!sf.contentGuard && <Callout kind="danger">关闭内容审查后，恶意网页可能诱导智能体执行危险操作。</Callout>}
      </section>

      <section class="section">
        <div class="section-title">动作审查</div>
        <div class="card">
          <InlineField label="启用动作审查" hint="对“审查”策略的工具（点击、输入、按键、上传…）">
            <Switch checked={sf.actionReview} onChange={(v) => up((x) => { x.safety.actionReview = v; })} />
          </InlineField>
          <InlineField label="普通点击快速放行" hint="目标不含“发送/购买/删除/关注…”等敏感词的点击不调用审查模型">
            <Switch checked={sf.fastPathClicks} onChange={(v) => up((x) => { x.safety.fastPathClicks = v; })} />
          </InlineField>
          <Field label="安全规则" hint="审查员和智能体都会看到。用自然语言写，一行一条。">
            <TextArea rows={7} value={sf.rules} onChange={(v) => up((x) => { x.safety.rules = v; })} />
          </Field>
        </div>
      </section>

      <section class="section">
        <div class="section-title">人工确认</div>
        <div class="card">
          <InlineField label="等待确认的时长">
            <NumberInput value={sf.approvalTimeoutMin} min={1} max={720} suffix="分钟" onChange={(v) => up((x) => { x.safety.approvalTimeoutMin = v; })} />
          </InlineField>
          <InlineField label="超时后">
            <Segmented value={sf.onApprovalTimeout} options={[['deny', '拒绝'], ['allow', '允许']]} onChange={(v) => up((x) => { x.safety.onApprovalTimeout = v; })} />
          </InlineField>
          <InlineField label="连续被拒绝几次后停止活动" hint="0 = 不停止">
            <NumberInput value={sf.pauseAfterBlocks} min={0} max={20} onChange={(v) => up((x) => { x.safety.pauseAfterBlocks = v; })} />
          </InlineField>
        </div>
        {sf.onApprovalTimeout === 'allow' && <Callout kind="warn">超时自动允许意味着你不在时敏感操作也会被执行。</Callout>}
      </section>
    </>
  );
}
