# 阶段 1：本地桌面版

总体路线见 [../roadmap.md](../roadmap.md)。

## 范围

**要做**：Electron 桌面端内嵌现有的 `api/`（API 和 worker），使用本地 SQLite 和 fs 存储；支持导入本地文件、播放、编辑歌词与元数据；自动更新；Windows、macOS、Linux 三平台在 CI 中构建。

**不做**：同步、账号、远程服务器、“探索”（musicdl）、监视文件夹。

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
   - 只有设置了 `AUDORIA_LOAD_DOTENV` 或处在服务器模式时才读取 `.env`。桌面端只通过环境变量传配置。
   - 新增 `FFMPEG_PATH` 和 `FFPROBE_PATH`，`runMediaTool` 优先使用它们。
2. **入口拆分**
   - `createApp({ serveFrontend: string | null })` 返回 Hono app，内容就是现在 `index.ts` 里拼装的部分。
   - `startWorker({ signal })` 返回 Promise，`signal` 触发后退出循环。
   - `index.ts` 和 `worker.ts` 改为调用上面两个函数的薄包装；Docker 和 `pnpm dev` 不受影响。
   - 新增 `desktop.ts` 入口：在同一进程里启动 API 和 worker，监听随机端口，再通过 `process.parentPort` 把端口报告给主进程。
3. **功能开关**（环境变量，默认值等于现状）
   - `FEATURE_EXPLORE`：关闭时不注册 musicdl 相关路由，worker 也不领取导入任务。
   - `AUTH_MODE=secret|desktop|none`：现在的行为对应 `secret`。
   - `ALLOW_GUEST_READ`：默认 `true`，桌面端设为 `false`。
   - `CORS_ORIGINS`：桌面端不开 CORS。
   - 通过 `GET /app/config`（已存在）把 `features` 暴露给前端。
4. **前端**
   - 根据 `features.explore` 隐藏“探索”导航和相关入口。
   - preload 通过 `contextBridge` 暴露 `window.audoriaDesktop`（版本号、更新状态、打开数据目录等）。检测到它时不注册 service worker，也不显示 PWA 更新提示。

### `apps/desktop`

- **技术栈**：Electron、electron-builder、electron-updater；main 和 preload 用 TypeScript，用 esbuild 打包。
- **API 打包**：用 esbuild 把 `api/src/desktop.ts` 打成单个文件，原生模块作为 external：
  - `better-sqlite3` 需要按 Electron 的 ABI 重新编译（`@electron/rebuild`）；
  - `sharp` 和 `onnxruntime-node` 基于 N-API，一般不需要重编，但要验证；
  - `kuromoji` 的词典文件和原生模块放进 `asarUnpack`。
  - pnpm 的符号链接布局与 electron-builder 配合不好，所以 `apps/desktop` 要么只安装上述原生依赖，要么单独使用 `node-linker=hoisted`。**这是本阶段最大的技术风险，最先验证。**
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
  - macOS 不签名就无法自动更新（Squirrel.Mac 要求签名），需要 Apple Developer 账号（每年 99 美元）并做公证。
  - Windows 不签名也能装，但会出现 SmartScreen 警告；可以用 Azure Trusted Signing（月付，价格较低）。
  - Linux 发布 AppImage，自动更新不需要签名。

### CI

新增 `.github/workflows/desktop.yml`，在推送 `v*` tag 时触发：
- 矩阵包含 `windows-latest`、`macos-latest`（arm64 和 x64）、`ubuntu-latest`；
- 依次构建 `web/dist`、打包 API、执行 electron-builder，以 draft 形式发布到 GitHub Release；
- 手动确认后再改成正式发布，electron-updater 只会看到正式发布的版本；
- 版本号和 `web/package.json` 保持一致，沿用现在的 `version: vX.Y.Z` 提交方式。

## 里程碑

每个里程碑都能单独验证、单独合入。

| # | 内容 | 验证方式 |
|---|---|---|
| M0 | **打包验证原型**：最小的 Electron 应用加载 `better-sqlite3`、`sharp`、`onnxruntime-node` 和 ffmpeg，在 Windows 上打出安装包 | 在一台干净的 Windows 机器上安装后，四项都能正常调用 |
| M1 | `api/` 可嵌入：配置注入、入口拆分、ffmpeg 路径可配、功能开关 | 现有测试全部通过；`pnpm dev` 和 Docker 镜像的行为不变 |
| M2 | `AUTH_MODE=desktop` 认证、`Host` 校验、关闭游客读取；新增对应测试 | 测试覆盖：缺少或带错令牌时返回 401，`Host` 不符时被拒绝 |
| M3 | `apps/desktop` 开发模式：utilityProcess、`audoria://` 协议、preload、按功能开关隐藏“探索”、停用 service worker | `pnpm desktop:dev` 能导入本地文件、播放、拖动进度条；重启后 localStorage 还在 |
| M4 | Windows 安装包，包含 ffmpeg 和原生依赖 | 干净机器上从安装到播放全流程可用 |
| M5 | 自动更新 | 先装 v0.10.0，再发布 v0.10.1，应用能自动下载并在重启后完成更新 |
| M6 | 三平台 CI，处理签名 | 推送 tag 后，三个平台的产物都出现在 draft Release 中 |
| M7 | 桌面细节：托盘、单实例、窗口状态、数据目录入口 | 手工检查清单 |

## 需要你决定

1. 首发平台：只做 Windows，还是三平台一起？这决定 M6 是否进入首发。
2. 签名预算：Apple Developer（每年 99 美元）；Windows 先不签名，还是用 Azure Trusted Signing。
3. 应用标识：`appId`（例如 `com.jannchie.audoria`）和安装包名。
4. 封面遮罩模型是否进入桌面版 v1。它最占资源，不放也不影响主要功能。
