# 发版、CHANGELOG 与提交信息规则

本文是长期规则，适用于每一位贡献者（人或 AI）。目标有三个：

1. GitHub Releases 页面上每个版本都用中文说明改了什么、用户需要注意什么；
2. 任何人都能只看仓库就追溯每个版本是怎么一步步来的、为什么这样做，细到最小的改动；
3. 一个版本号永远只对应一个构建。

## 一、怎么发版

版本号的唯一来源是 `package.json` 的 `version`。发一个新版本：

1. 把 `package.json` 的 `version` 改成新版本号（只增不减，例如 `0.1.5` → `0.1.6`）。
2. 在 `CHANGELOG.md` 最上面加对应小节 `## v<版本> — YYYY-MM-DD`（格式见下文）。
3. 这两处改动放在同一个提交里（“发版提交”），推到 `main`，再推到 `release` 分支：
   `git push origin main && git push origin main:release`。

`.github/workflows/release.yml` 随后会：

- 从 `package.json` 读出版本号；
- 如果远端已经存在标签 `v<版本>`，**立即失败**（绝不覆盖、绝不重新上传）；
- 如果 `CHANGELOG.md` 里没有 `## v<版本>` 小节，**立即失败**；
- 在 macOS / Windows / Linux 上打包（macOS 上每个 `.app` 都要通过 ad-hoc 签名检查 `codesign --verify --deep --strict`，本机架构能运行的还要真正启动一次，见 `scripts/verify-mac-app.mjs`；不通过就不上传），然后创建**已发布**的 Release `v<版本>`，说明文字取自该 CHANGELOG 小节（`scripts/release-notes.mjs`）；
- 最后把**其他所有已有 Release** 的说明文字按 `CHANGELOG.md` 同步一遍（只改文字，从不动安装包）。所以修正旧版本的说明，只需改 CHANGELOG 并随下一次发版生效。

其他触发方式：

- 推送标签 `v*`：标签必须等于 `package.json` 的版本，同样检查 CHANGELOG，且该标签还没有 Release；创建的是**草稿** Release，人工检查后再发布。
- 手动运行（Run workflow）：只做同样的检查并打包，不创建 Release。

本地检查：`node scripts/release-notes.mjs check <版本>`；预览说明：`node scripts/release-notes.mjs notes <版本>`。

### 发版前试用（试用包）

在 GitHub 的 Actions → Release → Run workflow 里选要试用的分支，保持 `preview` 勾选，就会打出试用包：

- 版本号是“下一个补丁版本 + `-preview.<运行编号>`”，例如 `package.json` 写着 `0.2.0` 时是 `0.2.1-preview.7`；仓库里的 `package.json` 不改。
- 准备次版本 / 主版本的分支，在 `preview_base` 里填即将发布的版本号（例如 `0.3.0`），试用包就是 `0.3.0-preview.<运行编号>`。它必须是纯粹的 `x.y.z`，并且比 `package.json` 的版本新，否则这次运行直接失败；留空就是上面的“下一个补丁版本”。命令行：`gh workflow run release.yml --ref <分支> -f preview=true -f preview_base=0.3.0`。本地查看：`node scripts/release-notes.mjs preview <package.json 版本> <编号> [<preview_base>]`。
- 安装包只放在那次运行页面的 Artifacts 里（Windows / Linux 是 `packages-<系统>-<版本>`），**不建标签、不建 Release**，不占用任何正式版本号，也不需要 CHANGELOG 小节。
- macOS 试用包只有一个文件：Artifacts 里的 `Agent-Office-mac-<版本>`，里面是一个通用（universal）dmg，Apple 芯片和 Intel 的 Mac 都能用，不用挑。正式版仍然分 arm64 / x64 两套 dmg + zip。
- macOS 试用包和正式版一样是 ad-hoc 签名、未经公证。用浏览器下载的，第一次打开要走 README 里的“系统设置 → 隐私与安全性 → 仍要打开”，或者执行 `xattr -dr com.apple.quarantine "/Applications/Agent Office.app"`；用 `gh run download` 在终端里下载的文件不带“从互联网下载”的标记，不会被拦。每个新的试用包对 macOS 来说都是一个新的应用，“仍要打开”和文件夹、终端的访问询问都可能再出现一次。（按 macOS 文档整理，尚未在真机上逐步核对。）
- 试用包比已发布的版本新，自动更新不会把它退回去；它又比即将发布的正式版旧，正式版发布后会自动升级上去。
- 试用包和正式版共用本机数据目录。

取消 `preview` 勾选时，手动运行和以前一样：按 `package.json` 的版本号做同样的检查并打包，不创建 Release。

## 二、不可变规则

- **一个版本号 = 一个构建。** Release 一旦发布，安装包永不替换、永不重新上传、Release 不删除重建。
- 发布后发现问题：修复后**发一个新版本号**，并在新版本的“注意事项”里写明。
- 构建失败但 Release 尚未创建时，可以修好后用同一版本号重新推送；一旦 Release 已创建，就只能换新版本号。
- 已发布版本的**说明文字**可以修正（改 `CHANGELOG.md`），安装包不行。

## 三、CHANGELOG 怎么写

`CHANGELOG.md` 在仓库根目录，中文，最新的版本在最上面。每个版本一节：

```markdown
## v0.1.6 — 2027-01-10

### 新功能
- 面向普通用户的一句话说明。

### 改进
### 修复
### 注意事项
- 升级前后用户需要知道的事（行为变化、已知问题、需要手动操作的地方）。

### 开发记录
- `abc1234` 提交标题
  - 为什么：只在不显然时写一行技术原因。
```

- 没有内容的小节（新功能 / 改进 / 修复 / 注意事项）直接省略。
- 前四节写给普通用户：说清楚“现在能做什么 / 有什么不同”，不写实现细节。
- “开发记录”列出这个版本的**每一个**提交：`git log --format='%h %s' v<上一版>..HEAD`，一行一个；不显然的改动下面加一行“为什么”（只写技术原因）。
- 发版提交本身无法写出自己的哈希，列在最后，写成“（本提交）版本号与 CHANGELOG”。
- 只写能核实的事实，不编造。

## 四、提交信息

- 每个改动，无论多小（包括错别字、配置、文档），都是一个提交，并且会出现在 CHANGELOG 的“开发记录”里。不要把无关改动混进一个提交。
- **标题写“做了什么”**（英文，祈使语气，前缀如 `[WPx]`）；**正文写“为什么”**（技术/产品理由、取舍、被否定的方案）。
- 不改写已推送的历史（不 `rebase` / `amend` / `force push` 已推送的提交），否则 CHANGELOG 里的哈希会失效。
- 本仓库是公开的：提交信息、CHANGELOG、Release 说明里不得出现维护者的任何个人信息（见 `CLAUDE.md`），理由只写技术/产品原因。
