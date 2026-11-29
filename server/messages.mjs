import { isAbsolute } from 'node:path';
import { realpathSync, statSync } from 'node:fs';

import { prose, tokens } from './web/text.mjs';

export function parseMessage(text) {
  const visible = prose(text);
  const names = new Set();
  for (const match of tokens(visible)) {
    if (match[1]) names.add(match[1]);
  }
  const screenshots = [];
  const lines = text.split('\n');
  for (const [index, line] of visible.split('\n').entries()) {
    if (!/^\s*Screenshot:/.test(line)) continue;
    const match = /^\s*Screenshot:\s*(.+?)\s*\|\s*(.+?)\s*$/.exec(lines[index]);
    if (!match || !isAbsolute(match[1])) throw new Error('截图需要绝对路径和说明。');
    const path = realpathSync(match[1]);
    const stat = statSync(path, { bigint: true });
    if (!stat.isFile()) throw new Error('截图必须是文件。');
    screenshots.push({ path, caption: match[2], dev: String(stat.dev), ino: String(stat.ino) });
  }
  return { names, screenshots };
}

export function recipients(names, members, sender, swarmId, seq) {
  const byName = new Map(members.map(m => [m.name, m]));
  const targets = new Set();
  const unresolved = [];
  for (const name of names) {
    if (name === 'all') members.forEach(m => targets.add(m));
    else if (byName.has(name)) targets.add(byName.get(name));
    else unresolved.push(name);
  }
  const wake_targets = [...targets].filter(m => m.name !== sender && m.state !== 'killed').map(m => ({
    name: m.name, thread_id: m.thread_id, since: m.last_read_seq,
    doorbell_text: '[codex-swarm] #' + seq + ' 来自 ' + sender +
      '。请先调用 read_board(' + JSON.stringify({ swarm_id: swarmId, reader: m.name, since: m.last_read_seq }) + ')。',
  }));
  return { wake_targets, unresolved_mentions: unresolved };
}

export function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
