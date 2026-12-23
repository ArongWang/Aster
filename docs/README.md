# Documentation

Aster Editor follows the same documentation layout as [Void Editor](https://github.com/voideditor/void).

## Root-level guides (start here)

| Document | Description |
|----------|-------------|
| [../README.md](../README.md) | Project overview, features, download, build, license (English) |
| [../README.zh-CN.md](../README.zh-CN.md) | 项目概览、功能、下载、构建、许可证（简体中文） |
| [../ASTER_CODEBASE_GUIDE.md](../ASTER_CODEBASE_GUIDE.md) | Codebase architecture and internals |
| [../HOW_TO_CONTRIBUTE.md](../HOW_TO_CONTRIBUTE.md) | Developer setup, build, and PR guidelines |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Quick contribution index |
| [../AGENTS.md](../AGENTS.md) | Repo conventions for contributors and AI agents |
| [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | Community standards |
| [../SECURITY.md](../SECURITY.md) | Vulnerability reporting |

## Feature documentation

| Document | Description |
|----------|-------------|
| [ASTER_TOOL_CALL_EFFICIENCY_PLAN.md](./ASTER_TOOL_CALL_EFFICIENCY_PLAN.md) | Agent request cost, tool parallelism, prompt caching, context, and edit-recovery plan |
| [plan-mode.md](./plan-mode.md) | Plan mode workflow, tools, and file format |
| [aster-subagents.md](./aster-subagents.md) | Subagent system architecture and usage |
| [browser-automation.md](./browser-automation.md) | Built-in `aster-ide-browser` MCP server: tools, CDP denylist, architecture |

## Release & build

| Document | Description |
|----------|-------------|
| [BUILD_MACOS.md](./BUILD_MACOS.md) | macOS `.app` / `.dmg` builds, signing, auto-update, CI |
| [UPGRADE_VSCODE_KERNEL.md](./UPGRADE_VSCODE_KERNEL.md) | VS Code kernel upgrade plan (1.99.0 → 1.149.1): patch inventory, staged rollout, guards |
| [UPGRADE_KERNEL_NO_AGENT.md](./UPGRADE_KERNEL_NO_AGENT.md) | Options for upgrading the kernel while shipping no Copilot / chat / sessions / agentHost |

**Download:** [orbiteditorai.com](https://orbiteditorai.com)
