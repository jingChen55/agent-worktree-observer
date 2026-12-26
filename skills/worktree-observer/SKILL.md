---
name: worktree-observer
description: Inspect local Git worktrees, commit graphs, observed AI coding agent sessions, task checklists, and main-to-subagent execution traces through the Agent Worktree Observer MiniApp and its read-only MCP tools.
---

# Agent Worktree Observer

Use this skill whenever the user wants to inspect Git worktree status, branch topology, uncommitted changes across worktrees, observed coding-agent sessions, task checklists, or live Archify execution traces.

## Capabilities

This plugin automatically discovers local Git repositories from active/recent MiniMax Code workspaces (via read-only `session.read`) and common developer directories (`~/code`, `~/projects`, `~/workspace`, etc.), so users do not need to manually register projects before inspecting them.

It bundles both:

1. **Interactive MiniApp Workbench (`/observer`)**
   - **Overview**: Unified Git commit DAG with attached worktree cards, clean/dirty working-tree indicators, observed agent sessions, redacted activity feed, and provider health.
   - **Agent Live Trace**: Interactive Archify multi-agent swimlane synchronized over SSE with click-to-inspect node task checklists, linked worktrees, and main-to-subagent dispatch timeline.
   - **Settings**: Bilingual `zh-CN` / `en-US` language switcher and system-adaptive `Auto` / `Light` / `Dark` theme controls.
2. **Read-only MCP Tools (`worktree-observer`)**
   - `observer_get_overview`: Workspace counts, provider health, and recent redacted events.
   - `observer_list_projects`: List registered local Git repositories.
   - `observer_register_project`: Register a local Git repository path for read-only worktree scanning.
   - `observer_rescan_project`: Trigger a fresh read-only Git scan for a registered repository.
   - `observer_list_worktrees`: List worktrees (branch, HEAD, clean/dirty state) for a project.
   - `observer_get_git_graph`: Read the topological Git commit DAG and attached worktrees for a project.
   - `observer_list_sessions`: List observed agent sessions and capability snapshots.
   - `observer_list_tasks`: List tracked tasks and acceptance checklist items.
   - `observer_list_events`: Query recent redacted execution and subagent dispatch events.

## Safety Boundaries

- Observation is strictly read-only for Git repositories and agent sessions: never attempt to mutate Git history, switch branches, or start/stop external agents through this plugin.
- Only report observed facts and their evidence levels (`observed`, `derived`, `provider_declared`, `inferred`, `unknown`); never fabricate live session states when provider collection is disabled.
