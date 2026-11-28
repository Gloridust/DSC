/**
 * Light post-processing of text the agent types into public places (posts, replies, chats),
 * inspired by MaiBot's reply post-processor: drop the trailing period, AI-tone openers/closers and
 * markdown. Never changes meaning; search boxes and URLs are left alone by the caller.
 */

const OPENERS = /^(哈哈+[，,!！。\s]*|好的[，,!！。\s]+|当然[，,!！。\s]+|确实如此[，,。\s]+|嗯嗯?[，,。\s]+(?=\S{4,}))/;
const AI_TONE = [
  /作为一?个?(AI|人工智能|语言模型|AI助手)[，,]?/gi,
  /希望(这|以上)?(对你|能对你|能)?有(所)?帮助[!！。.~～]*/g,
  /如果你?还有(其他|任何)?问题[^。！!]*[。！!]?/g,
  /(总之|总而言之|综上所述)[，,]/g,
  /\bas an ai( language model)?,?\s*/gi,
  /\bhope (this|that) helps[!.]*/gi,
];

export function humanizeText(input: string): string {
  let t = input.replace(/\r/g, '');
  // markdown: bold/italic/headers/bullets/code fences
  t = t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`{1,3}([^`]*)`{1,3}/g, '$1');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/^\s*[-*•]\s+/gm, '').replace(/^\s*\d+[.)、]\s+/gm, '');
  for (const re of AI_TONE) t = t.replace(re, '');
  t = t.replace(OPENERS, '');
  // trailing full stop (keep ? ! … and emoticons)
  t = t.replace(/[ \t]+$/gm, '').replace(/(?<![.。…])[。.]$/u, '');
  t = t.replace(/\n{3,}/g, '\n\n').trim();
  return t || input.trim();
}

/** weighted length: CJK chars count 1, other chars 0.5 (an English word ≈ 2-3) */
export function visualLength(t: string): number {
  let n = 0;
  for (const ch of t) n += /[　-鿿가-힯＀-￯]/.test(ch) ? 1 : 0.5;
  return Math.ceil(n);
}

/** text boxes where we must type verbatim (search, url, code, credentials…) */
export function isVerbatimField(targetDesc: string): boolean {
  return /(search|搜索|查找|url|网址|地址|email|邮箱|password|密码|code|代码|验证码|username|用户名)/i.test(targetDesc.split(' (所在区域')[0]);
}

/** split a chat message into at most `max` bubbles on line breaks (extra lines merge into the last) */
export function splitBubbles(text: string, max = 4): string[] {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length <= 1) return [text];
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), lines.slice(max - 1).join(' ')];
}
