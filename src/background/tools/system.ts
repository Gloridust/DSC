/** System tools: talk to the user, notifications, self-scheduling, skills, ending an activation. */
import type { AgentTool } from '../../shared/types';
import { loadSettings } from '../../shared/db';
import { postChat } from '../bus';
import { fail, text } from './common';
import { allSkills } from '../../shared/skills';
import { currentBlock, markBlockFinished, setSelfWake, reschedule } from '../scheduler';
import { formatNow } from '../../shared/text';

export const systemTools: AgentTool[] = [
  {
    name: 'send_message',
    label: '给用户发消息',
    group: 'system',
    risk: 'read',
    description:
      '通过扩展侧边栏的聊天窗口直接给用户发消息（用户会收到通知）。如果你们约定在某个网站（如 Telegram）上聊天，应当去那个网站发送，而不是用这个工具。可多次调用来分条发送。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        urgent: { type: 'boolean', description: '需要用户处理的事（登录、验证码、付款页、出错）设为 true，不受“主动找用户”的频率限制' },
      },
      required: ['text'],
    },
    summarize: (p) => `发消息：${String(p.text ?? '').slice(0, 60)}`,
    async execute(_id, p: { text: string }) {
      if (!p.text?.trim()) return fail('消息为空');
      await postChat({ from: 'agent', text: p.text.trim() });
      const s = await loadSettings();
      if (s.ui.notifyOnAgentMessage) {
        chrome.notifications?.create({ type: 'basic', iconUrl: 'icons/icon128.png', title: s.persona.name || '智能体', message: p.text.slice(0, 200) });
      }
      return text('已发送');
    },
  },
  {
    name: 'notify_user',
    label: '系统通知',
    group: 'system',
    risk: 'read',
    description: '弹出一条桌面系统通知提醒用户（例如有重要的事）。',
    parameters: { type: 'object', properties: { title: { type: 'string' }, message: { type: 'string' } }, required: ['message'] },
    async execute(_id, p: { title?: string; message: string }) {
      const s = await loadSettings();
      if (!s.tools.allowNotifications) return fail('用户关闭了通知权限');
      chrome.notifications?.create({ type: 'basic', iconUrl: 'icons/icon128.png', title: p.title || s.persona.name || '智能体', message: p.message.slice(0, 300) });
      return text('通知已发送');
    },
  },
  {
    name: 'schedule_wake',
    label: '安排下次醒来',
    group: 'system',
    risk: 'read',
    description: '给自己定一个额外的提醒：在某个时间醒来做某件事（例如：等对方回复后 10 分钟再看看；晚上 9 点发一条推文）。它不会取消作息时段内的例行醒来，所以不需要用它来安排“下一次活动”。同一时间只保留最近定的一个提醒。',
    parameters: {
      type: 'object',
      properties: {
        minutes: { type: 'number', description: '多少分钟后' },
        at: { type: 'string', description: '或者指定本地时间 HH:MM（今天或明天）' },
        reason: { type: 'string', description: '醒来后要做的事，会原样提醒你' },
      },
      required: ['reason'],
    },
    async execute(_id, p: { minutes?: number; at?: string; reason: string }) {
      const s = await loadSettings();
      if (!s.schedule.allowSelfSchedule) return fail('用户未允许自行安排唤醒时间');
      const r = await setSelfWake(p.minutes, p.at, p.reason);
      return r.ok ? text(`好的，将在 ${formatNow(new Date(r.at!), s.persona.timezone)} 醒来：${p.reason}`) : fail(r.error!);
    },
  },
  {
    name: 'read_skill',
    label: '查看技能',
    group: 'system',
    risk: 'read',
    description: '读取某个网站技能（操作指南）的完整内容。技能列表见系统提示。',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async execute(_id, p: { name: string }) {
      const skills = await allSkills();
      const q = p.name.toLowerCase();
      const sk = skills.find((x) => x.name.toLowerCase() === q || x.id === p.name) ?? skills.find((x) => x.name.toLowerCase().includes(q) || x.domains.some((d) => d.includes(q)));
      return sk ? text(sk.content) : fail(`没有名为 ${p.name} 的技能`);
    },
  },
  {
    name: 'finish_block',
    label: '提前结束时段',
    group: 'system',
    risk: 'read',
    description: '提前结束当前的作息时段（例如今天的“刷推”时段），直到下一个时段开始前不会再被例行唤醒。同时结束本次活动。适合在弹性收尾期觉得已经够了的时候使用。',
    parameters: { type: 'object', properties: { summary: { type: 'string', description: '这段时间做了什么、为什么提前结束' } }, required: ['summary'] },
    async execute(_id, p: { summary: string }) {
      const s = await loadSettings();
      const cur = await currentBlock(s);
      if (!cur) return fail('当前不在任何作息时段内');
      await markBlockFinished(cur.occ.key);
      await reschedule({ force: true });
      return text(`已结束「${cur.occ.block.name}」时段。`, { terminate: true, details: { summary: p.summary } });
    },
  },
  {
    name: 'end_activation',
    label: '结束本次活动',
    group: 'system',
    risk: 'read',
    description: '结束本次活动，回到休息状态。summary 用一两句话写下这次做了什么、有什么没做完（会作为你的记忆）。',
    parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] },
    async execute(_id, p: { summary: string }) {
      return text('本次活动结束。', { terminate: true, details: { summary: p.summary } });
    },
  },
];
