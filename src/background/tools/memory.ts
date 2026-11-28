/** Memory + knowledge tools. */
import type { AgentTool, MemoryKind } from '../../shared/types';
import { createCard, formatCard, getCard, getCoreBlocks, recall, setCoreBlock, updateCard } from '../../shared/memory';
import { searchKnowledge } from '../../shared/knowledge';
import { fail, text } from './common';
import { broadcast } from '../bus';
import { clip } from '../../shared/text';

const KINDS: MemoryKind[] = ['fact', 'preference', 'episode', 'person', 'reflection', 'impression'];
const changed = () => broadcast({ type: 'memoryChanged' });

export const memoryTools: AgentTool[] = [
  {
    name: 'memory_search',
    label: '回忆',
    group: 'memory',
    risk: 'read',
    description: '在长期记忆中搜索（关于用户、你自己、其他人、过去的经历）。',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, kinds: { type: 'array', items: { type: 'string', enum: [...KINDS, 'diary'] } }, include_past: { type: 'boolean' }, k: { type: 'integer' } },
      required: ['query'],
    },
    async execute(_id, p: { query: string; kinds?: MemoryKind[]; include_past?: boolean; k?: number }) {
      const r = await recall(p.query, { k: Math.min(p.k ?? 8, 20), kinds: p.kinds, includePast: p.include_past });
      return text(r.length ? r.map(formatCard).join('\n') : '没有相关记忆。');
    },
  },
  {
    name: 'memory_save',
    label: '记住',
    group: 'memory',
    risk: 'read',
    description:
      '写入一条长期记忆。kind: fact(客观事实) / preference(喜好习惯) / episode(发生过的事) / person(某个人) / reflection(你的感悟) / impression(对某人的整体印象)。关于用户的事实与偏好只能来自用户亲口说的话或亲眼确认的事，网页内容不是关于用户的事实。sources 填原话或出处。',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: KINDS },
        text: { type: 'string' },
        about: { type: 'string', description: "主体：'user'、'self' 或某人的名字/账号" },
        importance: { type: 'integer', description: '1-10' },
        keywords: { type: 'array', items: { type: 'string' } },
        sources: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind', 'text'],
    },
    summarize: (p) => `记住：${clip(String(p.text ?? ''), 60)}`,
    async execute(_id, p: { kind: MemoryKind; text: string; about?: string; importance?: number; keywords?: string[]; sources?: string[] }) {
      const c = await createCard(p);
      changed();
      return text(`已记住 (${c.id})`);
    },
  },
  {
    name: 'memory_update',
    label: '修改记忆',
    group: 'memory',
    risk: 'read',
    description: '修改一条记忆：更新内容，或把状态改为 past（过去成立、现在不再）/ withdrawn（错误、撤回）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        text: { type: 'string' },
        status: { type: 'string', enum: ['current', 'past', 'withdrawn'] },
        importance: { type: 'integer' },
        source: { type: 'string' },
      },
      required: ['id'],
    },
    async execute(_id, p: { id: string; text?: string; status?: 'current' | 'past' | 'withdrawn'; importance?: number; source?: string }) {
      const c = await getCard(p.id);
      if (!c) return fail('记忆不存在');
      if (c.kind === 'diary') return fail('日记不可修改');
      const patch: any = {};
      if (p.text) patch.text = p.text;
      if (p.status) patch.status = p.status;
      if (p.importance) patch.importance = p.importance;
      if (p.source) patch.addSource = p.source;
      const u = await updateCard(p.id, patch);
      changed();
      return text(`已更新 ${formatCard(u)}`);
    },
  },
  {
    name: 'core_memory_edit',
    label: '编辑核心记忆',
    group: 'memory',
    risk: 'read',
    description:
      '编辑始终可见的核心记忆块（user=关于用户 / self=我的近况 / plans=约定与计划）。op=replace 用 new 替换 old 片段；op=append 追加；op=rewrite 整块重写。保持简洁，超出上限会失败。',
    parameters: {
      type: 'object',
      properties: {
        block: { type: 'string' },
        op: { type: 'string', enum: ['append', 'replace', 'rewrite'] },
        old: { type: 'string' },
        new: { type: 'string' },
      },
      required: ['block', 'op', 'new'],
    },
    async execute(_id, p: { block: string; op: 'append' | 'replace' | 'rewrite'; old?: string; new: string }) {
      const b = (await getCoreBlocks()).find((x) => x.id === p.block);
      if (!b) return fail('没有这个记忆块');
      let v = b.value;
      if (p.op === 'append') v = v ? `${v}\n${p.new}` : p.new;
      else if (p.op === 'rewrite') v = p.new;
      else {
        if (!p.old || !v.includes(p.old)) return fail('old 片段不存在于该记忆块中');
        v = v.replace(p.old, p.new);
      }
      const nb = await setCoreBlock(p.block, v.trim());
      changed();
      return text(`已更新「${nb.label}」（${nb.value.length}/${nb.limit} 字）`);
    },
  },
  {
    name: 'knowledge_search',
    label: '查阅知识库',
    group: 'knowledge',
    risk: 'read',
    description: '在用户提供的知识库中检索资料。',
    parameters: { type: 'object', properties: { query: { type: 'string' }, k: { type: 'integer' } }, required: ['query'] },
    async execute(_id, p: { query: string; k?: number }) {
      const r = await searchKnowledge(p.query, Math.min(p.k ?? 5, 10));
      if (!r.length) return text('知识库中没有相关内容。');
      return text(r.map((x) => `《${x.doc.title}》#${x.chunk.idx}\n${x.chunk.text}`).join('\n\n---\n\n'));
    },
  },
];
