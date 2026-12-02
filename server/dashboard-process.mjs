import { fork } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, openDatabase } from './store.mjs';

const record = join(root, 'dashboard.json');
export function dashboardUrl(port, id, workspace) {
  const url = new URL('http://127.0.0.1:' + port);
  if (id) url.searchParams.set('swarm', id);
  if (workspace) url.searchParams.set('workspace', workspace);
  return url.href;
}
export function savedDashboard() {
  try { return JSON.parse(readFileSync(record, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}
async function live() {
  const info = savedDashboard();
  if (!Number.isInteger(info?.port) || info.port < 1 || info.port > 65535) return null;
  try {
    const response = await fetch(dashboardUrl(info.port) + 'health?version=1', { signal: AbortSignal.timeout(1200), redirect: 'error' });
    const health = await response.json();
    return response.ok && health.version === '0.4.6' && health.service === 'codex-swarm' && health.pid === info.pid ? info : null;
  } catch { return null; }
}

export async function ensureDashboard() {
  const existing = await live();
  if (existing) return existing;
  // The candidate owns the startup lock, socket and descriptor. MCP exits cannot orphan a pending lock.
  const child = fork(fileURLToPath(new URL('./dashboard.mjs', import.meta.url)), [], {
    detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error('看板启动进程已退出 ' + code)));
    child.once('message', result => {
      if (child.connected) child.disconnect();
      child.unref();
      if (result.error) reject(new Error(result.error));
      else resolve(result.info);
    });
  });
}

export async function startOrReuse(listen) {
  mkdirSync(root, { recursive: true });
  const db = openDatabase(join(root, 'dashboard-lock.sqlite'));
  try {
    db.exec('BEGIN IMMEDIATE');
    const existing = await live();
    if (existing) return existing;
    const port = await listen();
    const info = { port, pid: process.pid };
    const next = record + '.' + process.pid;
    writeFileSync(next, JSON.stringify(info));
    renameSync(next, record);
    return info;
  } finally {
    db.close(); // Releases the startup transaction even when candidate startup fails.
  }
}
