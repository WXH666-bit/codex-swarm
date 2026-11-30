export function mountBoard(api, prose, tokens, createRelations) {
  const $ = id => document.getElementById(id);
  function el(tag, value, css) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (css) node.className = css;
    return node;
  }
  const empty = value => el('p',value,'quiet');
  const states = {working:'进行中', waiting:'等待中', done:'已完成', killed:'已终止'};
  const responsibilities = m => [m.owns].flat().filter(Boolean).join(' · ');
  const messages = [], latestByName = new Map(), expanded = new Set();
  const targetCache = new WeakMap();
  let selected = api.initialSwarm, board, revision = 0, cursor = 0;
  let workspace = api.initialWorkspace || '', deleteTarget;
  let page = 'overview', dataSignature, historySignature, shotSignature, pendingJump = 0;

  function avatar(name) {
    let hash = 0;
    for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    const image = el('span',undefined,'avatar ' + (name === 'coordinator' ? 'captain-bot' : 'tone' + hash % 5));
    image.setAttribute('aria-hidden','true');
    return image;
  }
  function mentions(m) {
    if (!targetCache.has(m)) targetCache.set(m,[...new Set(Array.from(tokens(prose(m.text)),match=>match[1]).filter(Boolean))]);
    return targetCache.get(m);
  }
  function ref(seq) {
    const link = el('a','#' + seq,'seq');
    link.href = '#m' + seq;
    link.onclick = e => {
      e.preventDefault();
      if (api.remember && location.hash !== link.hash) history.pushState(null,'',link.hash);
      reveal(Number(seq));
    };
    return link;
  }
  const relations = createRelations({$,el,avatar,ref,mentions,prose,tokens,getBoard:()=>board,getMessages:()=>messages});
  function show(name) {
    if (page === 'relations' && name !== page) relations.stop();
    page = name;
    for (const button of document.querySelectorAll('[data-page]')) {
      const active = button.dataset.page === name;
      $(button.dataset.page).hidden = !active;
      if (active) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    if (name === 'relations') relations.draw();
  }
  function go(name) {
    if (api.remember && location.hash) history.replaceState(null,'',location.pathname+location.search);
    show(name);
    window.scrollTo(0,0);
  }
  for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => go(b.dataset.page);
  function memberFeed(name) {
    $('search').value = '';
    $('filter').value = name;
    drawFeed();
    go('feed');
  }
  function taskRows(tasks) {
    const rows = el('div',undefined,'task-list');
    for (const name of tasks) {
      const member = board?.members.find(m => m.name === name);
      const row = el('div',undefined,'task-row');
      const button = el('button','@'+name);
      button.disabled = !member;
      button.onclick = () => memberFeed(name);
      row.append(button,el('span',states[member?.state] ?? '待登记','state '+(member?.state ?? '')));
      rows.append(row);
    }
    if (!tasks.length) rows.append(empty('暂无任务'));
    return rows;
  }
  function drawOverview() {
    const plan = board?.plan, members = board?.members ?? [], groups = plan?.threads ?? [];
    const done = new Set(members.filter(m=>m.state==='done').map(m=>m.name));
    const tasks = groups.flatMap(g=>g.tasks);
    const completed = names => names.filter(n=>done.has(n)).length;
    $('goal').textContent = plan?.goal.title ?? (board ? '尚未登记计划' : '等待创建 Swarm');
    $('goal-line').textContent = plan?.goal.line ?? '';
    $('summary').textContent = board?.summary && board.status === 'running' ? '上次验收总结 · ' + board.summary : board?.summary ?? '';
    $('progress-label').replaceChildren(el('span',tasks.length && tasks.length===completed(tasks) ? '✓' : '◷','check'),el('strong',completed(tasks)+' / '+tasks.length),' 项任务已完成');
    $('tasks').replaceChildren(taskRows(tasks));
    const open = new Set(Array.from($('groups').querySelectorAll('details[open]'),d=>d.dataset.group));
    $('groups').replaceChildren(...groups.map((g,i)=>{
      const group = el('details',undefined,'card group'), summary = el('summary');
      group.dataset.group = String(i); group.open = open.has(String(i));
      const count = completed(g.tasks), ratio = el('span',undefined,'ratio'), meter = el('progress');
      meter.max = Math.max(1,g.tasks.length); meter.value = count;
      ratio.append(meter,count+' / '+g.tasks.length);
      summary.append(ratio,el('strong',g.title,'dot'+(count && count===g.tasks.length ? ' done' : '')),el('span',g.goal,'desc'));
      group.append(summary,taskRows(g.tasks)); return group;
    }));
    if (!groups.length) $('groups').append(empty('暂无分组'));
    const team = $('team'); team.replaceChildren();
    const leader = members.find(m=>m.role==='coordinator');
    if (leader) {
      const card = el('button',undefined,'card captain'), copy = el('span');
      copy.append(el('strong','Coordinator'),el('span',latestByName.get(leader.name)?.text.split('\n')[0].slice(0,105) || '协作负责人','caption'));
      card.append(avatar(leader.name),copy); card.onclick = () => memberFeed(leader.name); team.append(card);
    }
    const crew = el('div',undefined,'crew');
    for (const m of members.filter(m=>m!==leader)) {
      const button = el('button'); button.append(avatar(m.name),el('span','@'+m.name));
      button.onclick = () => memberFeed(m.name); crew.append(button);
    }
    if (!members.length) team.append(empty('暂无成员'));
    team.append(crew);
  }
  function drawPeople() {
    const query = $('people-search').value.trim().toLowerCase();
    const box = $('roster'); box.replaceChildren();
    const members = (board?.members ?? []).filter(m=>[m.name,m.role,responsibilities(m)].join(' ').toLowerCase().includes(query));
    for (const m of members) {
      const item = el('div',undefined,'person'), content = el('div',undefined,'content'), head = el('div',undefined,'member-head');
      head.append(el('strong','@'+m.name),el('span',responsibilities(m) || m.role,'role'),el('span',states[m.state] ?? m.state,'keys'));
      const last = latestByName.get(m.name);
      content.append(head);
      if (last) {
        const excerpt = el('button','#'+last.seq+' · '+last.text,'desc');
        excerpt.title = '查看最近发言 #'+last.seq;
        excerpt.onclick = () => ref(last.seq).click();
        content.append(excerpt);
      } else content.append(el('span','暂无发言','caption'));
      item.append(avatar(m.name),content); box.append(item);
    }
    if (!members.length) box.append(empty('没有匹配的成员'));
  }
  function article(m) {
    const item = el('article',undefined,'message');
    item.id = 'm'+m.seq;
    const content = el('div',undefined,'content'), meta = el('div',undefined,'meta');
    const targets = mentions(m);
    meta.append(el('strong','@'+m.from));
    if (targets.length) meta.append(el('span','→ '+targets.map(n=>'@'+n).join('、'),'role'));
    if (m.channel && m.channel !== 'main') meta.append(el('span','#'+m.channel,'role'));
    const keys = el('span',undefined,'keys'), stamp = new Date(m.timestamp);
    keys.append(ref(m.seq),' · ',el('time',stamp.toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})));
    meta.append(keys);
    const body = el('p',undefined,'body');
    let start = 0;
    for (const match of tokens(prose(m.text))) {
      body.append(m.text.slice(start,match.index));
      body.append(match[0].startsWith('#') ? ref(match[0].slice(1)) : el('mark',match[0]));
      start = match.index + match[0].length;
    }
    body.append(m.text.slice(start));
    content.append(meta,body);
    if (m.text.length > 280 || m.text.split('\n').length > 5) {
      const more = el('button',undefined,'more');
      const sync = () => {
        const open = expanded.has(m.seq);
        body.classList.toggle('clamped',!open);
        more.textContent = open ? '收起' : '展开全文';
        more.setAttribute('aria-expanded',String(open));
      };
      more.onclick = () => {if (expanded.has(m.seq)) expanded.delete(m.seq); else expanded.add(m.seq); sync();};
      sync(); content.append(more);
    }
    item.append(avatar(m.from),content);
    return item;
  }
  function drawFeed() {
    const from = $('filter').value, query = $('search').value.trim().toLowerCase();
    const items = messages.filter(m=>(!from || m.from===from) && (!query || (m.text+' @'+m.from+' #'+m.seq+' '+m.channel).toLowerCase().includes(query)));
    $('messages').replaceChildren(...items.map(article));
    if (!items.length) $('messages').append(empty('没有匹配的消息'));
    $('latest').disabled = items.length===0;
  }
  function reveal(seq) {
    if (seq>cursor) { pendingJump=seq; return; }
    show('feed');
    if (!$('m'+seq)) {
      $('filter').value=''; $('search').value=''; drawFeed();
    }
    $('messages').querySelector('.focused')?.classList.remove('focused');
    const target = $('m'+seq);
    target?.classList.add('focused'); target?.scrollIntoView({block:'center'});
  }
  function drawShots() {
    const shots = board?.screenshots ?? [], signature = JSON.stringify(shots);
    if (signature === shotSignature) return;
    shotSignature = signature;
    $('shots').replaceChildren(...shots.map(s=>{
      const button = el('button',undefined,'shot'), img = el('img');
      img.loading = 'lazy'; img.alt = s.caption;
      button.disabled = true;
      api.imageUrl(selected,s.id).then(url=>{img.src=url;button.disabled=false;}).catch(()=>{img.alt=s.caption+'（不可用）';});
      button.append(img,el('span','#'+s.seq+' · '+s.caption));
      button.onclick = () => {
        $('large').src=img.src; $('large').alt=s.caption; $('caption').textContent=s.caption;
        $('viewer').showModal();
      };
      return button;
    }));
    if (!shots.length) $('shots').append(empty('尚无验收截图'));
  }
  function draw() {
    $('delete-board').disabled = !board;
    $('title').textContent = board?.title ?? 'Codex Swarm';
    $('total').textContent = board?.head ?? 0;
    $('member-count').textContent = board?.members.length ?? 0;
    const selectedName = $('filter').value;
    $('filter').replaceChildren(new Option('全部成员',''),...(board?.members ?? []).map(m=>new Option('@'+m.name,m.name)));
    $('filter').value = selectedName;
    drawOverview(); drawPeople(); drawFeed(); drawShots();
    if (page==='relations') relations.draw();
  }
  function status(label,live=false) {
    $('status').textContent=label; $('status').dataset.state=live?'live':'idle';
  }
  function reset() {
    if ($('viewer').open) $('viewer').close();
    $('large').removeAttribute('src'); $('caption').textContent='';
    board=undefined; cursor=0; dataSignature=undefined; shotSignature=undefined;
    pendingJump=0; messages.length=0; latestByName.clear(); expanded.clear(); relations.reset();
    $('filter').value=''; $('search').value=''; $('people-search').value='';
    $('progress').open=false; $('groups').replaceChildren();
    draw();
  }
  async function refresh() {
    const current = ++revision;
    try {
      const {boards:list,unavailable} = await api.history();
      if (current!==revision) return;
      const key = api.workspaceKey(workspace);
      const filtered = list.filter(b => !key || api.workspaceKey(b.workspace) === key);
      const previous = selected;
      if (!filtered.some(b => b.swarm_id === selected)) selected = filtered[0]?.swarm_id;
      if (previous !== selected) {
        if (previous) { reset(); show('overview'); }
        api.remember?.(selected, workspace);
      }
      const signature = JSON.stringify([workspace, list.map(b => [b.swarm_id,b.title,b.workspace])]);
      if (historySignature!==signature) {
        historySignature=signature;
        const paths = new Map(list.map(b => [api.workspaceKey(b.workspace), b.workspace]));
        if (key && !paths.has(key)) paths.set(key, workspace);
        const leaf = path => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
        const counts = new Map();
        for (const path of paths.values()) counts.set(leaf(path).toLowerCase(), (counts.get(leaf(path).toLowerCase()) ?? 0) + 1);
        const options = Array.from(paths, ([id,path]) => {
          const short = leaf(path);
          const option = new Option(counts.get(short.toLowerCase()) > 1 ? path : short, path);
          option.title = path;
          option.selected = id === key;
          return option;
        });
        $('workspace').replaceChildren(new Option('全部目录',''), ...options);
        $('workspace').value = paths.get(key) ?? '';
        $('workspace').title = workspace || '全部目录';
        $('history').replaceChildren(...filtered.map(b=>new Option(b.title,b.swarm_id)));
        $('history').hidden=!filtered.length;
      }
      $('history').value=selected ?? '';
      const warning = unavailable.length ? '暂时无法读取的 Swarm：'+unavailable.join('、') : '';
      if (!selected || unavailable.includes(selected)) {
        reset(); status('待命'); $('notice').textContent=warning; return;
      }
      let data;
      do {
        data=await api.board(selected,cursor);
        if (current!==revision) return;
        for (const m of data.messages) { messages.push(m);latestByName.set(m.from,m);cursor=m.seq; }
      } while (data.messages.length && cursor<data.head);
      const {messages:batch,...details}=data;
      board=details;
      const next=JSON.stringify(details);
      if (next!==dataSignature) {dataSignature=next;draw();}
      if (pendingJump && pendingJump<=cursor) {const seq=pendingJump;pendingJump=0;reveal(seq);}
      status(board.status==='completed'?'已归档':'实时',board.status!=='completed');
      $('notice').textContent=warning;
    } catch (error) {
      if (current===revision) {status('连接中断');$('notice').textContent=error.message;}
    }
  }
  function selectBoard(id, directory = workspace) {
    if (id===selected && directory===workspace) return;
    workspace=directory; selected=id; revision++; api.remember?.(id,workspace);
    reset(); go('overview'); status('连接中'); refresh();
  }
  function jump() {
    const match = /^#m(\d+)$/.exec(location.hash);
    if (match) reveal(Number(match[1]));
  }
  $('workspace').onchange = () => selectBoard(undefined, $('workspace').value);
  function describeDelete(target) {
    $('delete-name').textContent = target.title;
    $('delete-id').textContent = target.swarm_id;
    $('delete-workspace').textContent = target.workspace;
    const running = target.status === 'running';
    $('delete-state').textContent = running ? '运行中' : '已归档';
    $('delete-confirm').textContent = running ? '确认强制删除运行中记录' : '确认删除';
  }
  $('delete-board').onclick = () => {
    if (!board) return;
    deleteTarget = board;
    describeDelete(deleteTarget);
    $('delete-error').textContent = '';
    $('delete-dialog').showModal();
  };
  $('delete-cancel').onclick = () => $('delete-dialog').close();
  $('delete-confirm').onclick = async () => {
    const target = deleteTarget;
    $('delete-confirm').disabled = true;
    try {
      await api.remove(target.swarm_id, target.status === 'running');
      $('delete-dialog').close();
      await refresh();
    } catch (error) {
      $('delete-error').textContent = error.message;
      if (error.message.includes('Swarm 正在运行')) {
        deleteTarget = {...target, status:'running'};
        describeDelete(deleteTarget);
      }
    } finally {
      $('delete-confirm').disabled = false;
    }
  };
  $('history').onchange=()=>selectBoard($('history').value);
  $('filter').onchange=drawFeed; $('search').oninput=drawFeed; $('people-search').oninput=drawPeople;
  $('latest').onclick=()=>$('messages').querySelector('article:last-of-type')?.scrollIntoView({block:'center'});
  window.addEventListener('hashchange',jump);
  jump();
  async function poll() {await refresh();setTimeout(poll,2000);}
  poll();
  return selectBoard;
}
