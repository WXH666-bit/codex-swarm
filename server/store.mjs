import { DatabaseSync } from 'node:sqlite';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseMessage, recipients } from './messages.mjs';

import { workspaceKey } from './web/workspace.mjs';

export const root = resolve(process.env.CODEX_SWARM_DATA_DIR || join(homedir(), '.codex', 'swarm-data'));
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function databasePath(id) {
  if (typeof id !== 'string' || id.length !== 36 || !validId.test(id)) throw new Error('无效 swarm_id');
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

const readSchema = [
  'CREATE TABLE IF NOT EXISTS read_receipts (reader TEXT, seq INTEGER, PRIMARY KEY(reader,seq)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS messages_by_sender ON messages(sender,seq)',
].join(';');

const schema = [
  "CREATE TABLE swarm (title TEXT, workspace TEXT, created TEXT, status TEXT DEFAULT 'running', summary TEXT, plan TEXT)",
  "CREATE TABLE members (name TEXT PRIMARY KEY, thread_id TEXT UNIQUE, role TEXT, owns TEXT, workspace TEXT, state TEXT DEFAULT 'working', last_read_seq INTEGER DEFAULT 0, last_post_seq INTEGER DEFAULT 0)",
  'CREATE TABLE messages (seq INTEGER PRIMARY KEY, sender TEXT, text TEXT, channel TEXT, timestamp TEXT)',
  'CREATE TABLE screenshots (id INTEGER PRIMARY KEY, seq INTEGER, path TEXT, caption TEXT, dev TEXT, ino TEXT)',
  readSchema,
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

function ensureRealDirectory(dir) {
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(realpathSync.native(dir), dir) !== '')
    throw new Error('拒绝链接或非直属的数据目录');
}

function checkSqliteFile(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1))
    throw new Error('拒绝链接或异常 SQLite 文件');
}

// Hold the cross-process lock until the board connection has actually closed.
function withLifecycleLock(work) {
  ensureRealDirectory(root);
  const file = join(root, 'lifecycle-lock.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) checkSqliteFile(file + suffix);
  const lock = openDatabase(file);
  try { return transaction(lock, true, work); }
  finally { lock.close(); }
}

function accessBoard(id, write, fn) {
  const path = databasePath(id);
  if (!existsSync(dirname(path))) throw new Error('找不到 swarm');
  ensureRealDirectory(dirname(path));
  for (const suffix of ['', '-wal', '-shm', '-journal']) checkSqliteFile(path + suffix);
  if (!existsSync(path)) throw new Error('找不到 swarm');
  const db = openDatabase(path);
  try { return transaction(db, write, () => fn(db)); }
  finally { db.close(); }
}

export function withBoard(id, write, fn) {
  databasePath(id);
  if (!existsSync(root)) throw new Error('找不到 swarm');
  return withLifecycleLock(() => accessBoard(id, write, fn));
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
  // Archived boards from earlier versions can be inspected without a schema change.
  const hasReceipts = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='read_receipts' AND type='table'").get();
  const countOwn = db.prepare('SELECT count(*) AS n FROM messages WHERE sender=? AND seq>?');
  const countRead = hasReceipts && db.prepare('SELECT count(*) AS n FROM read_receipts WHERE reader=? AND seq>?');
  const roster = members(db);
  for (const m of roster) {
    m.read_count = m.last_read_seq + countOwn.get(m.name, m.last_read_seq).n
      + (countRead?.get(m.name, m.last_read_seq).n ?? 0);
  }
  return { ...row, plan: row.plan ? JSON.parse(row.plan) : null, swarm_id: id, head: head(db), members: roster };
}

function boardRecord(db) {
  const row = db.prepare('SELECT title,workspace,status,created FROM swarm').get();
  if (!row || typeof row.title !== 'string' || typeof row.workspace !== 'string' ||
      typeof row.created !== 'string' || !['running','completed'].includes(row.status))
    throw new Error('历史记录不可用');
  return { ...row, head: head(db), member_count: db.prepare('SELECT COUNT(*) AS n FROM members').get().n };
}

export function listBoards({workspace, status} = {}) {
  const boards = [], unavailable = [];
  if (!existsSync(root)) return { boards, unavailable };
  const key = workspaceKey(workspace);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!validId.test(entry.name)) continue;
    try {
      const row = withBoard(entry.name, false, boardRecord);
      if ((workspace && workspaceKey(row.workspace) !== key) || (status && status !== row.status)) continue;
      boards.push({ swarm_id: entry.name, ...row });
    } catch {
      if (existsSync(join(root, entry.name))) unavailable.push(entry.name);
    }
  }
  boards.sort((a, b) => b.created.localeCompare(a.created));
  return { boards, unavailable };
}

const sqliteNames = new Set(['board.sqlite', 'board.sqlite-wal', 'board.sqlite-shm', 'board.sqlite-journal']);

function boardFiles(dir) {
  ensureRealDirectory(dir);
  const files = readdirSync(dir);
  for (const name of files) {
    if (!sqliteNames.has(name)) throw new Error('目录含非插件文件，拒绝删除');
    checkSqliteFile(join(dir, name));
  }
  return files;
}

export function deleteBoard(id, force = false) {
  const dir = dirname(databasePath(id));
  const pending = join(root, '.deleting-' + id);
  if (!existsSync(root)) throw new Error('找不到 swarm');
  try {
    return withLifecycleLock(() => {
      const original = lstatSync(dir, { throwIfNoEntry: false });
      const residual = lstatSync(pending, { throwIfNoEntry: false });
      if (!original && !residual) throw new Error('找不到 swarm');
      if (original && residual) throw new Error('原目录与待清理目录冲突');
      if (original) {
        boardFiles(dir);
        const record = accessBoard(id, false, db => {
          const record = boardRecord(db);
          if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('数据库损坏，拒绝删除');
          db.prepare('SELECT id,seq,path FROM screenshots LIMIT 0').all();
          return record;
        });
        if (record.status === 'running' && force !== true)
          throw Object.assign(new Error('Swarm 正在运行，请先封存或明确确认 force: true'), { status: 409 });
        renameSync(dir, pending);
      }
      // Never recurse. A partial cleanup can contain any subset of these four files.
      for (const file of boardFiles(pending)) unlinkSync(join(pending, file));
      rmdirSync(pending);
      return { swarm_id: id, deleted: true };
    });
  } catch (error) {
    if (['EBUSY','EPERM','EACCES','ENOTEMPTY'].includes(error.code) || [5,6].includes(error.errcode & 255)) {
      throw Object.assign(new Error('数据文件被占用或无法清理，请解除占用后按原 swarm_id 重试'), {status: 409});
    }
    throw error;
  }
}

const messageColumns = 'SELECT seq,sender AS "from",text,channel,timestamp FROM messages';
function messagesAfter(db, since, limit) {
  return db.prepare(messageColumns + ' WHERE seq>? ORDER BY seq LIMIT ?').all(since, limit);
}

export function replayMessagesAfter(db, since, limit) {
  const rows = messagesAfter(db, since, limit);
  if (!rows.length || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='broadcasts'").get()) return rows;
  const snapshots = db.prepare('SELECT seq, recipients FROM broadcasts WHERE seq>? AND seq<=?')
    .all(since, rows.at(-1).seq);
  const bySeq = new Map(snapshots.map(s => [s.seq, JSON.parse(s.recipients)]));
  for (const row of rows) {
    if (bySeq.has(row.seq)) row.broadcast_recipients = bySeq.get(row.seq);
  }
  return rows;
}

// Own posts already have a durable record. Keep receipts only for other authors
// beyond the contiguous cursor, then discard them as gaps are filled.
function recordReads(db, reader, cursor, seqs) {
  db.exec(readSchema);
  db.prepare(`INSERT OR IGNORE INTO read_receipts(reader,seq)
    SELECT ?,seq FROM messages WHERE seq IN (SELECT value FROM json_each(?)) AND seq>? AND sender<>?`)
    .run(reader, JSON.stringify(seqs), cursor, reader);
  const known = db.prepare(`SELECT seq FROM messages WHERE sender=? AND seq>?
    UNION ALL SELECT seq FROM read_receipts WHERE reader=? AND seq>? ORDER BY seq`);
  let next = cursor;
  for (const row of known.iterate(reader, cursor, reader, cursor)) {
    if (row.seq !== next + 1) break;
    next = row.seq;
  }
  db.prepare('UPDATE members SET last_read_seq=? WHERE name=?').run(next, reader);
  db.prepare('DELETE FROM read_receipts WHERE reader=? AND seq<=?').run(reader, next);
  return next;
}

function readBoard(db, a, completed) {
  const cursor = a.reader ? member(db, a.reader).last_read_seq : 0;
  const limit = a.limit ?? 20;
  const messages = a.seqs !== undefined
    ? db.prepare(messageColumns + ' WHERE seq IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?')
      .all(JSON.stringify(a.seqs), a.limit ?? a.seqs.length)
    : messagesAfter(db, a.since ?? cursor, limit);
  if (a.reader && !completed) recordReads(db, a.reader, cursor, messages.map(m => m.seq));
  return { messages, head: head(db) };
}

function post(db, a) {
  const sender = member(db, a.from);
  if (sender.state === 'killed') throw new Error('成员已终止，不能发帖');
  const { names, screenshots } = parseMessage(a.text);
  const seq = head(db) + 1;
  const acknowledgments = [...new Set(a.ack_seqs ?? [])];
  if (acknowledgments.length) {
    const found = db.prepare('SELECT count(*) AS n FROM messages WHERE seq IN (SELECT value FROM json_each(?))')
      .get(JSON.stringify(acknowledgments)).n;
    if (found !== acknowledgments.length) throw new Error('ack_seqs 只能确认当前看板上已存在的消息编号');
  }
  db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(seq, a.from, a.text, a.channel ?? 'main', new Date().toISOString());
  const insert = db.prepare('INSERT INTO screenshots(seq,path,caption,dev,ino) VALUES(?,?,?,?,?)');
  for (const s of screenshots) insert.run(seq, s.path, s.caption, s.dev, s.ino);
  db.prepare('UPDATE members SET last_post_seq=? WHERE name=?').run(seq, a.from);
  recordReads(db, a.from, sender.last_read_seq, acknowledgments);
  const routing = recipients(names, members(db), a.from, a.swarm_id, seq);
  if (names.has('all')) {
    // Lazy creation keeps archived pre-upgrade boards readable without a migration.
    db.exec('CREATE TABLE IF NOT EXISTS broadcasts (seq INTEGER PRIMARY KEY, recipients TEXT NOT NULL)');
    db.prepare('INSERT INTO broadcasts(seq,recipients) VALUES(?,?)')
      .run(seq, JSON.stringify(routing.wake_targets.map(target => target.name)));
  }
  return { seq, head: seq, ...routing };
}

export function operate(name, a) {
  const write = name !== 'swarm_status' && (name !== 'read_board' || Boolean(a.reader));
  return withBoard(a.swarm_id, write, db => {
    const completed = db.prepare('SELECT status FROM swarm').get().status === 'completed';
    if (name === 'read_board') return readBoard(db, a, completed);
    if (name === 'swarm_status') return overview(db, a.swarm_id);
    if (name === 'swarm_reopen') {
      if (completed) db.exec("UPDATE swarm SET status='running'");
      return { swarm_id: a.swarm_id, status: 'running', reopened: completed, reason: a.reason ?? null };
    }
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
        db.prepare('UPDATE members SET state=? WHERE name=?').run(a.state, a.name);
        const through = a.last_read_seq === undefined ? cursor : recordReads(db, a.name, cursor, []);
        return { name: a.name, state: a.state, last_read_seq: through };
      }
      case 'post_message': return post(db, a);
      case 'swarm_close':
        db.prepare("UPDATE swarm SET status='completed',summary=?").run(a.summary);
        return { swarm_id: a.swarm_id, status: 'completed', summary: a.summary };
      default: throw new Error('未知操作');
    }
  });
}
