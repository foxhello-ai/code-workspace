# 安装与运行

Code Workspace 以本机 Web 服务形式运行，支持 macOS、Linux 和 Windows 11 x64。安装脚本只下载编译好的 Release 和生产依赖，无需克隆源码、执行 npm install 或编译。Windows 不依赖 WSL 或 Git Bash。

## 前置条件

- Node.js 22 或更高版本
- Git 2.39 或更高版本（worktree 登记使用 `git worktree list --porcelain -z`）
- macOS/Linux：`curl`、`tar`，以及 `sha256sum` 或 `shasum`
- Windows：Windows PowerShell 5.1 或 PowerShell 7，x64 系统

Windows 缺少运行环境时可执行以下命令，完成后重新打开 PowerShell：

```powershell
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Git.Git -e
```

服务默认仅监听 `127.0.0.1:43110`，不会暴露到局域网或互联网。

v1.2.0 更新 Git / Worktree 工作台，打开目录后先进入界面再后台初始化，并将登录、工作区和编辑器按需加载。具体变更见[更新日志](../CHANGELOG.md)。已有用户重复执行下面的安装命令即可升级，配置和密码会保留。

v1.1.4 修复了局域网 HTTP 页面缺少 `crypto.randomUUID` 导致无法发起请求的问题。会话 ID 在 HTTPS/localhost 优先使用原生 UUID 接口，局域网 HTTP 使用 `crypto.getRandomValues` 生成 UUID；两种方式均使用安全随机数。HTTPS 仍是远程访问的推荐配置，HTTP 不加密密码及文件内容。

生产环境不提供固定默认密码，未配置 `APP_PASSWORD` 时拒绝启动。脚本安装自动生成随机密码；曾经使用旧版默认密码的安装应立即修改配置并执行 `code-workspace restart`。升级保留现有密码，因此升级本身不会替换已使用的旧密码。

## 一条命令安装

**macOS / Linux**：安装最新版、校验发布包、生成随机访问密码并启动服务：

```bash
curl --http1.1 -fsSL https://raw.githubusercontent.com/foxhello-ai/code-workspace/main/scripts/install.sh | bash
```

**Windows 11 x64**：在普通 PowerShell 窗口执行：

```powershell
irm https://raw.githubusercontent.com/foxhello-ai/code-workspace/main/scripts/install.ps1 | iex
```

两个脚本都会下载平台对应的发布包，校验 SHA-256、安装到当前用户目录并在后台启动，无需管理员权限来安装 Code Workspace。安装完成后访问 `http://127.0.0.1:43110`，终端会输出随机访问密码。

macOS/Linux 密码保存在 `~/.config/code-workspace/config.env`；Windows 保存在 `$env:LOCALAPPDATA\CodeWorkspace\config\config.json`，配置目录 ACL 仅允许当前 Windows 账户读取。在页面使用 `D:\projects\my-project` 等路径打开 Windows 本机目录。

如果旧版 Windows 安装脚本在 `Set-Acl` 处报告缺少 `SeSecurityPrivilege`，在同一 Windows 账户下重新执行上面的在线安装命令即可。修复后的脚本仅写入配置目录的访问权限（DACL），不修改审计权限、所有者或所属组，不需要授予系统特权或切换管理员账户；已有配置和密码会保留。本次修复位于在线 `main/scripts/install.ps1`，也适用于安装指定版本的成品包。

安装脚本从 GitHub Latest Release 的稳定下载地址获取发布包，并对下载内容执行 SHA-256 校验，不依赖 GitHub API 配额。需要安装指定版本时：

```bash
curl --http1.1 -fsSL https://raw.githubusercontent.com/foxhello-ai/code-workspace/main/scripts/install.sh | CODE_WORKSPACE_VERSION=1.2.0 bash
```

Windows 指定版本：

```powershell
$env:CODE_WORKSPACE_VERSION = '1.2.0'
irm https://raw.githubusercontent.com/foxhello-ai/code-workspace/main/scripts/install.ps1 | iex
```

### 下载失败：HTTP/2 framing layer

`curl: (16) Error in the HTTP2 framing layer` 表示下载连接的 HTTP/2 协议处理失败。入口命令的 `--http1.1` 仅影响安装脚本本身的下载；安装脚本也会对发布包和校验文件使用 HTTP/1.1，因此重新执行上面的在线安装命令即可使用修复。

下载遇到连接中断、超时或可重试的 HTTP 服务错误时，最多重试 3 次，每次重新下载临时文件，仍执行 SHA-256 校验。连接超时为 15 秒，单次传输最多等待 10 分钟；下载或校验失败时保留原服务、版本和配置。HTTP 404 等不可重试错误会直接停止。此修复在 `main/scripts/install.sh`，安装 v1.2.0 等已有成品包时同样生效。

## 日常使用

macOS/Linux 安装目录为 `~/.local/share/code-workspace`，命令会链接到 `~/.local/bin/code-workspace`。若该目录不在 `PATH` 中，执行：

```bash
export PATH="$HOME/.local/bin:$PATH"
```

可写入 shell 配置文件使其永久生效，例如 `~/.zshrc` 或 `~/.bashrc`。

Windows 安装到 `$env:LOCALAPPDATA\CodeWorkspace`，命令位于该目录的 `bin\code-workspace.cmd`；脚本会加入用户 PATH 并更新当前 PowerShell。使用 CMD 启动器避免受 `.ps1` 执行策略影响，无需修改系统执行策略。两类安装均支持：

```bash
code-workspace start
code-workspace status
code-workspace logs
code-workspace restart
code-workspace stop
```

安装脚本会自动执行 `start`，关闭安装终端后服务继续运行；当前不注册系统服务或开机自启。macOS/Linux 日志位于 `~/.local/state/code-workspace/server.log`，PID 位于同目录的 `server.pid`。Windows 日志与进程状态分别位于安装目录的 `state\server.log`、`state\server.json`。

重新执行安装命令即可升级到最新 Release。脚本会保留配置和密码，先停止原安装服务，再切换并启动所选版本，确保运行进程加载新代码。升级前请保存编辑内容。旧版本保存在安装目录的 `versions` 下；macOS/Linux 用 `current` 符号链接指向当前版本，Windows 用 `current.json` 记录路径，不需要创建符号链接。

Windows 服务管理通过随机实例标记确认 PID 归属，停止命令不会终止 PID 已复用的其他程序；启动时会检查端口和健康检查的实例标记，避免把另一个服务误认作启动成功。端口占用时会报错并保留日志。

## 配置

配置文件为 `~/.config/code-workspace/config.env`：

```ini
HOST=127.0.0.1
PORT=43110
APP_PASSWORD=安装时生成的随机密码
REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=false
```

修改端口或密码后执行 `code-workspace restart`。可以在命令前传入环境变量临时覆盖，例如：

```bash
PORT=43111 APP_PASSWORD='replace-with-a-strong-password' code-workspace restart
```

Windows 配置使用 JSON：

```json
{
  "HOST": "127.0.0.1",
  "PORT": 43110,
  "APP_PASSWORD": "安装时生成的随机密码",
  "REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT": false
}
```

在 PowerShell 中修改配置后执行 `code-workspace restart`；或通过 `$env:PORT = '43111'` 临时覆盖。可通过 `CODE_WORKSPACE_HOME` 自定义安装根目录，`CODE_WORKSPACE_BIN_DIR` 自定义命令目录；两个平台均支持路径中包含空格，Windows 还验证中文路径。

### SSH 远程只读工作区

中心服务可以通过 SSH 读取远程 Git，不需要在远程主机安装 Code Workspace。普通模式只需要 SSH、Git、POSIX `sh` 和 `head`，只限制应用发出的请求。要限制泄漏密钥的权限，先在远端部署 [专用只读账号和 Forced Command 守卫](remote-ssh-git-migration.md#11-ssh-连接隔离与强制命令只读账号)（另需 Python 3），再从中心服务配置启用 `forcedCommand: true`。登录本机后，在首页选择「SSH 远程工作区」并进入「管理 SSH 主机」，可从 SSH Config 导入显式 Host 别名，也可以手动填写主机。先测试连接，再设置授权根目录和默认目录；之后通过目录浏览器选择目录并显式打开工作区。

主机可以在中心服务本机通过管理界面手动填写，也可以直接编辑配置文件。配置默认保存在 `~/.code-workspace/remote-git.json`；如需要从远程浏览器管理，设置 `REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=true`（仍需登录，且只建议在可信网络启用）。也可以使用 `REMOTE_GIT_CONFIG` 指向服务端文件：

```ini
REMOTE_GIT_CONFIG=/etc/code-workspace/remote-git.json
# 默认仅中心服务本机可管理；可信网络下可显式开启远程浏览器管理
REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=false
REMOTE_GIT_SSH_CONTROL_PERSIST_MS=0
REMOTE_GIT_CACHE_MS=30000
GIT_STATUS_LIMIT=40
```

推荐配置授权根目录：

```json
{
  "hosts": [{
    "id": "dev-01",
    "name": "开发机 01",
    "sshHost": "dev-01",
    "rootPath": "/srv/projects",
    "defaultPath": "/srv/projects"
  }]
}
```

SSH 远程模式默认先显示全部仓库和 Worktree，点击仓库后才加载 Graph；支持按需文件树、UTF-8 只读预览及逐文件修改 Diff。它不支持远程保存、fetch、分支切换或删除 Worktree。客户端默认关闭 Agent、TTY、端口转发、ProxyCommand/ProxyJump 和 ControlMaster，并只使用解析后的安全 SSH 字段。主机管理仅允许中心服务本机的回环登录会话；不要把私钥内容写入 JSON 或通过浏览器提交。默认启用 `BatchMode=yes` 和 `StrictHostKeyChecking=yes`。完整说明见 [SSH 远程 Git 改造文档](remote-ssh-git-migration.md)。

## 发布维护者

源码构建采用临时目录生成、资源校验、最后切换首页的发布方式，并保留三个构建的哈希资源。线上构建验证、安装升级兼容、静态回滚及 Cloudflare 缓存故障处理见[静态发布说明](static-deployment.md)。

GitHub Actions 对 `main`、PR 和手动触发执行 Linux/macOS/Windows 三系统检查。推送与 `package.json` 版本完全一致的 tag 时，三个系统全部通过后才创建 Release。例如当前版本为 `1.2.0`：

```bash
git tag v1.2.0
git push origin v1.2.0
```

上面的 tag 命令仅用于演示流程。已发布 tag 不应覆盖；发布新内容时先更新 `package.json` 和 `package-lock.json` 的版本，再创建新 tag。推送 `main` 只运行验证，不公开 Release；一键安装取得的是最新已发布版本。

Release 包含 macOS/Linux 的 `code-workspace-<version>.tar.gz`、Windows x64 的 `code-workspace-<version>-windows-x64.zip`，以及对应 `latest` 别名和 SHA-256 文件。ZIP 在 Windows runner 构建，附带 Windows 生产依赖；包内包含中英文 README，不包含 `src` 或 TypeScript 编译器。工作流位于 `.github/workflows/release.yml`。

公开发布前，工作流还执行安装回归：首次/重复安装、升级后实际运行版本、配置与密码保留、错误校验和拒绝，以及真实生产包的页面资源、登录和 Git/Worktree API。可在本地复现：

```bash
npm run package:release
CODE_WORKSPACE_TEST_ARCHIVE="release/code-workspace-$(node -p 'require("./package.json").version').tar.gz" node --test scripts/install.test.mjs scripts/service-manager.test.mjs
```

Windows 维护者验证（使用随系统提供的 Windows PowerShell 5.1 执行安装脚本）：

```powershell
npm.cmd run package:release
$version = node -p "require('./package.json').version"
$env:CODE_WORKSPACE_TEST_ARCHIVE = "release/code-workspace-$version-windows-x64.zip"
node --test scripts/install.test.mjs scripts/service-manager.test.mjs
```

Windows 安装测试会在独立子进程中移除并检查 `SeSecurityPrivilege`、备份、恢复和取得所有权特权，再执行安装。首次安装、重复安装及升级还验证配置目录仅允许当前账户访问、配置文件继承该权限，并保留原密码、所有者和所属组。Windows 脚本检查分别使用 PowerShell 5.1 和 7；本地可设置 `$env:CODE_WORKSPACE_TEST_POWERSHELL = 'pwsh.exe'` 切换为 PowerShell 7。
