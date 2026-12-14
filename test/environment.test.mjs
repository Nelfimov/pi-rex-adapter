import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { offerEnvironment, receiveEnvironment } from '../src/environment.mjs';
import { atomicJson, launchCommand, readJson } from '../src/core.mjs';
import adapter from '../src/index.mjs';

const runnerPath = fileURLToPath(new URL('../src/runner.mjs', import.meta.url));

test('one-shot transfer inherits only allowed variables and preserves the host environment', async () => {
  const offer = await offerEnvironment({
    HTTPS_PROXY: 'secret', https_proxy: 'lower', NO_PROXY: 'localhost,127.0.0.1', no_proxy: '.internal',
    ALL_PROXY: 'socks5://127.0.0.1:1080', all_proxy: 'socks5://127.0.0.1:1081',
    ANTHROPIC_API_KEY: 'sk-ant', OPENAI_API_KEY: 'sk-openai',
    REX_BLOCK: 'parent', TERM: 'old', PATH: '/bin',
    PI_CODING_AGENT_DIR: '/pi', PI_REX_BIN: '/rex', PI_REX_NODE_BIN: '/custom/node', PI_REX_RUN_DIR: '/parent', PI_SESSION_ID: 'parent', OTHER_SECRET: 'private',
  });
  const env = await receiveEnvironment(offer.path, { REX_BLOCK: 'child', TERM: 'new', TERN_PANE: 'pane',
    PATH: '/host', HOME: '/home', OTHER_SECRET: 'host' });
  assert.deepEqual(env, {
    HTTPS_PROXY: 'secret', https_proxy: 'lower', NO_PROXY: 'localhost,127.0.0.1', no_proxy: '.internal',
    ALL_PROXY: 'socks5://127.0.0.1:1080', all_proxy: 'socks5://127.0.0.1:1081',
    ANTHROPIC_API_KEY: 'sk-ant', OPENAI_API_KEY: 'sk-openai',
    PATH: '/bin', PI_CODING_AGENT_DIR: '/pi', PI_REX_BIN: '/rex', PI_REX_NODE_BIN: '/custom/node',
    REX_BLOCK: 'child', TERM: 'new', TERN_PANE: 'pane', HOME: '/home', OTHER_SECRET: 'host',
  });
  await assert.rejects(receiveEnvironment(offer.path));
});

test('shell transfers inherit only PATH and proxy variables without API keys or Pi settings', async () => {
  const offer = await offerEnvironment({
    PATH: '/custom/bin', HTTP_PROXY: 'http://127.0.0.1:8080', https_proxy: 'http://127.0.0.1:8888',
    NO_PROXY: 'localhost', all_proxy: 'socks5://127.0.0.1:1080',
    ANTHROPIC_API_KEY: 'sk-ant', OPENAI_API_KEY: 'sk-openai',
    PI_CODING_AGENT_DIR: '/pi', PI_REX_NODE_BIN: '/custom/node', PI_TRUE_COLOR: '1', VISUAL: 'vim',
  }, { kind: 'shell' });
  const env = await receiveEnvironment(offer.path, { HOME: '/home', PATH: '/host/bin' });
  assert.deepEqual(env, {
    HOME: '/home', PATH: '/custom/bin',
    HTTP_PROXY: 'http://127.0.0.1:8080', https_proxy: 'http://127.0.0.1:8888',
    NO_PROXY: 'localhost', all_proxy: 'socks5://127.0.0.1:1080',
  });
});

test('launcher execs with inherited secrets without placing them in arguments', async () => {
  const offer = await offerEnvironment({ HTTPS_PROXY: 'private-value', PATH: process.env.PATH, REX_BLOCK: 'parent' });
  const run = { runtime: 'direct-pi', kind: 'agent', dir: '/tmp/task', envSocket: offer.path, piBin: process.execPath };
  const command = launchCommand(run, 'unused');
  const args = [...command.slice(0, 5), '-e', 'process.stdout.write(JSON.stringify([process.env.HTTPS_PROXY, process.env.REX_BLOCK, process.env.PI_REX_RUN_DIR]))'];
  assert.ok(!JSON.stringify(args).includes('private-value'));
  const child = spawn(args[0], args.slice(1), { env: { ...process.env, REX_BLOCK: 'child' } });
  let out = '', err = '';
  child.stdout.on('data', x => { out += x; });
  child.stderr.on('data', x => { err += x; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, err);
  assert.deepEqual(JSON.parse(out), ['private-value', 'child', '/tmp/task']);
});

test('launcher skips executable directories on PATH and resolves the executable file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pi-rex-path-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstDir = join(root, 'first');
  const secondDir = join(root, 'second');
  await mkdir(join(firstDir, 'fake-pi'), { recursive: true });
  await mkdir(secondDir, { recursive: true });
  const target = join(secondDir, 'fake-pi');
  await writeFile(target, '#!/bin/sh\nprintf "%s|%s" "$HTTPS_PROXY" "$PI_REX_RUN_DIR"\n');
  await chmod(target, 0o755);
  const offer = await offerEnvironment({ HTTPS_PROXY: 'http://127.0.0.1:8888', PATH: `${firstDir}:${secondDir}:${process.env.PATH}` });
  t.after(() => offer.close());
  const run = { runtime: 'direct-pi', kind: 'agent', dir: '/tmp/task-dir', envSocket: offer.path, piBin: 'fake-pi' };
  const command = launchCommand(run, 'unused');
  const child = spawn(command[0], command.slice(1), { env: { PATH: '/usr/bin:/bin' } });
  let out = '', err = '';
  child.stdout.on('data', x => { out += x; });
  child.stderr.on('data', x => { err += x; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, err);
  assert.equal(out, 'http://127.0.0.1:8888|/tmp/task-dir');
});

test('shell runner receives inherited proxy directly without env-launcher and omits API keys', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-rex-shell-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const offer = await offerEnvironment({
    PATH: process.env.PATH,
    HTTPS_PROXY: 'http://127.0.0.1:8888',
    no_proxy: 'localhost',
    ANTHROPIC_API_KEY: 'sk-should-not-leak',
  }, { kind: 'shell' });
  t.after(() => offer.close());
  const run = {
    id: '00000000-0000-4000-8000-000000000001',
    kind: 'shell',
    runtime: 'shell-runner',
    name: 'env-check',
    task: 'printf "%s|%s|%s" "$HTTPS_PROXY" "$no_proxy" "${ANTHROPIC_API_KEY:-}"',
    cwd: dir,
    dir,
    envSocket: offer.path,
  };
  const command = launchCommand(run, runnerPath);
  assert.deepEqual(command, [process.execPath, runnerPath, dir, offer.path]);
  const persisted = { ...run };
  delete persisted.envSocket;
  await atomicJson(join(dir, 'run.json'), persisted);
  const child = spawn(command[0], command.slice(1), { env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME || dir } });
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  const result = await readJson(join(dir, 'result.json'));
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'http://127.0.0.1:8888|localhost|');
});

test('unclaimed environment socket expires', async () => {
  const offer = await offerEnvironment({ SECRET: 'value' }, 20);
  await new Promise(resolve => setTimeout(resolve, 100));
  await assert.rejects(access(offer.path));
  await assert.rejects(access(dirname(offer.path)));
});

test('session shutdown closes unclaimed environment offers immediately', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-rex-shutdown-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prevBlock = process.env.REX_BLOCK;
  const prevSession = process.env.REX_SESSION;
  process.env.REX_BLOCK = 'block:main';
  process.env.REX_SESSION = 'session:main';
  t.after(() => {
    if (prevBlock === undefined) delete process.env.REX_BLOCK; else process.env.REX_BLOCK = prevBlock;
    if (prevSession === undefined) delete process.env.REX_SESSION; else process.env.REX_SESSION = prevSession;
  });
  let openedSocket;
  const events = {}, tools = {};
  adapter({
    on: (name, fn) => { events[name] = fn; },
    registerCommand() {},
    registerTool: tool => { tools[tool.name] = tool; },
    getThinkingLevel: () => 'medium',
    getActiveTools: () => ['tool_search'],
  }, {
    rex: {
      async inspect() { return { window: 'window:main' }; },
      async open(run) { openedSocket = run.envSocket; run.window = 'window:jobs'; return 'block:child'; },
      async process() { return { last_exit: null }; },
      events(_s, handlers) { setImmediate(() => handlers.onReady()); return () => {}; },
    },
  });
  const ctx = {
    cwd: dir,
    hasUI: false,
    sessionManager: { getSessionDir: () => dir, getSessionId: () => 'parent-env', getEntries: () => [], getBranch: () => [] },
  };
  await events.session_start({}, ctx);
  await tools.bg_run.execute('c1', { command: 'echo ok' }, undefined, undefined, ctx);
  assert.ok(openedSocket);
  await access(openedSocket);
  events.session_shutdown();
  await assert.rejects(access(openedSocket));
  await assert.rejects(access(dirname(openedSocket)));
});
