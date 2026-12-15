# Agent Office

把你电脑上正在运行的 Claude Code 智能体变成一间**活的像素办公室**的桌面应用（Electron + React + Canvas）。
设计文档见 [`docs/DESIGN.md`](docs/DESIGN.md)，实现者守则见 [`docs/AGENTS.md`](docs/AGENTS.md)。

> 当前为 WP0 脚手架阶段：主进程各模块为桩实现，界面与引擎为占位版本。

## 环境要求

- Node.js ≥ 22.12（npm 10）
- `npm install` 后，Electron 二进制会在**第一次运行**时自动下载（也可手动：`node node_modules/electron/install.js`）
- 派活功能使用本机已安装的 `claude` CLI（应用不打包 SDK 的平台原生 CLI）

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式（electron-vite：渲染进程 HMR，主进程/预加载改动自动重启） |
| `npm run build` | 生产构建到 `out/`（main ESM / preload CJS / renderer 多页面） |
| `npm start` | 预览已构建的应用（先 `npm run build`） |
| `npm run typecheck` | 类型检查（`tsconfig.node.json` + `tsconfig.web.json`） |
| `npm test` | 单元测试（vitest，`tests/unit/**/*.test.ts`） |
| `npm run test:e2e` | 端到端测试：先构建，再用 Playwright 启动**构建产物**；无显示器时自动套 `xvfb-run` |
| `npm run playground` | 只启动渲染进程的 Vite 服务器，在普通浏览器打开 `/playground.html`、`/index.html`（自动使用浏览器 mock） |
| `npm run shot -- --url-path /playground.html --out wp2/office` | 无需 Electron 的页面截图（见 `scripts/shot-playground.mjs` 顶部说明） |
| `npm run icons` | 重新生成图标（`resources/icon.png`、`resources/tray/*`） |
| `npm run package:linux` / `package:win` / `package:mac` | electron-builder 打包到 `release/` |

## 目录结构

```
src/
  shared/            契约：types / events / ipc / tools / settings（架构师维护）
  main/
    index.ts         启动编排：settings → core → shell → linkage，退出时逆序释放
    contracts.ts     主进程模块契约
    ipc.ts           类型安全的 IPC 帮助函数：handle / onSend / sendTo
    paths.ts         out/、preload、resources 路径（开发/打包通用）
    sdk.ts           懒加载 ESM 的 @anthropic-ai/claude-agent-sdk
    core/ (WP1)  shell/ (WP3)  linkage/ (WP3)
  preload/           window.office（OfficeAPI）完整实现
  renderer/
    index.html / widget.html / playground.html
    src/engine/ (WP2)  src/ui/ (WP4)  src/mock/（浏览器 mock 与假数据）
tests/
  unit/              vitest（node 环境）；需要 DOM 类型的渲染进程测试放 tests/unit/renderer/
  e2e/               Playwright + Electron（helpers.ts 提供 launchApp / waitForLog）
scripts/             图标生成、截图、E2E 运行器、playground 服务器
resources/           应用图标与托盘图标（打包时作为 extraResources）
```

路径别名：`@shared/*` → `src/shared/*`（main / preload / renderer / vitest 通用）。

## 在容器 / root 环境下运行

Linux 下以 root 运行时 Chromium 要求关闭沙箱，且必须在**命令行**上指定：

```bash
npm run dev -- --noSandbox
ELECTRON_DISABLE_SANDBOX=1 npm start
xvfb-run -a npm run dev -- --noSandbox   # 无显示器
```

E2E 已自动传入 `--no-sandbox`。测试用环境变量：`AGENT_OFFICE_E2E=1`、`AGENT_OFFICE_USER_DATA=<dir>`、`CLAUDE_CONFIG_DIR=<dir>`。
