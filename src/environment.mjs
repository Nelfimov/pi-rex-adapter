import { createServer, createConnection } from 'node:net';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SHARED_KEYS = [
  'PATH',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
];

const PI_KEYS = [
  ...SHARED_KEYS,
  'PI_REX_BIN', 'PI_REX_PI_BIN', 'PI_REX_NODE_BIN', 'PI_TERN_BIN', 'REX_BIN_DIR', 'TERN_EXE',
  'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'PI_PACKAGE_DIR', 'PI_OFFLINE',
  'PI_SKIP_VERSION_CHECK', 'PI_SELF_UPDATE_COMMAND', 'PI_CODEMODE_MAX_WORKERS', 'PI_CACHE_RETENTION',
  'PI_SHARE_VIEWER_URL', 'PI_RADIUS_GATEWAY', 'PI_CLEAR_ON_SHRINK', 'PI_HARDWARE_CURSOR',
  'PI_CLIPBOARD_OSC52', 'PI_HYPERLINKS', 'PI_PROGRAM_STATUS', 'PI_IMAGE_PROTOCOL',
  'PI_TRUE_COLOR', 'PI_TUI_ESC_TIMEOUT', 'VISUAL', 'EDITOR',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY',
];

export async function offerEnvironment(env = process.env, options = {}) {
  const { kind = 'agent', timeout = 30000, onClose } = typeof options === 'number' ? { timeout: options } : options;
  const keys = kind === 'shell' ? SHARED_KEYS : PI_KEYS;
  const dir = await mkdtemp(join(tmpdir(), 'pi-rex-env-'));
  const path = join(dir, 'socket');
  const server = createServer();
  const payload = JSON.stringify(Object.fromEntries(keys.filter(key => env[key] !== undefined).map(key => [key, env[key]])));
  let timer, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    server.close();
    onClose?.();
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  server.once('connection', socket => {
    socket.on('error', () => {});
    socket.end(payload);
    close();
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  server.on('error', close);
  server.unref();
  timer = setTimeout(close, timeout);
  timer.unref();
  return { path, close };
}

export async function receiveEnvironment(path, host = process.env, timeout = 30000) {
  const inherited = await new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(timeout, () => socket.destroy(new Error('Environment transfer timed out')));
    socket.on('data', chunk => { data += chunk; });
    socket.on('error', reject);
    socket.on('end', () => { try { resolve(JSON.parse(data)); } catch (error) { reject(error); } });
  });
  return { ...host, ...inherited };
}
