import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseMessage, recipients } from './messages.mjs';

export const root = process.env.CODEX_SWARM_DATA_DIR || join(homedir(), '.codex', 'swarm-data');
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function databasePath(id) {
  if (!validId.test(id)) throw new Error('无效 swarm_id');
  return join(root, id, 'board.sqlite');
}

export function openDatabase(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const mode = db.prepare('PRAGMA journal_mode = WAL').get().journal_mode;
    if (mode !== 'wal') throw new Error('数据库未启用 WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function transaction(db, write, work) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const schema = [
  "CREATE TABLE swarm (title TEXT, workspace TEXT, created TEXT, status TEXT DEFAULT 'running', summary TEXT, plan TEXT)",
  "CREATE TABLE members (name TEXT PRIMARY KEY, thread_id TEXT UNIQUE, role TEXT, owns TEXT, workspace TEXT, state TEXT DEFAULT 'working', last_read_seq INTEGER DEFAULT 0, last_post_seq INTEGER DEFAULT 0)",
  'CREATE TABLE messages (seq INTEGER PRIMARY KEY, sender TEXT, text TEXT, channel TEXT, timestamp TEXT)',
  'CREATE TABLE screenshots (id INTEGER PRIMARY KEY, seq INTEGER, path TEXT, caption TEXT, dev TEXT, ino TEXT)',
].join(';');

export function createBoard({ title, workspace }, threadId) {
  const id = randomUUID();
  // Publish the directory only after the initialized database has been closed.
  const pending = join(root, '.' + id);
  mkdirSync(pending, { recursive: true });
  const db = openDatabase(join(pending, 'board.sqlite'));
  try {
    transaction(db, true, () => {
      db.exec(schema);
      db.prepare('INSERT INTO swarm(title,workspace,created) VALUES(?,?,?)').run(title, workspace, new Date().toISOString());
      db.prepare('INSERT INTO members(name,thread_id,role,owns,workspace) VALUES(?,?,?,?,?)')
        .run('coordinator', threadId, 'coordinator', '[]', workspace);
    });
  } finally { db.close(); }
  renameSync(pending, join(root, id));
  return id;
}

export function withBoard(id, write, fn) {
  const path = databasePath(id);
  if (!existsSync(path)) throw new Error('找不到 swarm');
  const db = openDatabase(path);
  try { return transaction(db, write, () => fn(db)); }
  finally { db.close(); }
}

const head = db => db.prepare('SELECT COALESCE(MAX(seq),0) AS head FROM messages').get().head;
const members = db => db.prepare('SELECT * FROM members ORDER BY rowid').all()
  .map(row => ({ ...row, owns: JSON.parse(row.owns) }));
function member(db, name) {
  const row = db.prepare('SELECT * FROM members WHERE name=?').get(name);
  if (!row) throw new Error('未登记成员 ' + name);
  return row;
}

export function overview(db, id) {
  const row = db.prepare('SELECT * FROM swarm').get();
  return { ...row, plan: row.plan ? JSON.parse(row.plan) : null, swarm_id: id, head: head(db), members: members(db) };
}

export function listBoards() {
  const boards = [], unavailable = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validId.test(entry.name)) continue;
    try {
      const row = withBoard(entry.name, false, db => db.prepare('SELECT title,status,created FROM swarm').get());
      if (typeof row?.created !== 'string') throw new Error('缺少历史记录时间');
      boards.push({ swarm_id: entry.name, ...row });
    } catch {
      unavailable.push(entry.name);
    }
  }
  boards.sort((a, b) => b.created.localeCompare(a.created));
  return { boards, unavailable };
}

const messageColumns = 'SELECT seq,sender AS "from",text,channel,timestamp FROM messages';
export function messagesAfter(db, since, limit) {
  return db.prepare(messageColumns + ' WHERE seq>? ORDER BY seq LIMIT ?').all(since, limit);
}

function readBoard(db, a, completed) {
  const cursor = a.reader ? member(db, a.reader).last_read_seq : 0;
  const limit = a.limit ?? 20;
  const messages = a.seqs !== undefined
    ? db.prepare(messageColumns + ' WHERE seq IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?')
      .all(JSON.stringify(a.seqs), a.limit ?? a.seqs.length)
    : messagesAfter(db, a.since ?? cursor, limit);
  if (a.reader && !completed) {
    let next = cursor;
    for (const row of messages) {
      if (row.seq === next + 1) next++;
      else if (row.seq > next) break;
    }
    if (next > cursor) db.prepare('UPDATE members SET last_read_seq=? WHERE name=?').run(next, a.reader);
  }
  return { messages, head: head(db) };
}

function post(db, a) {
  const sender = member(db, a.from);
  const { names, screenshots } = parseMessage(a.text);
  const seq = head(db) + 1;
  db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(seq, a.from, a.text, a.channel ?? 'main', new Date().toISOString());
  const insert = db.prepare('INSERT INTO screenshots(seq,path,caption,dev,ino) VALUES(?,?,?,?,?)');
  for (const s of screenshots) insert.run(seq, s.path, s.caption, s.dev, s.ino);
  const readThrough = sender.last_read_seq === seq - 1 ? seq : sender.last_read_seq;
  db.prepare('UPDATE members SET last_post_seq=?, last_read_seq=? WHERE name=?').run(seq, readThrough, a.from);
  return { seq, head: seq, ...recipients(names, members(db), a.from, a.swarm_id, seq) };
}

export function operate(name, a) {
  const write = name !== 'swarm_status' && (name !== 'read_board' || Boolean(a.reader));
  return withBoard(a.swarm_id, write, db => {
    const completed = db.prepare('SELECT status FROM swarm').get().status === 'completed';
    if (name === 'read_board') return readBoard(db, a, completed);
    if (name === 'swarm_status') return overview(db, a.swarm_id);
    if (completed) throw new Error('Swarm 已关闭，历史记录只读。');
    switch (name) {
      case 'swarm_register': {
        if (a.name === 'all' || a.name === 'coordinator') throw new Error('成员名已保留');
        db.prepare('INSERT INTO members(name,thread_id,role,owns,workspace) VALUES(?,?,?,?,?)')
          .run(a.name, a.thread_id, a.role, JSON.stringify(a.owns), a.workspace ?? null);
        return { name: a.name, state: 'working' };
      }
      case 'swarm_set_plan':
        db.prepare('UPDATE swarm SET plan=?').run(JSON.stringify({ goal: a.goal, threads: a.threads }));
        return { swarm_id: a.swarm_id, groups: a.threads.length };
      case 'swarm_update_member': {
        const previous = member(db, a.name);
        const cursor = a.last_read_seq ?? previous.last_read_seq;
        if (cursor < previous.last_read_seq || cursor > head(db)) throw new Error('已读游标超出范围');
        db.prepare('UPDATE members SET state=?, last_read_seq=? WHERE name=?').run(a.state, cursor, a.name);
        return { name: a.name, state: a.state, last_read_seq: cursor };
      }
      case 'post_message': return post(db, a);
      case 'swarm_close':
        db.prepare("UPDATE swarm SET status='completed',summary=?").run(a.summary);
        return { swarm_id: a.swarm_id, status: 'completed', summary: a.summary };
      default: throw new Error('未知操作');
    }
  });
}
