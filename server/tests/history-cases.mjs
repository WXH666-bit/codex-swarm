import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, link, mkdir, readFile, rename, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';

const make = async (c, workspace, title='历史清理验收') =>
  (await c.call('swarm_init', {workspace,title,coordinator_thread_id:randomUUID()})).swarm_id;
const close = (c,id) => c.call('swarm_close', {swarm_id:id,summary:'通过'});
const remove = (c,id,force=false) => c.call('swarm_delete', {swarm_id:id,force});
const missing = path => assert.rejects(access(path),{code:'ENOENT'});

export async function exerciseHistory(t,{c,peer,swarm_id,data,tmp,base,missingBoard,damagedBoard}) {
  await t.test('复开保留记录与游标，重复复开和旧板精确引用', async () => {
    const args = {swarm_id};
    const before = await c.call('swarm_status',args);
    const historical = await c.call('read_board',{...args,seqs:[2,3]});
    const getShots = async () => (await (await fetch(base+'/api/swarms/'+swarm_id)).json()).screenshots;
    const shots = await getShots();
    const opened = await c.call('swarm_reopen',{...args,reason:'调整手感'});
    assert.deepEqual(opened,{...args,reopened:true,status:'running',reason:'调整手感'});
    assert.equal((await c.call('swarm_reopen',args)).reopened,false);
    assert.deepEqual(await c.call('swarm_status',args),{...before,status:'running'});
    assert.deepEqual(await getShots(),shots);
    const child = await make(c,tmp);
    assert.deepEqual(await peer.call('read_board',{...args,seqs:[2,3]}),historical);
    assert.deepEqual((await c.call('swarm_status',args)).members,before.members);
    await assert.rejects(c.call('post_message',{...args,from:'retired',text:'迟到'}),/终止/);
    assert.equal((await c.call('post_message',{...args,from:'coordinator',text:'继续验收'})).seq,before.head+1);
    await close(c,swarm_id);
    await assert.rejects(c.call('post_message',{...args,from:'author',text:'late'}),/只读/);
    assert.deepEqual(await peer.call('read_board',{...args,seqs:[2,3]}),{...historical,head:before.head+1});
    await remove(c,child,true);
    await assert.rejects(c.call('swarm_reopen',{swarm_id:randomUUID()}),/找不到/);
  });

  await t.test('目录和状态精确匹配，URL 和面板筛选，损坏库不可强删',async()=>{
    const project='C:/Archive/Same', id=await make(c,project);
    const nested=await make(c,project+'/nested'), sibling=await make(c,'D:/Archive/Same');
    await close(c,id);
    const filter='c:\\ARCHIVE\\same\\';
    const {boards,unavailable}=await c.call('swarm_list',{workspace:filter,status:'completed'});
    assert.equal(boards.length,1);
    assert.deepEqual(boards[0],{swarm_id:id,title:'历史清理验收',workspace:project,status:'completed',
      created:boards[0].created,head:0,member_count:1});
    assert.deepEqual(new Set(unavailable),new Set([missingBoard,damagedBoard]));
    assert.deepEqual((await c.call('swarm_list',{workspace:filter,status:'running'})).boards,[]);
    assert.deepEqual(await (await fetch(base+'/api/swarms?workspace='+encodeURIComponent(filter))).json(),boards);
    assert.deepEqual((await c.call('swarm_board_data',{workspace:filter})).boards,boards);
    const url=new URL((await c.call('swarm_open_board',{workspace:filter,swarm_id:id})).dashboard_url);
    assert.equal(url.searchParams.get('workspace'),filter);
    await assert.rejects(c.call('swarm_open_board',{workspace:project,swarm_id:sibling}),/不属于/);
    for (const bad of [missingBoard,damagedBoard]) {
      await assert.rejects(remove(c,bad,true));
      await access(join(data,bad));
    }
    for (const board of [id,nested,sibling]) await remove(c,board,true);
  });

  await t.test('删除边界、原图保留与中断续删',async()=>{
    const id=await make(c,tmp), dir=join(data,id), pending=join(data,'.deleting-'+id);
    const picture=join(tmp,'截图 one.png'), original=await readFile(picture);
    await c.call('post_message',{swarm_id:id,from:'coordinator',text:'Screenshot: '+picture+' | 原图'});
    await assert.rejects(remove(c,id),/正在运行/);
    await assert.rejects(c.call('swarm_delete',{swarm_id:id,force:'true'}),/无效参数/);
    for (const bad of ['..',id+'/../'+id,'',randomUUID()]) await assert.rejects(remove(c,bad,true));
    const foreign=join(dir,'project.txt');
    await writeFile(foreign,'keep');
    await assert.rejects(remove(c,id,true),/非插件文件/);
    assert.equal(await readFile(foreign,'utf8'),'keep'); await unlink(foreign);
    const pointer=randomUUID(), junction=join(data,pointer);
    await symlink(dir,junction,process.platform==='win32'?'junction':'dir');
    try {await assert.rejects(remove(c,pointer,true),/链接/);}
    finally {await unlink(junction);}
    const sidecar=join(dir,'board.sqlite-journal');
    await link(picture,sidecar);
    try {await assert.rejects(remove(c,id,true),/链接/);}
    finally {await unlink(sidecar);}
    await mkdir(pending);
    await assert.rejects(remove(c,id,true),/冲突/);
    await rmdir(pending);
    await close(c,id);
    await rename(dir,pending);
    assert.ok(!(await c.call('swarm_list')).boards.some(b=>b.swarm_id===id));
    assert.equal((await remove(c,id)).deleted,true);
    await missing(pending);
    const partial=join(data,'.deleting-'+id);
    await mkdir(partial); await writeFile(join(partial,'board.sqlite-shm'),'partial');
    await remove(c,id); await missing(partial);
    assert.deepEqual(await readFile(picture),original);
    await assert.rejects(remove(c,id),/找不到/);
  });

  await t.test('Windows 文件占用时保留文件，释放后按原 ID 重试',{skip:process.platform!=='win32'},async()=>{
    const id=await make(c,tmp); await close(c,id);
    const file=join(data,id,'board.sqlite');
    const script="$f=[IO.File]::Open($env:SWARM_LOCK_TEST,'Open','Read','ReadWrite'); [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null; $f.Dispose()";
    const locker=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      env:{...process.env,SWARM_LOCK_TEST:file},windowsHide:true,stdio:['pipe','pipe','inherit']});
    const exited=once(locker,'exit');
    try {
      const [ready]=await Promise.race([once(locker.stdout,'data'),exited.then(()=>{throw Error('锁文件失败');})]);
      assert.match(ready.toString(),/locked/);
      await assert.rejects(remove(c,id),/占用/);
    } finally { locker.stdin.end('\n'); await exited; }
    await remove(c,id); await missing(join(data,id));
  });

  await t.test('独立 MCP 进程并发复开、发帖和删除',async()=>{
    const id=await make(c,tmp); await close(c,id);
    const [opened,deleted]=await Promise.allSettled([c.call('swarm_reopen',{swarm_id:id}),remove(peer,id)]);
    assert.equal([opened,deleted].filter(r=>r.status==='fulfilled').length,1);
    if (opened.status==='fulfilled') {
      assert.match(deleted.reason.message,/正在运行/);
      await remove(c,id,true);
    } else assert.match(opened.reason.message,/找不到/);
    const active=await make(c,tmp);
    const [post]=await Promise.allSettled([peer.call('post_message',{swarm_id:active,from:'coordinator',text:'并发写入'}),remove(c,active,true)]);
    if (post.status==='rejected') assert.match(post.reason.message,/找不到/);
    else assert.equal(post.value.seq,1);
    await missing(join(data,active));
  });

  await t.test('HTTP 删除仅接受同源明确请求且复核运行状态',async()=>{
    const id=await make(c,tmp);
    const del=(headers,query='')=>new Promise((res,rej)=>{
      const req=request(base+'/api/swarms/'+id+query,{method:'DELETE',headers,setHost:false},r=>{r.resume();res(r.statusCode);});
      req.on('error',rej);req.end();
    });
    const headers={Host:new URL(base).host,Origin:base,'X-Codex-Swarm':'1'};
    for (const [key,bad] of Object.entries({Host:'other.invalid',Origin:'http://other.invalid','X-Codex-Swarm':'0'})) {
      const absent={...headers};delete absent[key];
      assert.equal(await del(absent),403);
      assert.equal(await del({...headers,[key]:bad}),403);
    }
    assert.equal(await del(headers),409);
    assert.equal(await del(headers,'?force=0'),400);
    assert.equal(await del(headers,'?force=1'),200);
    assert.equal(await del(headers),404);
  });
}

export async function exerciseHistoryUI({page,tab,c,base,tmp,deletes,swarm_id}) {
  const workspace=join(tmp,'UI history'), a=await make(c,workspace,'保留的记录'), b=await make(c,workspace,'将删除的记录');
  const other=await make(c,join(tmp,'nested','UI history'),'同名目录');
  await close(c,b);
  const hostInput = (args) => page.evaluate(args=>{
    document.querySelector('iframe').contentWindow.postMessage({jsonrpc:'2.0', method:'ui/notifications/tool-input',params:{arguments:args}},'*');
  },args);
  await hostInput({workspace,swarm_id:b});
  await tab.getByRole('heading',{name:'将删除的记录'}).waitFor();
  assert.equal(await tab.locator('#workspace').inputValue(),workspace);
  assert.equal(await tab.locator('#history option').count(),2);
  assert.equal(await tab.locator('#workspace option').filter({hasText:'UI history'}).count(),2);
  await tab.locator('#delete-board').click();
  await tab.locator('#delete-cancel').click();
  assert.equal(deletes.length,0);
  await tab.locator('#delete-board').click();
  await c.call('swarm_reopen',{swarm_id:b});
  await tab.locator('#status').filter({hasText:'实时'}).waitFor();
  await tab.locator('#summary').filter({hasText:'上次验收总结'}).waitFor();
  await tab.locator('#delete-confirm').click();
  await tab.locator('#delete-error').filter({hasText:'正在运行'}).waitFor();
  assert.deepEqual(deletes,[{swarm_id:b,force:false}]);
  await tab.getByRole('button',{name:'确认强制删除运行中记录'}).click();
  await tab.getByRole('heading',{name:'保留的记录'}).waitFor();
  assert.deepEqual(deletes.at(-1),{swarm_id:b,force:true});
  const web=await page.context().newPage();
  try {
    await web.setViewportSize({width:390,height:844});
    await web.goto(base+'/?workspace='+encodeURIComponent(workspace));
    await web.getByRole('heading',{name:'保留的记录'}).waitFor();
    await web.locator('#delete-board').click();
    assert.equal(await web.locator('#delete-id').innerText(),a);
    assert.ok(await web.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await web.locator('#delete-confirm').click();
    for (const surface of [web,tab]) {
      await surface.getByRole('heading',{name:'等待创建 Swarm'}).waitFor();
      assert.equal(await surface.locator('#workspace').inputValue(),workspace);
      assert.ok(await surface.locator('#delete-board').isDisabled());
    }
    assert.ok(await tab.locator('html').evaluate(root=>root.scrollWidth<=root.clientWidth));
    await tab.locator('#workspace').selectOption('');
    await tab.locator('#history').selectOption(swarm_id);
    await tab.getByRole('heading',{name:'消息验收'}).waitFor();
  } finally {await web.close();}
  await remove(c,other,true);
}
