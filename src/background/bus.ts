/** Event bus: persists feed/chat items and broadcasts to connected UI ports. */
import type { BgEvent, ChatMessage, FeedItem } from '../shared/types';
import { STORES, dbDeleteBelow, dbPut, uid } from '../shared/db';

const ports = new Set<chrome.runtime.Port>();

export function registerPort(port: chrome.runtime.Port) {
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
}

export function hasUi() { return ports.size > 0; }

export function broadcast(ev: BgEvent) {
  for (const p of ports) {
    try { p.postMessage(ev); } catch { ports.delete(p); }
  }
}

export async function feed(item: Omit<FeedItem, 'id' | 'ts'> & { id?: string; ts?: number }): Promise<FeedItem> {
  const full: FeedItem = { id: item.id ?? uid('f'), ts: item.ts ?? Date.now(), ...item } as FeedItem;
  await dbPut(STORES.feed, full).catch(() => {});
  broadcast({ type: 'feed', item: full });
  return full;
}

export async function postChat(msg: Omit<ChatMessage, 'id' | 'ts'>): Promise<ChatMessage> {
  const full: ChatMessage = { id: uid('c'), ts: Date.now(), ...msg };
  await dbPut(STORES.chat, full);
  broadcast({ type: 'chat', message: full });
  return full;
}

export async function pruneFeed(retentionDays: number) {
  await dbDeleteBelow(STORES.feed, 'ts', Date.now() - retentionDays * 86400_000).catch(() => {});
}
