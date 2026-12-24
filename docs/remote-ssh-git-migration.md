# SSH 远程 Git 查看改造方案与落地清单

## 1. 目标

将 Code Workspace 的 Git 只读查看能力扩展为“中心服务通过 SSH 访问远程主机”，远程主机不安装 Node.js、Code Workspace 或专用 Agent，只需要 SSH 服务、Git 和仓库访问权限。

支持的第一阶段能力：

- 远程主机/仓库目标配置与连接测试
- Git refs、分支、Tag
- Commit Graph 与历史分页
- 提交详情、提交文件列表、提交 Diff
- Worktree 登记、分支、HEAD、锁定/失效状态
- Worktree 的只读状态、ahead/behind、未被远程引用包含的提交数量

明确不在本阶段实现：

- 远程文件树、Monaco 编辑、远程保存
- 远程文件监听
- 远程分支切换、fetch、worktree 删除等写操作
- 允许用户直接输入任意 SSH 命令、主机、路径

## 2. 设计原则

1. **Git 查询逻辑复用**：Graph、提交、Diff 的解析逻辑只依赖统一的 GitRunner，不区分本地或 SSH。
2. **数据源隔离**：本地工作区和 SSH 远程目标分别建模，远程路径不进入本地 fs API。
3. **默认只读**：SSH runner 只执行系统生成的 Git 查询命令；写命令默认拒绝。
4. **配置优先**：远程主机和仓库路径由服务端配置文件声明，浏览器只能选择已配置目标。
5. **安全失败**：BatchMode、StrictHostKeyChecking、超时、输出限制、错误脱敏和参数转义必须统一处理。
6. **兼容本地功能**：现有本地工作区、文件编辑、watcher 和验收测试保持不变。

## 3. 分阶段任务

### 阶段 0：文档与边界（本次完成）

- [x] 明确远程 Git 只读范围
- [x] 明确本地数据源与 SSH 数据源边界
- [x] 定义配置格式、API 和安全策略
- [x] 形成本文档并按顺序执行后续任务

### 阶段 1：Runner 抽象与 SSH 执行器

- [x] 定义 `GitCommandRunner` 接口
- [x] 保留 `GitRunner` 作为本地实现，保证现有测试兼容
- [x] 增加 `SshGitRunner`
- [x] 实现 SSH 参数、远程 Shell 参数安全转义
- [x] 强制 BatchMode、HostKey 校验、连接/命令超时和输出上限
- [x] 增加 runner 单元测试

### 阶段 2：远程目标配置与后端 API

- [x] 增加 SSH Host/Remote Target 类型
- [x] 从服务端配置加载远程目标
- [x] 增加列出目标、连接测试 API
- [x] 目标 ID 使用 `hostId + remotePath` 稳定生成
- [x] 禁止浏览器传任意 hostname、私钥和命令

### 阶段 3：Git 查询服务适配

- [x] 将 `GitService` 的数据源依赖改成接口
- [x] 本地 `WorkspaceService` 继续作为本地数据源
- [x] 增加远程 Git 数据源，提供 repository、runner、refs、worktree registry
- [x] 复用现有 status、graph、history、commit、diff 解析逻辑
- [x] 远程 `history` 与 `graph` API 分别分发；前端列表/图模式复用同一套交互组件
- [x] 远程禁用 switch/fetch/remove 等写操作

### 阶段 4：Worktree 远程适配

- [x] 远程解析 `git worktree list --porcelain -z`
- [x] 远程 worktree 路径仅作为远端展示字段
- [x] 远程 worktree 状态使用 SSH runner 查询
- [x] 本地 editor occupancy、workspacePath、文件保护逻辑不作用于远程目标
- [x] 增加远程 worktree 集成测试

### 阶段 5：前端目标选择与展示

- [x] 增加远程主机/仓库选择入口
- [x] 远程目标展示 host、仓库路径、分支和连接状态
- [x] 将现有 Graph、History、Commit Detail、Diff、Worktree 组件统一接入远程 target；远程入口复用 `GitWorkspace`、`HistoryPanel`、`GitDiff` 和 `WorktreePanel`
- [x] 远程模式显式展示“SSH 只读”边界
- [x] 远程模式隐藏文件树、编辑/保存、分支切换、fetch、清理预览、本地文件跳转和二进制图片预览控件

### 前端统一接入说明（第一阶段现状，下一阶段入口见阶段 7）

远程入口位于打开本地工作区页面下方。选定 `targetId` 后，页面进入与本地 Git 工作台相同的交互结构：

- `GitWorkspace source="remote"` 复用提交历史、Graph、分页、范围筛选、提交详情和提交 Diff。
- `HistoryPanel` 通过 `remoteRefs`、`remoteGraph`、`remoteCommit`、`remoteCommitDiff` 访问 SSH API。
- `WorktreePanel source="remote"` 复用 Worktree 筛选、状态、详情和定位提交图。
- `GitDiff source="remote"` 只允许提交 Diff；远程二进制图片不通过本地文件 API 预览。
- 远程模式不渲染工作区修改、文件树、编辑保存、分支切换、fetch 和清理预览。

这保证本地和远程不再维护两套 Graph/History/Commit/Worktree 展示逻辑，同时保留远程只读边界。

### 阶段 6：验证与文档

- [x] 本地回归测试
- [x] SSH runner mock/模拟传输测试
- [x] 真实 SSH 主机正向验收：通过应用 API 使用非默认端口的 SSH 别名读取仓库，结果见第 8 节
- [ ] 真实环境异常场景验收（主机指纹、权限拒绝、超时、无 Git）
- [x] 更新 README、安装文档和安全说明
- [x] SSH 默认关闭 ControlMaster，普通模式可显式开启隔离复用；查询仍受超时和输出上限约束
- [x] P0：Worktree 登记列表先返回，后台分批读取状态，支持选中优先和继续读取
- [x] P0：按远程目标缓存 Graph/历史首页、refs、分支、状态、提交、Diff 和 Worktree；合并重复请求并支持手动刷新
- [x] 本地 Chrome 连接真实 SSH 目标：登录、Graph 首屏、Worktree 列表、按需读取、继续读取及刷新
- [ ] P1：跨用户、跨目标的 SSH 并发限制及已启动命令的取消机制

### 阶段 7：方案 B · SSH 远程只读工作区（已实现）

本阶段替代阶段 5 的首页单仓库查看器。首页选「SSH 远程工作区」→ 选择或管理主机 → 浏览或输入目录 → 「打开工作区」→ 默认查看首个仓库的「Git → 提交历史」。可切换仓库，不拼接不同仓库的提交图；Worktree 和文件保留为辅助视图。

| 顺序 | 状态 | 交付及验收条件 |
| --- | --- | --- |
| P0-01 | 已完成 | 首页统一提供「本地工作区」和「SSH 远程工作区」，默认本地。 |
| P0-02 | 已完成 | 首页不嵌入 Graph。即使只有一台主机，选择主机也只回填目录，不自动连接、打开或加载 Git 数据。 |
| P0-03 | 已完成 | 未配置主机时仍可进入「管理 SSH 主机」，填写别名或地址、显示名、用户、端口和目录。 |
| P0-04 | 已完成 | 可从中心服务用户的 `~/.ssh/config` 导入显式 Host 别名。列表不递归解析 Include、不展示通配项；其他别名可手填。 |
| P0-05 | 已完成 | 新增、编辑和确认删除写入服务端 JSON。采用临时文件和原子替换，POSIX 文件权限 0600；删除主机不删除远端文件。 |
| P0-06 | 已完成 | 保存前或对已存主机独立测试 SSH 连接，查询 HOME 和 Git 版本，无须指定仓库。 |
| P0-07 | 已完成 | 支持手动绝对路径、目录浏览、面包屑、上一级和 Git 标识。选择目录后仍需显式打开。 |
| P0-08 | 已完成 | 发现当前目录与子仓库，默认深度 1、最多 200 个目录、超时 5000 ms。跳过隐藏子目录、符号链接和常见依赖/构建目录；提示跳过、截断或失败。 |
| P0-09 | 已完成 | 独立工作台显示主机、路径和「SSH 只读」。可按仓库查看 Graph、提交、文件 Diff 和工作区修改，也可仅浏览没有 Git 仓库的目录。 |
| P0-10 | 已完成 | 按 `git-common-dir` 分组汇总全部 Worktree。共享仓库只列一次，发现的关联工作目录仍可分别查看修改。先显示登记，再分批加载状态。 |
| P0-11 | 已完成 | 关闭返回入口。浏览器保留最近 10 个成功打开的主机 ID 和目录，可重开或移除记录。 |
| P0-12 | 已完成 | 限制本机管理、授权目录和动态工作区会话；覆盖越界、符号链接、关闭失效、跨会话、空目录、多仓库和本地回归。真实 SSH 浏览器验收见第 10 节。 |

**方案 B 的文件能力**：目录树按需展开，每层最多 2000 项。Monaco 仅预览 UTF-8 文本，大小上限为 `min(2 MiB, FILE_READONLY_BYTES)`，二进制和非 UTF-8 文件显示提示。工作区修改按文件查看已暂存、未暂存和未跟踪内容，不批量下载全部文件。不提供远程保存、文件监听、切换分支、fetch 或删除 Worktree。

**边界**：根目录使用远端真实绝对路径，尽量限定为项目目录。普通文件读取还必须位于当前打开的目录内，拒绝 `..`、`.git`、`.ssh` 和链接跳转。设置 `rootPath` 后，根目录外的 Worktree 只保留 Git 登记信息，不进入该目录查询状态。Git 历史仍按仓库读取，不是按子目录隔离历史。建议使用仅有必要读取权限的 SSH 账户。

## 4. 配置格式

默认无需预先创建 JSON。在中心服务本机登录后，通过「管理 SSH 主机」手动填写或导入别名，保存到 `~/.code-workspace/remote-git.json`。如果需要在远程浏览器完成手动配置，可显式设置 `REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=true` 后重启服务；该开关会扩大配置 CRUD 的网络暴露面，只适用于可信网络。也可设置 `REMOTE_GIT_CONFIG` 指向服务端可读写的文件。

```json
{
  "hosts": [
    {
      "id": "dev-01",
      "name": "开发机 01",
      "sshHost": "dev-01",
      "rootPath": "/srv/projects",
      "defaultPath": "/srv/projects"
    }
  ]
}
```

`sshHost` 可以是中心服务运行用户的 OpenSSH `Host` 别名。省略 `user`、`port` 时沿用 SSH 配置。旧版 `repositories: [{"name":"API","path":"/srv/projects/api"}]` 仍兼容；未指定 `rootPath` 时只能浏览已配置仓库目录。浏览器不能提交私钥、known_hosts 或任意命令。

发现参数：`GIT_DISCOVERY_DEPTH`（默认 1）、`GIT_DISCOVERY_MAX_DIRS`（默认 200）、`GIT_DISCOVERY_TIMEOUT_MS`（默认 5000）。状态批次、缓存和文件预览分别由 `GIT_STATUS_LIMIT`、`REMOTE_GIT_CACHE_MS`、`FILE_READONLY_BYTES` 控制。

## 5. API

```text
GET  /api/git/remote-hosts
GET  /api/git/remote-hosts/management
GET  /api/git/remote-hosts/aliases
POST /api/git/remote-hosts/probe
POST /api/git/remote-hosts            # 新增
PUT  /api/git/remote-hosts/:hostId    # 修改
DELETE /api/git/remote-hosts/:hostId
POST /api/git/remote-hosts/:hostId/test
POST /api/git/remote-hosts/:hostId/browse
POST /api/git/remote-workspaces/open
DELETE /api/git/remote-workspaces/:id
POST /api/git/remote-workspaces/:id/tree
POST /api/git/remote-workspaces/:id/file
```

打开工作区后，Git 查询继续使用 `/api/git/remote/*`，其中 Graph、History、Commit、Diff、Worktree registry/status 均只接受服务端解析出的 target ID 或登记 worktree ID。

## 6. 安全与失败策略

- SSH 使用 `BatchMode=yes`、`StrictHostKeyChecking=yes`，不接受网页交互式密码。
- SSH 目标、用户、端口、根目录只能来自服务端配置；远程命令由固定 POSIX `sh` 脚本和参数数组生成。
- 路径按 POSIX 绝对路径校验，拒绝 `..`、`.git`、`.ssh` 和符号链接穿越；文件预览不会调用本地文件 API。
- 只有中心服务本机、回环请求、登录会话且没有转发头才能管理主机；普通查看接口不具备 CRUD 权限。
- 如确需从远程浏览器手动添加或编辑主机，可设置 `REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=true`；该模式仍要求登录会话，但会扩大 SSH 配置 CRUD 的网络暴露面，只应在可信网络启用。
- 配置保存使用 0600 临时文件和原子替换，不返回私钥路径或远端 stderr 原文。
- 单命令和输出都有超时/大小限制；远端无 Git、路径不可读、主机指纹失败等情况显示脱敏错误。
- 设置 `rootPath` 时，发现到的根外 Worktree 仅显示 Git 登记信息，不读取其状态或文件；关闭或改主机后旧工作区/请求失效。

## 7. 验收标准

1. 普通模式远程只需要 SSH 服务、Git、POSIX `sh` 和 `head`；强制命令模式还需要 Python 3 和单次执行的守卫脚本。两者均不依赖远端 Node.js、Code Workspace 或常驻 Agent。
2. 首页选择 SSH 入口不会自动连接；明确打开目录后才发现仓库并加载首个仓库的 Graph。
3. 主机 CRUD、别名导入、独立连接测试、目录浏览、工作区打开和最近目录均可用。
4. 多仓库父目录按仓库显示，按 `git-common-dir` 聚合共享 Worktree，不重复展示同一仓库。
5. 文件树按需展开（每层最多 2000 项），UTF-8 Monaco 只读预览，二进制/超大文件提示；工作区修改可逐文件查看。
6. 本地测试、模拟 SSH、接口安全边界和真实 Chrome + SSH 验收通过。

## 8. 真实 SSH 与浏览器验收记录

在真实 SSH 别名上打开授权父目录，未部署任何远端服务，也未执行 fetch、切换分支、编辑或删除操作。

| 检查项 | 结果 |
| --- | --- |
| 首页 | 选择 SSH 入口后无自动连接、无 Graph 请求 |
| 主机管理 | 从 SSH Config 导入别名；未绑定仓库即可独立测试，返回 Git 版本和 HOME |
| 目录选择 | 面包屑、上级、父目录和显式「打开工作区」通过 |
| Worktree | 约 0.84 秒出现登记列表，约 2.14 秒完成页面首屏；显示 82 条登记，15 个共享工作目录聚合为 1 个仓库入口 |
| 文件预览 | 按需目录树、只读 Monaco、二进制提示通过 |
| Git | 点击仓库后 Graph 100 条首屏，工作区修改 tab 通过 |
| 生命周期 | 关闭、最近目录重开、再次关闭通过；页面错误 0 |

配置和测试脚本位于本机临时目录，不写入用户永久 SSH 配置；应用仅监听 `127.0.0.1:43110`。

## 9. 自动化回归

`npm run check` 已通过：19 个测试文件、99 个测试、9 个 release 测试、TypeScript 类型检查和生产构建均通过。新增回归覆盖主机 CRUD、别名解析、SSH 参数安全、目录越界/符号链接、跨会话、共享 Git、暂存/工作区/未跟踪 Diff，以及根外 Worktree 仅登记策略。

## 10. 后续任务（P1）

P0 已完成。后续不阻塞本次使用的事项：全局 SSH 并发限制、已启动 SSH 子进程取消、主机指纹/无 Git/权限拒绝/超时等异常环境的真实网络验收，以及更细粒度的远程缓存和可观测性。

## 11. SSH 连接隔离与强制命令只读账号

**两种模式的边界不同。** 普通模式约束本应用如何连接和查询，不能限制他人拿同一把私钥运行其他客户端。守卫模式需要远端管理员配置专用账号、密钥、文件权限与 sshd；中心端设置 `forcedCommand: true` 只切换协议，不会在远端安装软件或改变账号权限。守卫失败不回退到普通模式。

### 11.1 中心端默认行为

- `ssh -F none` 不加载用户或系统 SSH 配置。应用仅读取中心服务用户 `~/.ssh/config` 中全为字面量的 `Host` 块，取 `HostName`、`User`、`Port`、`IdentityFile`、`UserKnownHostsFile` 的第一个值。含通配或否定条件的块、全局规则、`Match`、`Include` 和命令类设置不导入。文件路径使用绝对路径或 `~/`，不支持变量替换。依赖跳板、Agent 或交互式解锁的配置需调整；不要将密码或私钥内容加入 JSON。
- 强制公钥认证、`BatchMode=yes`、`StrictHostKeyChecking=yes`、`IdentitiesOnly=yes`、`IdentityAgent=none`。移除 Agent/Askpass 环境变量。禁止 TTY、Agent/X11 转发、端口转发、隧道、本地命令、预设远程命令和代理。请通过可信渠道核对实际主机与端口的指纹，预置 known_hosts。
- 默认 `REMOTE_GIT_SSH_CONTROL_PERSIST_MS=0`，同时关闭 `ControlMaster`、`ControlPersist` 和 `ControlPath`。仅普通模式可显式开启复用，socket 以进程随机标识、连接参数、身份文件、known_hosts 与根目录隔离，目录须为当前用户独占。不要让其他应用共享服务账号；同 UID 进程不属于隔离边界。
- 发现仓库及后续每次 Git 调用都检查真实工作目录、`git-dir` 和 `git-common-dir`。越界仓库跳过或拒绝；登记在根外的 Worktree 只展示登记信息，不加载其文件、状态。请填写物理绝对路径，不能用指向目标的符号链接。

### 11.2 在远端准备只读账号

1. 在中心服务用户下为每台主机生成独立的部署密钥，私钥仅该用户可读。只将 `.pub`、[安装脚本](../scripts/install-ssh-guard.sh)、[守卫](../scripts/code-workspace-ssh-guard.py) 和 [sshd 模板](../scripts/code-workspace-sshd.conf) 复制到远端管理员控制的目录。不要复用个人登录密钥。以下以 Linux 和 `/srv/projects` 为例：

```sh
# 中心端；不要覆盖已有密钥。应用不会请求密码或使用 Agent。
ssh-keygen -t ed25519 -f ~/.ssh/cw-projects -C cw-readonly
chmod 600 ~/.ssh/cw-projects

# 远端 Linux；三个脚本/模板放在同一目录。先检查内容再以 root 执行。
sudo sh ./install-ssh-guard.sh /srv/projects ./cw-projects.pub
```

脚本只用于首次安装，拒绝接管已有账号或覆盖守卫文件。创建独立系统用户 `cw-readonly`，初始登录 shell 为 `/usr/sbin/nologin`，防止策略未生效时开放登录；家目录、`/usr/local/libexec/code-workspace-ssh-guard.py`、`/etc/ssh/cw-readonly.keys` 和 `/etc/ssh/cw-readonly.match` 由 root 管理。公钥强制 `restrict,command="…"`。脚本不改项目权限、不修改或重载 sshd。非 Linux 主机应由管理员按相同策略手工创建专用用户、安装脚本并校验路径，确认 `/usr/bin/python3` 和 `/usr/bin/git` 可用。

2. **先验证文件权限，再允许登录。** 用只读挂载或目录 ACL 授予该账号所需的读取和目录遍历权限，包含授权内 Worktree 的 Git 元数据。不要给写权限、补充特权组、其他登录密钥或可写的登录启动脚本。以下 Linux 检查应分别成功、无输出且无权限错误；检查所有项目和新建文件的继承权限。

```sh
sudo -u cw-readonly test -r /srv/projects
sudo -u cw-readonly find /srv/projects -writable -print -quit
```

3. 保持原管理员连接，备份配置。审核已有 `Match`、通用证书/公钥来源和环境变量规则，不允许此用户提供启动脚本或自定义命令环境。将 `Include /etc/ssh/cw-readonly.match` 放在 `/etc/ssh/sshd_config` **末尾**，或追加审核后的模板内容。不要把带 `Match` 的文件直接放在全局设置之前。检查最终生效配置后，才按系统方式 reload：

```sh
sudo sshd -t
sudo sshd -T -C user=cw-readonly,host=localhost,addr=127.0.0.1 | grep -E 'forcecommand|disableforwarding|permittunnel|permittty|permituserrc|authenticationmethods|authorizedkeysfile|passwordauthentication'
```

预期 `forcecommand` 是固定脚本和唯一项目根，`disableforwarding yes`，`permittunnel/permittty/permituserrc/passwordauthentication no`，认证仅 `publickey`，公钥文件指向 `/etc/ssh/cw-readonly.keys`。服务重载后另开连接验证管理员仍可登录。确认只读权限和强制命令已生效后，最后在 Linux 远端执行 `sudo usermod -s /bin/sh cw-readonly`，让 sshd 使用 shell 调用固定命令。不要在日常开发账号上配置全账号 ForceCommand。停用策略前先撤销公钥并将专用账号切回 `nologin`。

### 11.3 中心端启用与验收

在 `REMOTE_GIT_CONFIG` 指定的 JSON 中新增配置并重启中心服务。`rootPath` 必须与远端参数完全相同，不允许 `/`。必须显式指定或从安全别名解析出专用用户名和私钥路径。浏览器只展示协议模式，不能修改或删除守卫主机，也不会获得私钥文件路径。

```json
{
  "hosts": [{
    "id": "readonly-dev",
    "name": "只读开发机",
    "sshHost": "dev.example.org",
    "user": "cw-readonly",
    "identityFile": "~/.ssh/cw-projects",
    "knownHostsFile": "~/.ssh/known_hosts",
    "rootPath": "/srv/projects",
    "defaultPath": "/srv/projects",
    "forcedCommand": true
  }]
}
```

- 正向：在主机管理中测试连接，浏览、打开授权目录并验证 Worktree、Graph、提交和逐文件 Diff。守卫仅接受 `cw-remote-v1 <base64url(JSON)>` 的 `probe/list/read/discover/git` 五种请求。编码不是加密或授权；守卫独立检查路径和 Git 完整参数，只允许应用所需的查询。不会传输可能含凭据的 Git 远程 URL。配置了外部过滤器、配置包含、外部 diff 或对象替代目录的仓库可能被拒绝。
- 反向：用专用密钥尝试普通 shell、SFTP、PTY、反向端口转发及直连转发，均应失败。可用 `ssh -F none -o IdentitiesOnly=yes -o IdentityAgent=none -i ~/.ssh/cw-projects cw-readonly@dev.example.org 'git status'` 检查原始命令被拒（退出码 94）。`-L` / `-D` 要实际访问隧道才验证远端是否拒绝，不能仅看本地监听是否成功。
- **剩余风险**：拿到密钥的人仍可用协议读取授权目录下的普通文件和提交历史，包含 `.env` 等敏感文件。只授权必要的可信仓库，不要授权 HOME、密钥目录或包含秘密的父目录。守卫不是 OS 沙箱；对不受信任、可被并发替换的仓库，使用隔离文件系统、只读快照和受限网络。泄漏时应先撤销远端公钥、终止该账号现有连接、轮换密钥并检查访问记录，不能只从网页移除主机。

### 11.4 本地安全验收

- 使用临时密钥和仅绑定回环地址的独立 OpenSSH 实例验证 Match 规则。应用经真实 SSH 完成守卫探测、发现和仓库根目录查询；原始 `git status` 返回 94，PTY、远程转发和 `direct-tcpip` 请求被 sshd 拒绝。临时实例和密钥已清理。
- 应用测试以临时 Git 仓库运行普通及守卫协议，包含 Graph、Worktree、状态缓存、提交和 Diff；独立守卫测试覆盖路径越界、非法参数、恶意配置等拒绝场景。本地验证没有在实际开发机上创建账号或修改 sshd，也不能代替目标机器的文件权限验收。
- 加固后 `npm run check` 通过：20 个测试文件、108 个应用测试、9 个发布测试，以及类型检查和生产构建。单独验证了守卫对同一根内关联 Worktree 的发现、共享元数据和文件读取。
- 普通模式 Chrome 真实主机复验：默认 5 秒目录发现出现过一次超时；仅在预览进程设 `GIT_DISCOVERY_TIMEOUT_MS=20000`，保持复用关闭。复验显示 1 个仓库、83 个 Worktree 登记项和首屏 100 条提交，主机测试、目录浏览、只读预览、工作区修改 Diff 与最近目录重开均成功。数据量是本次快照，不代表所有 Worktree 均有目录访问权限。
