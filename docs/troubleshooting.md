# Troubleshooting

This page collects the checks for common problems. Each section links to the full reference.

## Core selection or missing Desktop placement

Check [`herdr.backend`](configuration.md#herdr-backend) and the current native
terminal context. Auto selects Core from `HC_TERMINAL_ID`, not from installed
binaries or a running Desktop. A missing/incompatible socket is an error, never a
reason to switch to legacy automatically. Restart Pi to change its backend,
endpoint or parent-terminal binding; reload cannot redirect existing children.

Core ordinary children run in the background. Desktop Agents tabs/sidebar parity,
remote terminals and managed worktrees are not implemented. The legacy Node
sidebar plugin cannot be installed as a Desktop mod. Do not work around those
limits by altering the daily layout or reusing unrelated terminal IDs.

## Windows refuses worktrees or Herdr Core

Windows support is experimental and still in progress. Its intended scope is ordinary subagents on legacy Herdr; managed worktrees and Herdr Core are refused there.

- `Managed worktrees are not supported on Windows: cleanup cannot verify worktree ownership or open checkouts there. Launch an ordinary subagent without worktree instead.` comes from `subagent` with `worktree`, `worktree_list`, `worktree_remove` or any `/worktree` form. Nothing was created: no manifest, Herdr workspace or Git command. Omit `worktree`, or run the task from Linux or macOS. See [platform support](worktree-subagents.md#platform-support).
- `Herdr Core is not supported on Windows. Restart Pi in a legacy Herdr pane with herdr.backend "legacy" or "auto".` comes at extension load when [`herdr.backend`](configuration.md#herdr-backend) is `"core"`, or is `"auto"` inside a Core terminal (`HC_TERMINAL_ID` set). As on other platforms, auto does not fall back to legacy when Core context is present.

## Troubleshooting completion delivery

If a child finishes but the parent returns an empty or unrelated response, first verify that the result reached the parent session:

```bash
jq -c 'select(.type == "custom_message" and .customType == "subagent_result")' "$PI_SESSION_FILE" | tail -1
```

If the entry exists, spawning and result extraction worked; investigate parent wake-up and model-facing delivery rather than the child process. Completion wake-ups must contain the bounded result directly—do not send a separate message that merely tells the parent to look at an adjacent custom message.

Git package refs are pinned. To move an installed development copy back to the current `main`, install that ref explicitly and reload the active Pi session:

```bash
pi install git:github.com/giuseppecrj/pi-herdr-agents@main
# Then run /reload inside Pi.
```

Smoke-test delivery with an autonomous subagent instructed to return one exact marker. Success means the marker itself—not only a generic wake-up notice—automatically appears in the parent turn.

Legacy subagent tabs, panes, and worktree workspaces are created without stealing keyboard focus. Launch commands target child panes by explicit ID, so focus and command delivery are independent. If a fresh or resumed launch fails, the extension attempts confirmed rollback of the ordinary pane it created and preserves the original launch error. Unconfirmed rollback retains ownership instead of claiming cleanup succeeded. It does not close a caller-supplied surface, and managed worktree workspaces remain retained on failure. Note: the `interactive` option controls parent status notifications, not terminal focus.

## The model has no `subagent` tool

The routine host tools load on demand. Ask the model to call `tool_search` with
the tool name or the task, such as `subagent`, `worktree`, or `persistent
specialist`. If `tool_search` is missing too, Pi's tool search is unavailable,
and the host should have activated the routine tools at session start:

1. Check that the extension loaded: `/subagent list` must answer.
2. Check the session's tool policy. A `--tools` allowlist that does not name the
   tool, `--exclude-tools`, or a role's `deny-tools` or `spawning: false`
   removes it. That is intended; the host never adds a tool the policy removed.
3. Run `/reload` after changing the policy or the `extensions` setting.

See [Tool loading](tools.md#tool-loading) for the full rules.

## An acquisition or dispatch is uncertain

Do not repeat the launch immediately. A timed-out Herdr client does not establish
that the server stopped creating a resource or delivering a command.

For Core, `spawn_failed` can mean the holder failed to acknowledge an already
submitted program. It is not safe-retry evidence. An observed terminal ID alone
is diagnostic, not permission to control it; only an acquired owner is eligible
for the run's controls. If the Core identity or a terminal's launch identity
changed, controls fail closed. Do not kill by name or guess another terminal.

1. Read the exact terminal, pane, workspace, session, and manifest identities in the error
   or acknowledgement. Never choose a resource by its display label.
2. For an acknowledgement with `status: "uncertain"`, use the existing run's
   control tools. Its acquired owner stays supervised, and fallback is disabled.
   A result follows confirmed termination. An unconfirmed control response does
   not mean that the process stopped.
3. For an ownerless creation failure, inspect the reported resources and retained
   manifest before deciding whether another launch is safe. Worktree recovery
   evidence does not authorize automatic removal or reuse of the same branch.

Launch and handoff subprocesses have [finite operation budgets](tools.md#launch-deadlines-and-uncertainty).
A failed Git handoff reports unknown state. Inspect the retained checkout before
integration or cleanup. Explicit cleanup Git commands still run synchronously
with their existing timeouts.

## A child fails before its session starts

When a child Pi exits before its session starts, the result reads `Sub-agent exited with code N before its session started. Last output:` followed by the last lines the child printed (at most 12). The host masks values that look like keys or tokens. A common cause is an extension that fails to load, for example a malformed section in `config.json`; the output names the file and the key. Fix the cause and launch again. To check by hand, run `pi` in the same directory. Omitted `config.json` sections are not a cause: each one keeps its default ([Configuration file](configuration.md#configuration-file)).

## A pane never starts the child

A launch is typed into its pane only after the pane's shell has run a probe command, because a shell that is still executing its startup files silently discards input. A login shell whose first prompt waits on a slow hook, such as a `direnv` export that evaluates a flake, can take tens of seconds before it reads anything. If the pane never answers the probe, the launch fails with `Herdr pane <id> never ran a probe command: its shell is not reading input`; if the shell answers but the launch still does not take the pane over, it fails with `Herdr pane <id> did not start <script>: the command never reached the shell`. Both failures are immediate and leave the pane open, so the screen shows what the shell was doing. Fix the shell startup cost, or point Herdr at a lighter `default_shell`, and launch again. See [Supervision transport](configuration.md#supervision-transport).

## A child is stalled or makes no progress

The widget shows `stalled` when pane inspection fails or the pane disappears without a completion record. Time alone never makes a run stalled. A no-progress advisory warns once per episode and never interrupts, kills, retries, or restarts a child. Interrupt the child with `subagent_interrupt`, end an ordinary run with `subagent_cancel`, or stop a persistent specialist with `subagent_stop`. See [In-progress status updates](tools.md#in-progress-status-updates) and [Supervision transport](configuration.md#supervision-transport).

## A model fails

A catalog-listed model and configured authentication do not prove that your provider account can use the model. The completion keeps each raw provider reason with its model. Check account access, launch a new subagent with a supported model, or configure a fallback. See [Model resolution and fallback](configuration.md#model-resolution-and-fallback).

## An accept check reports error or an unexpected verdict

`Check: error (timed out after 600s)` means the parent's re-check never answered: it timed out, was killed by a signal, its directory was missing, or `sh` could not start. Raise `accept.timeoutSec` (at most 3,600) for a slow suite, and run the command by hand in the reported directory (`details.accept.cwd`). The check runs without `PI_SUBAGENT_*` variables, so a check that depends on them fails in the re-check. `rejected (child reported a pass; …)` means the child's own run passed and the parent's failed; for an ordinary child the delivery says `shared checkout`, and another writer's edits in that checkout can cause it, so use a worktree for parallel writers. `skipped` means the run did not complete naturally, and `none` means no check was requested, including every resumed run. See [Accept checks](tools.md#accept-checks).

## Worktree removal is refused

Removal reports each blocker, such as dirty files, a live process, or an unknown inspection. Commit the work or pass `--preserve`, stop any process in the checkout, and start the parent Pi session at the source repository or an ancestor of it. See [Explicit worktree cleanup](tools.md#explicit-worktree-cleanup) and [cleanup and recovery](worktree-subagents.md#cleanup).

## A Windows child fails to start, or runs inside WSL

A bare `bash` typed into a Windows pane resolves through `PATH`, where the WSL launcher (`C:\Windows\System32\bash.exe`) can outrank Git Bash. So the host runs each child's launch script through an absolute bash path, the one Pi's own bash tool uses: `shellPath` in Pi's `settings.json` (the launching session's, including its project settings only when the project is trusted; a relative path is made absolute against Pi's working directory, as Pi validates it), then Git Bash in `%ProgramFiles%` / `%ProgramFiles(x86)%`, then the first `bash.exe` on `PATH`.

The pane's shell is whatever Herdr's `terminal.default_shell` starts, so the host reads it from `herdr pane process-info` (the `foreground_processes` entry whose `pid` is `shell_pid`, by `name`) and spells the line for it:

| Pane shell | Line typed |
| --- | --- |
| `powershell.exe`, `pwsh.exe` | `& '<bash>' '<script>'` |
| `cmd.exe` | `"<bash>" "<script>"` |
| `bash.exe`, `sh.exe` (Git Bash) | `'<bash>' '<script>'` |
| anything else, or no process info | `bash '<script>'`, as before |

Launch fails before anything is typed in a PowerShell or cmd pane when:

- **No bash resolves, or Pi's discovery returns the WSL launcher.** This happens with a per-user Git for Windows, Scoop or MSYS2 install, because Pi checks only the `Program Files` locations before taking the first `bash.exe` on `PATH`. Set `shellPath` in Pi's `settings.json` to your Git `bash.exe`, for example `%LOCALAPPDATA%\Programs\Git\bin\bash.exe`.
- **A `cmd.exe` pane and a path containing `"`, `%` or `!`.** `cmd.exe` expands `%VAR%` inside quotes, and `!VAR!` under delayed expansion, so the line cannot be made safe. Use a PowerShell or Git Bash pane, or a bash and temp directory without those characters.

A Git Bash pane (`bash.exe`, `sh.exe`) never fails for the first reason: when no usable bash resolves it keeps the bare `bash '<script>'` line, whose `bash` is the pane's own.

Project trust: a session that reports no trust decision (Pi 0.79.0 gates project settings but has no `ctx.isProjectTrusted`) is treated as untrusted, so a project's `shellPath` is ignored there. Pi 0.74 to 0.78 have no trust concept and always load it; Pi 0.79.1 and later report the decision.

Unknown shells such as nushell keep the bare `bash '<script>'` line and are not protected from the WSL launcher.

## `herdr is not available` on Windows inside Herdr

The host runs `herdr` without a shell, and Windows starts a bare command only from a `herdr.exe` (or `herdr.com`) on `PATH`. It does not use an extensionless `herdr` script or a `.cmd`/`.bat` wrapper, so a directory that holds only one of those does not count. This check only treats a `PATH` entry as available: the loader also tries the current directory before `PATH`, and the check does not. Put the directory holding `herdr.exe` on `PATH` in the environment Pi starts from, and check `HERDR_ENV` is `1` (Herdr sets it in its panes).

## Sidebar Focus hides nothing

This section is for legacy Herdr only, not Core/Desktop.

Focus applies at the first agent Herdr detects after install, so launch or start an agent first. If you ran All, Focus stays off until you run Focus. Check that the parent loads a `pi-herdr-agents` release newer than `3.3.1` (older releases also need `"sidebar": { "enabled": true }` in `config.json`), that you ran `/reload` in the parent after installing or upgrading it, and that you launched the child after the reload. Run `herdr pane get <child-pane-id>`: the pane must report the child's session file as `agent_session`. If it reports none, install Herdr's Pi integration with `herdr integration install pi` in the agent directory children use, then launch new children. Read the plugin log with `herdr plugin log list --plugin pi-herdr-agents.sidebar`. See the plugin's [troubleshooting](../plugins/sidebar/README.md#troubleshooting).
