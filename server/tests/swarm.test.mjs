import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, rm, symlink, unlink, access } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { coordinatorId } from '../contracts.mjs';
import { exerciseHistory, exerciseHistoryUI } from './history-cases.mjs';
import { client } from './client.mjs';
import { openDatabase } from '../store.mjs';
import { routeGeometry } from '../web/relations.mjs';

const source = fileURLToPath(new URL('../../', import.meta.url));
const readJSON = async path => JSON.parse(await readFile(path, 'utf8'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB/gAAAAASUVORK5CYII=', 'base64');

test('外圈通信绕开中间六边形，双向连线使用独立弧线', () => {
  const coordinator={x:0,y:0}, top={x:0,y:-133}, bottom={x:0,y:133};
  const points=[coordinator,top,bottom];
  const forward=routeGeometry(top,bottom,points), backward=routeGeometry(bottom,top,points);
  assert.ok(Math.abs(forward.x)>72+14 && Math.abs(backward.x)>72+14, '徽章边缘避开 Coordinator');
  assert.ok(forward.x*backward.x<0, '双向通信分到两侧');

  const left={x:-155,y:200}, right={x:155,y:200};
  const unobstructed=routeGeometry(left,right,[coordinator,left,right]);
  const blocker={x:unobstructed.x,y:unobstructed.y};
  const rerouted=routeGeometry(left,right,[coordinator,left,right,blocker]);
  assert.ok(Math.abs(rerouted.y-blocker.y)>54+9, '避让非 Coordinator 节点');
});

async function exercisePlayback(view) {
  const slider = view.locator('#timeline'), event = view.locator('#graph-event');
  const nodes = view.locator('.map'), author = nodes.getByRole('button', {name:'@author',exact:true});
  const verifier = nodes.getByRole('button', {name:'@verifier',exact:true});
  await view.locator('[data-mode=members]').click();
  const shell = author.locator('path.node-shell');
  assert.deepEqual(await shell.evaluate(path => [[0,0],[60,0],[60,40]].map(
    ([x,y]) => path.isPointInFill(new DOMPoint(x,y)))), [true,true,false]);
  assert.equal(await author.locator('path.bell-ring').getAttribute('d'), await shell.getAttribute('d'));
  await slider.press('Home');
  assert.equal(await slider.inputValue(), '1');
  const play = view.locator('#play');
  await play.click();
  await view.locator('#previous:enabled').waitFor();
  await play.click();
  const pausedAt = Number(await slider.inputValue());
  assert.ok(pausedAt >= 2, '播放应至少前进一步');
  assert.equal(await play.getAttribute('data-playing'), 'false');
  await delay(1250); // Observe the paused position across a full one-second playback tick.
  assert.equal(Number(await slider.inputValue()), pausedAt, '暂停后应停在点击时的位置');

  await slider.press('Home');
  await view.locator('#next').click();
  assert.equal(await slider.inputValue(), '2');
  assert.equal(await event.locator('mark.done').textContent(), '[done]');
  assert.match(await event.locator('.event-route').textContent(), /@author→@coordinator/);
  assert.ok(await event.locator('time').getAttribute('datetime'));
  assert.equal(await nodes.locator('.sender').getAttribute('aria-label'), '@author');
  assert.match(await verifier.getAttribute('class'), /target/);
  assert.deepEqual(await nodes.locator('.target').evaluateAll(items => items.map(n=>n.getAttribute('aria-label')).sort()),
    ['@verifier','Coordinator']);
  assert.equal(await nodes.locator('.seq-badge text').first().textContent(), '#2');
  const badges=nodes.locator('.badge-layer');
  assert.equal(await badges.evaluate(layer => layer.previousElementSibling.contains(
    layer.ownerSVGElement.querySelector('.node'))), true);
  assert.equal(await badges.locator('.seq-badge').first().evaluate(b => getComputedStyle(b).pointerEvents), 'none');
  assert.ok(await nodes.locator('.edge[d*=" C "]').count(), 'self mention loops back');
  const pathCount = await nodes.locator('.edge').count();
  assert.equal(await badges.locator('.seq-badge').count(), pathCount);
  assert.equal(await nodes.locator('.edge-flow').count(), pathCount);
  assert.ok(await nodes.locator('.edge-history').count() > pathCount);
  const to = await nodes.locator('.signal:has(.edge[d*=" C "])').getAttribute('data-from');
  const trail = nodes.locator('.edge-history[data-from="0"][data-to="'+to+'"]');
  const reply = nodes.locator('.edge-history[data-from="'+to+'"][data-to="0"]');
  assert.notEqual(await trail.getAttribute('d'), await reply.getAttribute('d'));
  assert.equal(await trail.getAttribute('data-count'), '1');

  const retained = await author.elementHandle();
  await verifier.hover();
  assert.ok(await nodes.locator('.edge-history.is-related').count());
  assert.ok(await nodes.locator('.node.dim').count());
  await view.locator('#next').click();
  assert.equal(await retained.evaluate(n => n.isConnected), true);
  await retained.dispose();
  assert.equal(await event.locator('.seq').textContent(), '#3');
  assert.match(await verifier.getAttribute('class'), /sender/);
  await verifier.click();
  assert.equal(await verifier.getAttribute('aria-pressed'), 'true');
  const detail = view.locator('#graph-detail');
  assert.deepEqual(await detail.locator('.seq span').allTextContents(), ['收到','收到','发出']);
  await detail.getByRole('button', {name:'取消选中'}).click();
  assert.equal(await detail.isVisible(), false);
  await view.locator('#next').click();
  assert.equal(await trail.getAttribute('data-count'), '2');
  await slider.press('Home');
  assert.equal(await trail.getAttribute('data-count'), '1');
  assert.equal(await nodes.getByRole('button',{name:'@whoops',exact:true}).count(), 0);
  await view.locator('#live').click();
  assert.equal(await view.locator('#live').getAttribute('aria-pressed'), 'true');
  assert.equal(await author.locator('.node-status').getAttribute('data-state'), 'done');
  await view.locator('[data-mode=groups]').click();
  assert.equal(await nodes.getByRole('button',{name:'复核',exact:true}).locator('progress').isVisible(), true);
  await view.locator('[data-mode=members]').click();
  await slider.press('Home');
  await slider.press('ArrowRight');
  assert.equal(await author.locator('.node-status').isVisible(), false);
}

async function exerciseShotFilter(view) {
  const count=name=>view.locator('[data-kind-count="'+name+'"]').textContent();
  await view.locator('#filter').selectOption('verifier');
  assert.equal(await count(''), '1');
  assert.equal(await count('done'), '1');
  assert.equal(await count('shot'), '0');
  await view.locator('[data-kind=shot]').click();
  assert.equal(await view.locator('#messages article').count(), 0);
  await view.locator('#search').fill('首页');
  assert.equal(await count(''), '0');
  await view.locator('#filter').selectOption('');
  assert.equal(await count('shot'), '1');
  assert.equal(await count(''), '1');
  assert.equal(await count('done'), '0');
  assert.equal(await view.locator('#messages article').count(), 1);
  await view.locator('#search').fill('');
  assert.ok(Number(await count('')) > 1);
  await view.locator('.shot').first().click();
  await view.locator('dialog[open] img').evaluate(img=>img.decode());
  await view.getByRole('button', {name:'关闭'}).click();
}

async function stopDashboard(data) {
  let record;
  try { record = await readJSON(join(data, 'dashboard.json')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const url = 'http://127.0.0.1:' + record.port + '/health';
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(2000) }); }
  catch { return; }
  assert.deepEqual(await response.json(), { service: 'codex-swarm', pid: record.pid });
  process.kill(record.pid);
  for (let i = 0; i < 100; i++) {
    try { process.kill(record.pid, 0); }
    catch (error) { if (error.code === 'ESRCH') return; throw error; }
    await delay(30);
  }
  throw new Error('看板 PID 未退出');
}

test('Codex Swarm 本地验收', async t => {
  const parent = resolve(source, 'tests/tmp');
  await mkdir(parent, { recursive: true });
  const tmp = await mkdtemp(join(parent, 'swarm-'));
  const alias = join(tmp, '插件 with spaces'), data = join(tmp, '数据 with spaces');
  const clients = [];
  const missingBoard = randomUUID(), damagedBoard = randomUUID();
  let linked = false;
  t.after(async () => {
    await Promise.all(clients.map(c => c.stop()));
    await stopDashboard(data);
    if (linked) await unlink(alias);
    assert.ok(resolve(tmp).startsWith(parent + sep));
    await rm(tmp, { recursive: true });
    await assert.rejects(access(tmp), { code: 'ENOENT' });
  });
  await symlink(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  linked = true;
  const portable = (await readJSON(join(source, 'mcp.json'))).mcpServers['codex-swarm'];
  const legacy = (await readJSON(join(source, '.mcp.json'))).mcpServers['codex-swarm'];
  function launch(config = portable) {
    const c = client(config, alias, data);
    clients.push(c);
    return c;
  }
  const pool = [launch(), launch(legacy), launch(), launch(legacy)];
  let c = pool[0], swarm_id, other, progressBoard, base;
  const args = { title: '消息验收', workspace: tmp };
  const invoke = (tool, values = {}) => c.call(tool, { swarm_id, ...values });
  const status = () => invoke('swarm_status');
  const post = text => invoke('post_message', { from: 'coordinator', text });
  const authorPaths=['src/author.md','src/'+ 'long-directory/'.repeat(6)+'index.html','src/style.css'];
  const register = (name, role = 'worker', owns = [name + '.md']) => invoke('swarm_register', {
    name, role, thread_id: 'thread-' + name, owns, workspace: tmp,
  });

  await t.test('双清单、市场定位、带空格路径与原始 stdio', async () => {
    const root = await readJSON(join(source, 'plugin.json'));
    const overlay = await readJSON(join(source, '.codex-plugin/plugin.json'));
    assert.equal(root.name, 'codex-swarm');
    assert.equal(root.version, overlay.version);
    assert.deepEqual(root.extensions['com.openai'].interface, overlay.interface);
    assert.equal(overlay.mcpServers, './.mcp.json');
    await access(join(source, overlay.interface.logo));
    await access(join(source, overlay.skills, 'swarm/SKILL.md'));
    const marketplace = await readJSON(resolve(source, '.agents/plugins/marketplace.json'));
    assert.equal(resolve(source, marketplace.plugins[0].source.path), resolve(source));
    assert.equal(marketplace.name, 'swarm-local');
    assert.deepEqual(portable, { type: 'stdio', ...legacy });
    const expected = ['swarm_init','swarm_set_plan','swarm_register','swarm_update_member','swarm_status',
      'post_message','read_board','swarm_open_board','swarm_close','swarm_reopen','swarm_list','swarm_delete','swarm_board_data'];
    await Promise.all(pool.map(async proc => {
      const init = await proc.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      assert.equal(init.result.protocolVersion, '2025-11-25');
      assert.equal(init.result.serverInfo.version, root.version);
      proc.notify('notifications/initialized');
      assert.deepEqual((await proc.request('tools/list', {})).result.tools.map(tool => tool.name), expected);
      assert.equal((await proc.exchange(null, '{')).error.code, -32700);
      const ping = JSON.stringify({ jsonrpc: '2.0', id: 'after-blank', method: 'ping' });
      assert.deepEqual((await proc.exchange('after-blank', '\n \t\r\n' + ping)).result, {});
      assert.equal((await proc.request('missing/method', {})).error.code, -32601);
      await assert.rejects(proc.call('post_message', {}), /缺少参数/);
    }));
    assert.deepEqual(await c.call('swarm_list'), {boards:[],unavailable:[]});
    await assert.rejects(access(data), { code: 'ENOENT' });
  });

  await t.test('缺失、冲突的线程 ID 在初始化前返回错误', async () => {
    await assert.rejects(c.call('swarm_init', args), /缺少线程 ID/);
    await assert.rejects(c.call('swarm_init', { ...args, coordinator_thread_id: 'b' }, { threadId: 'a' }), /冲突/);
    await assert.rejects(c.call('swarm_init', args, { threadId: 'a', 'x-codex-turn-metadata': { thread_id: 'b' } }), /冲突/);
    await assert.rejects(c.call('swarm_init', args, { codex_thread_id: 'a', 'x-codex-turn-metadata': '{"thread_id":"b"}' }), /冲突/);
    await assert.rejects(c.call('swarm_init', args, { 'x-codex-turn-metadata': '{"turn_id":"turn-only"}' }), /缺少线程 ID/);
    await assert.rejects(access(data), { code: 'ENOENT' });
  });

  await t.test('原生线程 ID 别名和损坏元数据的显式兜底', () => {
    for (const key of ['openai/threadId', 'openai/thread_id', 'codexThreadId', 'codex_thread_id', 'threadId', 'thread_id']) {
      assert.equal(coordinatorId({ [key]: ' real-id ' }), 'real-id', key);
      assert.throws(() => coordinatorId({ [key]: 'real-id' }, 'different-id'), /冲突/);
    }
    assert.equal(coordinatorId({ thread: { id: 'nested' } }), 'nested');
    assert.equal(coordinatorId({ 'x-codex-turn-metadata': { thread_id: 'object-id' } }), 'object-id');
    assert.equal(coordinatorId({ 'x-codex-turn-metadata': '{bad json' }, 'fallback'), 'fallback');
    assert.throws(() => coordinatorId({ 'x-codex-turn-metadata': '{bad json' }), /缺少线程 ID/);
  });

  await t.test('四个进程冷启动共享一个看板，三种有效身份来源', async () => {
    const results = await Promise.all([
      c.call('swarm_init', args, { threadId: 'main-thread' }),
      pool[1].call('swarm_init', { ...args, title: '历史验收' }, { 'x-codex-turn-metadata': '{"thread_id":"nested-id"}' }),
      pool[2].call('swarm_init', { ...args, coordinator_thread_id: 'explicit-id' }),
      pool[3].call('swarm_open_board'),
    ]);
    assert.equal(new Set(results.map(r => new URL(r.dashboard_url).origin)).size, 1);
    [swarm_id, other, progressBoard] = results.map(r => r.swarm_id);
    base = new URL(results[0].dashboard_url).origin;
    const states = await Promise.all(results.slice(0, 3).map(r => c.call('swarm_status', { swarm_id: r.swarm_id })));
    assert.deepEqual(states.map(s => s.members[0].thread_id), ['main-thread','nested-id','explicit-id']);
    const record = await readJSON(join(data, 'dashboard.json'));
    assert.equal((await (await fetch(base + '/health')).json()).pid, record.pid);
    for (const file of [join(data, 'dashboard-lock.sqlite'), join(data, swarm_id, 'board.sqlite')]) {
      const db = openDatabase(file);
      try {
        assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
        assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      } finally { db.close(); }
    }
  });

  await t.test('全批登记、计划、提及顺序、过滤与短门铃', async () => {
    const plan = { goal: { title: '验收', line: '检查门铃' }, threads: [{ id: 'proof', title: '复核', goal: '检查消息', tasks: ['author','verifier'] }] };
    await invoke('swarm_set_plan', plan);
    await register('author','worker',authorPaths.join(', '));
    const early = await post('请@verifier，@author；@verifier @unknown @unknown');
    assert.deepEqual(early.unresolved_mentions, ['verifier','unknown']);
    assert.deepEqual(early.wake_targets.map(t => t.name), ['author']);
    await register('verifier', 'verifier');
    await register('retired');
    await invoke('swarm_update_member', { name: 'retired', state: 'killed' });
    await assert.rejects(register('author'), /UNIQUE/);
    await assert.rejects(register('all'), /保留/);
    await assert.rejects(invoke('swarm_register', { name: 'twin', thread_id: 'thread-author', role: 'worker', owns: '' }), /无效参数/);
    await assert.rejects(invoke('swarm_register', { name: 'twin', thread_id: 'thread-author', role: 'worker', owns: 'review' }), /UNIQUE/);
    const ticks = String.fromCharCode(96);
    const text = ['[done] @coordinator，@all（@verifier）@author @retired @whoops @later @whoops',
      'a@email.com first.last+tag@hidden.example', ticks + '@inline' + ticks,
      ticks.repeat(2) + '@double' + ticks.repeat(2), ticks.repeat(3) + 'js', '@fenced', ticks.repeat(3)].join('\n');
    const routed = await invoke('post_message', { from: 'author', text });
    assert.deepEqual(routed.unresolved_mentions, ['whoops','later']);
    assert.deepEqual(routed.wake_targets.map(t => t.name), ['coordinator','verifier']);
    for (const target of routed.wake_targets) {
      assert.equal(target.since, target.name === 'coordinator' ? early.seq : 0);
      assert.ok(target.doorbell_text.includes('#' + routed.seq));
      assert.ok(target.doorbell_text.includes(swarm_id));
      assert.ok(target.doorbell_text.includes('"reader":"' + target.name + '"'));
      assert.ok(!target.doorbell_text.includes('@whoops'));
    }
    const reverse = await invoke('post_message', { from: 'verifier', text: '@coordinator [done] '+'已完成复核。'.repeat(35) });
    assert.deepEqual(reverse.unresolved_mentions, []);
    assert.deepEqual(reverse.wake_targets.map(t => t.thread_id), ['main-thread']);
    const beside = await post('.@verifier，(@author) -@verifier');
    assert.deepEqual(beside.wake_targets.map(t => t.name), ['verifier', 'author']);
    assert.deepEqual((await status()).plan, plan);
    assert.equal((await invoke('read_board', { seqs: [2] })).messages[0].text, text);
  });

  await t.test('发帖后只推进连续已读游标', async () => {
    const onOther = (name, values) => c.call(name, { swarm_id: other, ...values });
    await onOther('swarm_register', { name: 'writer', thread_id: 'writer-id', role: 'worker', owns: 'notes' });
    await onOther('post_message', { from: 'writer', text: '前文' });
    await onOther('read_board', { reader: 'coordinator' });
    await onOther('post_message', { from: 'coordinator', text: '自己的消息' });
    assert.deepEqual((await onOther('read_board', { reader: 'coordinator' })).messages, []);
    const reply = await onOther('post_message', { from: 'writer', text: '@coordinator 有新消息' });
    assert.equal(reply.wake_targets[0].since, 2);
    await onOther('post_message', { from: 'coordinator', text: '尚未读到上一条' });
    assert.deepEqual((await onOther('read_board', { reader: 'coordinator' })).messages.map(m => m.seq), [3, 4]);
  });

  await t.test('已读总数包含自己的帖子、显式确认和跳读；续读仍从缺口开始', async () => {
    const call = (name,args={}) => c.call(name,{swarm_id:progressBoard,...args});
    const postAs = (from,text,ack_seqs) => call('post_message',{from,text,ack_seqs});
    const check = async (cursor,count) => {
      const m = (await call('swarm_status')).members[0];
      assert.deepEqual([m.last_read_seq,m.read_count],[cursor,count]);
    };
    await call('swarm_register',{name:'review',role:'verifier',thread_id:'progress-review',owns:'验收'});
    for (let seq=1;seq<=7;seq++) await postAs('review','验收记录 '+seq);
    await call('read_board',{reader:'coordinator',limit:6});
    await check(6,6);
    await assert.rejects(postAs('coordinator','无效的混合确认',[7,70]),/ack_seqs/);
    assert.equal((await call('swarm_status')).head,7);
    await check(6,6);
    assert.equal((await postAs('coordinator','已修复 #7，并完成复核。',[7,7])).seq,8);
    await check(8,8);
    for (let seq=9;seq<=31;seq++) await postAs('review','验收记录 '+seq);
    await call('read_board',{reader:'coordinator',limit:1});
    await check(9,9);
    await call('read_board',{seqs:[10,11]});
    await Promise.all(pool.slice(0,2).map(proc=>proc.call('read_board',{
      swarm_id:progressBoard,reader:'coordinator',seqs:[31,31,70]})));
    await check(9,10);
    const verifier=(await call('swarm_status')).members[1];
    assert.deepEqual([verifier.last_read_seq,verifier.read_count],[7,30]);
  });

  await t.test('旧板可只读统计自发帖，补齐已读缺口后合并编号', async () => {
    const {swarm_id:id}=await c.call('swarm_init',{...args,coordinator_thread_id:'old-progress'});
    const call=(name,params={})=>c.call(name,{swarm_id:id,...params});
    await call('swarm_register',{name:'worker',role:'worker',thread_id:'old-worker',owns:'检查'});
    await call('post_message',{from:'worker',text:'问题'});
    await call('post_message',{from:'coordinator',text:'请别人处理 #1'});
    await call('swarm_close',{summary:'旧版记录'});
    const file=join(data,id,'board.sqlite');
    const db=openDatabase(file);
    try { db.exec('BEGIN IMMEDIATE; DROP TABLE read_receipts; DROP INDEX messages_by_sender; COMMIT'); }
    finally { db.close(); }
    await call('read_board',{reader:'coordinator',seqs:[1]});
    const m=(await call('swarm_status')).members[0];
    assert.deepEqual([m.last_read_seq,m.read_count],[0,1]);
    const archived=openDatabase(file);
    try { assert.equal(archived.prepare("SELECT 1 FROM sqlite_schema WHERE name='read_receipts'").get(),undefined); }
    finally { archived.close(); }
    await call('swarm_reopen');
    await call('post_message',{from:'worker',text:'复核'});
    await call('read_board',{reader:'coordinator',seqs:[3]});
    const updated=await call('swarm_update_member',{name:'coordinator',state:'working',last_read_seq:1});
    assert.equal(updated.last_read_seq,3);
    assert.equal((await call('swarm_status')).members[0].read_count,3);
    await call('swarm_delete',{force:true});
  });

  await t.test('广播保留发送时的成员，兼容没有名单的旧库和零接收人', async () => {
    const history = async since => (await (await fetch(base+'/api/swarms/'+other+'?since='+since)).json()).messages;
    // An old writer posted #5 before the optional broadcasts table existed.
    const db=openDatabase(join(data,other,'board.sqlite'));
    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('INSERT INTO messages VALUES(?,?,?,?,?)').run(5,'coordinator','@all 旧广播','main',new Date().toISOString());
      db.exec('COMMIT');
    } finally { db.close(); }
    assert.equal(Object.hasOwn((await history(4))[0],'broadcast_recipients'),false);
    const broadcast=()=>c.call('post_message',{swarm_id:other,from:'coordinator',text:'@all 广播'});
    assert.deepEqual((await broadcast()).wake_targets.map(t=>t.name),['writer']);
    await c.call('swarm_update_member',{swarm_id:other,name:'writer',state:'killed'});
    assert.deepEqual((await broadcast()).wake_targets,[]);
    await c.call('swarm_register',{swarm_id:other,name:'newcomer',role:'worker',thread_id:'newcomer-id',owns:'review'});
    assert.deepEqual((await history(4)).map(m=>m.broadcast_recipients),[undefined,['writer'],[]]);
  });

  await t.test('并发写入、无缺号无丢失、分页与持久化游标', async () => {
    const start = (await status()).head, count = 120;
    const writes = await Promise.all(Array.from({ length: count }, (_, i) =>
      pool[i % pool.length].call('post_message', { swarm_id, from: 'author', text: '并发-' + i, channel: 'build' })));
    assert.deepEqual(writes.map(r => r.seq).sort((a,b) => a-b), Array.from({ length: count }, (_, i) => start + i + 1));
    const all = (await invoke('read_board', { since: 0, limit: count + start })).messages;
    assert.deepEqual(all.map(m => m.seq), Array.from({ length: count + start }, (_, i) => i + 1));
    assert.deepEqual(new Set(all.slice(start).map(m => m.text)), new Set(Array.from({ length: count }, (_, i) => '并发-' + i)));
    assert.ok(all.slice(start).every(m => m.channel === 'build'));
    const exact = await invoke('read_board', { reader: 'verifier', seqs: [7,5,7,10000] });
    assert.deepEqual(exact.messages.map(m => m.seq), [5,7]);
    const cursorOf = async () => (await status()).members.find(m => m.name === 'verifier').last_read_seq;
    assert.equal(await cursorOf(), 0);
    assert.equal((await invoke('read_board', { reader: 'verifier' })).messages.length, 20);
    assert.equal(await cursorOf(), 20);
    await invoke('read_board', { reader: 'verifier', since: 50, limit: 2 });
    assert.equal(await cursorOf(), 20);
    await c.stop(); c = launch();
    assert.equal(await cursorOf(), 20);
    assert.deepEqual((await invoke('read_board', { reader: 'verifier', limit: 2 })).messages.map(m => m.seq), [21,22]);
    const target = (await post('@verifier')).wake_targets[0];
    assert.equal(target.since, 22);
  });

  await t.test('截图白名单、历史、分页 API 与恢复看板', async () => {
    const shot = join(tmp, '截图 one.png'), otherFile = join(tmp, '普通文件.png');
    await writeFile(shot, png); await writeFile(otherFile, 'plain text');
    const before = (await status()).head;
    await assert.rejects(post('Screenshot: relative.png | 无效'), /绝对路径/);
    assert.equal((await status()).head, before);
    const result = await post('截图\nScreenshot: ' + shot + ' | 首页\nScreenshot: ' + otherFile + ' | 格式校验');
    const list = await (await fetch(base + '/api/swarms')).json();
    assert.equal(list.length, 3);
    const api = base + '/api/swarms/' + swarm_id;
    const b = await (await fetch(api + '?since=' + before)).json();
    assert.deepEqual(b.messages.map(m => m.seq), [result.seq]);
    assert.equal(b.screenshots[0].caption, '首页');
    assert.equal(Object.hasOwn(b.screenshots[0], 'path'), false);
    const image = await fetch(api + '/images/1');
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    for (const path of [api + '/images/2', api + '/images/99', base + '/api/swarms/' + other + '/images/1',
      api + '/images/%2e%2e%2fboard.sqlite', api + '/images/1?path=' + encodeURIComponent(otherFile)]) {
      assert.ok((await fetch(path)).status >= 400, path);
    }
    const previous = await readJSON(join(data, 'dashboard.json'));
    await stopDashboard(data);
    const opened = await Promise.all(pool.slice(1).map(proc => proc.call('swarm_open_board', { swarm_id })));
    assert.equal(new Set(opened.map(r => r.dashboard_url)).size, 1);
    base = new URL(opened[0].dashboard_url).origin;
    assert.notEqual((await (await fetch(base + '/health')).json()).pid, previous.pid);
    for (const path of ['/', '/board.js', '/board.css']) assert.equal((await fetch(base + path)).status, 200);
  });

  await t.test('封存只读，保留状态与总结', async () => {
    await invoke('swarm_update_member', { name: 'author', state: 'done' });
    await invoke('swarm_close', { summary: '复核通过' });
    await assert.rejects(post('late'), /只读/);
    await assert.rejects(invoke('swarm_update_member', { name: 'author', state: 'working' }), /只读/);
    const before = await status();
    assert.equal(before.status, 'completed');
    assert.equal(before.summary, '复核通过');
    await invoke('read_board', { reader: 'verifier' });
    assert.deepEqual(await status(), before);
    assert.equal((await (await fetch(base + '/api/swarms/' + swarm_id)).json()).status, 'completed');
  });

  await t.test('单个缺失或损坏的数据库不影响正常历史', async () => {
    await mkdir(join(data, missingBoard));
    await mkdir(join(data, damagedBoard));
    await writeFile(join(data, damagedBoard, 'board.sqlite'), 'not a sqlite database');
    const response = await fetch(base + '/api/swarms');
    assert.equal(response.status, 200);
    const healthy = await response.json();
    assert.equal(healthy.length, 3);
    assert.ok(healthy.some(board => board.swarm_id === swarm_id));
    const history = await (await fetch(base + '/api/swarms?include=unavailable')).json();
    assert.deepEqual(history.boards, healthy);
    assert.deepEqual(new Set(history.unavailable), new Set([missingBoard, damagedBoard]));
    assert.equal((await fetch(base + '/api/swarms/' + swarm_id)).status, 200);
  });

  await exerciseHistory(t, {c, peer:pool[1], swarm_id, data, tmp, base, missingBoard, damagedBoard});

  let panelPage;
  await t.test('可固定的聊天入口、UI 资源及只读面板调用', async () => {
    const catalog = (await c.request('tools/list')).result.tools;
    const open = catalog.find(t => t.name === 'swarm_open_board');
    assert.equal(open.title, 'Swarm 看板');
    assert.deepEqual(open._meta['openai/ui'].entrypoints, [{ type: 'thread' }]);
    assert.deepEqual(catalog.find(t => t.name === 'swarm_board_data')._meta.ui.visibility, ['app']);
    assert.ok((await c.call(open.name, {})).dashboard_url);
    const uri = open._meta.ui.resourceUri;
    assert.ok((await c.request('resources/list')).result.resources.some(item => item.uri === uri));
    const [resource] = (await c.request('resources/read', { uri })).result.contents;
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    panelPage = resource.text;
    const alias = 'ui://codex-swarm/board-v1.html';
    const old = (await c.request('resources/read', {uri:alias})).result.contents[0];
    assert.equal(old.uri, alias);
    assert.equal(old.text, panelPage);
    assert.deepEqual(catalog.find(t => t.name==='swarm_delete')._meta.ui.visibility, ['app','model']);
    assert.equal((await c.request('resources/read', { uri: 'ui://unknown' })).error.code, -32002);
    assert.ok((await c.call('swarm_board_data', {})).boards.some(b => b.swarm_id === swarm_id));
    assert.equal((await c.call('swarm_board_data', { swarm_id })).status, 'completed');
    const image = await c.request('tools/call', { name: 'swarm_board_data', arguments: { swarm_id, image_id: 1 } });
    assert.deepEqual(image.result.content[0], { type: 'image', mimeType: 'image/png', data: png.toString('base64') });
    await assert.rejects(c.call('swarm_board_data', { swarm_id, image_id: 999 }), /不可用/);
  });

  await t.test('浏览器页面交互', { skip: !process.env.SWARM_TEST_PLAYWRIGHT }, async browserTest => {
    const { chromium } = await import(pathToFileURL(process.env.SWARM_TEST_PLAYWRIGHT));
    const context = await chromium.launchPersistentContext(join(tmp, 'browser'), {
      executablePath: process.env.SWARM_TEST_BROWSER, headless: true,
    });
    try {
      const page = await context.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(base + '/?swarm=' + progressBoard);
      await page.locator('[data-page=people]').click();
      const progressCard=page.locator('#roster .person').filter({hasText:'@coordinator'});
      await progressCard.getByText('已读 10 / 31 条',{exact:true}).waitFor();
      assert.equal(await progressCard.locator('.unread').textContent(),'21 条未读');
      assert.ok(Math.abs(parseFloat(await progressCard.locator('.bar i').evaluate(n=>n.style.width))-1000/31)<0.01);
      if (process.env.SWARM_TEST_PREVIEW) await progressCard.screenshot({path:join(parent,'read-progress-preview.png')});
      const next=await c.call('read_board',{swarm_id:progressBoard,reader:'coordinator',limit:1});
      assert.equal(next.messages[0].seq,10);
      await progressCard.getByText('已读 11 / 31 条',{exact:true}).waitFor();
      await page.goto(base + '/?swarm=' + swarm_id);
      await page.getByRole('heading', { name: '消息验收' }).waitFor();
      await page.locator('.board-brand img').evaluate(img => img.decode());
      assert.equal(await page.locator('.board-brand img').evaluate(img => img.naturalWidth), 256);
      await page.locator('#notice').filter({ hasText: damagedBoard }).waitFor();
      await page.emulateMedia({ colorScheme: 'dark' });
      assert.equal(await page.locator('body').evaluate(n => getComputedStyle(n).backgroundColor), 'rgb(22, 24, 28)');
      await page.locator('#progress-label').click();
      assert.match(await page.locator('#tasks').innerText(), /author/);
      await page.locator('#groups summary').click();
      await page.locator('#groups button').first().click();
      assert.equal(await page.locator('#filter').inputValue(), 'author');
      await page.locator('#filter').selectOption('');
      await page.locator('#search').fill('@email.com');
      assert.equal(await page.locator('#messages article').count(), 1);
      await page.locator('#m2 .more').click();
      assert.equal(await page.locator('#m2 .more').getAttribute('aria-expanded'), 'true');
      await page.locator('#search').fill('');
      await page.locator('[data-page=people]').click();
      const authorCard=page.locator('#roster .person').filter({has:page.getByText('@author',{exact:true})});
      assert.deepEqual(await authorCard.locator('.owns span').allTextContents(),authorPaths);
      const bottoms=await page.locator('#roster .person-preview').evaluateAll(links=>links
        .filter(link=>link.closest('article').offsetTop===links[0].closest('article').offsetTop)
        .map(link=>Math.round(link.getBoundingClientRect().bottom)));
      assert.ok(bottoms.length>=2 && new Set(bottoms).size===1);
      await page.locator('#people-search').fill('verifier.md');
      assert.equal(await page.locator('#roster .person').count(), 1);
      assert.ok(await page.locator('#roster .desc').evaluate(n=>n.scrollHeight>n.clientHeight &&
        n.clientHeight===2*parseFloat(getComputedStyle(n).lineHeight)));
      await page.getByRole('link',{name:'查看原文 #3（@verifier）'}).click();
      assert.match(page.url(), /#m3$/);
      await page.locator('[data-page=relations]').click();
      await page.setViewportSize({width:390,height:844});
      const rail = await page.locator('#timeline').boundingBox();
      await page.mouse.move(rail.x + rail.width - 6, rail.y + rail.height / 2);
      await page.mouse.down();
      await page.mouse.move(rail.x + 2, rail.y + rail.height / 2, {steps:8});
      await page.mouse.up();
      assert.equal(await page.locator('#graph-event .seq').textContent(), '#1');
      await exercisePlayback(page);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await page.locator('.map .edge').count() > 0);
      assert.equal(await page.locator('.map').getByRole('button', {name:'@fenced',exact:true}).count(), 0);
      await page.locator('.map').getByRole('button', {name:'@verifier',exact:true}).click();
      await page.locator('#graph-detail .seq').first().click();
      assert.equal(await page.locator('#feed').isVisible(), true);
      assert.equal(await page.locator('#m2 mark').allTextContents().then(parts => parts.includes('@fenced')), false);
      assert.equal(await page.locator('#m4 mark').allTextContents().then(parts => parts.includes('@verifier')), true);
      await page.locator('#filter').selectOption('verifier');
      assert.equal(await page.locator('#messages article').count(), 1);
      await page.locator('#messages .seq').first().click();
      assert.match(page.url(), /#m3$/);
      await exerciseShotFilter(page);
      await page.locator('#history').selectOption(other);
      await page.getByRole('heading', { name: '历史验收' }).waitFor();
      await page.locator('[data-page=relations]').click();
      await page.locator('[data-mode=members]').click();
      assert.equal(await page.locator('.map .target').count(),0); // Empty snapshot at #7.
      await page.locator('#previous').click();
      assert.equal(await page.locator('.map .target').getAttribute('aria-label'),'@writer');
      await page.locator('#previous').click();
      assert.match(await page.locator('#graph-event').innerText(),/@all.*未记录广播名单/s);
      assert.equal(await page.locator('.map .edge').count(),0);
      await page.setViewportSize({ width: 390, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      // Render the resource in a sandbox. All data comes through the real stdio tool.
      await page.goto('about:blank');
      const deletes = [];
      await page.exposeFunction('swarmTestCall', async params => {
        if (params.name === 'swarm_delete') deletes.push(params.arguments);
        return (await c.request('tools/call', params)).result;
      });
      await page.evaluate(({ html, id }) => {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        window.addEventListener('message', async event => {
          if (event.source !== frame.contentWindow) return;
          const { method, id: rpcId, params } = event.data;
          const send = packet => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...packet }, '*');
          if (method === 'ui/initialize') send({ id: rpcId, result: { protocolVersion: '2026-01-26' } });
          if (method === 'ui/notifications/initialized') send({ method: 'ui/notifications/tool-input', params: { arguments: { swarm_id: id } } });
          if (method === 'tools/call') send({ id: rpcId, result: await window.swarmTestCall(params) });
        });
        frame.srcdoc = html;
        document.body.append(frame);
      }, { html: panelPage, id: swarm_id });
      const tab = page.frameLocator('iframe');
      await tab.getByRole('heading', { name: '消息验收' }).waitFor();
      await tab.locator('.board-brand img').evaluate(img => img.decode());
      assert.equal(await tab.locator('.board-brand img').evaluate(img => img.naturalWidth), 256);
      await tab.locator('[data-page=relations]').click();
      await tab.locator('svg.map').waitFor();
      await page.emulateMedia({reducedMotion:'reduce'});
      await exercisePlayback(tab);
      assert.equal(await tab.locator('.edge-flow').first().evaluate(n => getComputedStyle(n).animationName), 'none');
      assert.equal(await tab.locator('body').evaluate(n => getComputedStyle(n).backgroundColor), 'rgb(22, 24, 28)');
      assert.ok(await tab.locator('html').evaluate(n => n.scrollWidth <= innerWidth));
      await tab.locator('#graph-event .seq').click();
      assert.equal(await tab.locator('#m2.focused').isVisible(), true);
      await tab.locator('[data-page=people]').click();
      const boardState=await status(), coordinator=boardState.members[0];
      await tab.getByText('已读 '+coordinator.read_count+' / '+boardState.head+' 条',{exact:true}).first().waitFor();
      const longChip=tab.getByText(authorPaths[1],{exact:true}).filter({visible:true});
      assert.ok(await longChip.evaluate(n=>n.clientHeight>parseFloat(getComputedStyle(n).lineHeight) &&
        n.getBoundingClientRect().bottom<=n.closest('.person').querySelector('.cursor-line').getBoundingClientRect().top));
      assert.ok((await tab.locator('.person .avatar').first().evaluate(n => getComputedStyle(n,'::after').backgroundImage)).includes('data:image/png;base64'));
      await tab.locator('[data-page=feed]').click();
      await exerciseShotFilter(tab);
      await tab.locator('#history').selectOption(other);
      await tab.getByRole('heading', { name: '历史验收' }).waitFor();
      await exerciseHistoryUI({page,tab,c,base,tmp,deletes,swarm_id});
      await browserTest.test('任务组在全员完成后实时亮绿', async () => {
        const {swarm_id:id} = await c.call('swarm_init', {title:'分组验收',workspace:tmp,coordinator_thread_id:'group-test'});
        const call = (name,args) => c.call(name,{swarm_id:id,...args});
        const plan = {goal:{title:'分组进度',line:'核对多人协作'},threads:[{id:'room',title:'起居与厨房',goal:'建模和复核',tasks:[]}]};
        await call('swarm_set_plan',plan);
        for (const [name,role] of [['living','worker'],['review','verifier']]) {
          await call('swarm_register',{name,role,thread_id:'group-'+name,owns:name});
        }
        plan.threads[0].tasks=['living','review'];
        await call('swarm_set_plan',plan);
        assert.deepEqual((await call('swarm_status',{})).plan,plan);
        await call('swarm_update_member',{name:'living',state:'done'});
        await page.goto(base+'/?swarm='+id);
        await page.getByRole('heading',{name:'分组验收'}).waitFor();
        await page.locator('[data-page=relations]').click();
        const map=page.locator('.map'), group=map.getByRole('button',{name:'起居与厨房',exact:true});
        await group.locator('.node-status[data-state=working]').waitFor();
        assert.equal(await group.locator('progress').getAttribute('aria-label'),'已完成 1 / 2');
        assert.equal(await map.getByRole('button',{name:'其他成员'}).count(),0);
        await call('swarm_update_member',{name:'review',state:'done'});
        const dot=group.locator('.node-status[data-state=done]');
        await dot.waitFor();
        assert.equal(await group.locator('progress').getAttribute('aria-label'),'已完成 2 / 2');
        const color=n=>getComputedStyle(n).backgroundColor;
        assert.equal(await dot.evaluate(color),await page.locator('.graph-legend .dot.done').evaluate(color));
      });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
});
