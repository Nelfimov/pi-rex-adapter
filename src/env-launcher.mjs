import { receiveEnvironment } from './environment.mjs';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';

const [, , socket, dir, file, ...args] = process.argv;
try {
  const env = await receiveEnvironment(socket);
  if (typeof process.execve !== 'function') {
    throw new Error('Node.js >= 22.19 (with process.execve) is required; set PI_REX_NODE_BIN to a compatible Node binary.');
  }
  env.PI_REX_RUN_DIR = dir;
  let executable = file;
  if (!file.includes('/')) {
    for (const entry of (env.PATH || '').split(':')) {
      const candidate = resolve(entry || '.', file);
      try {
        await access(candidate, constants.X_OK);
        if ((await stat(candidate)).isFile()) { executable = candidate; break; }
      } catch {}
    }
  }
  process.execve(executable, [file, ...args], env);
} catch (error) {
  console.error(`Environment launch failed: ${error.message}`);
  process.exitCode = 1;
}
