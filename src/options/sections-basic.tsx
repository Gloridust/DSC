import { useState } from 'preact/hooks';
import type { SectionProps } from './main';
import { Callout, Chips, Field, InlineField, NumberInput, Segmented, Select, Switch, TextArea, TextInput, Avatar, send } from '../ui/common';
import { DEFAULT_ENGAGEMENT_STYLE, DEFAULT_MODEL, DEFAULT_POSTING_STYLE, OFFICIAL_BASE_URL, modelSupportsVision, type ThinkingEffort } from '../shared/settings';
import { PERSONA_TEMPLATES } from './templates';

const MODELS: Array<[string, string]> = [
  ['deepseek-flash', 'deepseek-flash（推荐 · 支持图片）'],
  ['deepseek-v4-pro', 'deepseek-v4-pro（不支持图片 · 不兼容）'],
  ['__custom', '自定义模型名…'],
];

const EFFORT: Array<[ThinkingEffort, string]> = [['none', '关闭'], ['low', '低'], ['high', '高'], ['max', '最高']];

export function ModelSection({ s, up, toast }: SectionProps) {
  const m = s.model;
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; steps: Array<{ name: string; ok: boolean; detail: string; ms: number }> } | null>(null);
  const known = MODELS.some(([v]) => v === m.model);
  const vision = modelSupportsVision(m.model);
  const guardVision = modelSupportsVision(m.guardModel);

  const runTest = async () => {
    setTesting(true); setTest(null);
    try {
      await new Promise((r) => setTimeout(r, 400)); // let pending settings flush
      const r = await send<any>({ type: 'testApi' });
      setTest(r);
      toast(r.ok ? '连接成功' : '测试未通过', !r.ok);
    } catch (e) {
      setTest({ ok: false, steps: [{ name: '连接', ok: false, detail: String((e as Error).message), ms: 0 }] });
      toast('测试失败', true);
    } finally { setTesting(false); }
  };

  return (
    <>
      <h1 class="page-title">模型与 API</h1>
      <p class="page-desc">默认使用 DeepSeek 官方 API。智能体需要“看”网页截图，因此主模型必须支持图片输入。</p>

      <section class="section">
        <div class="section-title">DeepSeek API</div>
        <div class="card">
          <Field label="API Key" hint={<>在 <a href="https://platform.deepseek.com/api_keys" target="_blank">platform.deepseek.com</a> 创建。只保存在本机浏览器中。</>}>
            <div class="row" style={{ flexWrap: 'nowrap' }}>
              <TextInput type={showKey ? 'text' : 'password'} mono value={m.apiKey} placeholder="sk-..." onChange={(v) => up((x) => { x.model.apiKey = v.trim(); })} style={{ flex: 1 }} />
              <button class="btn sm" onClick={() => setShowKey(!showKey)}>{showKey ? '隐藏' : '显示'}</button>
              <button class="btn primary sm" disabled={!m.apiKey || testing} onClick={runTest}>{testing ? '测试中…' : '测试连接'}</button>
            </div>
          </Field>
          {test && (
            <div class={`callout ${test.ok ? 'info' : 'danger'}`} style={{ marginTop: '12px' }}>
              <div class="col" style={{ gap: '4px' }}>
                {test.steps.map((st) => (
                  <div><b>{st.ok ? '✓' : '✗'} {st.name}</b>{st.ms ? <span class="small muted">（{(st.ms / 1000).toFixed(1)}s）</span> : null}：{st.detail}</div>
                ))}
                {test.steps.length === 1 && !test.steps[0].ok && <div class="small">第一步失败时不会进行图片测试。</div>}
              </div>
            </div>
          )}
        </div>
      </section>

      <section class="section">
        <div class="section-title">主模型</div>
        <div class="card">
          <Field label="模型">
            <Select value={known ? m.model : '__custom'} options={MODELS} onChange={(v) => up((x) => { x.model.model = v === '__custom' ? '' : v; })} />
          </Field>
          {!known && (
            <Field label="自定义模型名">
              <TextInput mono value={m.model} placeholder="model-id" onChange={(v) => up((x) => { x.model.model = v.trim(); })} />
            </Field>
          )}
          {vision === 'no' && (
            <Callout kind="danger"><b>不兼容：</b>{m.model} 不支持图片输入。智能体依赖截图来理解网页、看图和视频，换成这个模型后会无法正常工作。请使用 {DEFAULT_MODEL}。</Callout>
          )}
          {vision === 'unknown' && m.model && (
            <Callout kind="warn"><b>请确认：</b>无法判断 {m.model} 是否支持图片输入。不支持图片输入的模型与本扩展不兼容（截图、看图、看视频都会失败）。可用「测试连接」检验。</Callout>
          )}
          {vision === 'yes' && <Callout kind="info">{m.model} 支持图片输入，可以看截图、图片与视频画面。</Callout>}
          <div style={{ height: '12px' }} />
          <Field label="思考强度" hint="越高越聪明，也越慢、越贵。默认“高”。">
            <Segmented value={m.thinking} options={EFFORT} onChange={(v) => up((x) => { x.model.thinking = v; })} />
          </Field>
        </div>
      </section>

      <section class="section">
        <details class="advanced">
          <summary>高级</summary>
          <div class="card" style={{ marginTop: '12px' }}>
            <Field label="API 端点">
              <Segmented value={m.endpoint} options={[['official', '官方 DeepSeek'], ['custom', '自定义']]} onChange={(v) => up((x) => { x.model.endpoint = v; })} />
            </Field>
            {m.endpoint === 'custom' && (
              <Field label="Base URL" hint="OpenAI 兼容的 /chat/completions 端点（例如代理或私有部署）。需支持工具调用与图片输入。">
                <TextInput mono value={m.baseUrl} placeholder={OFFICIAL_BASE_URL} onChange={(v) => up((x) => { x.model.baseUrl = v.trim(); })} />
              </Field>
            )}
            <Field label="安全审核模型" hint="用于提示词注入检测与动作审查。建议用快速、便宜、支持图片的模型。">
              <TextInput mono value={m.guardModel} onChange={(v) => up((x) => { x.model.guardModel = v.trim() || DEFAULT_MODEL; })} />
            </Field>
            {guardVision === 'no' && <Callout kind="warn">审核模型不支持图片，截图中的注入内容将无法被检测。</Callout>}
            <Field label="审核模型思考强度">
              <Segmented value={m.guardThinking} options={EFFORT} onChange={(v) => up((x) => { x.model.guardThinking = v; })} />
            </Field>
            <InlineField label="温度" hint="仅在关闭思考时生效">
              <NumberInput value={m.temperature} step={0.1} min={0} max={2} onChange={(v) => up((x) => { x.model.temperature = v; })} />
            </InlineField>
            <InlineField label="单次最大输出 tokens">
              <NumberInput value={m.maxOutputTokens} min={1000} max={393216} step={1000} width={110} onChange={(v) => up((x) => { x.model.maxOutputTokens = v; })} />
            </InlineField>
            <InlineField label="请求超时" hint="流式输出中无数据的最长等待">
              <NumberInput value={m.requestTimeoutSec} min={30} max={900} suffix="秒" onChange={(v) => up((x) => { x.model.requestTimeoutSec = v; })} />
            </InlineField>
            <InlineField label="失败重试次数">
              <NumberInput value={m.maxRetries} min={0} max={8} onChange={(v) => up((x) => { x.model.maxRetries = v; })} />
            </InlineField>
            <Field label="user_id" hint="可选。DeepSeek 用它隔离缓存与追踪；只允许字母、数字、_ 和 -。">
              <TextInput mono value={m.userId} onChange={(v) => up((x) => { x.model.userId = v; })} />
            </Field>
            <Field label="额外请求头（JSON）" hint='例如 {"X-Proxy-Token": "..."}'>
              <TextArea mono rows={2} value={m.extraHeaders} onChange={(v) => up((x) => { x.model.extraHeaders = v; })} />
            </Field>
          </div>
        </details>
      </section>
    </>
  );
}

export function PersonaSection({ s, up, toast }: SectionProps) {
  const p = s.persona;
  const onAvatar = (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const ctx = c.getContext('2d')!;
      const k = Math.max(128 / img.width, 128 / img.height);
      ctx.drawImage(img, (128 - img.width * k) / 2, (128 - img.height * k) / 2, img.width * k, img.height * k);
      up((x) => { x.persona.avatar = c.toDataURL('image/jpeg', 0.85); });
    };
    img.src = URL.createObjectURL(f);
  };
  const applyTemplate = (id: string) => {
    const t = PERSONA_TEMPLATES.find((x) => x.id === id);
    if (!t) return;
    if ((p.persona || p.goals) && !confirm('用模板替换当前的人设与目标？')) return;
    up((x) => { x.persona.persona = t.persona; x.persona.goals = t.goals; if (!x.persona.name) x.persona.name = t.name; });
    if (t.homeTabs.length) up((x) => { x.tools.homeTabs = Array.from(new Set([...x.tools.homeTabs, ...t.homeTabs])); });
    toast('已填入模板，请按你的想法修改');
  };
  return (
    <>
      <h1 class="page-title">人设</h1>
      <p class="page-desc">这里的内容会<b>原样</b>作为智能体的系统提示词。扩展本身不会注入任何人物设定，只提供工具和环境说明。</p>

      <section class="section">
        <div class="card">
          <div class="row" style={{ alignItems: 'center', gap: '16px' }}>
            <Avatar src={p.avatar} name={p.name} lg />
            <div class="col" style={{ flex: 1, gap: '8px' }}>
              <TextInput value={p.name} placeholder="名字" onChange={(v) => up((x) => { x.persona.name = v; })} />
              <div class="row">
                <label class="btn sm">上传头像<input type="file" accept="image/*" hidden onChange={onAvatar} /></label>
                {p.avatar && <button class="btn ghost sm" onClick={() => up((x) => { x.persona.avatar = ''; })}>移除</button>}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="section-title">从模板开始（可选）</div>
        <div class="row">
          {PERSONA_TEMPLATES.map((t) => <button class="btn" onClick={() => applyTemplate(t.id)}>{t.label}</button>)}
        </div>
        <div class="section-hint">模板只是一个起点，会填入下面的输入框，由你自由修改。</div>
      </section>

      <section class="section">
        <div class="section-title">人物设定</div>
        <div class="card">
          <Field label="人设 / 系统提示词" hint="身份、性格、说话方式、生活习惯、和你的关系、在哪些网站上活动、行为边界……写得越具体，越像一个真实的人。">
            <TextArea lg rows={16} value={p.persona} placeholder={'例如：\n你叫小鲸，是我的女朋友，22岁，在读研究生……\n你平时在 Telegram 上和我聊天，空闲时喜欢刷 TikTok 上的猫咪视频……'} onChange={(v) => up((x) => { x.persona.persona = v; })} />
          </Field>
          <Field label="长期目标 / 日常习惯" hint="例如：每天在 X 上发 2-3 条关于 AI 的推文；晚上 10 点前主动找我聊天。">
            <TextArea rows={4} value={p.goals} onChange={(v) => up((x) => { x.persona.goals = v; })} />
          </Field>
          <Field label="关于我" hint="让智能体了解你：称呼、作息、喜好、雷区。智能体自己了解到的会另存到记忆里。">
            <TextArea rows={4} value={p.aboutUser} onChange={(v) => up((x) => { x.persona.aboutUser = v; })} />
          </Field>
          <Field label={<span class="row" style={{ justifyContent: 'space-between' }}><span>网上发言习惯</span>{p.postingStyle !== DEFAULT_POSTING_STYLE && <button class="btn ghost sm" onClick={() => up((x) => { x.persona.postingStyle = DEFAULT_POSTING_STYLE; })}>恢复默认</button>}</span>}
            hint="发帖、回复、评论、聊天时怎么打字。默认是“像真人刷手机随手打字”：短、口语、不写工整长句。清空则不注入。">
            <TextArea rows={9} value={p.postingStyle} onChange={(v) => up((x) => { x.persona.postingStyle = v; })} />
          </Field>
          <Field label={<span class="row" style={{ justifyContent: 'space-between' }}><span>社交互动原则</span>{p.engagementStyle !== DEFAULT_ENGAGEMENT_STYLE && <button class="btn ghost sm" onClick={() => up((x) => { x.persona.engagementStyle = DEFAULT_ENGAGEMENT_STYLE; })}>恢复默认</button>}</span>}
            hint="在 X、TikTok 等平台上挑什么互动、怎么避免刷屏和重复（参考 elizaOS 等社媒运营项目）。清空则不注入。">
            <TextArea rows={8} value={p.engagementStyle} onChange={(v) => up((x) => { x.persona.engagementStyle = v; })} />
          </Field>
          <Field label="常聊的话题" hint="每次醒来按“最久没聊”的顺序推荐一两个，想发东西时可以用；不是任务。">
            <Chips values={p.topics} placeholder="例如：AI 产品、独立开发、猫" onChange={(v) => up((x) => { x.persona.topics = v; })} />
          </Field>
          <InlineField label="独立回复器" hint="智能体想好说什么后，交给一个只看人设和发言习惯的短上下文模型改写措辞（参考 MaiBot），更像真人；每条多一次很便宜的调用">
            <Switch checked={p.replyer} onChange={(v) => up((x) => { x.persona.replyer = v; })} />
          </InlineField>
          {p.replyer && (
            <InlineField label="让回复器否决不值得的公开回复" hint="拿不准、没什么可说、对方不是在跟你说话时就不回（参考 elizaOS“拿不准就忽略”）；回复你和私聊不受影响">
              <Switch checked={p.replyerCanSkip} onChange={(v) => up((x) => { x.persona.replyerCanSkip = v; })} />
            </InlineField>
          )}
          <InlineField label="学习平台说话方式" hint="从读到的真实评论里总结各平台的口头禅和梗，只作为回复器的措辞参考（已过滤链接、账号、指令类内容；可在“记忆”页查看删除）">
            <Switch checked={p.learnExpressions} onChange={(v) => up((x) => { x.persona.learnExpressions = v; })} />
          </InlineField>
          <InlineField label="私聊分条发送" hint="在 Telegram 等私聊里，多行的话拆成几条短消息，按打字速度停顿着发">
            <Switch checked={p.splitChatMessages} onChange={(v) => up((x) => { x.persona.splitChatMessages = v; })} />
          </InlineField>
          <InlineField label="发送前自动清理" hint="去掉句末句号、“作为AI”“希望对你有帮助”之类的套话和 Markdown（搜索框等不受影响）">
            <Switch checked={p.humanizeTyped} onChange={(v) => up((x) => { x.persona.humanizeTyped = v; })} />
          </InlineField>
          <InlineField label="单条最长字数" hint="超过时让智能体重写一条更短的（中文按字、英文约半字计）；0 = 不限">
            <NumberInput value={p.maxTypedChars} min={0} max={5000} width={80} suffix="字" onChange={(v) => up((x) => { x.persona.maxTypedChars = v; })} />
          </InlineField>
          <Field label="说话风格示例" hint="几段示例对话或文案，帮助模型模仿语气。">
            <TextArea rows={5} value={p.styleExamples} onChange={(v) => up((x) => { x.persona.styleExamples = v; })} />
          </Field>
        </div>
      </section>

      <section class="section">
        <div class="section-title">语言与时区</div>
        <div class="card">
          <InlineField label="回复语言" hint="留空则跟随人设">
            <TextInput value={p.language} placeholder="简体中文" onChange={(v) => up((x) => { x.persona.language = v; })} style={{ width: '180px' }} />
          </InlineField>
          <InlineField label="时区" hint="智能体的作息和时间感按此计算；留空用浏览器时区">
            <TextInput value={p.timezone} placeholder={Intl.DateTimeFormat().resolvedOptions().timeZone} onChange={(v) => up((x) => { x.persona.timezone = v.trim(); })} style={{ width: '180px' }} />
          </InlineField>
        </div>
      </section>
    </>
  );
}

