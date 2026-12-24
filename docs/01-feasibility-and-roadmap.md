# Anti-economic 技术复杂度、可行性与风险评估报告（暨分阶段实施路线图）

> **评估基线**：基于项目《APP 构建初步设想》、预置经典书单与五步精读法数据集、官方经济学检索来源清单、中文样例论文（叶坦 1998《“中国经济学”寻根》），以及目标宿主机工具链实测结果。  
> **参考宿主机环境**：Windows 11（PowerShell 5.1）、Node.js `v26.x`、`npm.cmd 11.x`、Python 3.15 RC（未安装 `PySide6`/`PyQt6`）、无 Rust/Cargo、无 MSVC `cl.exe`/`cmake` 编译链。

---

## 1. 五端诉求与首版桌面端架构取舍

### 1.1 为何首版必须聚焦 Windows / macOS 桌面端

原设想希望覆盖五端（Windows / macOS / iOS / Android / HarmonyOS），但在工程与产品现实上存在明确收敛边界：

1. **核心场景强依赖桌面大屏**：经济学精读的核心交互是“左侧 PDF 双栏论文阅读 + 右侧七栏结构化笔记实时对照 + 五步倒计时 + 多文献拖拽导入”。在手机竖屏上同时承载 PDF 原文与 7 个长文本输入栏会导致高频切屏与输入疲劳。
2. **跨五端同步会引入重后端耦合**：若首版同时做移动端与鸿蒙端，用户必然要求多端实时同步“一文一目录”中的 PDF 原文与笔记，这会直接倒逼引入云存储、冲突解决（CRDT/LWW）与账号鉴权服务，违背“当前无账号纯本地离线运行、快速交付内测桌面应用”的首版目标。
3. **收敛策略（首版聚焦 + 面向五端预留）**：
   - 首版交付桌面应用；UI 层采用**自适应抽屉导航 + 窄屏自动折叠分屏为上下/标签切换**的响应式布局；
   - 代码分层将所有领域规则（7 栏已读判定、五步计时、时段格式校验、AI 协议请求/响应解析、Rolling 6 篇状态机）抽离至零 DOM / 零 Node 耦合的纯 TypeScript 内核 `packages/core`，后续移植到 iOS/Android（React Native / Capacitor）或 HarmonyOS（ArkTS / Web 混合容器）时，只需替换存储适配器（`StorageAdapter`）与阅读器壳层。

### 1.2 桌面技术栈客观对比与选型结论

| 维度 | Electron + React + Vite + TS（选定） | Tauri（Rust + 系统 WebView） | Python（Tkinter / PySide6 + PyInstaller） |
| :--- | :--- | :--- | :--- |
| **本机工具链匹配度** | **极高**：已有 Node.js + `npm.cmd`，纯 JS/TS 方案无需 `cl.exe`/Rust | **不可行**：无 `cargo`/`rustc` 与 MSVC C++ 工具链，无法本地编译 | **受限**：Python 3.15 RC 缺少 `PySide6` 预编译轮子；`Tkinter` 缺现代排版能力 |
| **UI 表现与精读交互** | Chromium 统一渲染：纸感 UI、KaTeX 公式、PDF.js、SVG/Canvas 图表与拖拽分屏体验一致可控 | Windows 用 Edge WebView2，macOS 用 Safari WKWebView，跨平台 PDF/滚动条/字体细节需额外兼容 | Tkinter 难以优雅实现可拖拽分屏、毛玻璃遮罩、SVG 环形图与 Markdown/KaTeX 混排 |
| **Core 跨端复用性** | **`packages/core` 为标准 TypeScript**，可直接向 Web/移动端/鸿蒙复用 | 前端 TS 可复用，但 Rust 后端逻辑迁移至移动端/鸿蒙需重写或走 FFI | Python 核心逻辑难以复用至 iOS/Android/HarmonyOS |
| **安装包体积与内存** | **劣势明显**：压缩包约 `90–130 MB`，解压约 `260–360 MB`，空闲内存约 `150–300 MB` | 安装包最小（`~10–18 MB`） | PyInstaller + Qt/MuPDF 打包通常 `70–150 MB` |
| **纯本地密钥与无原生编译** | 利用 Electron 内置 `safeStorage`（Win DPAPI / macOS Keychain），避开 `node-gyp` 编译失败风险 | 需引入 Rust crate 并配置各平台钥匙串权限 | 需额外引入 `keyring` 等平台依赖 |

**结论**：选定 **Electron + React + Vite + TypeScript（零 C++ 原生 npm 插件策略）**。代价是安装包体积较大（~100MB 级），换取的是在本机工具链下可稳定构建、避开 C++ 原生编译坑、跨 Windows/macOS 一致的 PDF 与 KaTeX 渲染质量，以及未来向移动端/鸿蒙迁移的核心复用能力。

### 1.3 Windows / macOS 跨平台分发可行性的诚实边界

- **Windows 内测产物（Windows 宿主机可完整生成并实测）**：在 Windows 宿主机上，可通过 `electron-builder` 直接产出**免安装便携目录/压缩包（`win-unpacked` / `.zip`）**以及**标准安装向导（NSIS `.exe`）**，并在本机直接启动验证冷启动、目录读写与打包运行。
- **macOS 内测产物（存在宿主机物理边界，不可虚报完成）**：
  - 由于 Windows 宿主机**不存在 macOS 操作系统、Xcode、`hdiutil`（生成压缩 `.dmg` 必需工具）以及 Apple Developer ID 签名/公证凭据**；
  - 在 Windows 上强行打包 macOS 产物的做法通常会在 `.dmg` 封装环节失败，即便产出未签名 `.app`/`.zip`，在他人 macOS 上也会被 Gatekeeper 拦截报错“已损坏，无法打开”。
  - **可交付边界**：本项目交付完整的 macOS 打包配置（`build/electron-builder.yml` `mac` 目标、`build/entitlements.mac.plist`、图标配置、`.github/workflows/build-release.yml` `macos-latest` 自动构建工作流）与内测签名/绕过说明，但**实机 `.dmg` 构建与测试必须在 macOS 环境（本地 Mac 或 CI）执行**，绝不在 Windows 上假称已验证 macOS 安装包。

---

## 2. 多格式文献解析与 PDF 阅读边界

1. **学术 PDF 的固有解析难点**：
   - **双栏排版串行（如 *AER*、*QJE*、部分国内期刊）**：PDF 底层并非语义段落，而是坐标碎片。`pdfjs-dist` 在渲染画布时视觉准确，但提取纯文本送给 AI 或全文检索时，若不按页面分栏坐标重排，可能出现左右两栏行文交错；本项目通过 `reorderPdfPageTextItems` 按 X/Y 坐标聚类并启发式按阅读流重排，同时坦诚复杂三栏或跨栏图表说明仍可能有轻微错序。
   - **纯图像扫描件 PDF（无内嵌文本层）**：早期 JSTOR 历史文献（如 1945 年 Radford、1960 年 Coase 的部分旧扫描版）可能只有图片没有文字。首版**不内置本地 OCR 引擎**（Tesseract 语言包体积巨大且中文识别精度有限），因此视觉翻页阅读正常，但系统会检测 `hasTextLayer` 并发出明确提示（建议外部 OCR 或手动笔记阅读）。
   - **数学公式与表格**：PDF 中回归表格和复杂微积分公式常由散落符号拼成，抽取为纯文本后会丢失上下标、希腊字母与对齐关系。这是 PDF 格式本身的物理局限。
2. **Markdown / TXT 与公式渲染边界**：
   - **编码兼容性**：国内旧版 TXT 论文常见 `GBK`/`GB18030` 或带 BOM 的 `UTF-8`。读取链路先按 `UTF-8 (fatal: true)` 解码，失败时回退 `GB18030`，防止中文乱码。
   - **公式支持边界**：使用 `marked` + `katex` 渲染行内 `$...$` 与块级 `$$...$$` 公式，并通过 DOM 清洗防 XSS；支持常见经济学符号与矩阵，但**不支持**完整 LaTeX 宏包（如 `tikz` 绘图、复杂自定义宏定义），遇到不支持语法时降级显示源码而非崩溃白屏。
3. **首版格式收敛与扩展预留**：
   - 首版聚焦 **PDF（离线 `pdfjs-dist` Canvas 渲染 + 本地打包 `pdf.worker.min.mjs` / `cmaps` / `standard_fonts` 零外网依赖）** 与 **Markdown / TXT**；
   - DOCX 与 EPUB 因版式引擎（分页、样式、目录、脚注）复杂度高，首版通过 `DocumentParserAdapter` 接口预留扩展点，暂不内置重型渲染器。

---

## 3. 消费级网页会员无法在 App 内合规直连的原因

用户日常订阅的 **Google Gemini Pro (Gemini Advanced) / ChatGPT Plus / Claude Pro** 属于**面向个人网页端与官方 App 的消费级会员**：

1. **无合法第三方 OAuth 直连协议**：三大厂商均未对外部桌面客户端开放“凭借网页月费订阅免 API 费用调用模型”的授权接口。
2. **合规与稳定性风险**：若试图在桌面端内嵌隐藏浏览器截取 Session Cookie、伪造请求头或自动化点击网页界面，存在三重硬伤：
   - **明确违反厂商服务条款（ToS）**，可能导致用户主力账号被风控封禁；
   - **反爬拦截极强**：Cloudflare Turnstile、TLS 指纹与人机验证在桌面自动请求中极易失败；
   - **接口无契约**：网页内部私有协议频繁变动，无法作为可靠工程依赖。
3. **工程落地策略**：
   - **主力方案（应用内直连）**：统一接入官方 Developer API——**Google Gemini API (Google AI Studio)**、**OpenAI 兼容接口（DeepSeek / 通义千问 / 智谱 / Kimi / OpenAI / OpenRouter 等自定义 Base URL）**、**Anthropic Claude API**，以及零费用、零外网的 **本地 Ollama / LM Studio**。
   - **密钥安全与脱敏**：API Key 绝不以明文写入 `app_config.json` 或任何文章文件夹；通过 Electron `safeStorage` 调用操作系统级加密（Windows DPAPI / macOS Keychain）单独加密落盘至 `secrets.enc.json`，仅在主进程发起 HTTPS 请求时解密注入；所有日志、错误堆栈与分享导出强制脱敏（仅保留末 4 位如 `****9f2a`）。

---

## 4. 离线 / 联网双态切换策略

| 功能域 | 纯离线状态 / 未配置 API | 已联网 + 已配置有效 API / 本地 Ollama |
| :--- | :--- | :--- |
| **本地导入、PDF/MD/TXT 阅读、五步计时、时段记录** | **100% 完整可用** | 100% 完整可用 |
| **七栏笔记实时保存、已读判定、2:3 三圆看板、缺失栏目提示** | **100% 完整可用** | 100% 完整可用 |
| **本地关键词检索、时间轴视图、`?` 疑问清单、周/月/年基础统计图表** | **100% 完整可用** | 100% 完整可用 |
| **单篇 6 栏 AI 参照、Rolling 6 篇深度报告、细粒度主题簇、AI 周期点评** | **主动拦截外部联网调用**；明确提示切换原因，并提供可选“复制标准提示词 / 回填 AI JSON 或正文”轻量兜底 | **应用内一键直连生成、结构化解析并隔离落盘** |
| **发现推荐（官方网站检索直达）** | 离线展示完整官方清单与推荐理由，外链点击提示需联网 | 一键在系统默认浏览器打开检索 URL |

> **关键边界**：本地 Ollama / LM Studio 运行在 `127.0.0.1` / `localhost` 回环地址上，属于本地算力。系统支持在开启离线模式（阻断外部互联网调用）的同时，按配置允许调用回环地址本地模型；也可完全关闭联网 AI 改用复制/回填兜底。

---

## 5. “每 6 篇滚动迭代分析推荐”上下文压缩与防失真设计

### 5.1 为什么不能全量拼接历史文献与笔记

当累计读到第 18 篇（第 3 期）或第 30 篇（第 5 期）时，若将此前所有论文摘录和 7 栏笔记全量拼进 Prompt：
1. **Token 成本与上下文溢出**：18 篇论文 + 笔记轻松突破 60k–120k tokens，不仅费用高昂，在本地小参数模型（如 Ollama 7B/14B）上会直接截断或 OOM；
2. **注意力稀释与对比失真**：大量早期原文细节淹没近期思考轨迹，模型难以提炼“从第 1 期到第 2 期的兴趣迁移与认知深化”。

### 5.2 严格增量压缩与防幻觉机制

严格执行递推契约 `Report_n = Generate(prevReport_{n-1}, BatchPapers[6n-5 .. 6n])`：
1. **强制隔离历史原文**：从第 2 期（第 12 篇）起，上下文构建器 `buildRollingPrompt` **结构上不接收**第 `1 .. 6(n-1)` 篇的原文及原始逐栏笔记，只接收 `Report_{n-1}` 的 `carry_over_summary` 压缩载荷 + 本期 6 篇的笔记与已读反馈。
2. **双段式输出（人类报告 + 机器继承摘要）**：每期 AI 输出同时生成：
   - `markdown_report`：供用户阅读的深度分析、兴趣演化对比、思维进步点评与定制书单推荐；
   - `carry_over_summary`（紧凑结构化 JSON）：包含累计篇数、全历史已归档 `all_included_paper_ids`（仅用于程序集合防重校验，绝不将早期原文/原始笔记发给 LLM）、主题计数、方法论画像、未解核心问题聚焦、历史推荐书目与每篇一句话“认知指纹”。
3. **不可变快照**：每期报告生成后以不可变快照文件（`reports/rolling_batches/batch_00n.json`）固化，保证演进链路可审计。

---

## 6. “一文一目录”存储、并发读写与内测路径隔离

1. **零硬编码路径与可移植数据目录**：
   - 严禁在代码中出现任何开发者本机绝对路径或个人环境目录；
   - 默认根目录采用系统用户数据目录（`app.getPath('userData')/AntiEconomicData`）；若程序同级存在 `portable-data/` 目录则自动进入便携模式；同时支持在「设置」中一键切换并迁移到用户自选任意文件夹；
   - 文献元数据与索引中一律保存**相对路径**（如 `papers/p011_ye_tan_1998/source/ye_tan_1998.md`），整包复制到另一台电脑仍可直接打开。
2. **并发写冲突与文件损坏防护**：
   - 笔记（`notes_user.json`）、AI 参照（`notes_ai_ref.json`）、计时记录（`sessions.json`）、元数据（`meta.json`）物理拆分为独立 JSON 文件，减少写锁竞争；
   - 所有写操作经由**按文件路径串行的异步写队列 + 写 `.tmp` 后原子重命名（`rename`）**执行，防止中途断电/强退写坏 JSON；
   - 启动及手动重建时扫描 `papers/*`，可在 `library_index.json` 损坏或丢失时自动恢复全库索引。
3. **严格权限边界与内测安全**：
   - Electron 启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`，渲染进程无法直接调用 Node `fs` 或任意系统命令，仅通过 Preload 白名单 IPC 访问受控能力；
   - `session.setPermissionRequestHandler` 与 `setPermissionCheckHandler` 显式拒绝地理位置（`geolocation`）、媒体/相机/麦克风（`media`）、USB/串口/蓝牙/剪贴板读取等高危权限，仅放行通知（`notifications`）与受控剪贴板写入（`clipboard-sanitized-write`）。

---

## 7. 分阶段“即搭即测”实施路线图（M1–M6）

| 阶段 | 核心模块 | 核心交付与验证门禁 |
| :--- | :--- | :--- |
| **M1** | 核心领域模型与“一文一目录”存储引擎 | 预置 10 篇书单/五步法/官方检索站；7 栏已读判定纯函数、防剧透解锁纯函数、`HH:MM-HH:MM, YYYY/MM/DD` 校验与跨午夜拆分；原子读写、GB18030 回退、PDF 双栏文本提取与索引重建。 |
| **M2** | 应用内多协议 AI 引擎与滚动 6 篇状态机 | Gemini / OpenAI 兼容 / Anthropic / Ollama 4 协议构造与解析；离线守卫与剪贴板兜底；单篇 6 栏反馈；严格 Rolling 6 篇增量上下文隔离；知识连线与周期统计纯函数。 |
| **M3** | 桌面端壳层 + UI 骨架 + 2:3 看板 + 文献库 | Electron 安全壳 + `esbuild` 单文件 `preload.cjs` + 本地 `pdfjs` 资源打包；白底蓝字 `econ` 图标与浅色纸感主题；2:3 概览看板（双层环形仪、三圆联动筛选、阅读计划时间轴、缺失栏目、拖拽导入）与文献库。 |
| **M4** | 左右可拖拽分屏「精读工作台」 | 分屏拖拽与窄屏折叠；离线 PDF/MD/TXT（KaTeX + XSS 清洗）阅读器与无原文预置引导态；五步自动/手动计时器（退出 flush）；第 5 步合上原文默写遮罩；七栏实时保存 + 防剧透 AI 参照 + `?` 待攻克疑问清单。 |
| **M5** | 「知识连线」「发现推荐」「成长报告」与「设置」 | 时间轴 / AI 细粒度主题簇切换；官方检索站直达 + 每 6 篇滚动推荐一键加待读；周/月/年 SVG 成长图表与 AI 点评；4 协议配置/测连、`safeStorage` 加密存储、数据目录迁移、离线开关、自定义图标与扩展预留入口。 |
| **M6** | 内测打包、macOS 配置、权限审计与文档 | Windows 便携版（`win-unpacked` / `.zip`）与 NSIS 安装包（`.exe`）实测构建与冷启动冒烟；macOS `.dmg`/`.zip` 与最小权限 `entitlements.mac.plist` + GitHub Actions CI 配置；全仓静态安全权限审计测试与中文文档。 |
