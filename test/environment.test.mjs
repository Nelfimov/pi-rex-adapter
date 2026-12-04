import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { once } from 'node:events';
import { offerEnvironment, receiveEnvironment } from '../src/environment.mjs';
import { launchCommand } from '../src/core.mjs';

test('one-shot transfer inherits only allowed variables and preserves the host environment', async () => {
  const offer = await offerEnvironment({ HTTPS_PROXY: 'secret', REX_BLOCK: 'parent', TERM: 'old', PATH: '/bin',
    PI_CODING_AGENT_DIR: '/pi', PI_REX_BIN: '/rex', PI_REX_RUN_DIR: '/parent', PI_SESSION_ID: 'parent', OTHER_SECRET: 'private' });
  const env = await receiveEnvironment(offer.path, { REX_BLOCK: 'child', TERM: 'new', TERN_PANE: 'pane',
    PATH: '/host', HOME: '/home', OTHER_SECRET: 'host' });
  assert.deepEqual(env, { HTTPS_PROXY: 'secret', PATH: '/bin', PI_CODING_AGENT_DIR: '/pi', PI_REX_BIN: '/rex',
    REX_BLOCK: 'child', TERM: 'new', TERN_PANE: 'pane', HOME: '/home', OTHER_SECRET: 'host' });
  await assert.rejects(receiveEnvironment(offer.path));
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

test('unclaimed environment socket expires', async () => {
  const offer = await offerEnvironment({ SECRET: 'value' }, 20);
  await new Promise(resolve => setTimeout(resolve, 100));
  await assert.rejects(access(offer.path));
});
