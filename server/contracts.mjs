import { panelResource } from './panel.mjs';

const string = { type: 'string', minLength: 1 };
const member = { ...string, pattern: '^[a-z][a-z0-9_-]*$' };
const integer = minimum => ({ type: 'integer', minimum });
const array = items => ({ type: 'array', items });
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const choices = (...values) => ({ type: 'string', enum: values });
const states = choices('working', 'waiting', 'done', 'killed');
const swarm = { swarm_id: string };
const tool = (name, description, properties, required) => ({
  name, description, inputSchema: object(properties, required),
});

export const tools = [
  tool('swarm_init', '创建共享板并启动看板。优先使用宿主提供的真实线程 ID。', {
    title: string, coordinator_thread_id: string, workspace: string,
  }, ['title', 'workspace']),
  tool('swarm_set_plan', '替换交付目标和任务分组，可在登记成员前规划。', {
    ...swarm, goal: object({ title: string, line: string }),
    threads: array(object({ id: string, title: string, goal: string, tasks: array(member) })),
  }),
  tool('swarm_register', '将唯一的成员名与原生聊天线程关联。', {
    ...swarm, name: member, thread_id: string, role: choices('worker', 'verifier'),
    owns: { anyOf: [string, array(string)] }, workspace: string,
  }, ['swarm_id', 'name', 'thread_id', 'role', 'owns']),
  tool('swarm_update_member', '更新状态及可选的已读游标。', {
    ...swarm, name: member, state: states, last_read_seq: integer(0),
  }, ['swarm_id', 'name', 'state']),
  tool('swarm_status', '读取状态、成员与最新消息编号。', swarm),
  tool('post_message', '发布消息，返回短门铃与未登记的提及。调用方负责逐一投递门铃。', {
    ...swarm, from: member, text: string, channel: string,
    ack_seqs: { ...array(integer(1)), description: '本次明确处理或确认的本板既有消息编号；仅转述或转派时省略。任一编号无效会拒绝整次发帖，本次确认也不会登记。修正编号后可重试。' },
  }, ['swarm_id', 'from', 'text']),
  tool('read_board', '按升序分页读取，或通过 seqs 查阅引用。运行中传 reader 会登记实际返回的消息；省略 since 从连续已读位置续读。', {
    ...swarm, reader: member, since: integer(0), seqs: array(integer(1)), limit: integer(1),
  }, ['swarm_id']),
  {
    ...tool('swarm_open_board', '取得本地看板地址，复用或恢复后台服务。', { ...swarm, workspace: string }, []),
    title: 'Swarm 看板',
    _meta: {
      ui: { resourceUri: panelResource.uri },
      'openai/ui': { entrypoints: [{ type: 'thread' }] },
    },
  },
  tool('swarm_close', '记录验收总结并封存消息板。', { ...swarm, summary: string }),
  tool('swarm_reopen', '恢复已封存的共享板。重复复开保留现有状态。', { ...swarm, reason: string }, ['swarm_id']),
  tool('swarm_list', '按项目目录和状态列出历史。省略目录可查看全部。', {
    workspace: string, status: choices('running','completed'),
  }, []),
  {
    ...tool('swarm_delete', '永久清理本地共享板。先向用户核对标题、ID 和目录；运行中须明确确认强制删除。', {
      ...swarm, force: { type: 'boolean' },
    }, ['swarm_id']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    _meta: { ui: { visibility: ['app','model'] } },
  },
  {
    ...tool('swarm_board_data', '为看板读取历史、消息分页或已登记截图。', {
      ...swarm, workspace: string, since: integer(0), image_id: integer(1),
    }, []),
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ['app'] } },
  },
];

export function validate(schema, value, path = 'arguments') {
  const fail = () => { throw new Error('无效参数 ' + path); };
  if (schema.anyOf) {
    const match = schema.anyOf.find(s => s.type === (Array.isArray(value) ? 'array' : typeof value));
    if (!match) fail();
    return validate(match, value, path);
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) throw new Error('缺少参数 ' + path + '.' + key);
    }
    for (const [key, entry] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) fail();
      validate(schema.properties[key], entry, path + '.' + key);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) fail();
    value.forEach((entry, i) => validate(schema.items, entry, path + '[' + i + ']'));
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') fail();
  } else if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value) || value < schema.minimum) fail();
  } else if (typeof value !== 'string' || !value.trim() ||
             (schema.enum && !schema.enum.includes(value)) ||
             (schema.pattern && !new RegExp(schema.pattern).test(value))) {
    fail();
  }
}

export function coordinatorId(meta, explicit) {
  let turn = meta?.['x-codex-turn-metadata'];
  if (typeof turn === 'string') {
    try { turn = JSON.parse(turn); }
    catch { turn = null; }
  }
  const ids = [
    meta?.threadId, meta?.thread_id, meta?.['openai/threadId'], meta?.['openai/thread_id'],
    meta?.codexThreadId, meta?.codex_thread_id, meta?.thread?.id, turn?.thread_id, explicit,
  ]
    .filter(id => typeof id === 'string' && id.trim()).map(id => id.trim());
  if (new Set(ids).size > 1) throw new Error('Coordinator 线程 ID 冲突，请核对当前聊天。');
  if (!ids.length) throw new Error('缺少线程 ID。请通过 codex-app-tools 核对当前聊天并传入 coordinator_thread_id。');
  return ids[0];
}
