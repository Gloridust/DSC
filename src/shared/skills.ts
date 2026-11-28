import type { SiteSkill, Settings } from './settings';
import { BUILTIN_SKILLS } from './skills-builtin';
import { loadSettings } from './db';

/** user skills override built-ins with the same id; deleted built-ins are kept disabled */
export function mergeSkills(s: Settings): SiteSkill[] {
  const out: SiteSkill[] = [];
  for (const b of BUILTIN_SKILLS) out.push(s.skills.find((x) => x.id === b.id) ?? b);
  for (const u of s.skills) if (!BUILTIN_SKILLS.some((b) => b.id === u.id)) out.push(u);
  return out;
}

export async function allSkills(): Promise<SiteSkill[]> {
  return mergeSkills(await loadSettings()).filter((x) => x.enabled);
}

export function skillsForUrl(skills: SiteSkill[], url: string): SiteSkill[] {
  let host = '';
  try { host = new URL(url).hostname; } catch { return []; }
  return skills.filter((s) => s.domains.some((d) => host === d || host.endsWith('.' + d)));
}
