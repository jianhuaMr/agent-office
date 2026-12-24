---
name: verify
description: "检查对 Agent Office 的改动：启动构建好的应用，回放会话把这次改动实际走一遍，再设法把它弄坏。任何改变应用行为或画面的改动，在推送前使用；只改文档或测试时不用。"
user-invocable: true
---

在仓库根目录运行。全程用 E2E 模式和临时目录：不读写真实的 `~/.claude`，不启动 Claude Code。这不代替 typecheck、单元测试和 E2E。

1. 构建：`npm run build`
2. 启动应用，把这次改动走一遍。在 `artifacts/verify/`（git 已忽略）放一个临时脚本，从下面这段起步（和 `tests/e2e/helpers.ts` 的 `launchApp` 是同一套做法）：

   ```js
   import { _electron as electron } from '@playwright/test';
   import { execFileSync } from 'node:child_process';
   import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
   import { tmpdir } from 'node:os';
   import { join } from 'node:path';

   const tmp = mkdtempSync(join(tmpdir(), 'ao-verify-'));
   const config = join(tmp, 'claude');
   mkdirSync(join(config, 'projects'), { recursive: true });
   mkdirSync(join(tmp, 'userData'));
   writeFileSync(join(tmp, 'userData', 'settings.json'), JSON.stringify({ onboardingDone: true, demoMode: 'off', locale: 'zh-CN' }));
   const env = { ...process.env, AGENT_OFFICE_E2E: '1', AGENT_OFFICE_USER_DATA: join(tmp, 'userData'), CLAUDE_CONFIG_DIR: config };
   delete env.NODE_OPTIONS;
   const app = await electron.launch({ args: ['.', '--no-sandbox'], env });
   const page = await app.firstWindow();
   await page.locator('[data-testid="app"][data-ready="true"]').waitFor();

   const replay = (name, ...more) =>
     execFileSync('node', ['scripts/replay.mjs', '--src', `fixtures/transcripts/${name}.jsonl`, '--config', config, '--speed', '8', '--quiet', ...more]);
   replay('permission-wait');
   // 从这里开始走改动：操作、等画面稳定（page.waitForTimeout）、截图
   await page.screenshot({ path: 'artifacts/screenshots/verify/01.png' });
   await app.close();
   ```

   Linux 上没有显示器时这样跑：`xvfb-run -a -s "-screen 0 1920x1080x24" node artifacts/verify/<脚本>.mjs`。
   这次改动会显示在哪些地方，就都看一遍：办公室、同事列表和详情、动态、挂件（`window.office.setWidgetEnabled(true)`）等。每处截图到 `artifacts/screenshots/verify/`，自己逐张看。
3. 设法弄坏它：回放到一半杀掉；同一份样本当成两个会话同时放（各加 `--session <新 id>`；有几份样本共用同一个会话 id，不加就会混成一个）；往会话文件末尾追加一行读不懂的内容；窗口缩到 1024×768；退出后用同一个临时目录再启动；英文界面（`locale: 'en'`）。
4. 报告跑了什么、看到了什么：命令、截图路径、页面报错条数。构建或启动失败就贴出错误原文。没看到的写“未核实”，不要写成通过。

这里看不到、要留给真机的，在报告里单独列出：真实的 Claude Code 会话、托盘和系统通知、多显示器、窗口被遮挡或隐藏、睡眠唤醒、安装包第一次打开。
