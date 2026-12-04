import { receiveEnvironment } from './environment.mjs';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';

const [, , socket, dir, file, ...args] = process.argv;
try {
  const env = await receiveEnvironment(socket);
  env.PI_REX_RUN_DIR = dir;
  let executable = file;
  if (!file.includes('/')) {
    for (const dir of (env.PATH || '').split(':')) {
      const candidate = resolve(dir || '.', file);
      try { await access(candidate, constants.X_OK); executable = candidate; break; } catch {}
    }
  }
  process.execve(executable, [file, ...args], env);
} catch (error) {
  console.error(`Environment launch failed: ${error.message}`);
  process.exitCode = 1;
}
