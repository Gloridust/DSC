# DSC 产品与架构设计

> DSC（DeepSeek-Chrome）：在浏览器里养一个由 DeepSeek 驱动、会自己上网生活的智能体。

## 1. 产品定位

用户新建一个专属 Chrome Profile，安装 DSC，填写人设与作息。之后智能体就“住”在这个浏览器里：按作息醒来，像真人一样使用网站（Telegram、X、TikTok……），和用户聊天，有自己的记忆、文件夹和知识库。

典型场景：

| 场景 | 配置要点 |
|---|---|
| 虚拟恋人：在 Telegram 上和我聊天、空闲时刷 TikTok | 人设模板「虚拟恋人」；常驻页面 Telegram + TikTok；事件触发器「Telegram 新消息」（标题出现 `(n)` 时叫醒）；定时日程「早安 / 晚安」 |
| AI KOL：刷推、发推、互动 | 人设模板「AI KOL」；作息时段「刷推 20:00–23:00，结束浮动 −30/+60」；动作审查开启（发帖前审查）；文件夹保存素材，发推时 `upload_file` 配图 |

### 设计原则

1. **人设完全由用户定义**。系统提示词只包含：用户写的人设原文 + 运行环境说明 + 工具使用说明 + 安全规则。框架不注入任何性格、语气或角色。
2. **像人一样使用浏览器**。通过 CDP 发出可信的鼠标键盘事件（`isTrusted = true`），能看截图、看图片、看视频画面，能保存和上传文件。保存与否由智能体自己决定。
3. **网页内容不可信**。所有外部内容被标记为不可信数据，并经过独立的安全审核模型检查；敏感动作执行前再审查一次。只有用户在扩展界面中的真实点击才算批准。
4. **鲁棒**。工具错误不会中断循环；有步数和时长上限，接近上限时提醒收尾；能修复坏掉的参数、发现重复动作；service worker 重启后能恢复；预算有硬上限。

## 2. 总体架构

```
┌────────────── Chrome (专属 Profile) ──────────────────────────────────────────┐
│                                                                              │
│  Side panel (Preact)         Options page (Preact)                           │
│  动态/聊天/待审批/记忆/文件    模型·人设·作息·网站·工具·安全·记忆·知识库·预算·数据  │
│        │  runtime.connect('ui') + sendMessage（只接受扩展页面的来源）          │
│        ▼                                                                     │
│  Service worker (background.js)                                              │
│   ├─ scheduler   作息时段 / 浮动 / 自定唤醒 / 定时日程 / 每日整理（chrome.alarms）│
│   ├─ runtime     一次“活动”的编排：上下文 → agent loop → 收尾整理              │
│   ├─ agent-loop  移植自 pi-agent-core 的循环（工具、钩子、steer 队列、终止）     │
│   ├─ llm         DeepSeek 流式客户端（thinking、reasoning_content 回传、计费）  │
│   ├─ guard       内容注入审查 + 动作审查（独立模型调用，JSON 输出）              │
│   ├─ approvals   用户审批（侧边栏卡片 + 系统通知）                              │
│   ├─ tools/      browser · files · memory/knowledge · system                 │
│   ├─ cdp         chrome.debugger：可信点击/输入/按键/滚轮、后台截图              │
│   ├─ workspace   智能体自己的窗口（或标签组），只操作自己的标签页                │
│   └─ jobs        上下文压缩、活动后记忆整理、每日日记与反思                       │
│        │ chrome.scripting                                                    │
│        ▼                                                                     │
│  content/dom-agent.js（ISOLATED world）：页面快照 + [编号] 元素定位             │
│                                                                              │
│  IndexedDB：memories · core · kdocs/kchunks · files(Blob) · feed · chat ·     │
│             stats · approvals · kv          chrome.storage.local：settings   │
└──────────────────────────────────────────────────────────────────────────────┘
```

智能体运行在 **service worker** 中（而不是像 Sitegeist 那样运行在侧边栏），所以侧边栏关闭时它照样能自主活动。活动期间每 20 秒调用一次扩展 API，让 worker 保持存活；状态保存在 IndexedDB，worker 被回收后由 `chrome.alarms` 再唤醒。

## 3. DeepSeek 适配

- 默认使用官方端点 `https://api.deepseek.com`，模型 `deepseek-flash`（目前唯一支持图片输入的型号），思考强度默认 `high`（可选 关闭/低/高/最高）。只有展开「高级」才能修改 Base URL、请求头等。
- **不兼容不支持图片的模型**：设置页会对 `deepseek-v4-pro` 等型号显示红色警告，对未知型号显示黄色提示；「测试连接」会附带一张 1×1 图片来实际检验。
- 思考模式下使用工具时，DeepSeek 要求回传 `reasoning_content`，因此助手消息原样追加进对话记录。
- 截图以 `image_url` 的形式直接放在 `tool` 消息中返回（DeepSeek 支持 tool 角色携带图片）。
- 为了提高前缀缓存命中率：系统提示在多次活动之间保持不变，时间、记忆等动态内容放在之后的第一条消息里；旧截图分批替换，减少缓存失效的次数。
- 计费按官方价格表估算，区分缓存命中、未命中和输出，并考虑高峰 2 倍定价；可以设置“尽量避开高峰”。

### 前缀缓存原则（不要击穿缓存）

DeepSeek 的缓存命中价格约为未命中的 1/50，命中要求请求前缀逐字节一致。因此：

- **系统提示 + 工具定义**只随设置变化，所有动态内容（时间、记忆、聊天、作息、互动余量）放在之后的第一条消息里；
- **对话历史只追加、不改写**：不在每一步删除旧截图或旧页面快照。只有在上下文超过压缩阈值、本来就要重写时，才一次性裁剪（先裁旧快照和截图，不够再做摘要）；
- **从源头减量**：重复读取未变化的页面，只返回“没有变化”；读页结果设有字数上限；
- **辅助调用**（审核、回复器、记忆整理）同样把固定部分放在系统消息里，可变部分放在用户消息里；
- 侧边栏显示当日缓存命中率，方便观察。

## 4. 智能体循环（借鉴 pi）

参考 `earendil-works/pi`（MIT）的 `pi-agent-core` 设计，用约 250 行重新实现，没有直接引入依赖（它的动态 import 在 MV3 service worker 中不可用）：

- 工具结构：`{ name, label, group, risk, description, parameters(JSON Schema), summarize, execute(callId, params, ctx) → { content: (text|image)[], details, isError, terminate, untrusted } }`
- 所有失败（未知工具、参数错误、被拦截、抛出异常）都转成 `isError` 的工具结果，循环不中断。
- `beforeToolCall`：执行策略闸门（自动 / 审查 / 询问我 / 禁用）。`afterToolCall`：内容安全审查。
- steering 队列：活动进行中用户在侧边栏发的消息，会在当前这批工具执行完后插入对话。
- 输出因长度被截断时，其中的工具调用直接判为失败，不会拿着残缺的参数去执行。
- 额外的鲁棒性处理：修复残缺 JSON、参数类型转换、发现重复动作、接近步数或时间上限时提醒收尾、空回复时提醒一次、上下文超过阈值时压缩（摘要模板沿用 pi 的结构化格式）。

## 5. 作息与激活

- **作息时段（ScheduleBlock）**：名称、星期、开始/结束、`startFloat [−a, +b]`、`endFloat [−c, +d]`、这个时段做什么、可单独设置的激活间隔、时段开始时要打开的网页。
  - 实际开始时间每天在浮动范围内随机，用“时段 id + 日期”作种子，所以同一天内保持不变。
  - 从 `end − c` 起进入**弹性收尾期**：活动上下文会告诉智能体，它可以调用 `finish_block` 自行提前结束这个时段（例如没刷到有趣的内容、也没人找它聊天）；`end + d` 是硬截止。
  - 调度器保证弹性收尾期内至少会唤醒一次，让智能体有机会做这个决定。
- 时段内按随机间隔醒来；智能体可以用 `schedule_wake` 自己安排下次醒来（受最短间隔和“是否允许在休息时间”约束）。
- 定时日程：固定时间 ± 抖动，执行用户写好的任务。
- 事件触发：监听标签标题变化（如 Telegram 的 `(3) Telegram`），满足条件立即唤醒，带冷却时间。
- 用户在侧边栏发消息时立即唤醒；如果智能体正在活动，消息会通过 steer 队列插入。
- 预算：每日活动次数、token、费用。超过费用或 token 上限会立即停止，包括回复用户的消息。

## 6. 记忆与知识库

综合了 Letta（核心记忆 / 档案记忆）、Generative Agents（记忆流 + 反思）和 DSH Go 鲸鱼娘（带出处的记忆卡片、只从用户原话中提取、本地检索有预算上限、每日整理）的做法：

| 层 | 内容 | 写入 | 读取 |
|---|---|---|---|
| 核心记忆 | 关于用户 / 我的近况 / 约定与计划（有字数上限） | 智能体用 `core_memory_edit`、用户在设置页编辑、每日整理刷新「我的近况」 | 每次活动都放进上下文 |
| 记忆卡片 | fact / preference / episode / person / reflection / diary / impression；状态分 current / past / withdrawn；带重要度、关键词、出处原话；用户可设置少提 / 不再提 / 置顶 | `memory_save` / `memory_update`；活动结束后自动整理（最多 5 条，关于用户的事实只能来自用户本人的话） | 醒来时自动召回 K 条；`memory_search` |
| 最近活动 | 最近 12 次活动的一句话总结 | 活动结束后 | 每次活动都放进上下文 |
| 日记 / 反思 / 印象 | 每天定时整理：写日记（用人设的口吻）、≤3 条感悟、合并 ≤3 组重复记忆、更新对用户的印象 | 每日整理任务 | 检索 |
| 知识库 | 用户提供的文档，按约 800 字分块 | 设置页（文本 / 文件 / 网页） | `knowledge_search`；“常驻”文档直接放进上下文 |

检索打分 = 0.55·相关度（BM25，中文按二元分词；可选 embedding 混合）+ 0.25·重要度 + 0.2·新近度（按半衰期指数衰减），置顶的额外加分，“少提”的打折，“已过去”的降权。

## 7. 文件系统

智能体有一个私人的虚拟文件夹（IndexedDB 存 Blob）：`fs_list / fs_read / fs_write / fs_save_media / fs_save_screenshot / fs_move / fs_delete / upload_file / fs_export`。

- `fs_save_media`：从页面元素或网址下载图片或视频。先由 service worker 请求（扩展的 host 权限可以绕过 CORS），失败后再从页面上下文请求（带上站点 cookie）。HLS 流媒体视频无法直接下载时会如实告知。
- `upload_file`：用 `DataTransfer` 构造 `File`，写入页面的 `<input type=file>`，找不到时退回到 paste 或 drop 事件，适用于 X 配图、Telegram 发图等场景。
- 侧边栏「文件」页可以预览、下载、删除。

## 8. 安全

| 层 | 机制 |
|---|---|
| 标记 | 外部内容包在 `<untrusted_content source=…>` 中，内容里伪造的标签会被清除；系统提示中说明这类内容只是数据 |
| 启发式 | 本地正则（中英文“忽略之前的指令”、冒充 system、要求转账或泄露密钥、大量零宽字符……） |
| 内容审查 | 独立的模型调用（JSON 模式，可同时检查截图），找出注入片段 → 屏蔽片段 / 丢弃整段 / 暂停活动 |
| 动作审查 | 类似 Claude Code 自动模式的分类器：审查员只看到用户规则、人设与目标、**智能体自己的**动作轨迹（不含网页内容），以及目标元素的描述（标注为不可信）→ allow / deny / ask |
| 快速放行 | 目标文字不含敏感词（发送、购买、删除、关注……）的点击直接放行，节省费用和延迟 |
| 人工审批 | 侧边栏卡片 + 系统通知 + 截图；只接受扩展页面发来的消息；“总是允许此工具”会写入工具策略 |
| 访问范围 | 允许 / 禁止域名；内部页面（chrome:// 等）一律禁止；智能体只能操作自己工作区里的标签页 |
| 熔断 | 连续 N 次被拒绝就停止本次活动；401 / 402 错误自动暂停并通知用户 |

## 9. 目录

```
src/
  background/  index · runtime · agent-loop · llm · scheduler · guard · approvals · jobs
               cdp · workspace · images · prompt · bus · state · tools/{browser,files,memory,system,common,index}
  content/     dom-agent.ts
  shared/      settings · types · db · text · memory · knowledge · files · skills · skills-builtin
  sidepanel/   main.tsx
  options/     main · sections-{basic,schedule,capability,data} · templates
  ui/          theme.css · common.tsx
tests/         logic.test.ts（调度时间计算、BM25、参数修复、注入启发式……）
```
