<h1><img src="https://raw.githubusercontent.com/xiangsam/pi-rex-adapter/main/assets/pi-rex-adapter.png" width="48" height="48" alt="Pi + Rex logo" align="absmiddle"> pi-rex-adapter</h1>

**English** | [简体中文](https://github.com/xiangsam/pi-rex-adapter/blob/main/README.zh-CN.md)

**Give your Pi tasks room to run.**

Send a code review to another Pi agent. Explore a side question beside your main conversation. Let a long build finish in the background. pi-rex-adapter gives each task a place in Rex—and brings the results back when they are ready.

![pi-rex-adapter running in Rex: main Pi with live Rex Tasks overview on the left, a BTW side conversation on the right, and dedicated Agents and Jobs tabs in the sidebar](https://raw.githubusercontent.com/xiangsam/pi-rex-adapter/main/assets/workspace-overview.png)

- **Full Pi subagents.** Delegate work to interactive Pi sessions in dedicated tabs. Get results automatically, then step into a session whenever you want to continue the conversation.
- **A conversation on the side.** `/btw` opens an independent Pi beside your main chat. Only the conclusions you choose to return enter the main conversation.
- **Background jobs that report back.** `/bg` runs long shell commands, delivers their exit code and output, and closes the pane after delivery.
- **A compact view of active work.** One line per task. Finished tasks leave the overview; history, logs, and controls stay available in a single overlay.

Built to stay out of the way: native Pi tools remain available, user-adjusted layouts are respected, and monitoring stops when no tasks need it. Configure UI language, panes per tab, subagent status reporting, floating agent placement, and side conversations as needed.

## Installation

Requires **Pi 1.4+**, **Node.js 22.19+**, and either:

- **Rex** with `window new/split --json --shell=none --focus=false`, `block inspect --json`, `block call … process` (including `last_exit`), and `events -s … --json`, or
- **Tern** with `new tab`/`split --cwd --keep-open --json`, `rename`, `inspect --json`, `events --filter`, `focus`, `send`, and `close`.

Run inside a Rex or Tern terminal:

```sh
pi install npm:pi-rex-adapter
# Run /reload in an existing Pi session, or restart Pi.
```

You can also install from GitHub:

```sh
pi install git:github.com/xiangsam/pi-rex-adapter
```

Or try it for one session:

```sh
pi -e git:github.com/xiangsam/pi-rex-adapter
```

The parent Pi must run inside Rex or Tern. The adapter auto-detects the host from `REX_BLOCK` (Rex; resolving the session from `REX_SESSION` if present or via `rex block inspect`) or `TERN_PANE` (Tern) and targets the parent pane regardless of focus. Each command resolves the executable again: `PI_REX_BIN` / `REX_BIN_DIR` / `PATH` / standard macOS app paths for Rex, and `PI_TERN_BIN` / `TERN_EXE` / `PATH` / `~/.local/bin/tern` / `Tern.app` for Tern. Child sessions use the current Pi entry point unless `PI_REX_PI_BIN` is set; helper scripts (`env-launcher.mjs`, `runner.mjs`) use the current Node runtime when running under Node, or resolve `node` from `PATH` (overridable via `PI_REX_NODE_BIN`) when Pi is a Bun-compiled standalone executable.

Parent and child processes must share the same machine and filesystem. Remote Rex/Tern hosts are not supported.

## Quick start

```text
/btw What would we gain by making this module event-driven?
/rex-agent Review the authentication module. Report risks and relevant files without making changes.
/bg npm test
/rex-tasks
```

| Command | What it does |
| --- | --- |
| `/btw <question>` | Opens or reuses a side conversation to the right of the main Pi |
| `/btw --new <question>` | Closes any open side conversation and starts a fresh fork from the current branch |
| `/btw` | Focuses the existing side conversation |
| `/rex-agent <task>` | Starts an interactive Pi subagent in an Agents tab |
| `/bg <command>` | Starts a background shell job in a Jobs tab |
| `/rex-tasks` | Opens the task manager overlay |

The main agent can also launch and manage tasks through structured tools. Completion arrives automatically; it does not need to poll for results.

**Closing policy:** shell jobs close after their results are delivered; the main agent closes completed subagents after reviewing them; BTW conversations stay open.

## Configuration

All settings are optional:

```json
{
  "language": "en",
  "panesPerTab": 2,
  "subagentNotifications": true,
  "floatAgents": false,
  "btw": {
    "model": "anthropic/claude-sonnet-4-5",
    "thinking": "low",
    "tools": "read,grep,find,ls",
    "mcp": false
  }
}
```

- **Global:** `~/.pi/agent/rex.json`, or `rex.json` inside `PI_CODING_AGENT_DIR` when that variable is set.
- **Project:** `.pi/rex.json` in the current working directory. Project fields override global fields.

| Setting | Default | Behavior |
| --- | --- | --- |
| `language` | `"en"` | `"en"` or `"zh"`. Covers the **main agent's overview**, including titles, task states and counts, plus overlays, action feedback and child-session notices. |
| `panesPerTab` | `2` | A positive integer limiting adapter-managed panes in each Agents or Jobs tab. Set `1` for a separate tab per task, or `3` to keep the first three tasks together and open a new page for the fourth. |
| `subagentNotifications` | `true` | Set `false` to disable Pi program status reports for new subagents, including native Rex status indicators. Parent, BTW, shell jobs, and result delivery are unaffected. |
| `floatAgents` | `false` | Launch agents, background jobs, and side conversations as floating layers inside the parent's own Rex window instead of tabs or splits. Agent-launched tasks (`subagent`, `bg_run`, `btw` tools) start minimized; tasks you launch yourself (`/rex-agent`, `/bg`, `/btw`) stay visible. Agents and side conversations open focused; background jobs do not steal focus. Focusing a task restores its layer. `panesPerTab` does not apply. Rex only — other backends keep the tab layout. |
| `btw` | inherit parent | Optional overrides for side conversations (`model`, `thinking`, `tools` as comma string or array, and `mcp` boolean). Project `btw` fields merge over global `btw` fields. |

For example, `{"language":"zh"}` in the project file changes only the UI language. The pane limit still comes from the global configuration or its default.

Settings are read at startup, session switches, and `/reload`. No default file is created and no configuration watcher is added. Reload an existing child Pi separately to update its UI language. Children launched into another checkout through `cwd` still read their parent project's configuration. Invalid settings report their source and fall back to inherited or default values; other valid fields still apply.

Language settings leave task text, agent answers, logs, underlying errors, and structured status values intact. They do not set the model's response language. Tool names, slash commands, and their descriptions remain in English.

The pane limit affects future launches only. Existing panes are not moved, resized, or closed. Splits are always horizontal: each new pane takes the right half of its target pane. The adapter does not rebalance the entire tab. BTW keeps its own reusable pane beside the parent, outside this limit. Manually added panes do not count toward it.

## Side conversations

`/btw <question>` opens a full interactive Pi in the **right half of the parent block**, keeping focus on the main conversation by default. Click the pane, run `/btw` without a question, or choose **Focus task** in `/rex-tasks` to enter it.

New side sessions are named `BTW · <name>` and show their original topic in one muted line above the editor. After an answer, the footer says “Answer ready · optionally share with /btw-return”. Sharing is optional: normal answers create no parent return message. An explicit return changes the footer to “Conclusion queued · ready to continue”.

The conversation forks the parent's active branch into a private `session.jsonl` inside the task directory (never into Pi's regular session directory, so it does not clutter `/resume` or `/continue`). Any in-flight assistant turn with incomplete tool calls is trimmed before forking so `/btw` works safely even while the parent is mid-turn. Side-conversation instructions are passed via `--append-system-prompt`, keeping the initial prompt clean. When the BTW process exits or its block closes, the forked `session.jsonl` is deleted automatically while lightweight `run.json` and `result.json` records remain for `/rex-tasks` history.

Further `/btw <question>` calls reuse the same conversation and history. Questions go through a file inbox into Pi's input API; no terminal keystrokes are simulated. Questions arriving while the child is busy are combined when it becomes idle. Use `/btw --new <question>` to close the current side pane and start a fresh fork from the latest parent branch.

An input is acknowledged only after it appears in the child's Pi session. Pi's input API returns no asynchronous confirmation, so an unconfirmed input is retained rather than repeatedly resent while authentication or input handlers may still be running. After 10 seconds, the child status line shows a notice. Fix the model, authentication, or input error, then run `/reload` in the child to retry.

To send a conclusion back, run this **inside the side conversation**:

```text
/btw-return
/btw-return Use option B. Change the cache layer first and leave the rest for later.
```

Without arguments, it returns the last assistant answer produced in the side conversation (ignoring the forked parent prefix). With arguments, it returns only that text. The conversation stays open and can return more conclusions later; ordinary answers are not automatically sent to the parent.

By default, BTW inherits Pi's normal tools and MCP (matching the parent environment and helping prompt caching on the forked branch), launches with `--approve` so new directories do not block on folder-trust prompts, and instructs the model via `--append-system-prompt` to stay read-only unless you explicitly ask for edits. If you want a tighter default, configure `btw.tools` or `btw.mcp: false` in `rex.json`. Files are not automatically merged. To change the existing conversation's `cwd` or model, close it or run `/btw --new <question>`. A normally exited but retained BTW block is closed and replaced when a new question is submitted.

## Interactive subagents

Subagents launch with Pi's `--approve` flag, trusting project-local files for that run so a new `cwd` does not wait for a folder-trust prompt. This includes project configuration and extensions; it does not save a permanent trust decision. The flag applies to delegated agents started through `subagent` or `/rex-agent`.

`/rex-agent` starts a **full interactive Pi**, without `--print`, in an Agents tab. Every settled turn returns its answer to the parent. The Pi session remains open, so you can focus it and continue the conversation; later turns produce separate reports.

New agent sessions are named `Agent · <name>`, which Pi includes in its terminal title. A single muted line shows the original assignment above the editor; the footer distinguishes starting, running, failed, interrupted, and “Result queued · awaiting parent review”. Queued means the report has been written for the parent, not that the parent has already received or reviewed it. These hints follow the configured UI language and never append messages to the conversation. Pi 1.4's own program-status reporter continues to handle Rex working/blocked/done/error states; the adapter does not override it or add a status polling loop.

After reviewing a completed handoff, the main agent should promptly call `rex_finish` unless it needs another turn from that agent. Files, results, and Pi session records remain available after closing, so the parent's integration or testing can continue afterward; there is no need to keep the pane open until the overall task ends. This is a tool/notification instruction, not enforced automatic closure or a repeated reminder. The tool requires a completed task with an idle or exited process. It will not finish an active task or a BTW conversation. Failed or interrupted tasks stay available for diagnosis or follow-up; after reviewing them, use `rex_control({id, action: "close"})` to explicitly close them. Closing is a main-agent action, not a child that exits itself.

Child sessions do not register this adapter's delegation tools. Tasks share a working directory unless the main agent supplies another `cwd`. For parallel writers, prepare separate checkouts and pass their paths explicitly. The adapter does not create worktrees or manage role packs, model fallbacks, or persistent specialists.

If no name is supplied, the task's first line becomes a short, readable name.

## Background shell jobs

`/bg` runs `/bin/sh -c` in a dedicated terminal block in a Jobs tab, using the parent's working directory by default and closed stdin.

The pane immediately shows the task name, working directory, and complete submitted command, including multiline commands. Live output follows; when the command exits, a short summary shows its outcome, exit code or signal, and elapsed time. A silent command is explicitly marked as producing no output. Headings use muted blue and follow the configured UI language. These display lines are separate from `output.log` and the result sent to the parent.

The shell runner identifies itself as `app=shell` (not Pi), sets a terminal title, and reports working/done/error states through [Rex's program status protocol](https://www.superlogical.com/rex/docs/build/program-status), so Rex can display the task state without polling. Cancellation reports idle. Output remains available in Rex's scrollback while the pane is open; closing after result delivery follows the same policy as before.

Shell output is still captured through pipes to preserve full logs and process-group cancellation. Python receives `PYTHONUNBUFFERED=1` by default so ordinary `print()` output appears promptly; an existing value is preserved. Other programs may need their own flush/progress options when stdout is not a TTY. Output redirected by the command to another file is not automatically tailed.

Full stdout and stderr are written to `output.log` and displayed in the block. Both destinations apply backpressure; a write failure stops the shell and attempts to record the failure. When the command exits, the parent receives its exit code, the last 16,000 characters of output, and the artifact path. A long-running server reports completion only when it exits.

The command process exits when it finishes. The adapter closes its block once the parent session has durably received the result, including nonzero exits. Merely queuing a notification does not count as delivery. If the parent is offline, the block is retained until the parent resumes and receives the result. Logs and task records remain available afterward.

Use this for commands you choose to start in the background. **The adapter does not take over an already-running native `bash` command or implement Ctrl+B/timeout-based backgrounding.** It does not rerun an existing command to make it a background task.

## Task overview and controls

Above the parent's editor, the overview shows only running, starting, or unverified Agent and Shell tasks. Each occupies at most one line, with its type, name, state, and a task excerpt. BTW conversations are omitted. Completed, failed, interrupted, cancelled, and closed tasks disappear from the overview; when none remain, the overview disappears too. History is retained.

The display uses muted slate blue (`#7e98ad`), thin separators, and grey body text. At most six tasks appear; the task manager contains the rest. Terminal control characters are stripped and narrow panes truncate lines.

`/rex-tasks` is the single management entry point. It opens a native Pi overlay, up to 84 columns wide, with an opaque blue-grey background, border, padding, and a highlighted selection. Closing it restores the underlying page.

- Use arrow keys and Enter to select; Esc goes back one level (details/error → task menu → task list → close). Lists, details, and logs support PageUp/PageDown. Repeated `/rex-tasks` invocations do not stack task managers.
- Task menus contain details, logs, focus, interrupt, finish, and close actions. Returning from details or logs preserves the task menu; returning to the list preserves the selection and scroll position. Errors return to the same menu.
- The first list entry toggles the main-page overview. This preference is saved per parent Pi session.
- Closed tasks retain their results and logs. BTW conversations remain manageable here.
- Completed, open agents show **Completed · awaiting delivery** or **Delivered · awaiting close**. Delivery requires a persisted parent-session receipt matching the latest turn; merely queuing a message or delivering an earlier turn does not count. Delivery does not confirm review. Task menus and details explain this distinction. These labels follow the UI language and refresh when you reopen or navigate the overlay, without extra timers or model wakeups. Completed tasks stay off the main-page overview.
- An uncertain launch without a block ID does not offer unusable focus or close actions. After checking Rex and verifying that the resource is absent and the related process has stopped, use **Confirm resource removed…** to repair the record. This does not send a close or kill command. A connection failure alone is not evidence that a resource is gone.
- Queries, details, and action errors stay in overlays. Creating a task gives brief status-bar feedback instead of a JSON dump in the main conversation.

Only `/btw`, `/bg`, `/rex-agent`, and `/rex-tasks` are registered in the parent. The child also has `/btw-return`. Separate panel, overview, focus, interrupt, close, and log slash commands are consolidated into the overlay.

The overview reflects the child's last reported activity. Opening it does not inspect every Rex block. Failed automatic shell cleanup is shown in the task manager and retried in the background. Cleanup runs in a separate serial queue; model turn boundaries never wait for Rex CLI calls or disk scans.

## Tools for the main agent

| Tool | Parameters and behavior |
| --- | --- |
| `subagent` | `task`; optional `name,cwd,model,fork`. Starts an interactive Pi with automatic reports. |
| `btw` | Deferred tool. Optional `task,name,cwd,model,thinking,fork,fresh`; omit `task` to focus, supply a question to reuse, or set `fresh:true` to replace with a fresh branch fork. Reports are explicit. |
| `bg_run` | `command`; optional `name,cwd`. Starts a shell job with automatic completion delivery. |
| `bg_logs` | `id`. Reads the last 16 KB of shell output. A missing log returns `logAvailable:false` and a note; agent/BTW results are available through `rex_tasks`. |
| `bg_kill` | `id`. Closes an owned shell block. |
| `rex_finish` | `id`. Closes a completed, idle or exited task after review; retains records. |
| `rex_tasks` | Optional `id` queries one owned task; omit it to list all. Always returns an array. Includes task, process, and block states and the actual window. Failed inspection reports `unverified` with the reason. |
| `rex_control` | `id,action`, where action is `focus`, `interrupt`, or `close`. |

`fork:false` omits the parent snapshot. `interrupt` sends Escape to Pi and interrupts only its current turn, leaving the interactive session open. Use `bg_kill` or `close` to stop a shell job. Control tools accept only full task UUIDs owned by the current parent session, not arbitrary Rex block IDs.

Inside Rex or Tern, `subagent`, `bg_run`, and `rex_finish` are exposed directly by default and contribute concise Pi `promptSnippet` and `promptGuidelines` entries (steering long-running/timeout shell commands from `bash` to `bg_run`). `btw` and low-frequency diagnostic, log, and control tools use Pi's deferred discovery. If neither `tool_search` nor `codemode` is active, necessary controls are exposed directly while tasks need attention. Outside Rex and Tern, no tools or slash commands are registered at startup; if you resume a session with existing Rex/Tern task history, pending results still deliver automatically and only read-only `rex_tasks` and `bg_logs` are loaded on demand (and hidden again via `exposure: "hidden"` when switching to a plain session). Native Pi tools are unchanged.

## Workspace and layout

A **Rex session** groups the workspace. A **window/tab** groups attention. A **pane** is a position in that layout, while a terminal **block** hosts a process. A **Pi session** stores a conversation. Multiple Pi sessions can share a Rex workspace without sharing conversation context or isolating file changes.

With the default `panesPerTab: 2`:

```text
Current Rex session (selected by the user)
├─ Main tab: main Pi | BTW
├─ Agents · <parent Pi ID>: agent 1 | agent 2
├─ Agents 2 · <parent Pi ID>: agent 3 | agent 4
└─ Jobs · <parent Pi ID>: build | test
```

- All splits place the new pane on the right, taking 50% of the target pane. The adapter never switches to vertical stacking based on window size.
- Agents and Jobs have separate groups, owned by a parent Pi session. Titles include a short parent ID. Different parents do not reuse one another's task panes. The main tab and Rex session are not renamed; Rex sessions are not automatically created.
- Layout creation and closing are serialized per parent. Group membership is restored from task records after `/reload`.
- Shell blocks retained for undelivered results still occupy a slot. After delivery and cleanup, the remaining tab can accept another task. Only open records advance page numbers.
- Empty tabs are not deleted automatically because users may have added content. Reused page numbers can therefore produce the same title as an older empty tab.
- Blocks moved by the user stay where they are. A moved block is not reused as a split anchor outside its original managed window. Moving it does not change ownership, result delivery, or control permissions. Manually added panes do not count toward the configured limit and are not rearranged.
- When selecting a layout or reusing BTW, an exact Rex response that a direct Pi block is missing marks the task closed and allows creation to continue. If no exit code remains, the process outcome is explicitly unknown; existing answers are retained. Legacy runner tasks still require a valid exit record before automatic retirement. Connection failures, missing sessions, and uncertain creations stop creation in that group; manually verified removal can be recorded through the task manager's recovery action.

`rex_tasks` separates `taskState`, `processState`, and `blockState`. An answered agent can be `completed / idle / open`; a finished shell job can be `completed / exited / open`. Task and process states come from the last activity and exit records. Block state comes from the current Rex inspection, or `unverified` if inspection fails. Confirmed closed records always report `closed`, including when a close races with inspection.

`resultAvailable` says whether `result.json` exists. A task with only an exit record still exposes its cancellation or exit reason and retained logs; a successful result is not invented. The footer counts only active Agent and Shell tasks.

Control responses use the same derived task state as `rex_tasks`. Successful closes and confirmed resource removal also save that outcome in `run.json`; repeating a close repairs an older closed record's stale status. While a task remains open, `run.json` is a lifecycle manifest, not a live status feed: query `rex_tasks` to combine activity, result, and exit records. Historical records are not rewritten in a background migration.

Existing tabs are not automatically migrated. Older BTW children need `/reload` to support question delivery, or can be closed and recreated. Multiple independent parent processes controlling the same Pi session are not supported; the layout lock covers one Pi process and its reloads.

## Delivery and recovery

```text
Parent Pi → task record → Rex block → Pi (Agent / BTW)
    │                         └────→ shell runner → shell
    ↑
    └── batched results ← completion / optional return files
        process exits   ← Rex events / recovery inspection
```

Agent and BTW panes start Pi through a short-lived Node launcher that replaces itself with Pi using `process.execve` (Node 22.19 or newer); there is no adapter supervisor in these panes. Pi owns its terminal title and native `app=pi` status. Shell keeps its runner for full logs, terminal output, backpressure, and process-group cancellation. Existing children keep their launch architecture until closed and recreated.

While direct Pi panes exist, the parent maintains one Rex event subscription per Rex session. Terminal exit events persist `exit.json`; block closure updates the task record. Initial subscription, newly added tasks, and reconnection reconcile `process.last_exit`, with recovery queries serialized per session. This does not add a recurring process polling loop or block model boundaries. Reload/session shutdown releases the subscription without closing children; reconnection uses bounded backoff.

If a direct Pi block disappeared while the parent was offline and Rex no longer has its exit status, recovery records `closed` with `exit.unknown=true` and an explanatory error. It retains a previously completed idle handoff; an unfinished task becomes `exited`, without inventing success or leaving it running forever. A retained block's known exit code is recovered normally. BTW exit events update history only; conclusions still require `/btw-return`.

The parent collects results in a local inbox. While it is working, `turn_end` or `agent_before_settle` combines ready results into one custom message and requests a continuation. It does not wait for the entire task to become idle or queue a separate follow-up per result. While idle, it collects results for 300 ms before waking the agent once.

Messages are not forced into an in-progress model response or tool execution. Pending results do not immediately restart a parent that the user aborted; they can be received on the next user-started run. Multi-turn reports carry ordering information and are delivered in order after recovery. Older reports without that information fall back to file modification time.

Startup makes one recovery discovery. A session with no tasks to monitor creates no task directory, watcher, or timer. Active monitoring uses relevant file events and a five-second reconciliation interval, ignoring log-content changes. Closed tasks whose results have been delivered leave monitoring; history is loaded when requested. Unchanged overview content is not redrawn. Model boundaries consume already-collected results without waiting for scans.

Artifacts are stored under the parent's Pi session directory at `rex-adapter/<parent-session-id>/<task-id>/`, with private permissions. They include task text, snapshots, child sessions, logs, and exit records.

Reloading or reopening the same parent session discovers pending results and deduplicates them against persisted message receipts, including older single-receipt records. Switching sessions does not deliver old task results into a new parent. Returning to the original parent permits delivery. Exiting the parent does not close its blocks; results wait for that parent to resume.

Cancellation is checked after queued layout work and before resource operations, and is passed to CLI subprocesses. Cancelling before a creation request is sent prevents a new block. Once a request has been sent, cancellation, timeout, or an invalid acknowledgment produces an `uncertain` record rather than an automatic retry that could duplicate work.

Repeated or concurrent closes are idempotent. A task completed before closing keeps its outcome; an exit caused by closing an active task is classified as cancelled, with signal or startup errors retained. Records are not automatically deleted, and long-running jobs can keep growing their full logs.

On POSIX, shell jobs have an isolated process group. The runner forwards termination signals to the group and escalates after two seconds if necessary. Processes that deliberately leave that group are outside this guarantee. For shell and legacy runner tasks, SIGKILL, a Rex crash, or power loss may prevent exit records from being written, leaving the last state stale. Direct Pi recovery requires Rex to be reachable; transport errors never prove that a block was removed. Missing records never imply success. Ordinary reloads deduplicate delivery; crash windows do not provide transactional exactly-once guarantees.

New agents, BTW conversations, and shell jobs start with the Rex or Tern pane's environment. Agents and BTW conversations inherit from the parent Pi only the process settings and editor variables listed in [Pi's environment documentation](https://docs.pi.dev/latest/environment-variables), proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, and their lowercase forms), `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `PATH`, and the adapter's executable-selection variables (`PI_REX_BIN`, `PI_REX_PI_BIN`, `PI_REX_NODE_BIN`, `PI_TERN_BIN`, `REX_BIN_DIR`, `TERN_EXE`). Shell jobs (`bg_run`) inherit only `PATH` and proxy variables directly in the shell runner, without API keys or Pi UI settings. Parent session metadata and terminal identity are not inherited; `PI_REX_RUN_DIR` is set for the new task. Other variables, including credentials for other providers and custom models, must be available in the terminal host's environment or Pi configuration. The selected variables are transferred over a one-shot Unix socket in a private temporary directory, not through command arguments or task files; an unclaimed socket expires after 30 seconds or when the parent session shuts down. Processes running as the same user have the same access permissions.

## Development and verification

```sh
npm test
npm run check
npm pack --dry-run
```

The regression suite covers CLI arguments, context snapshots, interactive Pi startup, real shell success and failure, bounded result payloads, batching and deduplication, ownership, cancellation, close races, layout overflow and restoration, BTW reuse and input confirmation, task overlays, cleanup after delivery, and manual recovery. It also covers slow-terminal backpressure, log failures, process-group termination, configuration precedence, language switching, and configurable pane limits. Registration has been checked with the Pi 1.4.0 extension loader.

A real Rex shell smoke test verifies the command header, title, native working/done status, stdout/stderr, and Python output arriving before process exit, with display text excluded from retained logs. An isolated real Rex test also verifies direct Agent/BTW startup in English and Chinese, native Pi identity, startup failure, block closure, and recovery of exits and removed panes after the parent reconnects. Broader layout and focus scenarios still need end-to-end verification. Suggested smoke tests inside Rex:

1. `/bg printf hello`: receive `exit=0` and `hello`, then see the pane close after delivery.
2. `/bg sleep 5; echo done; exit 7`: continue working while the job runs, then receive the nonzero exit.
3. Open a BTW conversation: verify the right-side split and retained main focus; return a conclusion with `/btw-return`.
4. Reload the parent while jobs run: receive each result once after completion. Repeat a close and verify that it is harmless.
5. Finish several jobs together: receive a batch instead of a separate model turn for every result.
6. With the default pane limit, launch three agents, then three shell jobs: verify separate Agents/Jobs groups and second pages.
7. Ask another BTW question: verify that the same conversation is reused and bare `/btw` focuses it.
8. Verify that finishing an idle agent preserves its result and that its task, process, and block states remain distinct.
9. Check that finished tasks leave the overview but remain in history. Shell panes close after delivery; agents wait for the main agent to finish them.
10. Close all tasks in Jobs 2 and Jobs 3: verify that closed pages do not force the next new page to be Jobs 4.
11. Change UI language and pane limit, then reload: verify the main overview and future launches while preserving existing layouts.

## Publishing releases

Pushing a `v*` tag triggers [the release workflow](.github/workflows/publish.yml). It checks that the tag matches `package.json`, runs syntax checks and the test suite, creates a GitHub Release with generated notes, then publishes to npm with provenance. Versions such as `0.2.0-beta.1` automatically become GitHub pre-releases and use npm's `next` tag; stable versions use `latest`. Both operations run in the same workflow: a release created using `GITHUB_TOKEN` does not trigger another release workflow.

One-time maintainer setup: in the npm package's **Settings → Trusted Publisher**, select **GitHub Actions** and enter:

| Field | Value |
| --- | --- |
| Organization or user | `xiangsam` |
| Repository | `pi-rex-adapter` |
| Workflow filename | `publish.yml` |
| Environment name | Leave empty |
| Allowed actions | Enable direct publishing with `npm publish` |

This uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/); no `NPM_TOKEN` secret is needed. The npm-side configuration must be saved before the first automated release.

For each release, update `package.json` to a new, unpublished version, commit the changes, and push the matching tag from a Git clone. For example, with version `0.1.1` already committed:

```sh
git push origin main
git tag v0.1.1
git push origin v0.1.1
```

Check **Actions → Release and publish to npm** for the result. There is no need to create a Release manually. Branch pushes and Release edits do not publish npm. The tag must point to a commit containing this workflow and the matching package version; pushing a tag does not change the version for you.

If npm publication fails, the GitHub Release may already exist. Fix the cause and rerun the failed workflow; it reuses the existing Release. npm versions cannot be overwritten: if publication already succeeded, use a new version for further changes. README changes reach npm with the next package version.

## Acknowledgments

Inspired by [pi-herdr-agents](https://github.com/giuseppecrj/pi-herdr-agents) for independent agents, non-blocking delegation, and result delivery, and [pi-background-tasks](https://github.com/SakikoTogawa233/pi-background-tasks) for persistent task records and completion notifications. Rex supplies the workspace, layout, and process hosts. This is an independent implementation, with no source copied from those projects; it does not reproduce their entire feature sets.

Rex CLI behavior is based on the installed `rex __internal skill` and `rex split --help`. See the [Rex documentation](https://www.superlogical.com/rex/docs) for its workspace concepts.

## License

[MIT](./LICENSE)
