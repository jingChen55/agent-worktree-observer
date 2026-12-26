# Agent Worktree Observer（MiniMax Code 插件）

一款面向多 Agent 与 Git Worktree 协作场景的**严格只读**可观测性工作台，已完整打包为 **MiniMax Code MiniApp** 插件（含交互式界面、本地 Go 观测后端、受管 MCP 服务与 Agent Skill）。

## 核心功能

- **总览工作台**：拓扑 Git 提交树与关联 Worktree 卡片（分支、干净/未提交变更状态）、Agent 会话列表、脱敏活动流与提供方能力快照。
- **Agent 实时轨迹**：内嵌 Archify 多 Agent 协作泳道图，通过 SSE 实时同步节点状态、任务执行清单、Worktree 关联与主 Agent → 子 Agent 派发轨迹。
- **受管只读 MCP 服务（`worktree-observer`）**：挂载于 `/mcp/worktree-observer`，支持 MiniMax Code Agent 直接查询项目、Worktree、Git 提交树、会话、任务清单与观测事件。
- **自适应明暗主题 & 双语界面**：支持跟随系统 / 浅色 / 深色三态切换及简体中文 / English 完整双语。

## 安装方式（MiniMax Code）

1. 在 MiniMax Code 桌面端打开 **插件（Plugins）** → 点击 **创建（Create）** → **Mini App** → **从 Git 仓库导入**；
2. 粘贴仓库地址 `https://github.com/jingChen55/agent-worktree-observer` 并启用；
3. 启用后，在对话中输入「打开 Agent Worktree Observer」即可直接打开工作台；
4. **免手动注册**：插件会自动读取当前及最近 MiniMax Code 会话的项目工作区（并兜底扫描 `~/code`、`~/projects` 等常见代码目录），打开即可直接看到仓库、Worktree 与 Git 提交树；如需添加其他冷门路径，仍可在左上角抽屉手动「注册仓库」。

## 数据与权限边界

- **只读会话工作区读取（`session.read`）**：仅用于读取 MiniMax Code 对话绑定的项目路径（`workspaceDir`）以实现自动发现，不读取对话提示词或模型回复；你随时可在 MiniMax Code 插件详情里关闭该权限（关闭后自动降级为常见代码目录只读扫描）。
- **本地数据隔离**：SQLite 数据文件保存在 MiniMax Code 分配的私有目录 `context.dataDir/observer.sqlite` 中。
- **严格只读观测**：对发现或注册的 Git 仓库仅执行只读扫描，绝不修改 Git 分支、工作区文件或控制外部 Agent 进程。
- **纯本机回环通信**：仅监听 `127.0.0.1`，不上传任何代码、提示词或凭证。
