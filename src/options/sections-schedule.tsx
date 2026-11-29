import type { SectionProps } from './main';
import { Callout, Chips, Field, InlineField, NumberInput, Segmented, Select, Switch, TextArea, TextInput, Icon, send } from '../ui/common';
import { INITIATIVE_TIERS, newBlock, type InitiativeTier, type Routine, type ScheduleBlock, type SocialAction, type TitleTrigger } from '../shared/settings';

const SOCIAL_NAMES: Record<SocialAction, string> = { follow: '关注别人', reply: '公开回复 / 评论', post: '发帖', like: '点赞', chat: '私聊消息（Telegram、私信）' };
import { hmToMin } from '../shared/text';

const DAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const id = () => Math.random().toString(36).slice(2, 9);

function DayPicker({ days, onChange }: { days: number[]; onChange: (d: number[]) => void }) {
  return (
    <div class="chips">
      {DAY_ORDER.map((d) => {
        const on = days.includes(d);
        return (
          <button type="button" class="chip" style={on ? { background: 'var(--accent)', color: 'var(--on-accent)' } : undefined}
            onClick={() => onChange(on ? days.filter((x) => x !== d) : [...days, d].sort())}>周{DAY_NAMES[d]}</button>
        );
      })}
      <button type="button" class="chip" onClick={() => onChange([1, 2, 3, 4, 5])}>工作日</button>
      <button type="button" class="chip" onClick={() => onChange([0, 6])}>周末</button>
      <button type="button" class="chip" onClick={() => onChange([0, 1, 2, 3, 4, 5, 6])}>每天</button>
    </div>
  );
}

/** 24h timeline per weekday, showing core time, start float and flexible end window */
function Timeline({ blocks }: { blocks: ScheduleBlock[] }) {
  const pct = (m: number) => `${(Math.max(0, Math.min(1440, m)) / 1440) * 100}%`;
  const seg = (from: number, to: number, style: Record<string, string>, title: string) => {
    const parts: Array<[number, number]> = [];
    if (to <= 1440) parts.push([from, to]);
    else { parts.push([from, 1440]); parts.push([0, to - 1440]); }
    return parts.map(([a, b]) => <div title={title} style={{ position: 'absolute', top: '3px', bottom: '3px', left: pct(a), width: `calc(${pct(b)} - ${pct(a)})`, borderRadius: '5px', ...style }} />);
  };
  return (
    <div class="card" style={{ padding: '12px 16px' }}>
      <div class="row small muted" style={{ justifyContent: 'space-between', paddingLeft: '36px', marginBottom: '4px' }}>
        {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => <span style={{ width: 0 }}>{h}</span>)}
      </div>
      {DAY_ORDER.map((d) => (
        <div class="row" style={{ flexWrap: 'nowrap', alignItems: 'center', gap: '8px', height: '26px' }}>
          <span class="small muted" style={{ width: '28px' }}>周{DAY_NAMES[d]}</span>
          <div style={{ position: 'relative', flex: 1, height: '22px', background: 'var(--fill)', borderRadius: '6px' }}>
            {blocks.filter((b) => b.enabled && b.days.includes(d)).map((b) => {
              const s = hmToMin(b.start);
              let e = b.end === '24:00' ? 1440 : hmToMin(b.end);
              if (e <= s) e += 1440;
              return (
                <>
                  {seg(s + b.startFloat[0], s + b.startFloat[1], { background: 'var(--accent-soft)' }, `${b.name} 开始浮动`)}
                  {seg(s, e, { background: 'var(--accent)', opacity: '0.85' }, `${b.name} ${b.start}–${b.end}`)}
                  {seg(e + Math.min(0, b.endFloat[0]), e + Math.max(0, b.endFloat[1]), { background: 'var(--accent-soft-2)', outline: '1px dashed var(--accent)' }, `${b.name} 弹性收尾`)}
                </>
              );
            })}
          </div>
        </div>
      ))}
      <div class="row small muted" style={{ marginTop: '8px', gap: '14px' }}>
        <span><span style={{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '3px', background: 'var(--accent)' }} /> 时段</span>
        <span><span style={{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '3px', background: 'var(--accent-soft)' }} /> 开始浮动</span>
        <span><span style={{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '3px', background: 'var(--accent-soft-2)', outline: '1px dashed var(--accent)' }} /> 弹性收尾（智能体可自行决定提前结束）</span>
      </div>
    </div>
  );
}

function BlockEditor({ b, onChange, onRemove }: { b: ScheduleBlock; onChange: (fn: (b: ScheduleBlock) => void) => void; onRemove: () => void }) {
  const fmtShift = (m: number) => (m >= 0 ? `+${m}` : `${m}`);
  const endBase = b.end === '24:00' ? 1440 : hmToMin(b.end);
  const hm = (m: number) => { const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  return (
    <div class="card">
      <div class="row" style={{ flexWrap: 'nowrap' }}>
        <Switch checked={b.enabled} onChange={(v) => onChange((x) => { x.enabled = v; })} />
        <TextInput value={b.name} placeholder="时段名称，如“刷推”" onChange={(v) => onChange((x) => { x.name = v; })} style={{ flex: 1, fontWeight: 600 }} />
        <button class="btn icon ghost danger" title="删除时段" onClick={onRemove}><Icon name="trash" /></button>
      </div>
      <div style={{ height: '12px' }} />
      <Field label="星期"><DayPicker days={b.days} onChange={(d) => onChange((x) => { x.days = d; })} /></Field>
      <div class="grid-2">
        <Field label="开始" hint={`实际开始时间每天在 ${hm(hmToMin(b.start) + b.startFloat[0])}–${hm(hmToMin(b.start) + b.startFloat[1])} 之间随机`}>
          <div class="time-range">
            <input class="input" type="time" value={b.start} onChange={(e) => onChange((x) => { x.start = (e.target as HTMLInputElement).value || '09:00'; })} />
            <span class="small muted">浮动</span>
            <NumberInput value={b.startFloat[0]} width={64} min={-240} max={0} onChange={(v) => onChange((x) => { x.startFloat = [v, x.startFloat[1]]; })} />
            <span class="small muted">至</span>
            <NumberInput value={b.startFloat[1]} width={64} min={0} max={240} suffix="分" onChange={(v) => onChange((x) => { x.startFloat = [x.startFloat[0], v]; })} />
          </div>
        </Field>
        <Field label="结束" hint={`${hm(endBase + Math.min(0, b.endFloat[0]))} 起进入弹性收尾，智能体可自行决定是否提前结束；最晚 ${hm(endBase + Math.max(0, b.endFloat[1]))}`}>
          <div class="time-range">
            <input class="input" type="time" value={b.end === '24:00' ? '00:00' : b.end} onChange={(e) => onChange((x) => { const v = (e.target as HTMLInputElement).value || '23:00'; x.end = v === '00:00' ? '24:00' : v; })} />
            <span class="small muted">浮动</span>
            <NumberInput value={b.endFloat[0]} width={64} min={-240} max={0} onChange={(v) => onChange((x) => { x.endFloat = [v, x.endFloat[1]]; })} />
            <span class="small muted">至</span>
            <NumberInput value={b.endFloat[1]} width={64} min={0} max={240} suffix="分" onChange={(v) => onChange((x) => { x.endFloat = [x.endFloat[0], v]; })} />
          </div>
        </Field>
      </div>
      <Field label="这个时段做什么" hint="会在这个时段的每次活动中告诉智能体。留空则按人设自由活动。">
        <TextArea rows={2} value={b.activity} placeholder="例如：刷推，看看有没有值得转发或评论的内容，有想法就发一条" onChange={(v) => onChange((x) => { x.activity = v; })} />
      </Field>
      <details class="advanced">
        <summary>更多（激活频率、打开网页）</summary>
        <div style={{ paddingTop: '8px' }}>
          <InlineField label="本时段激活间隔" hint="0 表示使用全局设置">
            <span class="row" style={{ flexWrap: 'nowrap' }}>
              <NumberInput value={b.intervalMinMin} min={0} max={720} width={70} onChange={(v) => onChange((x) => { x.intervalMinMin = v; })} />
              <span class="muted">–</span>
              <NumberInput value={b.intervalMaxMin} min={0} max={720} width={70} suffix="分钟" onChange={(v) => onChange((x) => { x.intervalMaxMin = v; })} />
            </span>
          </InlineField>
          <Field label="时段开始时打开的网页">
            <Chips values={b.homeTabs} placeholder="https://x.com/home" onChange={(v) => onChange((x) => { x.homeTabs = v; })} />
          </Field>
        </div>
      </details>
      <div class="small muted" style={{ marginTop: '6px' }}>{fmtShift(b.startFloat[0])}/{fmtShift(b.startFloat[1])} 分钟开始浮动 · {fmtShift(b.endFloat[0])}/{fmtShift(b.endFloat[1])} 分钟结束浮动</div>
    </div>
  );
}

export function ScheduleSection({ s, up }: SectionProps) {
  const sc = s.schedule;
  const upBlock = (i: number) => (fn: (b: ScheduleBlock) => void) => up((x) => fn(x.schedule.blocks[i]));
  const upRoutine = (i: number) => (fn: (r: Routine) => void) => up((x) => fn(x.schedule.routines[i]));
  const upTrigger = (i: number) => (fn: (r: TitleTrigger) => void) => up((x) => fn(x.schedule.triggers[i]));
  return (
    <>
      <h1 class="page-title">作息安排</h1>
      <p class="page-desc">智能体只在作息时段内自动醒来活动，时段外休息。每个时段的开始与结束都可以浮动，让它更像真人；在弹性收尾期内，它可以根据当天情况自己决定早点结束（比如没刷到有意思的内容、也没人找它聊天）。</p>

      <section class="section">
        <div class="card">
          <InlineField label="启用自动作息" hint="关闭后只会在你发消息或手动唤醒时活动">
            <Switch checked={sc.enabled} onChange={(v) => up((x) => { x.schedule.enabled = v; })} />
          </InlineField>
        </div>
      </section>

      <section class="section">
        <div class="section-title">一周概览</div>
        <Timeline blocks={sc.blocks} />
        {!sc.blocks.some((b) => b.enabled) && <Callout kind="warn">没有启用任何时段：智能体会全天按激活间隔醒来。</Callout>}
      </section>

      <section class="section">
        <div class="toolbar"><div class="section-title" style={{ margin: 0 }}>时段</div><span class="spacer" /><button class="btn sm" onClick={() => up((x) => { x.schedule.blocks.push(newBlock({ name: '新时段', start: '20:00', end: '23:00', endFloat: [-30, 60] })); })}><Icon name="plus" />添加时段</button></div>
        <div class="col" style={{ gap: '12px', marginTop: '10px' }}>
          {sc.blocks.map((b, i) => <BlockEditor b={b} onChange={upBlock(i)} onRemove={() => up((x) => { x.schedule.blocks.splice(i, 1); })} />)}
        </div>
      </section>

      <section class="section">
        <div class="section-title">激活频率</div>
        <div class="card">
          <InlineField label="时段内的激活间隔" hint="每次活动结束后，随机间隔这么久再醒来">
            <span class="row" style={{ flexWrap: 'nowrap' }}>
              <NumberInput value={sc.intervalMinMin} min={3} max={720} width={70} onChange={(v) => up((x) => { x.schedule.intervalMinMin = v; })} />
              <span class="muted">–</span>
              <NumberInput value={sc.intervalMaxMin} min={3} max={1440} width={70} suffix="分钟" onChange={(v) => up((x) => { x.schedule.intervalMaxMin = v; })} />
            </span>
          </InlineField>
          <InlineField label="允许智能体自己安排下次醒来" hint="例如“等她回复，10 分钟后再看看”">
            <Switch checked={sc.allowSelfSchedule} onChange={(v) => up((x) => { x.schedule.allowSelfSchedule = v; })} />
          </InlineField>
          {sc.allowSelfSchedule && (
            <>
              <InlineField label="自定唤醒的最短间隔">
                <NumberInput value={sc.selfWakeMinMin} min={1} max={240} suffix="分钟" onChange={(v) => up((x) => { x.schedule.selfWakeMinMin = v; })} />
              </InlineField>
              <InlineField label="允许把唤醒安排在休息时间">
                <Switch checked={sc.selfWakeWhileAsleep} onChange={(v) => up((x) => { x.schedule.selfWakeWhileAsleep = v; })} />
              </InlineField>
            </>
          )}
          <InlineField label="我发消息时立即叫醒" hint="即使在休息时间">
            <Switch checked={sc.wakeOnUserChat} onChange={(v) => up((x) => { x.schedule.wakeOnUserChat = v; })} />
          </InlineField>
        </div>
      </section>

      <section class="section">
        <div class="section-title">互动节奏</div>
        <div class="card">
          <InlineField label="主动找我聊天" hint="没人找它时，它自己发起聊天的频率；回复你的消息永远不受限制">
            <Select value={s.social.initiative} options={(Object.keys(INITIATIVE_TIERS) as InitiativeTier[]).map((k) => [k, INITIATIVE_TIERS[k].label] as [InitiativeTier, string])} onChange={(v) => up((x) => { x.social.initiative = v; })} />
          </InlineField>
          <InlineField label="免打扰时间" hint="这段时间不主动发消息；两个时间相同表示关闭">
            <span class="row" style={{ flexWrap: 'nowrap' }}>
              <input class="input" type="time" style={{ width: '110px' }} value={s.social.quietStart} onChange={(e) => up((x) => { x.social.quietStart = (e.target as HTMLInputElement).value; })} />
              <span class="muted">–</span>
              <input class="input" type="time" style={{ width: '110px' }} value={s.social.quietEnd} onChange={(e) => up((x) => { x.social.quietEnd = (e.target as HTMLInputElement).value; })} />
            </span>
          </InlineField>
          <InlineField label="限制关注、回复、发帖、点赞的频率" hint="超出上限的动作会被直接拦下；智能体每次醒来也会看到今天还剩多少">
            <Switch checked={s.social.enabled} onChange={(v) => up((x) => { x.social.enabled = v; })} />
          </InlineField>
          {s.social.enabled && (['follow', 'reply', 'post', 'like', 'chat'] as SocialAction[]).map((a) => (
            <InlineField label={SOCIAL_NAMES[a]} hint="每小时 / 每天最多几次，以及两次之间至少隔多久；0 = 不限">
              <span class="row" style={{ flexWrap: 'nowrap' }}>
                <NumberInput value={s.social.limits[a].perHour} min={0} max={200} width={60} suffix="/时" onChange={(v) => up((x) => { x.social.limits[a].perHour = v; })} />
                <NumberInput value={s.social.limits[a].perDay} min={0} max={2000} width={66} suffix="/天" onChange={(v) => up((x) => { x.social.limits[a].perDay = v; })} />
                <NumberInput value={s.social.minGapMin[a]} min={0} max={1440} width={60} suffix="分钟间隔" onChange={(v) => up((x) => { x.social.minGapMin[a] = v; })} />
              </span>
            </InlineField>
          ))}
        </div>
      </section>

      <section class="section">
        <div class="section-title">操作节奏</div>
        <div class="card">
          <InlineField label="每步之间停顿" hint="每次思考/操作之后随机等一会儿再做下一步，像真人的操作速度；你发消息时不等待">
            <span class="row" style={{ flexWrap: 'nowrap' }}>
              <NumberInput value={sc.stepDelayMinSec} min={0} max={600} width={64} onChange={(v) => up((x) => { x.schedule.stepDelayMinSec = v; })} />
              <span class="muted">–</span>
              <NumberInput value={sc.stepDelayMaxSec} min={0} max={1800} width={64} suffix="秒" onChange={(v) => up((x) => { x.schedule.stepDelayMaxSec = v; })} />
            </span>
          </InlineField>
          <InlineField label="模拟阅读时间" hint="刚读完一大段网页时，按每秒约 30 字多停一会儿（上限为最长停顿的 2 倍）">
            <Switch checked={sc.readingTime} onChange={(v) => up((x) => { x.schedule.readingTime = v; })} />
          </InlineField>
          <PaceEstimate min={sc.stepDelayMinSec} max={sc.stepDelayMaxSec} reading={sc.readingTime} />
        </div>
      </section>

      <section class="section">
        <div class="section-title">单次活动</div>
        <div class="card">
          <InlineField label="最多步数" hint="一步 = 一次模型调用；0 = 不限">
            <NumberInput value={sc.maxStepsPerActivation} min={0} max={2000} onChange={(v) => up((x) => { x.schedule.maxStepsPerActivation = v; })} />
          </InlineField>
          <InlineField label="最长时长" hint="0 = 不限：例行活动最晚到时段的硬截止，其他情况最长 2 小时">
            <NumberInput value={sc.maxMinutesPerActivation} min={0} max={600} suffix="分钟" onChange={(v) => up((x) => { x.schedule.maxMinutesPerActivation = v; })} />
          </InlineField>
          <InlineField label="工作区" hint="智能体在哪里打开网页。推荐“独立窗口”：标签组模式下智能体的标签页是你窗口里的后台标签，浏览器几乎不渲染，截图和看视频会变慢甚至失败">
            <Segmented value={sc.workspace} options={[['window', '独立窗口'], ['group', '当前窗口的标签组']]} onChange={(v) => up((x) => { x.schedule.workspace = v; })} />
          </InlineField>
          {sc.workspace === 'window' && (
            <InlineField label="窗口在后台打开" hint="不抢焦点；请不要最小化该窗口，否则截图可能失败">
              <Switch checked={sc.backgroundWindow} onChange={(v) => up((x) => { x.schedule.backgroundWindow = v; })} />
            </InlineField>
          )}
          <InlineField label="活动结束后">
            <Segmented value={sc.tabPolicy} options={[['keep', '保留标签页'], ['close-new', '关闭非主页标签']]} onChange={(v) => up((x) => { x.schedule.tabPolicy = v; })} />
          </InlineField>
        </div>
      </section>

      <section class="section">
        <div class="toolbar"><div class="section-title" style={{ margin: 0 }}>定时日程</div><span class="spacer" />
          <button class="btn sm" onClick={() => up((x) => { x.schedule.routines.push({ id: id(), enabled: true, name: '早安', days: [0, 1, 2, 3, 4, 5, 6], time: '08:00', jitterMin: 10, prompt: '' }); })}><Icon name="plus" />添加日程</button>
        </div>
        <div class="section-hint">在固定时间叫醒智能体做某件事，例如“每天 8 点给我发早安”。</div>
        <div class="col" style={{ gap: '12px', marginTop: '10px' }}>
          {sc.routines.map((r, i) => (
            <div class="card">
              <div class="row" style={{ flexWrap: 'nowrap' }}>
                <Switch checked={r.enabled} onChange={(v) => upRoutine(i)((x) => { x.enabled = v; })} />
                <TextInput value={r.name} onChange={(v) => upRoutine(i)((x) => { x.name = v; })} style={{ flex: 1 }} />
                <input class="input" type="time" style={{ width: '110px' }} value={r.time} onChange={(e) => upRoutine(i)((x) => { x.time = (e.target as HTMLInputElement).value || '08:00'; })} />
                <span class="small muted">±</span>
                <NumberInput value={r.jitterMin} min={0} max={120} width={60} suffix="分" onChange={(v) => upRoutine(i)((x) => { x.jitterMin = v; })} />
                <button class="btn icon ghost danger" onClick={() => up((x) => { x.schedule.routines.splice(i, 1); })}><Icon name="trash" /></button>
              </div>
              <div style={{ height: '10px' }} />
              <DayPicker days={r.days} onChange={(d) => upRoutine(i)((x) => { x.days = d; })} />
              <div style={{ height: '10px' }} />
              <TextArea rows={2} value={r.prompt} placeholder="要做的事，例如：在 Telegram 上给我发一句早安，顺便说说今天的天气" onChange={(v) => upRoutine(i)((x) => { x.prompt = v; })} />
            </div>
          ))}
          <div class="card">
            <InlineField label="休息时间也执行定时日程">
              <Switch checked={sc.routinesIgnoreSleep} onChange={(v) => up((x) => { x.schedule.routinesIgnoreSleep = v; })} />
            </InlineField>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="toolbar"><div class="section-title" style={{ margin: 0 }}>事件触发</div><span class="spacer" />
          <button class="btn sm" onClick={() => up((x) => { x.schedule.triggers.push({ id: id(), enabled: true, name: 'Telegram 新消息', urlPattern: 'web.telegram.org', titleRegex: '^\\(\\d+\\)', prompt: 'Telegram 有新消息，去看看是谁发来的，需要的话回复。', cooldownMin: 3 }); })}><Icon name="plus" />添加触发器</button>
        </div>
        <div class="section-hint">当某个网页的标签标题变化时（例如 Telegram 显示 “(3) Telegram” 表示有未读）立即叫醒智能体。需要该网页保持打开。</div>
        <div class="col" style={{ gap: '12px', marginTop: '10px' }}>
          {sc.triggers.map((t, i) => (
            <div class="card">
              <div class="row" style={{ flexWrap: 'nowrap' }}>
                <Switch checked={t.enabled} onChange={(v) => upTrigger(i)((x) => { x.enabled = v; })} />
                <TextInput value={t.name} onChange={(v) => upTrigger(i)((x) => { x.name = v; })} style={{ flex: 1 }} />
                <button class="btn icon ghost danger" onClick={() => up((x) => { x.schedule.triggers.splice(i, 1); })}><Icon name="trash" /></button>
              </div>
              <div class="grid-2" style={{ marginTop: '10px' }}>
                <Field label="网址包含"><TextInput mono value={t.urlPattern} onChange={(v) => upTrigger(i)((x) => { x.urlPattern = v; })} /></Field>
                <Field label="标题匹配（正则）"><TextInput mono value={t.titleRegex} onChange={(v) => upTrigger(i)((x) => { x.titleRegex = v; })} /></Field>
              </div>
              <InlineField label="冷却时间"><NumberInput value={t.cooldownMin} min={0} max={240} suffix="分钟" onChange={(v) => upTrigger(i)((x) => { x.cooldownMin = v; })} /></InlineField>
              <TextArea rows={2} value={t.prompt} onChange={(v) => upTrigger(i)((x) => { x.prompt = v; })} />
            </div>
          ))}
        </div>
      </section>
      <div class="row"><button class="btn" onClick={() => send({ type: 'reschedule' })}>立即重新计算下次醒来时间</button></div>
    </>
  );
}

/** rough steps/hour and cost/hour, from observed ~6 s model latency and ~$0.001 per step (mostly cache hits) */
function PaceEstimate({ min, max, reading }: { min: number; max: number; reading: boolean }) {
  const avgDelay = Math.max(0, (min + Math.max(min, max)) / 2) + (reading ? Math.min(4, Math.max(min, max)) : 0);
  const perStep = 6 + avgDelay;
  const steps = Math.round(3600 / perStep);
  const cost = steps * 0.001;
  return (
    <div class="callout info small" style={{ marginTop: '10px' }}>
      约每 {Math.round(perStep)} 秒一步，在线时每小时约 {steps} 步、约 ${cost.toFixed(2)}（按每步约 $0.001 估算，实际取决于缓存命中率）。
      节奏放慢后，可以把下面的步数和时长都设为 0（不限），让它在作息时段里一直在线。
    </div>
  );
}
