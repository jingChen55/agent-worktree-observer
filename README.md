# Agent Worktree Observer (MiniMax Code MiniApp)

A strictly read-only observability workbench for multi-agent Git worktree workflows, packaged as a self-contained **MiniMax Code** MiniApp plugin.

## Features

- **Overview Workbench**: Live Git commit DAG with attached worktree cards, clean/dirty state indicators, observed sessions, redacted activity timeline, and provider capability snapshots.
- **Agent Live Trace**: Embedded Archify multi-agent swimlane synced via SSE with click-to-inspect task checklists, linked worktree metadata, and main-to-subagent dispatch timeline.
- **Read-only MCP Server (`worktree-observer`)**: Streamable HTTP JSON-RPC 2.0 endpoint mounted at `/mcp/worktree-observer` so MiniMax Code agents can query projects, worktrees, commit graphs, sessions, tasks, and events directly.
- **Adaptive Themes & Bilingual UI**: System-adaptive light/dark themes (`Auto` / `Light` / `Dark`) and full `zh-CN` / `en-US` localization.

## Tested environment

- **Host**: MiniMax Code >= 3.1.6 (verified against the official `MiniMax-Code-MiniApps` schema and Node runtime contract)
- **OS / Arch**: macOS arm64 (`darwin-arm64`), Node.js >= 22.18.0
- **Backend Runtime**: Bundled pure-Go `observer` binary (`modernc.org/sqlite`, zero external database daemon) proxied behind `miniapp/node/server.mjs`

## Data & access

- **Zero-config project discovery**: Automatically reads `workspaceDir` paths from MiniMax Code conversations using read-only `session.read` permission, and falls back to a bounded read-only scan of common local developer folders (`~/code`, `~/projects`, `~/workspace`, `~/dev`, `~/work`, `~/repos`, `~/git`, `~/src`) if `session.read` is switched off. Set `OBSERVER_AUTO_DISCOVER=false` to disable automatic discovery.
- **Local storage**: All persistent state (registered repository list, scanned worktrees, tasks, and redacted events) is stored in a single SQLite file inside MiniMax Code's plugin-private `context.dataDir` (`observer.sqlite`).
- **Git access**: Strictly read-only (`git worktree list`, `git status`, `git log`) on discovered or manually registered local repositories. Never executes `git commit`, `git checkout`, `git merge`, `git reset`, or `git push`.
- **Network access**: Loopback only (`127.0.0.1`). No external telemetry, no cloud uploads, and no credential storage.
- **Provider collectors**: Codex history polling, OpenCode SSE observation, and Claude Code hooks are disabled by default and strictly opt-in via environment variables (`OBSERVER_CODEX_ENABLED`, `OBSERVER_OPENCODE_ENABLED`, `OBSERVER_CLAUDE_HOOKS_ENABLED`).
