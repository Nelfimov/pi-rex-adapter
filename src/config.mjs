import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_CONFIG = Object.freeze({ language: 'en', panesPerTab: 2, subagentNotifications: true, floatAgents: false });
const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function parseTools(value) {
  if (typeof value === 'string') {
    const list = value.split(',').map(part => part.trim()).filter(Boolean);
    return list.length ? list.join(',') : undefined;
  }
  if (Array.isArray(value) && value.length && value.every(item => typeof item === 'string' && item.trim())) {
    return value.map(item => item.trim()).join(',');
  }
}

function applyBtw(file, value, config, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${file}: btw must be a JSON object`);
    return;
  }
  const btw = { ...(config.btw || {}) };
  let changed = false;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'model' && typeof item === 'string' && item.trim()) { btw.model = item.trim(); changed = true; }
    else if (key === 'thinking' && typeof item === 'string' && THINKING_LEVELS.has(item)) { btw.thinking = item; changed = true; }
    else if (key === 'tools') {
      const tools = parseTools(item);
      if (tools) { btw.tools = tools; changed = true; }
      else errors.push(`${file}: btw.tools must be a non-empty string or string array`);
    } else if (key === 'mcp' && typeof item === 'boolean') { btw.mcp = item; changed = true; }
    else errors.push(`${file}: ${key === 'model' ? 'btw.model must be a non-empty string'
      : key === 'thinking' ? 'btw.thinking must be one of off, minimal, low, medium, high, xhigh, max'
      : key === 'mcp' ? 'btw.mcp must be a boolean'
      : `Unknown setting: btw.${key}`}`);
  }
  if (changed) config.btw = btw;
}

// Separate extension settings: never rewrite Pi's settings.json or create files
// on startup. Read once per session/reload; project fields override global ones.
export async function loadConfig(cwd, { env = process.env, home = homedir() } = {}) {
  const configuredDir = env.PI_CODING_AGENT_DIR;
  const agentDir = configuredDir
    ? configuredDir.replace(/^~(?=$|\/)/, home) : join(home, '.pi', 'agent');
  const files = [join(agentDir, 'rex.json'), ...(cwd ? [join(cwd, '.pi', 'rex.json')] : [])];
  const config = { ...DEFAULT_CONFIG }, errors = [];
  for (const file of new Set(files)) {
    try {
      const value = JSON.parse(await readFile(file, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
      for (const [key, item] of Object.entries(value)) {
        if (key === 'language' && ['en', 'zh'].includes(item)) config.language = item;
        else if (key === 'panesPerTab' && Number.isSafeInteger(item) && item >= 1) config.panesPerTab = item;
        else if (key === 'subagentNotifications' && typeof item === 'boolean') config.subagentNotifications = item;
        else if (key === 'floatAgents' && typeof item === 'boolean') config.floatAgents = item;
        else if (key === 'btw') applyBtw(file, item, config, errors);
        else errors.push(`${file}: ${key === 'language' ? 'language must be "en" or "zh"' : key === 'panesPerTab' ? 'panesPerTab must be a positive integer' : key === 'subagentNotifications' ? 'subagentNotifications must be a boolean' : key === 'floatAgents' ? 'floatAgents must be a boolean' : `Unknown setting: ${key}`}`);
      }
    } catch (error) { if (error.code !== 'ENOENT') errors.push(`${file}: ${error.message}`); }
  }
  return { config, errors };
}
