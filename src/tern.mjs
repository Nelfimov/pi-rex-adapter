import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { directPiCommand, exec } from './core.mjs';

export async function ternExecutable(env = process.env) {
  const home = env.HOME || homedir();
  for (const path of [
    ...(env.PI_TERN_BIN ? [env.PI_TERN_BIN] : []),
    ...(env.TERN_EXE ? [env.TERN_EXE] : []),
    ...((env.PATH || '').split(':').filter(Boolean).map(p => join(p, 'tern'))),
    join(home, '.local', 'bin', 'tern'),
    '/Applications/Tern.app/Contents/MacOS/tern',
  ]) {
    try { await access(path, constants.X_OK); return path; } catch {}
  }
  throw new Error('Tern CLI not found. Set PI_TERN_BIN to its executable path.');
}

function findBlock(data, blockId) {
  const target = String(blockId);
  for (const session of data?.sessions || []) {
    for (const tab of session.tabs || []) {
      for (const block of tab.blocks || []) {
        if (String(block.id) === target) {
          return { session: String(session.id), window: String(tab.id), block };
        }
      }
    }
  }
  for (const item of data?.detached || []) {
    if (String(item.id ?? item.pane) === target) return { window: 'detached', block: item };
  }
  for (const pane of data?.panes || []) {
    if (String(pane.pane ?? pane.id) === target) return { window: 'detached', block: pane };
  }
}

function notFound(manifest) {
  const error = new Error(`Tern block ${manifest.block} not found`);
  error.code = 'REX_BLOCK_NOT_FOUND';
  error.block = manifest.block;
  error.rexSession = manifest.rexSession;
  return error;
}

export class Tern {
  constructor(binary, run = exec) {
    this.binary = typeof binary === 'function' ? undefined : binary;
    this.locate = typeof binary === 'function' ? binary : undefined;
    this.run = run;
  }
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
    const block = env.TERN_PANE;
    if (!block) throw new Error('Start Pi inside Tern (TERN_PANE is required).');
    const data = await this.json(['inspect', '--json'], signal);
    const located = findBlock(data, block);
    if (!located?.session) throw new Error(`Tern pane ${block} was not found in any active session.`);
    return { session: located.session, block: String(block), window: located.window };
  }
  async open(manifest, runner, signal) {
    signal?.throwIfAborted();
    const layout = manifest.layout;
    const split = layout?.mode === 'split' || (!layout && manifest.kind === 'btw');
    const command = manifest.runtime === 'direct-pi' ? directPiCommand(manifest) : [process.execPath, runner, manifest.dir];
    const args = split
      ? ['split', String(layout?.anchor || manifest.anchor), layout?.direction || 'right']
      : ['new', 'tab', String(manifest.rexSession)];
    args.push('--cwd', manifest.cwd, '--keep-open', '--json', '--', ...command);
    const result = await this.json(args, signal);
    if (result?.block === undefined || result?.block === null) {
      throw new Error('Tern returned no block ID; inspect Tern before retrying.');
    }
    manifest.block = String(result.block);
    manifest.window = result.tab !== undefined && result.tab !== null ? String(result.tab) : layout?.window;
    if (layout && !manifest.window) manifest.window = (await this.inspect(manifest, signal)).window;
    if (layout) layout.window = manifest.window;
    if (!split && layout?.title) {
      // Best-effort tab naming: never turn a created block into an uncertain launch.
      try { await this.json(['rename', manifest.block, layout.title, '--json'], signal); } catch {}
    }
    return manifest.block;
  }
  async inspect(manifest, signal) {
    const data = await this.json(['inspect', '--json'], signal);
    const located = findBlock(data, manifest.block);
    if (located) return { window: located.window };
    const hasSession = (data?.sessions || []).some(session => String(session.id) === String(manifest.rexSession));
    if (hasSession) throw notFound(manifest);
    throw new Error(`Tern session ${manifest.rexSession} not found; inspect Tern before retrying.`);
  }
  async process(manifest, signal) {
    const data = await this.json(['inspect', '--json'], signal);
    const located = findBlock(data, manifest.block);
    if (!located) {
      const hasSession = (data?.sessions || []).some(session => String(session.id) === String(manifest.rexSession));
      if (hasSession) throw notFound(manifest);
      throw new Error(`Tern session ${manifest.rexSession} not found; inspect Tern before retrying.`);
    }
    const code = located.block?.exited;
    if (Number.isInteger(code)) {
      return { last_exit: { exit_code: code, ...(code !== 0 ? { error: `exit status ${code}` } : {}) } };
    }
    return { last_exit: null };
  }
  events(_session, { onEvent, onReady, onDisconnect }) {
    const child = spawn(this.binary, ['events', '--filter', 'pane_exited,pane_closed'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    let stopped = false, ready = false, errorText = '', readyTimer;
    const markReady = () => {
      if (stopped || ready) return;
      ready = true;
      clearTimeout(readyTimer);
      onReady();
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { errorText = (errorText + text).slice(-2000); });
    child.on('spawn', () => {
      if (stopped || ready) return;
      // Filtered Tern event streams stay silent until a pane exits or closes.
      readyTimer = setTimeout(markReady, 50);
      readyTimer.unref?.();
    });
    lines.on('line', line => {
      if (stopped) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      markReady();
      if (msg.event === 'pane_closed' && msg.pane !== undefined && msg.pane !== null) {
        onEvent({ type: 'block_closed', payload: { block_id: String(msg.pane) } });
      } else if (msg.event === 'pane_exited' && msg.pane !== undefined && msg.pane !== null) {
        const code = Number.isInteger(msg.status) ? msg.status : -1;
        onEvent({
          type: 'block_event',
          payload: {
            block_id: String(msg.pane),
            creator_name: 'com.superlogical.terminal',
            name: 'child_exited',
            payload: { exit_code: code, ...(code > 0 ? { error: `exit status ${code}` } : {}) },
          },
        });
      }
    });
    child.on('error', error => { errorText = error.message; });
    child.on('close', () => {
      clearTimeout(readyTimer);
      lines.close();
      if (!stopped) onDisconnect(new Error(errorText.trim() || 'Tern event stream disconnected'));
    });
    return () => { stopped = true; clearTimeout(readyTimer); lines.close(); child.kill(); };
  }
  async control(manifest, action, signal) {
    signal?.throwIfAborted();
    if (!manifest.block) throw new Error('Block identity unknown; inspect Tern before retrying.');
    const block = String(manifest.block);
    if (action === 'close') return this.json(['close', block, '--json'], signal);
    if (action === 'focus') return this.json(['focus', block, '--json'], signal);
    if (action === 'interrupt') return this.json(['send', block, 'keys', 'Escape', '--json'], signal);
    throw new Error(`Unknown action: ${action}`);
  }
}
