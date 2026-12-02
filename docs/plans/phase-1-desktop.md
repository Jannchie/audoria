# 阶段 1：本地桌面版

总体路线见 [../roadmap.md](../roadmap.md)。

## 范围

**要做**：Electron 桌面端内嵌现有的 `api/`（API 和 worker），使用本地 SQLite 和 fs 存储；支持导入本地文件、播放、编辑歌词与元数据；自动更新；在 CI 中构建 Windows 版（首发只做 Windows，macOS 和 Linux 以后再说）。

**不做**：同步、账号、远程服务器、“探索”（musicdl）、监视文件夹、封面遮罩（onnxruntime 不打进安装包）。

## 现状中阻碍嵌入的地方

| 位置 | 问题 |
|---|---|
| `api/src/config.ts` | 模块加载时就执行 `loadConfig()`；数据目录固定为 `<项目根>/api/data`；无条件读取项目根目录的 `.env` |
| `api/src/index.ts`、`api/src/worker.ts` | 一被导入就直接启动（`serve(...)` 和 `void run()`），无法作为库调用，也无法停止 |
| `api/src/ffmpeg.ts` | 从 `PATH` 找 `ffmpeg` / `ffprobe`，桌面端的用户机器上通常没装 |
| `api/src/routes.ts` 的认证部分 | 所有 GET 免登录；CORS 对任意来源回显并允许携带凭据。放到本机回环地址上，相当于对本机所有进程和网页开放 |
| `web/src/main.ts` | 无条件注册 PWA service worker |
| 导航 | “探索”入口写死在 `App.vue` 里，不受功能开关控制 |

## 设计

### 进程模型

```
Electron main ──(utilityProcess)──> 内嵌 API 加 worker 循环
     │                                  监听 127.0.0.1:<随机端口>
     │                                  只接受带启动令牌的请求
     │
     └── protocol.handle('audoria') ── 把请求转发到上面的端口，补上令牌
                  ▲
renderer 加载 audoria://app/  ──────────┘
```

- **API 放进 `utilityProcess`**：sharp、onnxruntime 等计算阻塞时不会卡住主进程，崩溃后也能单独重启。
- **renderer 走自定义协议 `audoria://app`**，scheme 注册为 `standard`、`secure`，并开启 `supportFetchAPI` 和 `stream`：
  - 每次启动的源都相同，`localStorage` 和 IndexedDB 不会因为端口变化而丢失；
  - 启动令牌只存在于主进程，renderer 和网页都拿不到；
  - `net.fetch` 原样转发 `Range` 请求头和流式响应，`<audio>` 拖动进度条正常；
  - 页面和 API 同源，不需要 CORS，也不需要 cookie。
- **启动令牌**：主进程每次启动生成随机值，通过环境变量传给 utilityProcess。API 在 `desktop` 认证模式下只认请求头 `X-Audoria-Launch`，同时校验 `Host` 为 `127.0.0.1:<端口>`，用于防 DNS rebinding。

### `api/` 的改动（服务器的行为保持不变）

1. **配置可注入**
   - 新增 `AUDORIA_DATA_DIR`，`app-config.json`、`secrets.json`、SQLite、fs 存储目录、模型缓存都放在它下面；不设时仍为 `api/data`。
   - 设置 `AUDORIA_LOAD_DOTENV=false` 时不读取 `.env`。桌面端只通过环境变量传配置，避免开发时把仓库 `.env` 里的 S3 凭据带进来。`.env` 在计算路径之前读取，所以它也能设置 `AUDORIA_DATA_DIR`。
   - 新增 `FFMPEG_PATH` 和 `FFPROBE_PATH`，`runMediaTool` 优先使用它们。
2. **入口拆分**
   - `createApp({ frontendDir: string | null })`（`app.ts`）返回 Hono app，内容就是原来 `index.ts` 里拼装的部分。
   - `startWorker({ signal })`（`importWorker.ts`）返回 Promise，`signal` 触发后退出循环。
   - `index.ts` 和 `worker.ts` 改为调用上面两个函数的薄包装；Docker 和 `pnpm dev` 不受影响。
   - 新增 `desktop.ts` 入口：在同一进程里启动 API 和 worker，监听随机端口，再通过 `process.parentPort` 把端口报告给主进程。
3. **功能开关**（环境变量，默认值等于现状）
   - `FEATURE_EXPLORE`：关闭时 `/music/imports` 下的所有路由（探索和解析）返回 404，worker 也不领取导入任务。
   - `FEATURE_COVER_MASK`：关闭时 worker 不生成封面遮罩。遮罩请求（`coverMaskRequestedAt`）照常记录、留在队列里，以后打开开关就会自动补上。
   - `AUTH_MODE=secret|desktop`：现在的行为对应 `secret`（不设 `SECRET_KEY` 时不做认证）。`desktop` 模式要求所有请求都带启动令牌（`AUDORIA_LAUNCH_TOKEN`，至少 32 个字符），而且只接受回环地址，同时忽略 `SECRET_KEY` 并关闭 CORS。原计划里的 `ALLOW_GUEST_READ`、`CORS_ORIGINS` 和 `none` 模式都被它涵盖，所以没有另外实现。
   - 通过 `GET /app/config`（已存在）把 `features` 暴露给前端。
4. **前端**
   - 根据 `features.explore` 隐藏“探索”导航和相关入口。
   - preload 通过 `contextBridge` 暴露 `window.audoriaDesktop`（版本号、更新状态、打开数据目录等）。检测到它时不注册 service worker，也不显示 PWA 更新提示。

### `apps/desktop`

- **技术栈**：Electron、electron-builder、electron-updater；main 和 preload 用 TypeScript，用 esbuild 打包。
- **API 打包**：用 esbuild 把 `api/src/desktop.ts` 打成单个文件，原生模块作为 external（M0 已验证，做法见下文“M0 结论”）：
  - 运行时依赖装在 `apps/desktop/app`，用 npm 平铺安装，不进 pnpm workspace；
  - `better-sqlite3` 要用 13.x，它和 `sharp`、`onnxruntime-node` 一样基于 N-API，不需要按 Electron 版本重编；
  - `kuromoji` 的词典文件和原生模块放进 `asarUnpack`。
- **ffmpeg**：用 `ffmpeg-static` 和 `ffprobe-static` 按平台打包，路径通过 `FFMPEG_PATH` 和 `FFPROBE_PATH` 传入。
- **前端**：打包时把 `web/dist` 放进 resources，由内嵌 API 的 `serveFrontend` 提供。
- **数据目录**：`app.getPath('userData')/library`，设置页里能看到路径，也能打开。
- **封面遮罩模型**：首次使用时下载到数据目录，不打进安装包。离线或下载失败时，封面特效会自动降级，这在现有逻辑里已经支持。
- **桌面行为**：
  - 单实例；
  - 记住窗口位置和大小；
  - 播放中关闭窗口时缩到托盘继续播放；
  - 媒体键和系统媒体控件直接复用现有的 Media Session；
  - 拖拽文件或用文件选择器导入，走现有的分片上传接口，传到本机 API。
- **自动更新**：
  - electron-updater 使用 GitHub Releases（仓库是公开的，不需要额外鉴权）；
  - 启动时和之后每 6 小时检查一次，后台下载，下载完成后提示“重启以更新”；
  - 正在播放时不自动重启。
- **签名**：
  - （以后做 macOS 时）macOS 不签名就无法自动更新（Squirrel.Mac 要求签名），需要 Apple Developer 账号（每年 99 美元）并做公证。
  - Windows 不签名也能装，但会出现 SmartScreen 警告；可以用 Azure Trusted Signing（月付，价格较低）。
  - （以后做 Linux 时）Linux 发布 AppImage，自动更新不需要签名。

### CI

新增 `.github/workflows/desktop.yml`，在推送 `v*` tag 时触发：
- 只在 `windows-latest` 上构建 x64；以后加 macOS、Linux 时再扩成矩阵；
- 要显式执行 `npx install-electron`，见下文“M0 结论”；
- 依次构建 `web/dist`、打包 API、执行 electron-builder，以 draft 形式发布到 GitHub Release；
- 手动确认后再改成正式发布，electron-updater 只会看到正式发布的版本；
- 版本号和 `web/package.json` 保持一致，沿用现在的 `version: vX.Y.Z` 提交方式。

## 里程碑

每个里程碑都能单独验证、单独合入。

| # | 内容 | 验证方式 |
|---|---|---|
| M0 | **打包验证原型**：最小的 Electron 应用加载 `better-sqlite3`、`sharp`、`onnxruntime-node` 和 ffmpeg，在 Windows 上打出安装包 | 在一台干净的 Windows 机器上安装后，四项都能正常调用 |
| M1 | `api/` 可嵌入：配置注入、入口拆分、ffmpeg 路径可配、功能开关 | 现有测试全部通过；`pnpm dev` 和 Docker 镜像的行为不变 |
| M2 | `AUTH_MODE=desktop` 认证、`Host` 校验、关闭 CORS；新增对应测试（已完成） | 测试覆盖：缺少或带错令牌时返回 401，`Host` 不符时被拒绝 |
| M3 | `apps/desktop` 开发模式：utilityProcess、`audoria://` 协议、preload、按功能开关隐藏“探索”、停用 service worker（已完成） | `pnpm desktop:dev` 能导入本地文件、播放、拖动进度条；重启后 localStorage 还在 |
| M4 | Windows 安装包，包含 ffmpeg 和原生依赖（已完成） | 干净机器上从安装到播放全流程可用 |
| M5 | 自动更新（已完成，本地更新源验证） | 先装 v0.10.0，再发布 v0.10.1，应用能自动下载并在重启后完成更新 |
| M6 | Windows CI（首发只做 Windows），处理签名 | 推送 tag 后，Windows 安装包和 `latest.yml` 出现在对应版本的正式 Release 中（已完成，待首次发布验证） |
| M7 | 桌面细节：窗口状态（单实例在 M3、一体化标题栏和应用图标在 M5 前后已完成；托盘、开机启动、数据目录入口已完成） | 手工检查清单 |

### M0 结论（2026-12-01，已完成）

原型在 `apps/desktop`：主进程用 `utilityProcess` 跑自检，依次验证 better-sqlite3 读写、sharp 转码、onnxruntime-node、ffmpeg 生成音频再用 ffprobe 探测。onnxruntime 这一项在开发模式下真正推理（模型是手工编码的最小 ONNX，不需要下载）；打包版排除了它，于是检查的是“懒加载失败时只影响这一次调用”。结果显示在窗口里，同时写入 `%APPDATA%/Audoria/logs/selfcheck.log`。加 `--selfcheck-exit` 参数可以不开窗口，按结果给出退出码。

```powershell
pnpm -C apps/desktop app:install   # 第一次：npm 平铺安装 app/ 的运行时依赖
pnpm -C apps/desktop dev           # 开发模式
pnpm -C apps/desktop dist          # 打出 release/ 下的 NSIS 安装包和 win-unpacked
```

**验证结果**：Electron 45.5.0（Node 24.22.3）、win32-x64 下，以下三种运行方式四项自检全部通过：
- 开发模式；
- `win-unpacked`；
- 用 NSIS 静默安装后的版本（窗口模式和 `--selfcheck-exit` 都试过），测试后已卸载。

上面的安装测试用的是包含 onnxruntime 的版本。排除 onnxruntime 之后，又在开发模式和 `win-unpacked` 下各跑了一遍，四项都通过，onnxruntime 一项显示“已排除”。尚未在没有开发环境的干净 Windows 上验证，这留给 M4。

**可行做法**
- **两个 package.json**：`apps/desktop/package.json` 是 workspace 成员，只放构建工具（electron、electron-builder、esbuild）；`apps/desktop/app/package.json` 是被打包的应用，用 npm 平铺安装运行时依赖，electron-builder 的 `directories.app` 指向它。这样就避开了 pnpm 符号链接的问题，不需要 `node-linker=hoisted`。
- **esbuild**：把 main 和 utility 进程打成 CJS，原生依赖和自带二进制的包作为 external。
- **asarUnpack**：原生依赖和 ffmpeg/ffprobe 必须解包。`ffmpeg-static` 和 `ffprobe-static` 返回的路径指向 `app.asar` 内部，要换成 `app.asar.unpacked` 才能 spawn。
- **排除 onnxruntime**：封面遮罩不进 v1。`api/` 已经是在 `storage.ts` 里懒加载 `coverMask.ts` 的，`@huggingface/transformers` 只在生成遮罩时才会被加载；electron-builder 的 `files` 排除 `onnxruntime-node` 和 `onnxruntime-common`，打包版里懒加载会报 `ERR_MODULE_NOT_FOUND`，其他功能不受影响。M1 的 `FEATURE_COVER_MASK=false` 让 worker 不再领取遮罩任务。`coverMaskRequestedAt` 仍会设置，等于把请求留到以后。以后要恢复，把 `electron-builder.yml` 里那两行排除换回注释中的按平台保留即可。
- **按平台裁剪文件**：在 `files` 里用 `${platform}`/`${arch}` 只保留目标平台的二进制。`ffprobe-static` 自带全平台二进制共 336MB，`onnxruntime-node` 211MB，不裁剪的话安装包会大一倍以上。

**遇到的坑**
- **better-sqlite3 12.9.0 在 Electron 45 上编译失败**：Electron 45 的 V8 API 有变动（`GetPrototypeV2`、`External::Value` 等）。13.x 改成了按平台预编译的 N-API 二进制（`prebuilds/<platform>-<arch>.node`），不需要重编。**M1 要把 `api/` 的 better-sqlite3 一起升到 13.x**，并确认 drizzle 和现有测试不受影响。
- **npm 11 默认不执行依赖的安装脚本**：需要在 `app/package.json` 的 `allowScripts` 里放行 better-sqlite3、ffmpeg-static、onnxruntime-node、sharp。ffmpeg-static 的二进制就是靠安装脚本下载的。
- **electron 45 的 npm 包不再在 postinstall 时下载二进制**：要手动执行一次 `npx install-electron`，CI 里也要加这一步。为此在根 `package.json` 的 `onlyBuiltDependencies` 里加了 `electron`。
- **在 `pnpm run` 下打包会误重编整个 monorepo**：electron-builder 从环境变量判断出 pnpm，就去重编根目录的 better-sqlite3 12.9（编译失败）。原生依赖全是 N-API 预编译，所以设 `npmRebuild: false`。依赖收集最后会回退到在 `app/` 目录逐级查找（日志里的 `pm=traversal`），结果正确。
- **eslint 会扫到打包产物**：根 `eslint.config.mjs` 的 ignores 里加了 `apps/desktop/release/**`。
- **还没签名**：electron-builder 会提示跳过签名，Windows 安装时会有 SmartScreen 警告。

**体积**（Windows x64）
- 排除 onnxruntime 后：NSIS 安装包约 160MB（167,356,792 字节），安装后约 520MB。带 onnxruntime 时分别约为 179MB 和 580MB。
- Electron 本身：`Audoria.exe` 239MB，加上 dll 等其他文件。
- 解包的依赖约 163MB：ffmpeg 80MB、ffprobe 61MB、sharp/libvips 20MB、better-sqlite3 2MB。

**后续可以减重**：ffmpeg 和 ffprobe 改用只包含所需编解码器的精简构建，有望省掉 100MB 以上。

### M1 结论（2026-12-01，已完成）

- `api/` 的 better-sqlite3 已升到 13.2.0。drizzle 和全部测试正常。
- 配置、入口、ffmpeg 路径、功能开关都按上文实现。新增 `test/features.test.ts`，覆盖开关的解析、`/app/config` 上报开关状态、关闭探索后 musicdl 路由返回 404，以及默认数据目录。
- 服务器的行为不变：`pnpm dev` 的数据库路径、曲库和页面导航都和以前一样。**Docker 镜像还没有在本地构建验证**（当时 Docker Desktop 没在运行），以推送后 CI 的构建结果为准。
- M0 引入 `apps/desktop` 后，Dockerfile 的 `pnpm install --frozen-lockfile` 需要它的 `package.json`，已补上对应的 `COPY`。
- **留给 M3**：`config.ts` 有顶层 `await`（用来按需加载 `node:fs` 和 dotenv），还用了 `import.meta.url`。所以桌面端打包内嵌 API 时要输出 ESM（utilityProcess 支持 `.mjs` 入口），不能沿用 M0 自检用的 CJS。

### M3 结论（2026-12-01，已完成）

`pnpm desktop:dev` 会先构建 `web/dist`，再打包并启动桌面端。开发模式的曲库放在 `%APPDATA%/Audoria/library-dev`，和以后安装版用的 `library` 分开。

**结构**
- **内嵌 API 的入口是 `api/src/desktop.ts`**，由 api 自己的 tsc 做类型检查，`apps/desktop` 只负责把它打包成 `app/dist/server.mjs`。原来放在 `apps/desktop/src` 下时，桌面端的 tsconfig 会顺着 import 用另一套设置检查 api 的源码，报出一堆误报。
- **打包时开了代码拆分**（`splitting`）：不开的话，`storage.ts` 里懒加载的 `coverMask.ts` 会被内联进主包，启动时就去加载并不存在的 `@huggingface/transformers`。
- **主进程** `src/main.ts` 负责启动 utilityProcess：清空 `.env`、设置数据目录、`AUTH_MODE=desktop` 和启动令牌、关闭探索和遮罩、指定 ffmpeg 路径，然后等 API 报告端口。之后注册 `audoria://` 协议并打开窗口。
  - 只允许单实例运行；
  - 退出时让 worker 先做完手头的任务，3 秒后强制结束；
  - API 意外退出时弹窗提示并关闭应用；
  - API 日志写入 `%APPDATA%/Audoria/logs/server.log`。
  - M0 的自检保留为 `--selfcheck` 和 `--selfcheck-exit`，后面验证安装包时还会用到。
- **协议转发只带白名单里的请求头**（accept、content-type、range、条件请求相关的几个），再加上启动令牌。Chromium 加载模块脚本时会带 `Origin`、`Sec-Fetch-*` 等请求头，`net.fetch` 拒绝转发它们，报 `ERR_UNEXPECTED`，所以不能原样转发。
- **preload** 暴露 `window.audoriaDesktop`，包括 `getInfo()` 和 `openDataDir()`。主进程会检查调用方的 frame 是否来自 `audoria://app`。
- **前端**
  - 路由 meta 新增 `feature`。`/import` 和 `/parse` 标记为 `explore`：开关关闭时路由守卫把访问重定向到音乐库，导航和手机底栏也隐藏它们（底栏换成“上传”）。
  - 上传页只剩自己一页时，不再显示页面切换控件。
  - 音乐库搜索无结果时，不再显示“去探索搜索”。
  - 检测到 `audoriaDesktop` 时不注册 service worker。
  - `queryClient` 抽成单独的模块，方便路由守卫复用配置查询的缓存。

**验证**（开发模式，Windows）
- 页面从 `audoria://app/library` 加载，导航里没有“探索”和“解析”，没有 service worker；直接访问 `/parse` 会被重定向到 `/library`。
- 通过上传页导入一首 40 秒的 mp3：标题、艺人、时长都能解析，波形接口返回 200。
- 播放正常；Range 请求返回 206，`Content-Range` 正确；跳到 30 秒后继续播放。
- 关窗口后进程以 0 退出，没有误报“服务意外退出”。重启后 localStorage 里的值和曲库都还在。
- 第二次启动会直接退出，原来的窗口保持不变；`--selfcheck-exit` 仍然通过。
- 服务器模式（`pnpm dev`）的导航和探索页都不受影响。

**留给后续**
- 内嵌 API 打包后 2.0MB，外加若干 chunk；它包含 S3 SDK 等桌面端用不到的代码，减重放到 M4。
- 页面依赖 Google Fonts，离线时字体会回退到系统字体。要不要把字体打包进去，放到 M7 决定。
- 窗口没有设置 CSP，开发模式下 Electron 会给出安全警告。M4 打包前要补上 CSP。

### M4 结论（2026-12-01，已完成）

运行 `pnpm desktop:dist` 会先构建 `web/dist`，再打出 `apps/desktop/release/Audoria Setup <版本>.exe`。前端放在安装目录的 `resources/web` 下，由内嵌 API 提供。

**CSP**：主进程转发的每个响应都会带上 CSP 头，只对页面和 Worker 生效。除了本地页面，只放行以下外部来源：
- 字体：Google Fonts，以及 cdn.jannchie.com 上的 Berkeley Mono；
- 人声分离：jsDelivr 上的 onnxruntime-web（wasm 和模块脚本），Hugging Face 上的模型，包括下载时跳转到的 `*.hf.co`。

脚本额外放行 `'wasm-unsafe-eval'`，样式允许内联（`index.html` 里有一段内联 `<style>`）。

开发模式下逐页检查过，各页面都没有 CSP 报错。Berkeley Mono 字体就是在这一步被拦下、才补进白名单的；模型下载跳转、wasm 以及模块脚本的动态加载也都实测可用。

**验证**：把安装包静默安装到临时目录（`/S /D=...`），用实际的 `library` 数据目录跑完整流程：
- 上传 mp3 后元数据、时长、波形都正常；
- 日文注音正常，说明 kuromoji 能从 asar 里读到词典，不需要解包；
- 播放正常，拖到 30 秒后继续播放；
- 各页面没有 CSP 报错；
- 关窗口后进程全部退出，重启后曲库和 localStorage 都还在；
- 安装版的 `--selfcheck-exit` 也通过。

测试完成后已静默卸载，测试生成的 `library` 目录也已删除。

**体积**：安装包 184MB（184,518,456 字节），比 M0 多约 17MB，增加的是 kuromoji 词典、内嵌 API 和前端（`app.asar` 28MB，`resources/web` 2.4MB）。解包部分主要是 ffmpeg 80MB、ffprobe 61MB、libvips 20MB。

**没有验证的**：
- 在没有开发环境的干净 Windows 上安装，这次的测试机装有开发工具。
- 安装包没有签名，安装时会出现 SmartScreen 警告。
- 应用图标仍是 Electron 默认图标，放到 M7 处理。

**留给后续**：
- 要减小安装包，最有效的是去掉 ffprobe（61MB），改为用 music-metadata 读时长，ffmpeg 只在需要时兜底。
- 内嵌 API 里的 S3 SDK 只占约 1–2MB，暂时不动。

### 一体化标题栏（2026-12-02 改为应用自绘）

- **最初的做法有问题**：最早由页面自己避让窗口按钮、自己提供拖拽条（`navigator.windowControlsOverlay` 加上 `app-region: drag`）。实际用下来，右上角会被窗口按钮挡住，拖拽也不可靠，而且远程模式加载的服务器网页（尤其是旧版本）根本没有这些处理。
- **现在的结构**：
  - BrowserWindow 本体只加载 `titlebar.html`，这是一条 32px 高、整条都能拖拽的标题栏，左侧放品牌（标志加 “Audoria”），右端是 Windows 原生的窗口按钮（`titleBarOverlay`），下载好的更新会在按钮左边显示“重启以更新”。
  - 应用页面放在下方的 `WebContentsView` 里，窗口尺寸变化时同步调整；页面进入 HTML 全屏时，标题栏的高度也让给页面。
  - 不管页面是本地的还是服务器的、是新版还是旧版，都不需要为窗口按钮让位，也不需要提供拖拽区。
- **web 端的改动**：删掉了 `useTitleBarOverlay`、拖拽条和 `DesktopUpdateButton`。侧边栏的品牌行由主进程在页面 `dom-ready` 时注入 CSS 隐藏（`insertCSS`），不靠页面自己配合，所以旧版服务器网页也不会出现两个品牌。标题栏品牌的图标在 x=18、文字在 x=44、字号 14px，和下方导航项对齐。
- **验证**：向窗口发送 `WM_NCHITTEST` 命中测试，标题栏左侧、中间、靠近窗口按钮处都返回 `HTCAPTION`（可拖拽），最小化按钮返回 8，关闭按钮返回 20，标题栏下方是页面（`HTCLIENT`）。截图确认品牌和侧边栏导航对齐。

### 标题栏菜单（2026-12-02）

旧版服务器网页里没有“改用本机曲库”的入口，连上服务器（远程或同步）之后就回不去了；更新也只能等自动检查。所以这些入口放在应用自己的标题栏里，不依赖页面。

- 点击标题栏左侧的品牌，弹出原生菜单（`titleBar.ts` 生成，文案按系统语言选中、日、英）：
  - 当前版本号；
  - 更新：“检查更新”；检查或下载中显示进度（不可点）；下载好后是“重启以更新”；开发模式显示不检查更新；
  - 曲库：本机模式是“连接服务器…”（打开设置页）和“打开曲库文件夹”；远程模式显示服务器地址和“改用本机曲库”；同步模式显示服务器地址、“停止同步”（注销本设备后改回本机）和“打开曲库文件夹”。
- 标题栏右端（窗口按钮左侧）显示更新状态：手动检查时显示“正在检查”“已是最新版本”或“检查更新失败”（结果停留 4 秒），下载时显示版本号和百分比，下载完是“重启以更新”按钮。自动检查只在有新版本时出现，没有新版本或失败都不提示。
- **验证**：用 0.11.90 / 0.11.91 两个测试构建（单独的 appId 和 productName，不影响正在用的实例）加本机 generic 更新源。更新源只有 0.11.90 时手动检查显示“已是最新版本”，4 秒后消失；放上 0.11.91 后显示下载进度，随后出现“重启以更新”，菜单里同一项也变成“重启以更新”。远程模式的菜单显示服务器地址，点“改用本机曲库”后配置改回 `local`，应用重启进入本机曲库。

### M5 结论（2026-12-01，已完成）

**行为**
- electron-updater 读取打包时写入的 `app-update.yml`，正式版的更新源是 GitHub Releases。启动 15 秒后检查一次更新，之后每 6 小时检查一次；发现新版本就在后台下载。
- 下载完成后，标题栏里窗口按钮左侧会出现“重启以更新”按钮，按钮的 title 里写着新版本号。点击后静默安装，装完自动启动新版本。不点的话，会在下次正常退出时安装。应用不会自己重启，所以不会打断正在播放的音乐。
- 检查或下载失败（比如离线）只写入 `%APPDATA%/Audoria/logs/updater.log`，不打扰用户。（后来加了标题栏菜单里的手动检查，手动检查才会提示结果，见上文“标题栏菜单”。）
- 开发模式（未打包）不检查更新。

**应用图标**：`scripts/make-icon.mjs` 用 `web/public/icon-512x512.png` 生成 `build/icon.ico`，包含 16–256px 共 9 个尺寸。安装包、exe 和窗口都用这个图标；开发模式下窗口也显式设置成它。

**踩到的坑**：`electron-updater` 用 getter 在 CommonJS 的 exports 上定义 `autoUpdater`，`import()` 走 ESM 互操作时看不到这个 getter，拿到的是 `undefined`。所以改成静态导入，打包后变成 `require`。

**验证**：用 `-c.extraMetadata.version` 打了 0.9.90 和 0.9.91 两个测试包，更新源用一份临时配置改成本机的 generic 服务器（`http://127.0.0.1:8765/`），没有发布到 GitHub。
- 静默安装 0.9.90 并上传一首歌。15 秒后它发现了 0.9.91，1 秒左右下载完，标题栏出现按钮。
- 点击按钮后，约 16 秒完成静默安装并自动启动 0.9.91。曲库、localStorage 都保留，按钮消失。
- 安装后 exe 的图标是 Audoria 图标。
- 测试结束后已卸载，测试曲库、更新缓存和测试安装包都已删除。

**没有验证的**
- 正式的 GitHub Releases 更新源：要等 M6 的 CI 发布第一个 release 后才能验证。
- 增量下载：测试源上没有旧版本的 blockmap，所以回退成了全量下载。GitHub Releases 上每个版本都带有 blockmap，正式更新时应该能走增量下载。
- 安装包没有签名，electron-updater 不做签名校验（没有配置 `publisherName`）。以后签名时要一起配上。

### M6 结论（2026-12-02，v0.10.1 已发布）

**发布流程**：和现在发版一样，改 `web/package.json` 的版本号、提交，然后推送 `vX.Y.Z` tag。
- Docker workflow 照常构建镜像。
- 新增的 `.github/workflows/desktop.yml` 在 `windows-latest` 上构建安装包，版本号取自 tag（`-c.extraMetadata.version`），`apps/desktop/app/package.json` 里的版本号不需要跟着改。
- workflow 先用 `gh release create --draft` 建一个草稿 Release，electron-builder（`releaseType: draft`）把安装包、blockmap 和 `latest.yml` 传进去，最后由 workflow 执行 `gh release edit --draft=false --latest` 正式发布。已安装的客户端在下一次检查时（启动 15 秒后，或每 6 小时）就会收到更新。如果想先人工检查再放出，删掉最后那一步，改为在 GitHub 上手动发布。
- 之所以不让 electron-builder 自己创建 Release：v0.10.1 发布时，它并行上传两个文件，两边各建了一个同 tag 的 Release，一个只有 blockmap，另一个有 exe 和 `latest.yml`。
- 手动触发（workflow_dispatch）只构建不发布，安装包作为 artifact 上传。

**CI 步骤**：
1. `pnpm install --frozen-lockfile`；
2. `install-electron`，因为 electron 45 安装时不再自动下载二进制；
3. 在 `apps/desktop/app` 下执行 `npm ci`；
4. 构建 lyrics-core 和 web，干净 clone 里没有 lyrics-core 的 dist，必须先构建；
5. 打包桌面端并发布。

Electron 和 electron-builder 的下载缓存用 actions/cache 保存。

**本地验证**：在一份干净的 clone 里按 workflow 原样执行，只把发布改成 `never`、tag 设为 `v0.9.99`：
- 产出了 `Audoria Setup 0.9.99.exe`、blockmap 和 `latest.yml`，安装包里的 `app-update.yml` 指向 GitHub；
- 打包版自检通过。

途中踩到一个只出现在本机的问题：clone 放在 scratchpad 下时，NSIS 头文件路径长达 262 个字符，超过 Windows 的 MAX_PATH，导致打包失败。换到短路径后就正常了。CI 上的路径大约 150 个字符，不受影响。

**没有验证的**：在 GitHub 上真正跑一次，以及发布后已安装的客户端能否从 GitHub Releases 拉到更新（M5 里没验证的那一环）。这需要推送代码和 tag。

### 远程模式（2026-12-02，已完成）

桌面端可以直接连接自托管的 Audoria 服务器，不涉及同步：窗口直接打开服务器自己的 Web 界面。

- **切换**：在设置页的“曲库”分组里输入服务器地址，点“连接”。
  - 主进程先请求 `<origin>/api/v1/app/config`，确认那里跑的是 Audoria，然后把 `{ mode: 'remote', serverOrigin }` 写入 `desktop-config.json`（开发模式写入 `desktop-config-dev.json`），再重启应用。
  - 远程模式下不启动内嵌 API，窗口直接加载服务器地址。登录、探索等功能都和在浏览器里一样。
  - 同一个分组里显示当前服务器，并提供“改用本机曲库”按钮，点击后切回本地模式并重启。
- **地址处理**：
  - 不带协议时默认补成 https；
  - 地址里的路径会被丢掉，只保留 origin；
  - 只接受 http(s)。
  - 校验失败时分三种提示：地址无效、无法连接、这里没有 Audoria 服务器。
- **安全**：preload 也会注入服务器页面，但主进程只响应当前窗口所用 origin 发来的 IPC（本地是 `audoria://app`，远程是所连服务器）。离开这个 origin 的导航一律改用系统浏览器打开。
- **连不上时**：页面加载失败时弹出原生对话框，提供“重试 / 改用本机曲库 / 退出”三个选项，不会被困在打不开的页面上。
- **设置页**：本地桌面模式下隐藏“运行配置”分区。那里是服务器的部署配置，桌面端的这些配置由主进程固定。
- **验证**（开发模式，连接本机 8787 上的 API）：
  - 三种错误提示都正常显示；
  - 连接成功后重启，打开的是服务器界面：导航里有“探索”，一体化标题栏生效，`getInfo` 返回了服务器地址，没有 service worker；
  - “改用本机曲库”能重启回 `audoria://app`；
  - 配置指向一个打不开的地址时，启动后会弹出上述对话框。
- **限制**：服务器的 Web 版本要包含这次的设置页改动，界面里才会出现“改用本机曲库”按钮；连不上时的对话框不受这个限制。远程模式没有离线能力，那是阶段 2 同步要解决的问题。

## 需要你决定

1. ~~首发平台~~ **已定：先只做 Windows。** M6 改为只做 Windows CI，macOS 和 Linux 以后再说。
2. 签名预算：Apple Developer（每年 99 美元）；Windows 先不签名，还是用 Azure Trusted Signing。
3. 应用标识：`appId`（例如 `com.jannchie.audoria`）和安装包名。
4. ~~封面遮罩模型是否进入桌面版 v1~~ **已定：不进 v1。** 打包时排除 onnxruntime，做法见“M0 结论”。

### 托盘与开机启动（2026-12-03）

- 关闭窗口只是把它藏进托盘，音乐继续播放。页面关掉了后台节流（`backgroundThrottling: false`），藏起来时播放器照常计时、切歌。
- 托盘图标：左键点击显示窗口；右键菜单有“显示 Audoria”“开机时启动”“退出 Audoria”。只有从这里退出，或者更新、切换曲库触发退出时，应用才真正关闭（`before-quit` 设置 `quitting` 之后，`close` 才不再拦截）。
- 再次打开应用（单实例）会把藏起来的窗口显示出来。
- 开机启动用 `app.setLoginItemSettings` 注册，带 `--hidden` 参数，这样开机时只出现托盘图标，不弹窗口。开关在托盘菜单和标题栏菜单里都有，只有打包后的应用能开启。
- 托盘图标在构建时从 `build/icon.ico` 复制到 `app/dist/icon.ico`。
- **验证**（测试构建，单独的 appId）：关闭窗口后进程还在、窗口隐藏；再次启动后窗口重新出现；打开“开机时启动”后，注册表 `HKCU\…\Run` 里出现了带 `--hidden` 的启动项；用 `--hidden` 启动时窗口不显示，菜单里这一项是勾选状态；取消勾选后启动项被删除；退出后没有残留进程。
