import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectHost, prepareRun, atomicJson, readJson } from '../src/core.mjs';
import { Tern, ternExecutable } from '../src/tern.mjs';
import { observeLifecycles } from '../src/lifecycle.mjs';
import adapter from '../src/index.mjs';

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pi-tern-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('detectHost distinguishes Rex, Tern, nested Tern inside Rex, and plain terminals', () => {
  assert.equal(detectHost({}), undefined);
  assert.deepEqual(detectHost({ REX_SESSION: 's1', REX_BLOCK: 'b1' }), { backend: 'rex', session: 's1', block: 'b1' });
  assert.deepEqual(detectHost({ REX_BLOCK: 'block:1' }), { backend: 'rex', block: 'block:1' });
  assert.deepEqual(detectHost({ REX_BLOCK: 'block:1', TERM_PROGRAM: 'rex' }), { backend: 'rex', block: 'block:1' });
  assert.deepEqual(detectHost({ TERN_PANE: '4294967299' }), { backend: 'tern', block: '4294967299' });
  assert.deepEqual(
    detectHost({ REX_SESSION: 's1', REX_BLOCK: 'b1', TERN_PANE: '4294967299', TERM_PROGRAM: 'tern' }),
    { backend: 'tern', block: '4294967299' },
  );
  assert.deepEqual(
    detectHost({ REX_BLOCK: 'block:1', TERN_PANE: '4294967299', TERM_PROGRAM: 'tern' }),
    { backend: 'tern', block: '4294967299' },
  );
});

test('ternExecutable prefers PI_TERN_BIN, then TERN_EXE, then PATH', async t => {
  const dir = await temp(t);
  const binDir = join(dir, 'bin'), pinned = join(dir, 'pinned'), exe = join(dir, 'exe');
  await mkdir(binDir);
  for (const p of [join(binDir, 'tern'), pinned, exe]) await writeFile(p, '#!/bin/sh\n', { mode: 0o700 });
  assert.equal(await ternExecutable({ PI_TERN_BIN: pinned, TERN_EXE: exe, PATH: binDir, HOME: dir }), pinned);
  assert.equal(await ternExecutable({ TERN_EXE: exe, PATH: binDir, HOME: dir }), exe);
  assert.equal(await ternExecutable({ PATH: binDir, HOME: dir }), join(binDir, 'tern'));
});

test('Tern client opens tabs/splits, renames tabs best-effort, inspects moved/missing blocks, and maps controls', async t => {
  const calls = [];
  let inspectData = {
    sessions: [{
      id: 100, name: 'work',
      tabs: [
        { id: 200, name: null, blocks: [{ id: 300, exited: null }, { id: 301, exited: 7 }] },
        { id: 201, name: 'Agents · abc', blocks: [{ id: 302, exited: 0 }] },
      ],
    }],
    detached: [],
    panes: [],
  };
  const tern = new Tern('tern', async (_file, args) => {
    calls.push(args);
    if (args[0] === 'inspect') return JSON.stringify(inspectData);
    if (args[0] === 'split') return JSON.stringify({ session: 100, tab: 200, block: 301 });
    if (args[0] === 'new' && args[1] === 'tab') return JSON.stringify({ session: 100, tab: 201, block: 302 });
    if (args[0] === 'rename') throw new Error('rename failed');
    return JSON.stringify({ block: Number(args[1]) });
  });

  assert.deepEqual(await tern.parentContext({ TERN_PANE: '300' }), { session: '100', block: '300', window: '200' });

  const btw = { kind: 'btw', runtime: 'direct-pi', name: 'side', cwd: '/tmp/w', dir: '/tmp/d', rexSession: '100', anchor: '300', layout: { role: 'btw', mode: 'split', anchor: '300', direction: 'right', window: '200' } };
  assert.equal(await tern.open(btw, '/runner.mjs'), '301');
  assert.equal(btw.window, '200');
  assert.deepEqual(calls.at(-1).slice(0, 7), ['split', '300', 'right', '--cwd', '/tmp/w', '--keep-open', '--json']);

  // Rename failure must not fail tab creation.
  const agent = { kind: 'agent', runtime: 'direct-pi', name: 'rev', cwd: '/tmp/w', dir: '/tmp/d2', rexSession: '100', layout: { role: 'agents', mode: 'window', page: 1, title: 'Agents · abc' } };
  assert.equal(await tern.open(agent, '/runner.mjs'), '302');
  assert.equal(agent.window, '201');
  assert.deepEqual(calls.at(-2).slice(0, 7), ['new', 'tab', '100', '--cwd', '/tmp/w', '--keep-open', '--json']);
  assert.deepEqual(calls.at(-1), ['rename', '302', 'Agents · abc', '--json']);

  assert.deepEqual(await tern.inspect({ block: '302', rexSession: '100' }), { window: '201' });
  assert.deepEqual(await tern.process({ block: '301', rexSession: '100' }), { last_exit: { exit_code: 7, error: 'exit status 7' } });
  assert.deepEqual(await tern.process({ block: '302', rexSession: '100' }), { last_exit: { exit_code: 0 } });
  assert.deepEqual(await tern.process({ block: '300', rexSession: '100' }), { last_exit: null });

  // Absent block in existing session -> REX_BLOCK_NOT_FOUND
  await assert.rejects(
    tern.inspect({ block: '999', rexSession: '100' }),
    err => err.code === 'REX_BLOCK_NOT_FOUND' && err.block === '999' && err.rexSession === '100',
  );
  // Absent session -> regular error, NOT REX_BLOCK_NOT_FOUND
  await assert.rejects(
    tern.inspect({ block: '999', rexSession: '777' }),
    err => err.code !== 'REX_BLOCK_NOT_FOUND' && /session 777 not found/i.test(err.message),
  );

  await tern.control({ block: '302' }, 'focus');
  assert.deepEqual(calls.at(-1), ['focus', '302', '--json']);
  await tern.control({ block: '302' }, 'interrupt');
  assert.deepEqual(calls.at(-1), ['send', '302', 'keys', 'Escape', '--json']);
  await tern.control({ block: '302' }, 'close');
  assert.deepEqual(calls.at(-1), ['close', '302', '--json']);
});

test('Tern event stream translates pane_exited and pane_closed and fires onReady even when quiet', async t => {
  const dir = await temp(t);
  const binary = join(dir, 'fake-tern');
  await writeFile(binary, `#!${process.execPath}
setTimeout(() => {
  console.log(JSON.stringify({ event: 'pane_exited', pane: 301, status: 7 }));
  console.log(JSON.stringify({ event: 'pane_closed', pane: 302, by: 5 }));
}, 80);
setTimeout(() => process.exit(0), 160);
`, { mode: 0o700 });
  const events = [];
  let ready = 0;
  await new Promise(resolve => {
    new Tern(binary).events('100', {
      onReady: () => { ready++; },
      onEvent: ev => events.push(ev),
      onDisconnect: resolve,
    });
  });
  assert.equal(ready, 1);
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'block_event');
  assert.equal(events[0].payload.block_id, '301');
  assert.equal(events[0].payload.payload.exit_code, 7);
  assert.deepEqual(events[1], { type: 'block_closed', payload: { block_id: '302' } });
});

test('adapter activates inside Tern using TERN_PANE, launches forked BTW, and cleans fork on close', async t => {
  const dir = await temp(t);
  const keys = ['REX_SESSION', 'REX_BLOCK', 'TERN_PANE', 'TERM_PROGRAM'];
  const prev = keys.map(k => process.env[k]);
  for (const k of keys) delete process.env[k];
  process.env.TERN_PANE = '300';
  t.after(() => {
    for (const [i, k] of keys.entries()) {
      if (prev[i] === undefined) delete process.env[k]; else process.env[k] = prev[i];
    }
  });

  const blocks = new Map([['300', { session: '100', window: '200' }]]);
  let nextId = 301;
  const mockTern = {
    async parentContext() { return { session: '100', block: '300', window: '200' }; },
    async inspect(run) {
      const b = blocks.get(run.block);
      if (!b) throw Object.assign(new Error('not found'), { code: 'REX_BLOCK_NOT_FOUND', block: run.block, rexSession: run.rexSession });
      return { window: b.window };
    },
    async open(run) {
      const id = String(nextId++);
      const win = run.layout.mode === 'window' ? `tab-${id}` : run.layout.window;
      run.window = win; run.layout.window = win;
      blocks.set(id, { session: run.rexSession, window: win });
      return id;
    },
    async control(run, action) { if (action === 'close') blocks.delete(run.block); },
    async process() { return { last_exit: null }; },
    events(_s, handlers) { setImmediate(() => handlers.onReady()); return () => {}; },
  };

  const events = {}, tools = {}, commands = {};
  const branch = [
    { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'Hello Tern' } },
    { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', content: 'Hi from Tern' } },
  ];
  const ctx = {
    cwd: dir, hasUI: false, isIdle: () => true,
    sessionManager: { getSessionDir: () => dir, getSessionId: () => 'parent', getEntries: () => [], getBranch: () => branch },
    ui: { notify() {}, setStatus() {} },
  };
  adapter({
    on: (n, f) => { events[n] = f; }, registerTool: def => { tools[def.name] = def; },
    registerCommand: (n, c) => { commands[n] = c; }, getThinkingLevel: () => 'off',
  }, { rex: mockTern });
  t.after(() => events.session_shutdown());

  assert.deepEqual(
    Object.values(tools).filter(tool => tool.exposure === 'direct').map(tool => tool.name).sort(),
    ['bg_run', 'rex_finish', 'subagent'],
  );
  await events.session_start({}, ctx);
  const launched = await tools.btw.execute('c1', { task: 'Side question in Tern' }, undefined, undefined, ctx);
  assert.equal(launched.isError, undefined);
  const run = await readJson(join(launched.details.artifacts, 'run.json'));
  assert.equal(run.backend, 'tern');
  assert.equal(run.rexSession, '100');
  assert.equal(run.anchor, '300');
  assert.equal(run.sessionForked, true);

  const closed = await tools.rex_control.execute('c2', { id: run.id, action: 'close' }, undefined, undefined, ctx);
  assert.equal(closed.isError, undefined);
  await assert.rejects(stat(join(run.dir, 'session.jsonl')), { code: 'ENOENT' });
});
