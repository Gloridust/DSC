/** User approval requests. Only a real click in the extension UI resolves them. */
import type { ApprovalRequest } from '../shared/types';
import { STORES, dbAll, dbPut, loadSettings, patchSettings, uid } from '../shared/db';
import { broadcast } from './bus';

const waiters = new Map<string, (d: 'allow' | 'deny') => void>();

export async function pendingApprovals(): Promise<ApprovalRequest[]> {
  return (await dbAll<ApprovalRequest>(STORES.approvals)).filter((a) => a.status === 'pending').sort((a, b) => a.ts - b.ts);
}

export async function requestApproval(input: Omit<ApprovalRequest, 'id' | 'ts' | 'status'>, signal: AbortSignal): Promise<'allow' | 'deny' | 'timeout'> {
  const s = await loadSettings();
  const req: ApprovalRequest = { ...input, id: uid('ap_'), ts: Date.now(), status: 'pending' };
  await dbPut(STORES.approvals, req);
  broadcast({ type: 'approval', request: req });
  chrome.notifications?.create(req.id, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: `${s.persona.name || '智能体'} 请求确认`,
    message: req.summary.slice(0, 180),
    priority: 2,
    requireInteraction: true,
  });
  chrome.action.setBadgeText({ text: '!' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: '#4D6BFE' }).catch(() => {});

  return new Promise((resolve) => {
    const timeout = setTimeout(() => finish('timeout'), s.safety.approvalTimeoutMin * 60_000);
    const onAbort = () => finish('timeout');
    signal.addEventListener('abort', onAbort, { once: true });
    async function finish(d: 'allow' | 'deny' | 'timeout') {
      if (!waiters.has(req.id)) return;
      waiters.delete(req.id);
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      req.status = d === 'timeout' ? 'expired' : d === 'allow' ? 'allowed' : 'denied';
      await dbPut(STORES.approvals, req);
      broadcast({ type: 'approval', request: req });
      chrome.notifications?.clear(req.id);
      if (!(await pendingApprovals()).length) chrome.action.setBadgeText({ text: '' }).catch(() => {});
      resolve(d);
    }
    waiters.set(req.id, (d) => finish(d));
  });
}

/** called from the UI message handler (sender is an extension page) */
export async function resolveApproval(id: string, decision: 'allow' | 'deny' | 'always') {
  const w = waiters.get(id);
  if (decision === 'always') {
    const all = await dbAll<ApprovalRequest>(STORES.approvals);
    const req = all.find((a) => a.id === id);
    if (req) await patchSettings((s) => { s.tools.policies[req.tool] = 'auto'; });
  }
  if (w) w(decision === 'deny' ? 'deny' : 'allow');
  else {
    // stale request (e.g. service worker restarted) → mark expired
    const all = await dbAll<ApprovalRequest>(STORES.approvals);
    const req = all.find((a) => a.id === id);
    if (req && req.status === 'pending') { req.status = 'expired'; await dbPut(STORES.approvals, req); broadcast({ type: 'approval', request: req }); }
  }
}

export async function expireStale() {
  const all = await dbAll<ApprovalRequest>(STORES.approvals);
  for (const a of all) if (a.status === 'pending' && !waiters.has(a.id)) { a.status = 'expired'; await dbPut(STORES.approvals, a); }
  // keep the table small
  const old = all.filter((a) => a.status !== 'pending').sort((a, b) => b.ts - a.ts).slice(200);
  for (const o of old) await chrome.storage.local.remove(o.id).catch(() => {});
}
