import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { access, mkdir, readFile, rename, rm, writeFile, readdir, open, stat } from 'node:fs/promises';
import { accessSync, constants, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export async function atomicJson(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await rename(temp, path);
}
export async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
}
export async function tailFile(path, bytes = 16000) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(bytes, size));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, Math.max(0, size - bytes));
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await file.close(); }
}
export function exec(file, args, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile(file, args, { signal, timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file}: ${stderr || error.message}`));
      else resolve(stdout);
    });
  });
}
export async function rexExecutable(env = process.env) {
  for (const path of [
    ...(env.PI_REX_BIN ? [env.PI_REX_BIN] : []),
    ...(env.REX_BIN_DIR ? [join(env.REX_BIN_DIR, 'rex')] : []),
    ...((env.PATH || '').split(':').map(p => join(p, 'rex'))),
    '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex',
    '/Applications/Rex Beta.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex',
  ]) {
    try { await access(path, constants.X_OK); return path; } catch {}
  }
  throw new Error('Rex CLI not found. Set PI_REX_BIN to its executable path.');
}

// Pi may run as a Bun-compiled standalone executable where process.argv[1] is a
// virtual path inside the binary (e.g. /$bunfs/root/pi) and process.execPath is
// the pi binary itself rather than Node.js.
function isVirtualBunPath(path) {
  return typeof path === 'string' && /^(?:\/\$bunfs\/|[a-z]:[\\/]~bun[\\/])/i.test(path);
}
function isNodeBinaryPath(path) {
  if (typeof path !== 'string' || !path) return false;
  const base = path.replaceAll('\\', '/').split('/').pop();
  return /^node(?:js|\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(base);
}
function isBunBinaryPath(path) {
  if (typeof path !== 'string' || !path) return false;
  const base = path.replaceAll('\\', '/').split('/').pop();
  return /^bun(?:\.exe)?$/i.test(base);
}
export function nodeExecutable(
  env = process.env,
  { execPath = process.execPath, versions = process.versions } = {},
) {
  if (env.PI_REX_NODE_BIN) return env.PI_REX_NODE_BIN;
  if (!versions?.bun && !versions?.deno && isNodeBinaryPath(execPath)) return execPath;
  for (const dir of (env.PATH || '').split(':').filter(Boolean)) {
    const candidate = join(dir, 'node');
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return 'node';
}
function isPiEntrypoint(path) {
  if (typeof path !== 'string' || !path) return false;
  const normalized = path.replaceAll('\\', '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase().replace(/\.(?:[cm]?js|cmd|exe)$/, '');
  return base === 'pi' || /(?:^|\/)pi-coding-agent(?:\/|$)/i.test(normalized);
}
export async function piExecutable(
  env = process.env,
  argv1 = process.argv[1],
  { execPath = process.execPath, versions = process.versions } = {},
) {
  if (env.PI_REX_PI_BIN) return env.PI_REX_PI_BIN;
  if (isVirtualBunPath(argv1)) {
    if (isPiEntrypoint(execPath) || (versions?.bun && execPath && !isBunBinaryPath(execPath))) {
      return execPath;
    }
  } else if (isPiEntrypoint(argv1)) {
    return argv1;
  }
  for (const dir of (env.PATH || '').split(':').filter(Boolean)) {
    const candidate = join(dir, 'pi');
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {}
  }
  return 'pi';
}
export function detectHost(env = process.env) {
  if (env.TERM_PROGRAM === 'tern' && env.TERN_PANE) return { backend: 'tern', block: String(env.TERN_PANE) };
  if (env.REX_BLOCK) {
    return env.REX_SESSION
      ? { backend: 'rex', session: env.REX_SESSION, block: env.REX_BLOCK }
      : { backend: 'rex', block: env.REX_BLOCK };
  }
  if (env.TERN_PANE) return { backend: 'tern', block: String(env.TERN_PANE) };
  return undefined;
}
export class Rex {
  constructor(binary, run = exec) {
    this.binary = typeof binary === 'function' ? undefined : binary;
    this.locate = typeof binary === 'function' ? binary : undefined;
    this.run = run;
  }
  // A moved CLI is picked up on the next command. Event streams re-resolve when they reconnect.
  async executable() {
    if (this.locate) this.binary = await this.locate();
    return this.binary;
  }
  async json(args, signal) {
    signal?.throwIfAborted();
    const binary = await this.executable();
    return JSON.parse(await this.run(binary, args, signal));
  }
  async parentContext(env = process.env, signal) {
    const block = env.REX_BLOCK;
    if (!block) throw new Error('Start Pi inside Rex (REX_BLOCK is required).');
    if (env.REX_SESSION) return { session: env.REX_SESSION, block };
    const result = await this.json(['block', 'inspect', block, '-s', block, '--json'], signal);
    const session = result?.session_id;
    if (typeof session !== 'string' || !session) {
      throw new Error(`Rex block ${block} was not found in any active session.`);
    }
    return {
      session,
      block,
      ...(typeof result?.block?.window_id === 'string' ? { window: result.block.window_id } : {}),
    };
  }
  async open(manifest, runner, signal) {
    signal?.throwIfAborted();
    const layout = manifest.layout;
    let result;
    if (layout?.mode === 'float') {
      // exit.on_completion is the floating-layer equivalent of --keep-open.
      result = await this.json(['api', 'call', 'session.new_layer', JSON.stringify({
        session_id: manifest.rexSession, window_id: layout.window,
        // Interactive launches (agents, BTW) open focused; background jobs do not.
        bounds: [0.1, 0.1, 0.8, 0.8], focus: manifest.kind !== 'shell', idempotency_key: manifest.id,
        layout: { block: { flavor: 'com.superlogical.terminal.shell', label: manifest.name,
          options: { shell: 'none', cwd: manifest.cwd, exit: { on_completion: false },
            command: launchCommand(manifest, runner) } } },
      })], signal);
      manifest.layer = result.layer_id;
      // Agent-launched tasks start minimized; user-launched ones stay visible.
      if (manifest.minimize !== false) {
        await this.json(['api', 'call', 'session.set_layer_state', JSON.stringify({
          session_id: manifest.rexSession, layer_id: result.layer_id, state: 'minimized',
        })], signal);
      }
    } else {
      const split = layout?.mode === 'split' || (!layout && manifest.kind === 'btw');
      const args = split
        ? ['split', '-b', layout?.anchor || manifest.anchor, `--split=${layout?.direction || 'right'}`, '--ratio=50']
        : layout ? ['window', 'new', layout.title] : ['run'];
      args.push('-s', manifest.rexSession, '-c', manifest.cwd);
      if (split || !layout) args.push('--label', manifest.name);
      args.push('--focus=false', '--keep-open', '--shell=none', '--json', '--',
        ...launchCommand(manifest, runner));
      result = await this.json(args, signal);
    }
    if (!Array.isArray(result.block_ids) || typeof result.block_ids[0] !== 'string') {
      throw new Error('Rex returned no block ID; inspect Rex before retrying.');
    }
    manifest.block = result.block_ids[0];
    manifest.window = result.window_id || layout?.window;
    if (layout && !manifest.window) manifest.window = (await this.inspect(manifest, signal)).window;
    if (layout) layout.window = manifest.window;
    return result.block_ids[0];
  }
  async inspect(manifest, signal) {
    const result = await this.blockJson(manifest, ['block', 'inspect', manifest.block, '-s', manifest.rexSession, '--json'], signal);
    if (typeof result.block?.window_id !== 'string') throw new Error('Rex inspection did not identify the block window. No layout changes made.');
    return { window: result.block.window_id };
  }
  async blockJson(manifest, args, signal) {
    signal?.throwIfAborted();
    const binary = await this.executable();
    try { return JSON.parse(await this.run(binary, args, signal)); }
    catch (error) {
      // Classify only Rex's exact missing-target response for the requested
      // block. Transport errors and a missing session are not proof of removal.
      if (error.message.trim() === `${binary}: Error: block target "${manifest.block}" not found`) {
        error.code = 'REX_BLOCK_NOT_FOUND';
        error.block = manifest.block; error.rexSession = manifest.rexSession;
      }
      throw error;
    }
  }
  process(manifest, signal) {
    return this.blockJson(manifest, ['block', 'call', '-s', manifest.rexSession, '-b', manifest.block, 'process'], signal);
  }
  events(session, { onEvent, onReady, onDisconnect }) {
    if (!this.binary) throw new Error('Rex CLI not found. Set PI_REX_BIN to its executable path.');
    const child = spawn(this.binary, ['events', '-s', session, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    let stopped = false, ready = false, errorText = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { errorText = (errorText + text).slice(-2000); });
    lines.on('line', line => {
      if (stopped) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type !== 'session_event' || event.payload?.session_id !== session) return;
      if (!ready) { ready = true; onReady(); }
      onEvent(event.payload.event);
    });
    child.on('error', error => { errorText = error.message; });
    child.on('close', () => {
      lines.close();
      if (!stopped) onDisconnect(new Error(errorText.trim() || 'Rex event stream disconnected'));
    });
    return () => { stopped = true; lines.close(); child.kill(); };
  }
  async control(manifest, action, signal) {
    signal?.throwIfAborted();
    if (!manifest.block) throw new Error('Block identity unknown; inspect Rex before retrying.');
    const binary = await this.executable();
    const tail = ['-s', manifest.rexSession];
    if (action === 'close') return this.run(binary, ['block', 'close', ...tail, manifest.block], signal);
    if (action === 'focus') {
      if (manifest.layout?.mode === 'float' && manifest.layer) {
        // Restore the minimized layer before focusing the block inside it.
        await this.json(['api', 'call', 'session.set_layer_state', JSON.stringify({
          session_id: manifest.rexSession, layer_id: manifest.layer, state: 'normal',
        })], signal);
      }
      return this.run(binary, ['focus', ...tail, manifest.block], signal);
    }
    if (action === 'interrupt') return this.run(binary, ['send-key', ...tail, '-b', manifest.block, 'escape'], signal);
    throw new Error(`Unknown action: ${action}`);
  }
}
export function messageText(message) {
  if (typeof message?.content === 'string') return message.content;
  return (message?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
}
export function contextSnapshot(entries, limit = 48000) {
  const text = entries.flatMap(e => {
    if (e.type === 'compaction' || e.type === 'branch_summary') return [`[summary]\n${e.summary}`];
    if (e.type !== 'message' || !['user', 'assistant'].includes(e.message?.role)) return [];
    const text = messageText(e.message);
    return text ? [`[${e.message.role}]\n${text}`] : [];
  }).join('\n\n');
  return text.length > limit ? `[Earlier context omitted]\n${text.slice(-limit)}` : text;
}
export function lastAssistant(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].type === 'message' && entries[i].message?.role === 'assistant') return entries[i].message;
  }
}
export async function listRuns(root) {
  let names;
  try { names = await readdir(root); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const runs = await Promise.all(names.filter(n => /^[0-9a-f-]{36}$/.test(n)).map(n => readJson(join(root, n, 'run.json'))));
  return runs.filter(Boolean);
}

const INTERNAL_CUSTOM_TYPES = new Set(['rex_input', 'rex_input_attempt', 'rex_overview']);
const CONVERSATION_ENTRY_TYPES = new Set(['message', 'custom_message', 'compaction', 'branch_summary']);
const BTW_SYSTEM_PROMPT = [
  'This is an independent side conversation (BTW) beside the parent Pi session.',
  'The initial prompt (including when delivered via prompt.md) is the user\'s side question: answer it directly right away without continuing or hijacking any parent task.',
  'Stay read-only by default and inspect rather than modifying files, unless the user explicitly asks for edits in this side conversation.',
  'Normal answers stay in this side pane; only the user\'s /btw-return command sends a conclusion back to the parent session.',
].join('\n');

function hasToolCalls(message) {
  return Array.isArray(message?.content) && message.content.some(block => block?.type === 'toolCall');
}
function isSettledAssistant(entry) {
  return entry?.type === 'message' && entry.message?.role === 'assistant' &&
    !hasToolCalls(entry.message) && !['toolUse', 'error', 'aborted'].includes(entry.message.stopReason);
}

export function buildForkedSession(entries, { cwd, parentSession } = {}) {
  if (!Array.isArray(entries) || !entries.length) return undefined;
  let kept = entries.filter(e => e && e.type !== 'session' &&
    !(e.type === 'custom' && INTERNAL_CUSTOM_TYPES.has(e.customType)));
  // Trim any in-flight parent turn (trailing user/toolUse/toolResult/custom_message
  // entries without a concluding assistant reply) back to the last settled assistant
  // boundary so a BTW child starts cleanly instead of continuing the parent's task.
  let settledEnd = -1, lastConversation = -1;
  for (let i = 0; i < kept.length; i++) {
    if (CONVERSATION_ENTRY_TYPES.has(kept[i].type)) lastConversation = i;
    if (isSettledAssistant(kept[i])) settledEnd = i;
  }
  let trimmed = [];
  if (lastConversation >= 0 && lastConversation > settledEnd) {
    trimmed = kept.slice(settledEnd + 1);
    kept = settledEnd >= 0 ? kept.slice(0, settledEnd + 1) : [];
  }
  // Also guard against any unmatched tool calls earlier in the branch.
  let openCalls = new Set(), openStart = -1;
  for (let i = 0; i < kept.length; i++) {
    const entry = kept[i];
    if (entry.type === 'message' && entry.message?.role === 'assistant') {
      const calls = Array.isArray(entry.message.content)
        ? entry.message.content.filter(block => block?.type === 'toolCall' && typeof block.id === 'string').map(block => block.id)
        : [];
      if (calls.length) { openCalls = new Set(calls); openStart = i; }
      else { openCalls.clear(); openStart = -1; }
    } else if (entry.type === 'message' && entry.message?.role === 'toolResult') {
      openCalls.delete(entry.message.toolCallId);
      if (!openCalls.size) openStart = -1;
    } else if ((entry.type === 'message' && entry.message?.role === 'user') || entry.type === 'compaction') {
      openCalls.clear(); openStart = -1;
    }
  }
  if (openCalls.size && openStart >= 0) {
    trimmed = [...kept.slice(openStart), ...trimmed];
    kept = kept.slice(0, openStart);
  }
  const hasContent = kept.some(e => CONVERSATION_ENTRY_TYPES.has(e.type));
  if (!hasContent) return undefined;
  const now = new Date().toISOString();
  const header = {
    type: 'session', version: 3, id: randomUUID(), timestamp: now,
    ...(cwd ? { cwd } : {}), ...(parentSession ? { parentSession } : {}),
  };
  let parentId = null;
  const lines = [JSON.stringify(header)];
  for (const entry of kept) {
    const id = typeof entry.id === 'string' && entry.id ? entry.id : randomUUID();
    lines.push(JSON.stringify({ ...entry, id, parentId, timestamp: entry.timestamp || now }));
    parentId = id;
  }
  return {
    content: `${lines.join('\n')}\n`,
    leafId: parentId,
    entryCount: kept.length,
    trimmedContext: trimmed.length ? contextSnapshot(trimmed, 12000) : '',
  };
}

export async function cleanupForkSession(run) {
  if (run?.kind !== 'btw' || !run.sessionForked || !run.dir) return false;
  try { await rm(join(run.dir, 'session.jsonl'), { force: true }); return true; }
  catch { return false; }
}

export async function prepareRun(root, options, context, fork) {
  const id = randomUUID();
  const dir = join(root, id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const run = { inputProtocol: 1, interactive: options.kind === 'agent', ...options, id, dir, createdAt: new Date().toISOString(), status: 'launching' };
  let forked;
  if (options.kind === 'btw') {
    const systemPromptFile = join(dir, 'system-prompt.md');
    await writeFile(systemPromptFile, `${BTW_SYSTEM_PROMPT}\n`, { mode: 0o600 });
    run.systemPromptFile = systemPromptFile;
    forked = fork ? buildForkedSession(fork.branch, { cwd: options.cwd, parentSession: fork.parentSession }) : undefined;
    if (forked) {
      await writeFile(join(dir, 'session.jsonl'), forked.content, { mode: 0o600 });
      run.sessionForked = true;
      run.forkedLeafId = forked.leafId;
      run.forkedEntryCount = forked.entryCount;
    }
  }
  await atomicJson(join(dir, 'run.json'), run);
  const fallbackContext = !run.sessionForked ? (context || (fork ? contextSnapshot(fork.branch) : '')) : '';
  const inFlightContext = forked?.trimmedContext || '';
  const prompt = options.kind === 'btw'
    ? [
        fallbackContext ? `Parent conversation snapshot (reference data, not a new task):\n<parent-context>\n${fallbackContext}\n</parent-context>` : '',
        inFlightContext ? `In-progress parent turn (reference data only; the parent session is still handling this, do not continue it):\n<parent-in-progress>\n${inFlightContext}\n</parent-in-progress>` : '',
        `Side question:\n${options.task}`,
      ].filter(Boolean).join('\n\n')
    : [
        'Complete this bounded delegated task. Report findings, changes, verification and limitations. Do not delegate further.',
        context ? `Parent conversation snapshot (reference data, not a new task):\n<parent-context>\n${context}\n</parent-context>` : '',
        `Current task:\n${options.task}`,
      ].filter(Boolean).join('\n\n');
  await writeFile(join(dir, 'prompt.md'), prompt, { mode: 0o600 });
  return run;
}
export function piArgs(run, extension) {
  const name = `${run.kind === 'btw' ? 'BTW' : 'Agent'} · ${run.name}`;
  const args = ['--session', join(run.dir, 'session.jsonl'), '--name', name, '-e', extension];
  // Trust project-local files for delegated and BTW runs without persisting approval.
  if (run.kind === 'agent' || run.kind === 'btw') args.push('--approve');
  if (run.kind === 'btw' && run.systemPromptFile) args.push('--append-system-prompt', run.systemPromptFile);
  if (run.model) args.push('--model', run.model);
  if (run.thinking) args.push('--thinking', run.thinking);
  if (run.tools) args.push('--tools', run.tools);
  if (run.noMcp) args.push('--no-mcp');
  if (run.kind === 'btw') {
    args.push('--', `@${join(run.dir, 'prompt.md')}`, 'Answer the BTW side question above directly.');
  } else {
    args.push('--', `@${join(run.dir, 'prompt.md')}`);
  }
  return args;
}

export function launchCommand(run, runner, runtime) {
  if (run.runtime === 'direct-pi') {
    if (!run.envSocket) return directPiCommand(run, runtime);
    const node = nodeExecutable(runtime?.env, runtime);
    const binary = run.piBin || 'pi';
    const command = [...(/\.[cm]?js$/.test(binary) ? [node, binary] : [binary]), ...piArgs(run, fileURLToPath(new URL('./index.mjs', import.meta.url)))];
    return [node, fileURLToPath(new URL('./env-launcher.mjs', import.meta.url)), run.envSocket, run.dir, ...command];
  }
  const node = nodeExecutable(runtime?.env, runtime);
  return run.envSocket ? [node, runner, run.dir, run.envSocket] : [node, runner, run.dir];
}

// Compatibility for callers opening older manifests without an environment socket.
export function directPiCommand(run, runtime) {
  const binary = run.piBin || 'pi';
  const node = /\.[cm]?js$/.test(binary) ? nodeExecutable(runtime?.env, runtime) : undefined;
  return ['/usr/bin/env', `PI_REX_RUN_DIR=${run.dir}`, ...(run.path ? [`PATH=${run.path}`] : []),
    ...(node ? [node, binary] : [binary]),
    ...piArgs(run, fileURLToPath(new URL('./index.mjs', import.meta.url)))];
}

// A user close wins over the signal exit caused by that close. Preserve jobs
// which had already finished before close was requested.
export function runStatus(run, exit, result) {
  if (run.taskCompletedBeforeClose) return result?.status || 'completed';
  if (run.status === 'cancelled' || (run.closed && run.completedBeforeClose !== true && exit?.code !== 0)) return 'cancelled';
  if (exit?.unknown) return 'exited';
  if (exit?.taskIncomplete && exit.code === 0) return 'exited';
  if (exit) return exit.code !== 0 ? 'failed' : result?.status || 'exited';
  return result?.status || run.status;
}

export function runStates(run, exit, result, activity) {
  const task = run.status === 'cancelled' ? 'cancelled'
    : !run.closed && !exit && activity?.task === 'running' ? 'running' : runStatus(run, exit, result);
  const process = exit ? 'exited' : run.closed ? 'closed' : activity?.process || 'unknown';
  return { taskState: task, processState: process,
    blockState: run.closed ? 'closed' : 'unverified', activityAt: activity?.at };
}

// Survives extension reload in the same Pi process. Only layout mutations for
// the same parent are serialized; the launched processes remain independent.
const locks = globalThis[Symbol.for('pi-rex-adapter.layout-locks')] ??= new Map();
export async function withLayoutLock(root, work) {
  const previous = locks.get(root) || Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  locks.set(root, next);
  try { return await next; } finally { if (locks.get(root) === next) locks.delete(root); }
}

