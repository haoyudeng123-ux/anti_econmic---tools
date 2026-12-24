# Anti-economic — 现代学术精读工作台使用与开发教程

**Anti-economic** 是一款面向经济学学习者与研究者的现代桌面学术精读工作台（同时适配电脑端与平板/手写笔交互），集**文献管理、离线多格式阅读、自由纸笔/荧光笔四区批注、希沃风电子白板、多标签并行工作台、五步计时、七栏结构化笔记、知识连线、成长报告**与**低成本多协议 AI（含按需多模态视觉识图）**于一体。

* **零账号纯本地优先**：无需注册即可完整离线阅读、手写批注、计时与记笔记；采用**一文一目录**可移植磁盘存储，程序更新绝不覆盖用户数据。
* **电脑端 + 平板/手写笔双适配**：统一 `PointerEvent` 压感与橡皮端瞬擦、防误触（仅手写笔模式）、高分屏 DPR 渲染与触控热区优化。

---

## 1. 新手 3 分钟上手教程（给自用与内测朋友）

### 1.1 安装与升级（覆盖安装不丢数据）
* **推荐安装方式**：双击运行 `Anti-economic-Setup-0.1.0-x64.exe` 安装向导（支持自选安装路径并自动创建桌面快捷方式）。若 Windows 首次运行弹出蓝色 SmartScreen 提示，点击 **「更多信息 → 仍要运行」** 即可。
* **便携版（`.zip`）**：解压后直接双击 `Anti-economic.exe` 运行；如需把笔记与软件放在同一目录随身携带，可在同级新建 `portable-data` 空文件夹。
* **后续更新与数据安全**：所有论文、笔记、批注墨迹、白板与 AI 配置都独立存放在系统用户数据目录（或你在「设置」里自选的数据目录）。**安装新版本直接覆盖安装即可，原有内容 100% 保留**。

### 1.2 核心功能速览

1. **精读工作台（多标签并行 + 专注阅读）**
   * **浏览器式多标签页**：顶栏支持同时打开最多 8 篇文献并行阅读（点 `+` 加开、点击切换、`×` 或鼠标中键关闭），最近 3 篇热保活秒切，切回概览/白板不丢阅读位置。
   * **更大阅读视野**：点击阅读器右上角 **「精简工具条」** 收起次级条，或点 **「⛶ 专注阅读」**（按 `Esc` 退出）隐藏顶栏与计时条。
   * **键盘快捷键**：`←`/`→` 或 `PageUp`/`PageDown` 翻页，`Ctrl/Cmd + =/-` 缩放 PDF，`Ctrl/Cmd + Z` / `Ctrl/Cmd + Shift + Z` 撤回或重做批注，`Ctrl/Cmd + \` 展开/收起右侧七栏笔记。

2. **自由画笔/荧光笔与四位置自由批注（支持撤回）**
   * 工具栏内置 `浏览/划词`、`🖊 画笔`（压感平滑）、`🖍 荧光笔`（半透明叠加不遮字）、`／ 直线`、`↗ 箭头`、`▭ 方框`、`◯ 圈点`、`📌 自由便签`、`⌫ 整笔橡皮擦`，配 7 色与细/中/粗 3 档线宽，支持平板 **「防误触（仅手写笔）」**。
   * 支持在 **4 个位置** 自由批注：① **PDF 原页画布内**（随缩放同步，适合在博弈矩阵上画红蓝圈）；② **下方结构化文本层内**；③ **原文左右两侧页边眉批**；④ **任意段落之间展开「夹页推导画板」**（随手画博弈树或供需曲线）。
   * 所有文字批注、墨迹画笔、图形、橡皮擦与自由眉批统一接入 **50 步 `↶ 撤回` / `↷ 重做`** 历史栈。

3. **希沃风独立「✎ 白板」**
   * 左侧导航栏一键进入全屏电子白板，支持 **纯白纸面 / 纯黑电子黑板** 一键切换（主色笔迹自动反色）、6 色画笔/荧光笔/直线/箭头/方框/椭圆/整笔橡皮擦/清屏、辅助坐标网格与平板防误触。
   * 右下角提供简洁分页胶囊（`−` 删页 / `‹` 上一页 / `X/N` / `›` 下一页 / `+` 加一页）；书写内容默认零打扰临时草稿，可随时点击 **「💾 保存并命名」** 自主命名归档至本地白板库。

4. **知识连线（笔记区原地直看）与七栏已读规则**
   * **原地回看完整笔记**：在「知识连线(笔记)」页，点击任意论文卡片或 **「展开详情 ▾」** 即可原地查看完整 **7 栏** 笔记、`?` 待攻克疑问与已解锁 AI 参照，无需跳转工作台；主题簇卡片亦支持点 **「看笔记」** 原地速览。
   * **7 栏已读判定**：每篇论文含 6 项核心栏 + 第 7 栏补充；完成核心门槛与第 7 栏（或勾选“无其他补充”）即记为已读。AI 6 栏参照严格防剧透，仅在对应栏位自填非空并主动点击解锁后可见。
   * **每 6 篇滚动迭代**：每新完成 6 篇已读文献（第 6、12、18… 篇）自动解锁新一期滚动成长报告与推荐，采用压缩继承摘要（`carry_over_summary`）防止上下文膨胀。

5. **按需多模态视觉精识 + DeepSeek 省 Token 保护（专治乱码 PDF、表格、博弈矩阵与坐标图）**
   * **乱码自动熔断**：本地自动检测 PDF 字体编码乱码（ToUnicode CMap 异常），一旦识别乱码立即拦截将其发送给纯文本模型，防止无效消耗 Token；同时修正横向 PPT 讲义误拆双栏与跨空白页粘连问题。
   * **绝不偷跑全文翻译**：点击「译文 / 双语对照」无缓存时仅展示省 Token 引导卡（推荐单页翻译或区间合包翻译），工作台顶栏实时展示本次会话 Token 用量。
   * **整页 & 局部框选视觉精识**：在 PDF 工具栏点击 **「🔍 视觉精识本页」** 或 **「✂ 框选识图/表/公式」**，仅裁剪需要的博弈矩阵（精准保留红/蓝圈与帕累托高亮语义）、`P-Q`/`q1-q2` 坐标曲线或数学公式送入多模态视觉模型，结果以 Markdown + KaTeX 公式永久缓存至本篇目录，并支持相似渐进页零消耗复用。

---

## 2. 应用内 4 种 AI 协议接入指南（与网页会员差异说明）

### 2.1 为什么不能直接连接消费级网页会员？
日常订阅的 **Google Gemini Pro / ChatGPT Plus / Claude Pro** 属于面向网页端与官方 App 的消费级订阅，厂商未开放供第三方桌面客户端免 API 费直连的官方 OAuth 协议；抓取 Cookie 或模拟网页点击存在封号与人机验证风险。因此本应用采用**直连官方 Developer API + 本地 Ollama**，并保留**离线剪贴板提示词/回填兜底**。

### 2.2 支持的 4 种协议与推荐省钱配置（在「⚙ 设置」中配置）

| 协议类型 | 代表服务与默认 Base URL | 推荐模型 | 建议分配任务（任务路由） |
| :--- | :--- | :--- | :--- |
| **Google Gemini API** | `https://generativelanguage.googleapis.com` | `gemini-2.5-flash` | 图像/表格/公式按需视觉解析、长文翻译 |
| **OpenAI 兼容接口** | DeepSeek (`https://api.deepseek.com/v1`)、通义千问、智谱 GLM、Kimi、OpenAI、OpenRouter、LM Studio | `deepseek-chat` / `qwen-vl-max` / `gpt-4o-mini` | 日常划词、段落合包翻译、单篇参照反馈（建议选 `deepseek-chat` 避开推理模型高耗时） |
| **Anthropic Claude API** | `https://api.anthropic.com` | `claude-3-5-sonnet-latest` | 深度批判参照与每 6 篇滚动成长报告 |
| **本地 Ollama** | `http://127.0.0.1:11434` | `qwen2.5:7b` / `qwen2.5vl` | 零费用纯离线算力与本地视觉识图 |

> **密钥安全**：所有 API Key 均经操作系统 `safeStorage`（Windows DPAPI / macOS Keychain）加密存于 `secrets.enc.json`，绝不明文落盘。

---

## 3. “一文一目录”磁盘结构

数据根目录默认位于系统应用数据目录（`app.getPath('userData')/AntiEconomicData`），支持在「设置」一键完整迁移（含白板目录），也支持可执行文件同级 `portable-data/` 便携模式：

```text
<UserDataRoot>/
├── app_config.json                   # 应用配置、离线开关、任务路由、阅读器护眼偏好
├── secrets.enc.json                  # safeStorage 加密 API Key（零明文）
├── library_index.json                # 文献摘要索引（支持自动重建自愈）
├── reading_plan.json                 # 个人阅读计划
├── glossary.json / ai_cache.json     # 经济学术语表与跨篇 AI 缓存
├── whiteboards/                      # 希沃风独立白板自定义命名存档（<wb_id>.json）
├── reports/                          # 每 6 篇滚动报告、周/月/年点评、AI 主题簇
└── papers/<paper_dir>/               # 【核心：一文一目录】
    ├── meta.json                     # 元数据、阅读步骤、标签
    ├── source/                       # 原始文献（pdf / md / txt / docx / epub）
    ├── extracted_text.json           # 本地结构化文本与乱码质量诊断标记
    ├── annotations.json              # 文字高亮批注 + 自由墨迹笔迹 + 四区眉批便签
    ├── translation_zh.json           # 断点续译与段落级译文缓存
    ├── vision_cache.json             # 按需多模态视觉识图永久缓存
    ├── sessions.json                 # 五步阅读时段与时长记录
    ├── notes_user.json               # 用户七栏笔记 + ? 疑问清单
    └── notes_ai_ref.json             # 物理隔离的 AI 6 栏防剧透参照反馈
```

---

## 4. 本地开发、测试与跨平台打包命令

> **Windows PowerShell 提示**：请使用 **`npm.cmd`**（避免受系统 ExecutionPolicy 限制）。完整前置架构可行性报告见 [docs/01-feasibility-and-roadmap.md](docs/01-feasibility-and-roadmap.md)。

```powershell
# 1. 安装依赖
npm.cmd install

# 2. 全工作区构建（core / storage-node / desktop 前端与 Electron 主进程）
npm.cmd run build

# 3. 全工作区 TypeScript 类型检查
npm.cmd run typecheck

# 4. 运行全量自动化测试（覆盖核心解析、AI 协议、桌面工作台、白板、视觉插件与打包自检）
npm.cmd run test

# 5. 打包 Windows 发行产物（输出至 apps/desktop/release/）
npm.cmd run pack:win
```

### 推送新版本给朋友的步骤
1. 递增 `apps/desktop/package.json` 中的 `"version"`（如 `0.1.0` → `0.2.0`），运行 `npm.cmd run build` 与 `npm.cmd run pack:win`；
2. 将新生成的 `Anti-economic-Setup-0.2.0-x64.exe` 上传至 GitHub Releases（或直接发送安装包）；
3. 朋友在「设置 → 在线版本更新」填入仓库名（`owner/repo`）点击「检查更新」即可获取新版并覆盖安装。

### macOS 打包边界说明
仓库已内置 `build/electron-builder.yml`（macOS `.dmg`/`.zip`）、最小权限清单 `build/entitlements.mac.plist` 及 `.github/workflows/build-release.yml`。由于当前在 Windows 宿主机打包，macOS 实机构建与公证需在 macOS 环境或 GitHub Actions `macos-latest` 上执行。

---

## 5. 权限边界与扩展架构

* **最小权限原则**：渲染进程强制开启 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`；主进程显式拒绝位置、相机、麦克风、剪贴板读取、USB、蓝牙、录屏等敏感权限。
* **核心扩展契约**（`packages/core/src/extensions/`）：
  * `AuthAdapter`（默认本地游客无账号模式，预留登录契约）；
  * `FriendShareAdapter`（笔记脱敏共享包导出，自动剥离密钥与本机路径）；
  * `PluginAdapter` / `TranslatorPlugin` / `AiDocumentVisionPlugin`（内置经济学翻译、DOCX/EPUB 解析、引用/Obsidian 导出与按需多模态视觉识别插件）。
