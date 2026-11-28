# DSC · Deepseek-Chrome

在浏览器里养一个由 DeepSeek 驱动、会自己上网生活的智能体。

- 你来写人设：虚拟恋人、AI 博主，或者任何角色。扩展本身不注入任何人物设定。
- 它有自己的作息：时段的开始和结束可以浮动，到了弹性收尾期由它自己决定要不要早点“下线”。
- 它像人一样用浏览器：读网页、看截图和图片、看视频画面、点击、输入、滚动，还能保存素材并上传发送。
- 它有记忆：核心记忆、记忆卡片、每天写日记和反思，另外还有你提供的知识库。
- 它有安全审核：独立模型检查网页里的提示词注入，敏感动作执行前先审查，必要时请你确认。

详细设计见 [docs/DESIGN.md](docs/DESIGN.md)，界面规范见 [docs/ui-design.md](docs/ui-design.md)。

## 安装

```bash
npm install
npm run build
```

1. 建议新建一个专属的 Chrome Profile，并在其中登录智能体要用到的网站账号（Telegram Web、X、TikTok……）。
2. 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择 `dist/` 目录。
3. 首次安装会自动打开设置页：
   - 填写 DeepSeek API Key 并测试连接（默认使用官方 API 和 `deepseek-flash`，思考强度默认“高”）；
   - 填写人设，可以从模板开始；
   - 设置作息安排和常驻页面；
   - 点击「开始运行」。
4. 点击工具栏图标打开侧边栏，查看动态、聊天、审批、记忆和文件。

> 智能体操作网页时，Chrome 会显示“已开始调试此浏览器”的提示条。在专属 Profile 中可以用启动参数 `--silent-debugger-extension-api` 隐藏它。
> 请不要最小化智能体的窗口，否则截图可能失败。

## 模型

主模型必须支持图片输入（截图、看图、看视频都依赖它）。目前 DeepSeek 只有 `deepseek-flash` 支持；`deepseek-v4-pro` 等不支持图片的模型与本扩展**不兼容**，设置页会给出提示。

## 开发

```bash
npm run dev        # 监听构建
npm run typecheck
npm test
```

## 致谢

- 智能体循环的设计参考了 [pi](https://github.com/earendil-works/pi)（MIT）中的 `pi-agent-core`。
- 记忆设计参考了 DSH Go「伙伴小屋」、Letta 和 Generative Agents。
