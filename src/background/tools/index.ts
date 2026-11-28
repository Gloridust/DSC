import type { AgentTool, ToolRisk } from '../../shared/types';
import type { Settings, ToolPolicy } from '../../shared/settings';
import { browserTools } from './browser';
import { fileTools } from './files';
import { memoryTools } from './memory';
import { systemTools } from './system';
import type { ToolSpec } from '../llm';

export const ALL_TOOLS: AgentTool[] = [...browserTools, ...fileTools, ...memoryTools, ...systemTools];

export const DEFAULT_POLICY: Record<ToolRisk, ToolPolicy> = { read: 'auto', act: 'review', sensitive: 'ask' };

export function policyOf(tool: AgentTool, s: Settings): ToolPolicy {
  return s.tools.policies[tool.name] ?? DEFAULT_POLICY[tool.risk];
}

export function enabledTools(s: Settings): AgentTool[] {
  return ALL_TOOLS.filter((t) => {
    if (policyOf(t, s) === 'off') return false;
    if (t.name === 'run_js' && !s.tools.allowJavascript) return false;
    if (t.group === 'memory' && !s.memory.enabled) return false;
    if (t.name === 'schedule_wake' && !s.schedule.allowSelfSchedule) return false;
    if (t.name === 'notify_user' && !s.tools.allowNotifications) return false;
    return true;
  });
}

export function toolSpecs(tools: AgentTool[]): ToolSpec[] {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}
