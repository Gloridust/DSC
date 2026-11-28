/**
 * Built-in site skills: purely operational know-how about websites (no persona content).
 * Users can edit/disable them or add their own in 设置 → 网站与技能.
 */
import type { SiteSkill } from './settings';

export const BUILTIN_SKILLS: SiteSkill[] = [
  {
    id: 'builtin-telegram',
    builtin: true,
    enabled: true,
    name: 'Telegram Web',
    domains: ['web.telegram.org'],
    content: `# Telegram Web 操作指南
- 地址：https://web.telegram.org/k/ （K 版）或 /a/（A 版），两者界面相近。需要用户事先在此浏览器登录。
- 左侧是会话列表；有未读消息的会话带数字角标。标签页标题形如 "(3) Telegram" 表示有 3 条未读。
- 打开会话：在左侧列表点击对方名字。也可以用顶部搜索框搜索联系人。
- 阅读消息：read_page 读取右侧消息区；最新消息在底部。消息很多时向上 scroll 查看历史。
- 发送文字：点击底部输入框（K 版是 contenteditable 的 "Message"），用 type 输入，submit=true 即回车发送。多行内容中的换行会以 Shift+Enter 输入。
- 发送图片/文件：upload_file 指向输入框或回形针按钮；Telegram 会弹出预览对话框，截图确认后点击对话框中的 "Send"/"发送"。
- 表情/贴纸：输入框旁的笑脸按钮。
- 不要点击 "Clear history"、"Delete chat"、"Block user"、设置页里的选项。
- 像真人一样：先阅读对方的消息再回复；可以分成几条短消息发送；不需要每条都秒回。`,
  },
  {
    id: 'builtin-x',
    builtin: true,
    enabled: true,
    name: 'X (Twitter)',
    domains: ['x.com', 'twitter.com'],
    content: `# X 操作指南
- 首页：https://x.com/home ，顶部有 "For you / 为你推荐" 与 "Following / 正在关注" 两个标签。
- 信息流里每条帖子是一个 article；read_page 会列出帖子文字以及回复、转帖、喜欢、书签、分享等按钮（按钮的 aria-label 里带数字，如 "12 Likes. Like"）。
- 刷推：scroll 向下，每屏阅读后再决定是否互动。键盘快捷键：j/k 上下切换帖子，l 喜欢，r 回复，t 转帖，n 新帖（需要焦点在页面上）。
- 查看大图：点击图片会打开查看器，或用 view_image(ref) 直接看原图。视频用 watch_video 观看。
- 发帖：点击左侧 "Post"/"发帖" 按钮或在首页顶部 "What is happening?!" 输入框中 type，然后点击 "Post" 按钮。字数上限普通账号 280（中文约 140 字）。
- 配图发帖：在编辑框旁边的图片按钮上使用 upload_file（页面中有隐藏的 input[type=file]，data-testid="fileInput"），确认缩略图出现后再点 Post。
- 回复：点击帖子的回复按钮，在弹出的对话框中输入，点击 "Reply"。
- 引用/转帖：点击转帖按钮后选择 "Repost" 或 "Quote"。
- 搜索：https://x.com/search?q=关键词&src=typed_query&f=live （f=live 为最新）。
- 不要点击关注/取关、拉黑、举报、设置、广告链接，除非这是你的人设目标的一部分。`,
  },
  {
    id: 'builtin-tiktok',
    builtin: true,
    enabled: true,
    name: 'TikTok',
    domains: ['tiktok.com'],
    content: `# TikTok 网页版操作指南
- 推荐流：https://www.tiktok.com/foryou （或 /explore）。一次显示一个视频，向下 scroll 或按 ArrowDown 切换到下一个。
- 观看：用 watch_video 看当前视频（它会看到结束或看够指定秒数，并截几帧画面给你）。真人一般看 5-60 秒，没兴趣的几秒就划走，感兴趣的看完；read_page 可以读到作者、文案、话题标签、背景音乐。
- 视频右侧有 喜欢(心形)、评论、收藏、分享 按钮；点击评论图标打开评论区，可阅读热评。
- 静音：网页版默认可能静音，不影响你理解内容（你主要依靠画面与文案）。
- 评论：打开评论区，点击底部 "Add comment..." 输入框，type 后点击发布按钮。
- 若出现登录弹窗或验证码（滑块/拼图），不要尝试破解，关闭弹窗（Escape 或右上角 X）继续，或者向用户说明。
- 避免点击直播打赏、购物车、广告链接。`,
  },
];
