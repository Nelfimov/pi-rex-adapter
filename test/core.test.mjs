import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Rex, rexExecutable, piExecutable, nodeExecutable, launchCommand, directPiCommand, prepareRun, readJson, atomicJson, piArgs, contextSnapshot, buildForkedSession, cleanupForkSession, tailFile, runStatus } from '../src/core.mjs';
import adapter from '../src/index.mjs';

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'pi-rex-test-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
function inRex(t) {
  const keys = ['REX_SESSION', 'REX_BLOCK', 'TERN_PANE', 'TERM_PROGRAM'];
  const prev = keys.map(k => process.env[k]);
  delete process.env.TERN_PANE; delete process.env.TERM_PROGRAM;
  process.env.REX_SESSION = 'rex'; process.env.REX_BLOCK = 'parent';
  t.after(() => {
    for (const [i, k] of keys.entries()) {
      if (prev[i] === undefined) delete process.env[k]; else process.env[k] = prev[i];
    }
  });
}
test('rex executable is resolved again after its path disappears', async t => {
  const root = await temporary(t);
  const first = join(root, 'a'), second = join(root, 'b'), pinned = join(root, 'pinned');
  await mkdir(first); await mkdir(second);
  const script = '#!/bin/sh\n';
  await writeFile(join(first, 'rex'), script, { mode: 0o700 });
  await writeFile(join(second, 'rex'), script, { mode: 0o700 });
  await writeFile(pinned, script, { mode: 0o700 });
  const env = { PATH: `${first}:${second}` };
  assert.equal(await rexExecutable(env), join(first, 'rex'));
  await rm(join(first, 'rex'));
  assert.equal(await rexExecutable(env), join(second, 'rex'));
  assert.equal(await rexExecutable({ ...env, PI_REX_BIN: pinned }), pinned);
  await rm(pinned);
  assert.equal(await rexExecutable({ ...env, PI_REX_BIN: pinned }), join(second, 'rex'));
  const seen = [];
  let path = '/old/rex';
  const moving = new Rex(async () => path, async (file, args) => {
    seen.push(file);
    if (args[0] === 'focus') return '';
    if (String(file).endsWith('/missing')) throw new Error(`${file}: Error: block target "b" not found`);
    return '{"block_ids":["b"]}';
  });
  await moving.open({ kind: 'agent', rexSession: 's', cwd: '/tmp', name: 'n', dir: '/tmp/d' }, 'runner');
  path = '/new/rex';
  await moving.control({ block: 'b', rexSession: 's' }, 'focus');
  path = '/missing';
  await assert.rejects(moving.inspect({ block: 'b', rexSession: 's' }), error => error.code === 'REX_BLOCK_NOT_FOUND');
  assert.deepEqual(seen, ['/old/rex', '/new/rex', '/missing']);
});
test('Rex.parentContext resolves session_id from REX_BLOCK when REX_SESSION is absent', async () => {
  const calls = [];
  const rex = new Rex('rex', async (_file, args) => {
    calls.push(args);
    return JSON.stringify({ session_id: 'session:resolved', block: { block_id: 'block:abc', window_id: 'window:w1' } });
  });
  assert.deepEqual(
    await rex.parentContext({ REX_BLOCK: 'block:abc' }),
    { session: 'session:resolved', block: 'block:abc', window: 'window:w1' },
  );
  assert.deepEqual(calls, [['block', 'inspect', 'block:abc', '-s', 'block:abc', '--json']]);
  assert.deepEqual(
    await rex.parentContext({ REX_SESSION: 'session:legacy', REX_BLOCK: 'block:abc' }),
    { session: 'session:legacy', block: 'block:abc' },
  );
  assert.equal(calls.length, 1);
  await assert.rejects(rex.parentContext({}), /REX_BLOCK/);
});
test('BTW placement anchors on the parent, preserves focus, and keeps arguments literal', async () => {
  let args;
  const rex = new Rex('rex', async (_file, argv) => { args = argv; return '{"block_ids":["new","parent"]}'; });
  assert.equal(await rex.open({ kind: 'btw', anchor: 'parent', rexSession: 'session', cwd: '/tmp/a b', name: '$(touch BAD)', dir: '/tmp/x y' }, '/path/runner.mjs'), 'new');
  assert.deepEqual(args.slice(0, 5), ['split', '-b', 'parent', '--split=right', '--ratio=50']);
  assert.ok(args.includes('--focus=false'));
  assert.ok(args.includes('--shell=none'));
  assert.ok(args.includes('$(touch BAD)'));
  assert.equal(args.at(-1), '/tmp/x y');
});
test('unknown creation result is not retried', async () => {
  let calls = 0;
  const rex = new Rex('rex', async () => { calls++; return '{}'; });
  await assert.rejects(rex.open({ kind: 'agent' }, 'runner'), /no block ID/);
  assert.equal(calls, 1);
});
test('context only includes current supplied branch text, omits tool payloads and thinking', () => {
  const context = contextSnapshot([
    { type: 'message', message: { role: 'user', content: 'question' } },
    { type: 'message', message: { role: 'toolResult', content: 'SECRET TOOL' } },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'SECRET' }, { type: 'text', text: 'answer' }] } },
  ]);
  assert.match(context, /question/); assert.match(context, /answer/); assert.doesNotMatch(context, /SECRET/);
  assert.match(contextSnapshot([{ type: 'compaction', summary: '123456789' }], 3), /omitted\]\n789$/);
});
test('fresh child session, literal prompt file and explicit extension; BTW uses append-system-prompt and configurable tools', async t => {
  const root = await temporary(t);
  const run = await prepareRun(root, { kind: 'btw', task: '`touch BAD`', name: 'test' }, 'context');
  const args = piArgs(run, '/extension.mjs');
  assert.ok(args.includes('--approve'));
  assert.equal(args[args.indexOf('--append-system-prompt') + 1], join(run.dir, 'system-prompt.md'));
  assert.ok(!args.includes('--tools'));
  assert.ok(!args.includes('--no-mcp'));
  assert.ok(!args.includes('--print'));
  assert.equal(args.at(-3), '--');
  assert.equal(args.at(-2), `@${join(run.dir, 'prompt.md')}`);
  assert.match(args.at(-1), /side question/i);
  assert.equal((await readJson(join(run.dir, 'run.json'))).id, run.id);
  assert.match(await readFile(join(run.dir, 'prompt.md'), 'utf8'), /`touch BAD`/);
  assert.match(await readFile(join(run.dir, 'system-prompt.md'), 'utf8'), /\/btw-return/);
  const restricted = piArgs({ ...run, tools: 'read,grep', noMcp: true }, '/extension.mjs');
  assert.equal(restricted[restricted.indexOf('--tools') + 1], 'read,grep');
  assert.ok(restricted.includes('--no-mcp'));
});
test('BTW native branch fork writes v3 JSONL, trims incomplete trailing tool calls, and cleans up on exit', async t => {
  const root = await temporary(t);
  const branch = [
    { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'Inspect foo.js' } },
    { id: 'c1', parentId: 'u1', type: 'custom', customType: 'rex_overview', data: { enabled: true } },
    { id: 'a1', parentId: 'c1', type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: {} }] } },
    { id: 't1', parentId: 'a1', type: 'message', message: { role: 'toolResult', toolCallId: 'tc1', content: 'file body' } },
    { id: 'a2', parentId: 't1', type: 'message', message: { role: 'assistant', content: 'Looked at foo.js' } },
    // Simulated in-flight parent turn at the moment /btw is invoked
    { id: 'a3', parentId: 'a2', type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc2', name: 'bash', arguments: {} }, { type: 'toolCall', id: 'tc3', name: 'read', arguments: {} }] } },
    { id: 't2', parentId: 'a3', type: 'message', message: { role: 'toolResult', toolCallId: 'tc2', content: 'partial' } },
  ];
  const run = await prepareRun(root, { kind: 'btw', task: 'Why use foo?', name: 'side', cwd: root }, '', { branch, parentSession: '/tmp/parent.jsonl' });
  assert.equal(run.sessionForked, true);
  assert.equal(run.forkedLeafId, 'a2');
  assert.equal(run.forkedEntryCount, 4);
  assert.equal(await readFile(join(run.dir, 'prompt.md'), 'utf8'), 'Side question:\nWhy use foo?');
  const lines = (await readFile(join(run.dir, 'session.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].type, 'session');
  assert.equal(lines[0].version, 3);
  assert.equal(lines[0].parentSession, '/tmp/parent.jsonl');
  assert.deepEqual(lines.slice(1).map(e => [e.id, e.parentId]), [['u1', null], ['a1', 'u1'], ['t1', 'a1'], ['a2', 't1']]);
  assert.equal(buildForkedSession([{ id: 'x', type: 'custom', customType: 'rex_overview', data: {} }]), undefined);
  assert.equal(await cleanupForkSession(run), true);
  await assert.rejects(readFile(join(run.dir, 'session.jsonl')), { code: 'ENOENT' });
});
test('BTW fork trims multi-step mid-turn tool loops and custom messages back to the last settled assistant reply', async t => {
  const root = await temporary(t);
  const branch = [
    { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'First task' } },
    { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'First answer' }] } },
    // Parent is mid-turn: completed tool call + rex_result custom_message + open btw toolCall.
    { id: 'u2', parentId: 'a1', type: 'message', message: { role: 'user', content: 'Test every command' } },
    { id: 'a2', parentId: 'u2', type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'Testing shell next, then subagent.' }, { type: 'toolCall', id: 'tc1', name: 'bash', arguments: {} }] } },
    { id: 't1', parentId: 'a2', type: 'message', message: { role: 'toolResult', toolCallId: 'tc1', content: 'shell ok' } },
    { id: 'cm1', parentId: 't1', type: 'custom_message', customType: 'rex_result', content: 'Rex shell done' },
    { id: 'a3', parentId: 'cm1', type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc2', name: 'btw', arguments: {} }] } },
  ];
  const run = await prepareRun(root, { kind: 'btw', task: 'Reply side-ok', name: 'side', cwd: root }, '', { branch, parentSession: '/tmp/parent.jsonl' });
  assert.equal(run.sessionForked, true);
  assert.equal(run.forkedLeafId, 'a1');
  assert.equal(run.forkedEntryCount, 2);
  const lines = (await readFile(join(run.dir, 'session.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.slice(1).map(e => e.id), ['u1', 'a1']);
  const prompt = await readFile(join(run.dir, 'prompt.md'), 'utf8');
  assert.match(prompt, /<parent-in-progress>/);
  assert.match(prompt, /Test every command/);
  assert.doesNotMatch(prompt, /Rex shell done/);
  assert.match(prompt, /Side question:\nReply side-ok$/);

  // Turn-1 mid-turn (no settled assistant reply yet) falls back to <parent-context> instead of forking an unfinished turn.
  const turn1 = [
    { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'Only turn in progress' } },
    { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: {} }] } },
    { id: 't1', parentId: 'a1', type: 'message', message: { role: 'toolResult', toolCallId: 'tc1', content: 'data' } },
  ];
  const fallback = await prepareRun(root, { kind: 'btw', task: 'Quick question', name: 'turn1', cwd: root }, '', { branch: turn1 });
  assert.equal(fallback.sessionForked, undefined);
  const fallbackPrompt = await readFile(join(fallback.dir, 'prompt.md'), 'utf8');
  assert.match(fallbackPrompt, /<parent-context>/);
  assert.match(fallbackPrompt, /Only turn in progress/);
  assert.match(fallbackPrompt, /Side question:\nQuick question$/);
});
test('piExecutable honors PI_REX_PI_BIN, accepts Pi entrypoints, skips directories, and resolves Bun-compiled binaries', async t => {
  const dir = await temporary(t);
  const firstDir = join(dir, 'first');
  const secondDir = join(dir, 'second');
  await mkdir(join(firstDir, 'pi'), { recursive: true });
  await mkdir(secondDir, { recursive: true });
  const fakePi = join(secondDir, 'pi');
  await writeFile(fakePi, '#!/bin/sh\nexit 0\n');
  await chmod(fakePi, 0o755);
  const pathEnv = `${firstDir}:${secondDir}`;
  assert.equal(await piExecutable({ PI_REX_PI_BIN: '/custom/pi', PATH: pathEnv }, '/tmp/test.mjs'), '/custom/pi');
  assert.equal(await piExecutable({ PATH: '' }, '/usr/local/bin/pi'), '/usr/local/bin/pi');
  assert.equal(
    await piExecutable({ PATH: '' }, '/opt/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),
    '/opt/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
  );
  assert.equal(await piExecutable({ PATH: pathEnv }, '/tmp/pi-rex-adapter-command-test.mjs'), fakePi);
  assert.equal(await piExecutable({ PATH: '' }, '/tmp/pi-rex-adapter-command-test.mjs'), 'pi');
  assert.equal(await piExecutable({ PATH: pathEnv }, undefined), fakePi);
  assert.equal(
    await piExecutable(
      { PATH: pathEnv },
      '/$bunfs/root/pi',
      { execPath: '/Users/me/.local/share/mise/installs/pi/1.8.0/pi/pi', versions: { bun: '1.2.0', node: '22.0.0' } },
    ),
    '/Users/me/.local/share/mise/installs/pi/1.8.0/pi/pi',
  );
  assert.equal(
    await piExecutable(
      { PATH: pathEnv },
      '/$bunfs/root/pi',
      { execPath: '/usr/local/bin/pi-1.8.0', versions: { bun: '1.2.0', node: '22.0.0' } },
    ),
    '/usr/local/bin/pi-1.8.0',
  );
  assert.equal(
    await piExecutable(
      { PATH: pathEnv },
      '/$bunfs/root/pi',
      { execPath: '/opt/homebrew/bin/bun', versions: { bun: '1.2.0', node: '22.0.0' } },
    ),
    fakePi,
  );
  assert.equal(
    await piExecutable(
      { PATH: '' },
      '/$bunfs/root/pi',
      { execPath: '/usr/local/bin/node', versions: { node: '22.22.0' } },
    ),
    'pi',
  );
});
test('nodeExecutable and launchCommand resolve Node separately when Pi runs as a Bun-compiled binary', async t => {
  const dir = await temporary(t);
  const firstDir = join(dir, 'first');
  const secondDir = join(dir, 'second');
  await mkdir(join(firstDir, 'node'), { recursive: true });
  await mkdir(secondDir, { recursive: true });
  const fakeNode = join(secondDir, 'node');
  await writeFile(fakeNode, '#!/bin/sh\nexit 0\n');
  await chmod(fakeNode, 0o755);
  const pathEnv = `${firstDir}:${secondDir}`;
  const bunRuntime = {
    env: { PATH: pathEnv },
    execPath: '/Users/me/.local/share/mise/installs/pi/1.8.0/pi/pi',
    versions: { bun: '1.2.0', node: '22.0.0' },
  };
  assert.equal(nodeExecutable({ PI_REX_NODE_BIN: '/custom/node', PATH: pathEnv }, bunRuntime), '/custom/node');
  assert.equal(
    nodeExecutable({ PATH: '' }, { execPath: '/usr/bin/node', versions: { node: '22.22.0' } }),
    '/usr/bin/node',
  );
  assert.equal(
    nodeExecutable({ PATH: '' }, { execPath: '/usr/bin/nodejs', versions: { node: '22.22.0' } }),
    '/usr/bin/nodejs',
  );
  assert.equal(nodeExecutable({ PATH: pathEnv }, bunRuntime), fakeNode);
  assert.equal(nodeExecutable({ PATH: '' }, bunRuntime), 'node');

  const directRun = {
    runtime: 'direct-pi',
    kind: 'agent',
    name: 'worker',
    dir: '/tmp/run-1',
    envSocket: '/tmp/env.sock',
    piBin: bunRuntime.execPath,
  };
  const directCmd = launchCommand(directRun, '/path/runner.mjs', bunRuntime);
  assert.equal(directCmd[0], fakeNode);
  assert.match(directCmd[1], /env-launcher\.mjs$/);
  assert.equal(directCmd[2], '/tmp/env.sock');
  assert.equal(directCmd[3], '/tmp/run-1');
  assert.equal(directCmd[4], bunRuntime.execPath);

  const scriptRun = {
    runtime: 'direct-pi',
    kind: 'agent',
    name: 'worker',
    dir: '/tmp/run-2',
    envSocket: '/tmp/env.sock',
    piBin: '/opt/pi/cli.js',
  };
  const scriptCmd = launchCommand(scriptRun, '/path/runner.mjs', bunRuntime);
  assert.equal(scriptCmd[0], fakeNode);
  assert.equal(scriptCmd[4], fakeNode);
  assert.equal(scriptCmd[5], '/opt/pi/cli.js');

  const legacyScriptCmd = directPiCommand({ ...scriptRun, envSocket: undefined }, bunRuntime);
  assert.deepEqual(legacyScriptCmd.slice(0, 4), ['/usr/bin/env', 'PI_REX_RUN_DIR=/tmp/run-2', fakeNode, '/opt/pi/cli.js']);

  const shellRun = { runtime: 'shell-runner', kind: 'shell', dir: '/tmp/run-3', envSocket: '/tmp/env.sock' };
  assert.deepEqual(
    launchCommand(shellRun, '/path/runner.mjs', bunRuntime),
    [fakeNode, '/path/runner.mjs', '/tmp/run-3', '/tmp/env.sock'],
  );
  assert.deepEqual(
    launchCommand({ ...shellRun, envSocket: undefined }, '/path/runner.mjs', bunRuntime),
    [fakeNode, '/path/runner.mjs', '/tmp/run-3'],
  );
});
test('real shell runner captures stdout/stderr, nonzero exit and bounded result with full log', async t => {
  const root = await temporary(t);
  const run = await prepareRun(root, { kind: 'shell', task: 'printf hello; printf error >&2; exit 7', cwd: root }, '');
  const child = spawn(process.execPath, [resolve('src/runner.mjs'), run.dir], { stdio: 'ignore' });
  const [code] = await once(child, 'close');
  assert.equal(code, 7);
  assert.equal((await readJson(join(run.dir, 'exit.json'))).code, 7);
  const result = await readJson(join(run.dir, 'result.json'));
  assert.equal(result.status, 'failed'); assert.match(result.text, /hello/); assert.match(result.text, /error/);
  assert.equal((await tailFile(join(run.dir, 'output.log'), 3)).length, 3);
});
test('missing Pi executable produces an exit record instead of hanging', async t => {
  const root = await temporary(t);
  const run = await prepareRun(root, { kind: 'agent', task: 'test', name: 'x', cwd: root, piBin: '/missing/pi' }, '');
  const child = spawn(process.execPath, [resolve('src/runner.mjs'), run.dir], { stdio: 'ignore' });
  await once(child, 'close');
  assert.match((await readJson(join(run.dir, 'exit.json'))).error, /ENOENT/);
});
test('successful shell retains full log but bounds completion payload', async t => {
  const root = await temporary(t);
  const run = await prepareRun(root, { kind: 'shell', task: 'i=0; while [ "$i" -lt 3000 ]; do printf "1234567890"; i=$((i+1)); done', cwd: root }, '');
  const child = spawn(process.execPath, [resolve('src/runner.mjs'), run.dir], { stdio: 'ignore' });
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  const result = await readJson(join(run.dir, 'result.json'));
  assert.equal(result.status, 'completed'); assert.equal(result.text.length, 16000);
  assert.equal((await readFile(join(run.dir, 'output.log'), 'utf8')).length, 30000);
});

test('shell jobs default Python to unbuffered output and preserve an explicit setting', async t => {
  const root = await temporary(t);
  for (const configured of [undefined, '', '0']) {
    const env = { ...process.env };
    if (configured === undefined) delete env.PYTHONUNBUFFERED;
    else env.PYTHONUNBUFFERED = configured;
    const run = await prepareRun(root, { kind: 'shell', cwd: root,
      task: `${JSON.stringify(process.execPath)} -p 'process.env.PYTHONUNBUFFERED'` }, '');
    const child = spawn(process.execPath, [resolve('src/runner.mjs'), run.dir], { stdio: 'ignore', env });
    assert.equal((await once(child, 'close'))[0], 0);
    assert.equal((await readFile(join(run.dir, 'output.log'), 'utf8')).trim(), configured ?? '1');
  }
});

function harness(root, entries = [], dependencies = {}) {
  const events = {}, commands = {}, tools = {}, messages = [];
  const ctx = { cwd: root, hasUI: false, isIdle: () => true, sessionManager: {
    getSessionDir: () => root, getSessionId: () => 'parent', getEntries: () => entries, getBranch: () => entries,
  }, ui: { notify() {}, setStatus() {} } };
  adapter({ on: (n, f) => { events[n] = f; }, registerCommand: (n, f) => { commands[n] = f; },
    registerTool: t => { tools[t.name] = t; }, getThinkingLevel: () => 'off',
    sendMessage: (m, options) => { messages.push({ ...m, options }); entries.push({ type: 'custom_message', ...m }); },
  }, dependencies);
  return { ctx, events, commands, tools, messages, entries };
}
async function until(predicate) {
  for (let i = 0; i < 350; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 20)); }
  assert.fail('Timed out waiting for event');
}
test('completion pushes one follow-up, reload does not replay it, BTW returns only explicitly', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'shell', name: 'build', task: 'true' }, '');
  await atomicJson(join(run.dir, 'result.json'), { status: 'completed', text: 'PASS' });
  await atomicJson(join(run.dir, 'exit.json'), { code: 0 });
  const h = harness(dir); t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  await until(() => h.messages.length === 1);
  assert.equal(h.messages[0].options.triggerTurn, true);
  assert.equal(h.messages[0].options.deliverAs, undefined);
  await h.events.session_start({}, h.ctx);
  const side = await prepareRun(root, { kind: 'btw', name: 'aside', task: 'question' }, '');
  await atomicJson(join(side.dir, 'result.json'), { text: 'PRIVATE' });
  await atomicJson(join(side.dir, 'return-1.json'), { text: 'SHARED', status: 'returned' });
  await h.events.session_start({}, h.ctx); // Discover a fixture created outside the adapter launch path.
  await until(() => h.messages.length === 2);
  assert.match(h.messages[1].content, /SHARED/);
  assert.ok(h.messages.every(m => !m.content.includes('PRIVATE')));
  await h.events.session_start({}, h.ctx);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(h.messages.length, 2);
});
test('control rejects arbitrary IDs without contacting Rex', async t => {
  inRex(t);
  const dir = await temporary(t), h = harness(dir); t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const result = await h.tools.rex_control.execute('call', { id: '../someone-else', action: 'close' }, undefined, undefined, h.ctx);
  assert.equal(result.isError, true); assert.match(result.details.error, /Unknown task/);
});
test('switching sessions does not deliver an old session result into the new session', async t => {
  const dir = await temporary(t), h = harness(dir); t.after(() => h.events.session_shutdown());
  const run = await prepareRun(join(dir, 'rex-adapter', 'parent'), { kind: 'shell', name: 'old', task: 'true' }, '');
  await h.events.session_start({}, h.ctx);
  h.events.session_shutdown();
  const newCtx = { ...h.ctx, sessionManager: { ...h.ctx.sessionManager, getSessionId: () => 'new-parent' } };
  await h.events.session_start({}, newCtx);
  await atomicJson(join(run.dir, 'result.json'), { status: 'completed', text: 'OLD RESULT' });
  await atomicJson(join(run.dir, 'exit.json'), { code: 0 });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(h.messages.length, 0);
  await h.events.session_start({}, h.ctx);
  await until(() => h.messages.length === 1);
  assert.match(h.messages[0].content, /OLD RESULT/);
});

test('delegated agents start a full interactive Pi, and own a retained tab', async t => {
  const root = await temporary(t);
  const run = await prepareRun(root, { kind: 'agent', name: 'review', task: 'review', cwd: root }, '');
  assert.equal(run.interactive, true);
  assert.ok(!piArgs(run, '/extension.mjs').includes('--print'));
  const rex = new Rex('rex', async (_bin, args) => {
    assert.equal(args[0], 'run');
    return JSON.stringify({ block_ids: ['child'], window_id: 'tab' });
  });
  assert.equal(await rex.open(run, '/runner.mjs'), 'child');
  assert.equal(run.window, 'tab');
});

test('busy parent consumes all ready results at one turn boundary without queuing follow-ups', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  for (const name of ['one', 'two', 'three']) {
    const run = await prepareRun(root, { kind: 'shell', name, task: 'true' }, '');
    await atomicJson(join(run.dir, 'result.json'), { status: 'completed', text: name });
    await atomicJson(join(run.dir, 'exit.json'), { code: 0 });
  }
  const h = harness(dir); h.ctx.isIdle = () => false;
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const event = { entries: [], context: { canContinue: true }, outcome: 'completed' };
  const batch = await h.events.turn_end(event, h.ctx);
  assert.equal(h.messages.length, 0);
  assert.equal(batch.continue, true);
  assert.equal(batch.entries.length, 1);
  assert.equal(batch.entries[0].details.receipts.length, 3);
  h.entries.push(...batch.entries);
  assert.equal(await h.events.agent_before_settle(event, h.ctx), undefined);
  await h.events.session_start({}, h.ctx);
  assert.equal(await h.events.turn_end(event, h.ctx), undefined);
});

test('idle parent wakes once for a batch; error detail survives an existing result', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  for (let i = 0; i < 3; i++) {
    const run = await prepareRun(root, { kind: 'shell', name: `job-${i}`, task: 'false' }, '');
    await atomicJson(join(run.dir, 'result.json'), { status: 'failed', text: 'partial stdout' });
    await atomicJson(join(run.dir, 'exit.json'), { code: 1, error: 'spawn ENOENT' });
  }
  const h = harness(dir); t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  await until(() => h.messages.length === 1);
  assert.equal(h.messages[0].details.receipts.length, 3);
  assert.match(h.messages[0].content, /partial stdout/);
  assert.match(h.messages[0].content, /Exit error: spawn ENOENT/);
});

test('close is idempotent, coalesces concurrent calls and cancellation wins the exit race', async t => {
  inRex(t);
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'shell', name: 'long-job', task: 'sleep 30', status: 'running' }, '');
  let calls = 0;
  const h = harness(dir, [], { rex: { async control() {
    calls++;
    // The process exits while Rex is still acknowledging close.
    await atomicJson(join(run.dir, 'exit.json'), { code: null, error: 'Terminated by SIGTERM' });
    await atomicJson(join(run.dir, 'result.json'), { text: 'partial', status: 'failed' });
    await new Promise(r => setTimeout(r, 30));
  } } });
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const close = () => h.tools.bg_kill.execute('x', { id: run.id }, undefined, undefined, h.ctx);
  const results = await Promise.all([close(), close()]);
  results.push(await close());
  assert.equal(calls, 1);
  assert.ok(results.every(r => !r.isError && r.details.status === 'cancelled'));
  await until(() => h.messages.length === 1);
  assert.equal(h.messages[0].details.results[0].status, 'cancelled');
  assert.match(h.messages[0].content, /SIGTERM/);
});

test('closing a previously completed job preserves its outcome', () => {
  assert.equal(runStatus({ closed: true, completedBeforeClose: true }, { code: 7 }, { status: 'failed' }), 'failed');
  assert.equal(runStatus({ closed: true, completedBeforeClose: true }, { code: 0 }, { status: 'completed' }), 'completed');
  assert.equal(runStatus({ closed: true }, { code: null }, { status: 'failed' }), 'cancelled');
});

test('interactive agent turn reports arrive without process exit; future turns remain distinct', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'agent', name: 'review', task: 'review' }, '');
  await atomicJson(join(run.dir, 'turn-1.json'), { text: 'first answer', status: 'completed' });
  const h = harness(dir); h.ctx.isIdle = () => false; t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const event = { entries: [], context: { canContinue: true }, outcome: 'completed' };
  const first = await h.events.turn_end(event, h.ctx);
  assert.match(first.entries[0].content, /first answer/);
  h.entries.push(...first.entries);
  await atomicJson(join(run.dir, 'turn-2.json'), { text: 'next answer', status: 'completed' });
  let next;
  await until(() => Boolean(next = h.events.turn_end(event, h.ctx)));
  assert.equal(next.entries[0].details.receipts.length, 1);
  assert.match(next.entries[0].content, /next answer/);
});

test('aborted boundary does not force a continuation', async t => {
  const dir = await temporary(t), h = harness(dir); h.ctx.isIdle = () => false;
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  assert.equal(await h.events.turn_end({ entries: [], context: { canContinue: false }, outcome: 'aborted' }, h.ctx), undefined);
});

test('user abort suppresses an already scheduled idle wake; results survive for the next user turn', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'shell', name: 'test', task: 'true' }, '');
  await atomicJson(join(run.dir, 'result.json'), { text: 'saved result', status: 'completed' });
  await atomicJson(join(run.dir, 'exit.json'), { code: 0 });
  const h = harness(dir); t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  await h.events.agent_settled({ aborted: true });
  await new Promise(r => setTimeout(r, 450));
  assert.equal(h.messages.length, 0);
  h.ctx.isIdle = () => false;
  h.events.agent_start();
  const batch = await h.events.turn_end({ entries: [], context: { canContinue: true }, outcome: 'completed' }, h.ctx);
  assert.match(batch.entries[0].content, /saved result/);
});

test('failed close does not persist a cancellation and can be retried', async t => {
  inRex(t);
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'shell', name: 'test', task: 'true' }, '');
  let calls = 0;
  const h = harness(dir, [], { rex: { async control() { if (++calls === 1) throw new Error('connection failed'); } } });
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const close = () => h.tools.bg_kill.execute('x', { id: run.id }, undefined, undefined, h.ctx);
  assert.equal((await close()).isError, true);
  assert.equal((await readJson(join(run.dir, 'run.json'))).closed, undefined);
  assert.equal((await close()).details.closed, true);
  assert.equal(calls, 2);
});

test('closing an idle interactive Pi preserves its completed task when close causes a signal exit', async t => {
  inRex(t);
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'agent', name: 'review', task: 'review', rexSession: 'rex' }, '');
  await atomicJson(join(run.dir, 'result.json'), { text: 'done', status: 'completed' });
  await atomicJson(join(run.dir, 'activity.json'), { task: 'completed', process: 'idle' });
  const h = harness(dir, [], { rex: { async control() {
    await atomicJson(join(run.dir, 'exit.json'), { code: null, error: 'Terminated by SIGTERM' });
  } } });
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const result = await h.tools.rex_control.execute('x', { id: run.id, action: 'close' }, undefined, undefined, h.ctx);
  assert.equal(result.isError, undefined);
  const tasks = await h.tools.rex_tasks.execute('list', {}, undefined, undefined, h.ctx);
  assert.equal(tasks.details[0].taskState, 'completed');
  assert.equal(tasks.details[0].processState, 'exited');
  assert.equal(tasks.details[0].blockState, 'closed');
});

test('status close wins over an in-flight open inspection, and closed records never inspect again', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'agent', task: 'task', block: 'block' }, '');
  let inspections = 0;
  const h = harness(dir, [], { rex: { async inspect() {
    inspections++;
    await atomicJson(join(run.dir, 'run.json'), { ...run, closed: true, status: 'cancelled', blockState: 'open' });
    return { window: 'old-window' };
  } } });
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  for (let i = 0; i < 2; i++) {
    const result = await h.tools.rex_tasks.execute('x', {}, undefined, undefined, h.ctx);
    assert.equal(result.details[0].blockState, 'closed');
    assert.equal(result.details[0].closed, true);
  }
  assert.equal(inspections, 1);
});

test('failed block inspection reports unverified, never a stale open field', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  await prepareRun(root, { kind: 'agent', task: 'task', block: 'gone', blockState: 'open' }, '');
  const h = harness(dir, [], { rex: { async inspect() { throw new Error('block not found'); } } });
  t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  const result = await h.tools.rex_tasks.execute('x', {}, undefined, undefined, h.ctx);
  assert.equal(result.details[0].blockState, 'unverified');
  assert.match(result.details[0].locationError, /not found/);
});

test('cancelled shell without result.json retains signal reason and reports resultAvailable=false', async t => {
  const dir = await temporary(t), root = join(dir, 'rex-adapter', 'parent');
  const run = await prepareRun(root, { kind: 'shell', task: 'sleep 30' }, '');
  await atomicJson(join(run.dir, 'run.json'), { ...run, closed: true, status: 'cancelled' });
  await atomicJson(join(run.dir, 'exit.json'), { code: null, error: 'Terminated by SIGHUP' });
  const h = harness(dir); t.after(() => h.events.session_shutdown());
  await h.events.session_start({}, h.ctx);
  await until(() => h.messages.length === 1);
  assert.match(h.messages[0].content, /Cancelled by user/); assert.match(h.messages[0].content, /SIGHUP/);
  const result = await h.tools.rex_tasks.execute('x', {}, undefined, undefined, h.ctx);
  assert.equal(result.details[0].resultAvailable, false);
  assert.equal(result.details[0].taskState, 'cancelled');
});

test('adapter activates and launches in Rex preview.27+ when only REX_BLOCK is set', async t => {
  const dir = await temporary(t);
  const keys = ['REX_SESSION', 'REX_BLOCK', 'TERN_PANE', 'TERM_PROGRAM'];
  const prev = keys.map(k => process.env[k]);
  for (const k of keys) delete process.env[k];
  process.env.REX_BLOCK = 'block:parent-27';
  process.env.TERM_PROGRAM = 'rex';
  t.after(() => {
    for (const [i, k] of keys.entries()) {
      if (prev[i] === undefined) delete process.env[k]; else process.env[k] = prev[i];
    }
  });
  let opened;
  const mockRex = {
    async parentContext(env) {
      assert.equal(env.REX_BLOCK, 'block:parent-27');
      return { session: 'session:resolved-27', block: 'block:parent-27', window: 'window:main' };
    },
    async inspect() { return { window: 'window:main' }; },
    async open(run) { opened = run; run.window = 'window:jobs'; return 'block:child-27'; },
    async process() { return { last_exit: null }; },
    events(_s, handlers) { setImmediate(() => handlers.onReady()); return () => {}; },
  };
  const h = harness(dir, [], { rex: mockRex });
  t.after(() => h.events.session_shutdown());
  assert.equal(h.tools.bg_run.exposure, 'direct');
  assert.equal(h.tools.subagent.exposure, 'direct');
  await h.events.session_start({}, h.ctx);
  const res = await h.tools.bg_run.execute('c1', { command: 'echo ok' }, undefined, undefined, h.ctx);
  assert.equal(res.isError, undefined);
  assert.equal(opened.backend, 'rex');
  assert.equal(opened.rexSession, 'session:resolved-27');
  assert.equal(opened.anchor, 'block:parent-27');
});

test('float placement creates the block as a layer in the parent window, minimized', async () => {
  const calls = [];
  const rex = new Rex('rex', async (_file, argv) => { calls.push(argv); return calls.length === 1 ? '{"layer_id":"layer:1","block_ids":["new"],"revision":1}' : '{"revision":2}'; });
  const manifest = { id: 'run-1', kind: 'agent', rexSession: 'session', cwd: '/tmp/work', name: 'Agent', dir: '/tmp/run',
    layout: { mode: 'float', window: 'window:1' }, anchor: 'parent' };
  assert.equal(await rex.open(manifest, '/path/runner.mjs'), 'new');
  assert.deepEqual(calls[0].slice(0, 3), ['api', 'call', 'session.new_layer']);
  const request = JSON.parse(calls[0][3]);
  assert.equal(request.session_id, 'session');
  assert.equal(request.window_id, 'window:1');
  assert.equal(request.focus, true);
  assert.equal(request.idempotency_key, 'run-1');
  const block = request.layout.block;
  assert.equal(block.flavor, 'com.superlogical.terminal.shell');
  assert.equal(block.label, 'Agent');
  assert.equal(block.options.shell, 'none');
  assert.equal(block.options.cwd, '/tmp/work');
  assert.deepEqual(block.options.exit, { on_completion: false });
  assert.deepEqual(block.options.command.slice(1), ['/path/runner.mjs', '/tmp/run']);
  assert.deepEqual(calls[1].slice(0, 3), ['api', 'call', 'session.set_layer_state']);
  assert.deepEqual(JSON.parse(calls[1][3]), { session_id: 'session', layer_id: 'layer:1', state: 'minimized' });
  assert.equal(manifest.layer, 'layer:1');
  assert.equal(manifest.block, 'new');
  assert.equal(manifest.window, 'window:1');
});

test('user-launched float stays visible without a minimize call', async () => {
  const calls = [];
  const rex = new Rex('rex', async (_file, argv) => { calls.push(argv); return '{"layer_id":"layer:1","block_ids":["new"],"revision":1}'; });
  const manifest = { id: 'run-1', kind: 'agent', rexSession: 'session', cwd: '/tmp/work', name: 'Agent', dir: '/tmp/run',
    minimize: false, layout: { mode: 'float', window: 'window:1' }, anchor: 'parent' };
  assert.equal(await rex.open(manifest, '/path/runner.mjs'), 'new');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['api', 'call', 'session.new_layer']);
  assert.equal(manifest.layer, 'layer:1');
});

test('shell floats stay unfocused while interactive floats open focused', async () => {
  const calls = [];
  const rex = new Rex('rex', async (_file, argv) => { calls.push(argv); return '{"layer_id":"layer:1","block_ids":["new"],"revision":1}'; });
  const base = { id: 'run-1', rexSession: 'session', cwd: '/tmp/work', name: 'T', dir: '/tmp/run',
    layout: { mode: 'float', window: 'window:1' }, anchor: 'parent' };
  await rex.open({ ...base, kind: 'shell', minimize: false }, '/r.mjs');
  await rex.open({ ...base, id: 'run-2', kind: 'btw' }, '/r.mjs');
  assert.equal(JSON.parse(calls[0][3]).focus, false);
  assert.equal(JSON.parse(calls[1][3]).focus, true);
});

test('focus restores a minimized float layer before focusing its block', async () => {
  const calls = [];
  const rex = new Rex('rex', async (_file, argv) => { calls.push(argv); return '{}'; });
  await rex.control({ block: 'b1', rexSession: 'session', layout: { mode: 'float' }, layer: 'layer:1' }, 'focus');
  assert.deepEqual(calls[0].slice(0, 3), ['api', 'call', 'session.set_layer_state']);
  assert.deepEqual(JSON.parse(calls[0][3]), { session_id: 'session', layer_id: 'layer:1', state: 'normal' });
  assert.deepEqual(calls[1], ['focus', '-s', 'session', 'b1']);
});
