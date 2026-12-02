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
  const roles = {coordinator:'Coordinator', worker:'Worker', verifier:'Verifier'};
  const tagLabels = {done:'完成', blocked:'阻塞'};
  const responsibilities = m => [m.owns].flat().filter(Boolean).join(' · ');
  function ownershipLabels(owns) {
    if (Array.isArray(owns)) return owns.filter(Boolean);
    if (!owns) return [];
    // Older boards sometimes registered a list of paths as one string.
    const parts = owns.split(/,\s+|[，、\n]/u).map(part=>part.trim()).filter(Boolean);
    const looksLikePath = part => /[/\\]|\.[\w-]+$/u.test(part);
    return parts.length > 1 && parts.every(looksLikePath) ? parts : [owns];
  }
  const messages = [], latestByName = new Map(), expanded = new Set();
  const targetCache = new WeakMap(), kindCache = new WeakMap(), imageCache = new Map();
  let selected = api.initialSwarm, board, revision = 0, cursor = 0;
  let workspace = api.initialWorkspace || '', deleteTarget, kind = '';
  let page = 'overview', dataSignature, historySignature, pendingJump = 0;

  function avatar(name) {
    let hash = 0;
    for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    let variant = 'tone' + hash % 4;
    if (name === 'coordinator') variant = 'captain-bot';
    else if (board?.members.some(m=>m.name===name && m.role==='verifier')) variant = 'verifier-cloud';
    const image = el('span',undefined,'avatar ' + variant);
    image.setAttribute('aria-hidden','true');
    return image;
  }
  function pill(state) {
    const node = el('span',undefined,'pill ' + (state ?? ''));
    node.append(el('i'),states[state] ?? (state || '待登记'));
    return node;
  }
  function bar(value, css = '') {
    const track = el('span',undefined,'bar'), fill = el('i',undefined,css);
    fill.style.width = Math.max(0,Math.min(100,value)) + '%';
    track.append(fill);
    return track;
  }
  // A group is working while anyone works, done when everyone is done.
  function groupState(list) {
    if (!list.length) return 'waiting';
    if (list.includes('working')) return 'working';
    if (list.every(s => s === 'done')) return 'done';
    if (list.every(s => s === 'killed')) return 'killed';
    return 'waiting';
  }
  function ago(stamp) {
    const minutes = Math.round((Date.now() - new Date(stamp)) / 60000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return minutes + ' 分钟前';
    if (minutes < 1440) return Math.round(minutes / 60) + ' 小时前';
    return new Date(stamp).toLocaleDateString();
  }
  const clock = stamp => new Date(stamp).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  function mentions(m) {
    if (!targetCache.has(m)) targetCache.set(m,[...new Set(Array.from(tokens(prose(m.text)),match=>match[1]).filter(Boolean))]);
    return targetCache.get(m);
  }
  function kinds(m) {
    if (!kindCache.has(m)) {
      const found = new Set();
      for (const match of tokens(prose(m.text))) if (match[0].startsWith('[')) found.add(match[0].slice(1,-1));
      kindCache.set(m,found);
    }
    return kindCache.get(m);
  }
  const shotsFor = seq => (board?.screenshots ?? []).filter(s => s.seq === seq);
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
  // Mentions, references and [done]/[blocked] markers, with code left as typed.
  function rich(text, target) {
    let start = 0;
    for (const match of tokens(prose(text))) {
      target.append(text.slice(start,match.index));
      if (match[0].startsWith('#')) target.append(ref(match[0].slice(1)));
      else if (match[0].startsWith('[')) {
        const name = match[0].slice(1,-1), tag = el('span',tagLabels[name],'tag ' + name);
        tag.title = match[0];
        target.append(tag);
      } else target.append(el('mark',match[0]));
      start = match.index + match[0].length;
    }
    target.append(text.slice(start));
    return target;
  }
  function firstLine(m) {
    const visible = prose(m.text).split('\n');
    const line = m.text.split('\n').find((line,i) => line.trim() && !/^\s*Screenshot:/.test(visible[i])) ?? '';
    return line.replace(/\[(?:done|blocked)\]\s*/g,'').trim();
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
    if (name === 'feed') requestAnimationFrame(syncLatest);
    else syncLatest();
  }
  function go(name) {
    if (api.remember && location.hash) history.replaceState(null,'',location.pathname+location.search);
    show(name);
    window.scrollTo(0,0);
  }
  for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => go(b.dataset.page);
  for (const b of document.querySelectorAll('[data-goto]')) b.onclick = () => go(b.dataset.goto);
  function memberFeed(name) {
    $('search').value = '';
    setKind('');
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
      row.append(button,pill(member?.state));
      rows.append(row);
    }
    if (!tasks.length) rows.append(empty('暂无任务'));
    return rows;
  }
  function latestOf(names) {
    for (let i = messages.length - 1; i >= 0; i--) if (names.includes(messages[i].from)) return messages[i];
  }
  function kpi(label, value, note) {
    const card = el('div',undefined,'card kpi');
    card.append(el('span',label),el('strong',String(value)),el('small',note));
    return card;
  }
  function drawOverview() {
    const plan = board?.plan, members = board?.members ?? [], groups = plan?.threads ?? [];
    const byName = new Map(members.map(m=>[m.name,m]));
    const stateOf = name => byName.get(name)?.state;
    const tasks = groups.flatMap(g=>g.tasks);
    const finished = tasks.filter(n=>stateOf(n)==='done').length;
    $('goal').textContent = plan?.goal.title ?? (board ? '尚未登记计划' : '等待创建 Swarm');
    $('goal-line').textContent = plan?.goal.line ?? '';
    $('summary').textContent = board?.summary && board.status === 'running' ? '上次验收总结 · ' + board.summary : board?.summary ?? '';

    const head = el('span',undefined,'progress-head'), score = el('span');
    score.append(el('strong',finished+' / '+tasks.length),'项任务已完成');
    head.append(score,el('span',undefined,'toggle'));
    const segments = el('span',undefined,'segments');
    for (const name of tasks) segments.append(el('i',undefined,stateOf(name) ?? ''));
    const counts = {};
    for (const name of tasks) counts[stateOf(name) ?? 'none'] = (counts[stateOf(name) ?? 'none'] ?? 0) + 1;
    const legend = el('span',undefined,'legend');
    for (const state of ['done','working','waiting']) {
      if (!counts[state]) continue;
      const item = el('span'); item.append(el('i',undefined,state),states[state]+' '+counts[state]); legend.append(item);
    }
    $('progress-label').replaceChildren(head,segments,legend);
    $('tasks').replaceChildren(taskRows(tasks));

    const tally = {};
    for (const m of members) tally[m.state] = (tally[m.state] ?? 0) + 1;
    const last = messages.at(-1), shots = board?.screenshots ?? [];
    const waiting = members.filter(m=>m.state==='waiting');
    $('kpis').replaceChildren(
      kpi('成员',members.length,['done','working','waiting','killed'].filter(s=>tally[s]).map(s=>tally[s]+' '+states[s]).join(' · ') || '尚无成员'),
      kpi('消息',board?.head ?? 0,last ? '最新 #'+last.seq+' · @'+last.from+' · '+ago(last.timestamp) : '尚无消息'),
      kpi('等待中',waiting.length,waiting.length ? waiting.map(m=>'@'+m.name).join('、') : '没有成员在等待'),
      kpi('验收截图',shots.length,shots.length ? '#'+shots.at(-1).seq+' '+shots.at(-1).caption : '尚无截图'),
    );

    $('group-count').textContent = groups.length ? groups.length + ' 组' : '';
    const open = new Set(Array.from($('groups').querySelectorAll('details[open]'),d=>d.dataset.group));
    $('groups').replaceChildren(...groups.map((g,i)=>{
      const group = el('details',undefined,'group'), summary = el('summary');
      group.dataset.group = String(i); group.open = open.has(String(i));
      const list = g.tasks.map(stateOf), done = list.filter(s=>s==='done').length, state = groupState(list);
      const main = el('span',undefined,'group-main'), stack = el('span',undefined,'stack');
      for (const name of g.tasks.slice(0,3)) stack.append(avatar(name));
      const text = el('span',undefined,'group-text'), title = el('span',undefined,'group-title');
      title.append(el('strong',g.title),el('span',g.tasks.map(n=>'@'+n).join(' ')));
      text.append(title,el('span',g.goal,'desc'));
      const latest = latestOf(g.tasks);
      if (latest) text.append(el('span','#'+latest.seq+' '+firstLine(latest),'group-last'));
      main.append(stack,text);
      const meter = el('span',undefined,'group-meter');
      meter.append(bar(list.length ? done/list.length*100 : 0,state),el('span',done+' / '+list.length+' 完成'));
      summary.append(main,meter,pill(state));
      group.append(summary,taskRows(g.tasks)); return group;
    }));
    if (!groups.length) $('groups').append(empty('暂无分组'));

    const team = $('team'); team.replaceChildren();
    const leader = members.find(m=>m.role==='coordinator');
    for (const m of [leader,...members.filter(m=>m!==leader)].filter(Boolean)) {
      const row = el('button',undefined,'team-row'), text = el('span');
      text.append(el('b','@'+m.name),el('small',m === leader ? 'Coordinator' : (roles[m.role] ?? m.role)+(responsibilities(m) ? ' · '+responsibilities(m) : '')));
      row.append(avatar(m.name),text,pill(m.state));
      row.onclick = () => memberFeed(m.name);
      team.append(row);
    }
    if (!members.length) team.append(empty('暂无成员'));

    $('recent').replaceChildren(...messages.slice(-4).reverse().map(m=>{
      const row = el('button',undefined,'recent-row'), top = el('span',undefined,'recent-head');
      const targets = mentions(m);
      top.append(el('span','#'+m.seq,'mono'),el('b','@'+m.from));
      if (targets.length) top.append(el('span','→ '+targets.map(n=>'@'+n).join(' ')));
      top.append(el('time',ago(m.timestamp)));
      const line = el('span',undefined,'recent-text');
      for (const name of kinds(m)) line.append(el('span',tagLabels[name],'tag '+name));
      line.append(firstLine(m));
      row.append(top,line);
      row.onclick = () => ref(m.seq).click();
      return row;
    }));
    if (!messages.length) $('recent').append(empty('尚无消息'));
  }
  function drawPeople() {
    const query = $('people-search').value.trim().toLowerCase();
    const box = $('roster'); box.replaceChildren();
    const head = board?.head ?? 0;
    const members = (board?.members ?? []).filter(m=>[m.name,m.role,responsibilities(m)].join(' ').toLowerCase().includes(query));
    for (const m of members) {
      const item = el('article',undefined,'card person'), top = el('div',undefined,'person-head'), name = el('div',undefined,'person-name');
      name.append(el('strong','@'+m.name),el('span',roles[m.role] ?? m.role,'role-badge'));
      top.append(avatar(m.name),name,pill(m.state));
      item.append(top);
      const owns = ownershipLabels(m.owns);
      if (owns.length) {
        const field = el('div',undefined,'field'), chips = el('div',undefined,'owns');
        for (const path of owns) chips.append(el('span',path));
        field.append(el('small','负责范围'),chips); item.append(field);
      }
      const field = el('div',undefined,'field'), line = el('div',undefined,'cursor-line'), read = el('span');
      const readCount = m.read_count ?? m.last_read_seq;
      read.append('已读 ',el('b',String(readCount)),' / '+head+' 条');
      line.append(read);
      if (head > readCount && !['done','killed'].includes(m.state)) line.append(el('span',(head-readCount)+' 条未读','unread'));
      field.append(line,bar(head ? readCount/head*100 : 0)); item.append(field);
      const last = latestByName.get(m.name);
      if (last) {
        const excerpt = ref(last.seq);
        excerpt.className = 'person-preview';
        excerpt.setAttribute('aria-label','查看原文 #'+last.seq+'（@'+m.name+'）');
        excerpt.replaceChildren(el('span',last.text,'desc'),el('span','查看原文 #'+last.seq,'preview-link'));
        item.append(excerpt);
      } else item.append(el('span','暂无发言','caption'));
      box.append(item);
    }
    if (!members.length) box.append(empty('没有匹配的成员'));
  }
  function imageFor(shot) {
    const key = selected + ':' + shot.id;
    if (!imageCache.has(key)) imageCache.set(key,api.imageUrl(selected,shot.id));
    return imageCache.get(key);
  }
  function shotButton(s) {
    const button = el('button',undefined,'shot'), img = el('img');
    img.loading = 'lazy'; img.alt = s.caption;
    button.disabled = true;
    imageFor(s).then(url=>{img.src=url;button.disabled=false;}).catch(()=>{img.alt=s.caption+'（不可用）';});
    button.append(img,el('span',s.caption));
    button.onclick = () => {
      $('large').src=img.src; $('large').alt=s.caption; $('caption').textContent='#'+s.seq+' · '+s.caption;
      $('viewer').showModal();
    };
    return button;
  }
  function article(m) {
    const item = el('article',undefined,'message' + (kinds(m).has('blocked') ? ' blocked' : ''));
    item.id = 'm'+m.seq;
    const content = el('div',undefined,'content'), meta = el('div',undefined,'meta');
    const targets = mentions(m);
    meta.append(el('strong','@'+m.from));
    if (targets.length) {
      meta.append(el('span','→','route-arrow'));
      for (const name of targets) meta.append(el('span','@'+name,'chip'));
    }
    if (m.channel && m.channel !== 'main') meta.append(el('span','#'+m.channel,'chip'));
    const keys = el('span',undefined,'keys'), stamp = el('time',clock(m.timestamp));
    stamp.dateTime = m.timestamp;
    keys.append(ref(m.seq),stamp);
    meta.append(keys);
    // Registered screenshots show as thumbnails, so their source lines are hidden.
    const shots = shotsFor(m.seq), visible = prose(m.text).split('\n');
    const text = shots.length ? m.text.split('\n').filter((_,i)=>!/^\s*Screenshot:/.test(visible[i])).join('\n').trimEnd() : m.text;
    const body = rich(text,el('p',undefined,'body'));
    content.append(meta,body);
    if (text.length > 280 || text.split('\n').length > 5) {
      const more = el('button',undefined,'more');
      const sync = () => {
        const open = expanded.has(m.seq);
        body.classList.toggle('clamped',!open);
        more.textContent = open ? '收起' : '展开全文';
        more.setAttribute('aria-expanded',String(open));
      };
      more.onclick = () => {if (expanded.has(m.seq)) expanded.delete(m.seq); else expanded.add(m.seq); sync(); syncLatest();};
      sync(); content.append(more);
    }
    if (shots.length) {
      const gallery = el('div',undefined,'shots');
      gallery.append(...shots.map(shotButton));
      content.append(gallery);
    }
    item.append(avatar(m.from),content);
    return item;
  }
  const matchesKind = (m, name) => !name || (name === 'shot' ? shotsFor(m.seq).length > 0 : kinds(m).has(name));
  function setKind(name) {
    kind = name;
    for (const b of document.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed',String(b.dataset.kind===name));
  }
  function syncLatest() {
    const button = $('latest'), wrap = button.parentElement;
    const last = page === 'feed' ? $('messages').querySelector('article:last-of-type') : null;
    button.disabled = !last;
    const offscreen = Boolean(last) && last.getBoundingClientRect().bottom > window.innerHeight + 36;
    button.hidden = !offscreen;
    wrap.hidden = !offscreen;
  }
  function drawFeed() {
    const from = $('filter').value, query = $('search').value.trim().toLowerCase();
    const matching = messages.filter(m=>(!from || m.from===from) &&
      (!query || (m.text+' @'+m.from+' #'+m.seq+' '+m.channel).toLowerCase().includes(query)));
    for (const counter of document.querySelectorAll('[data-kind-count]')) {
      const name = counter.dataset.kindCount;
      counter.textContent = String(matching.filter(m=>matchesKind(m,name)).length);
    }
    const items = matching.filter(m=>matchesKind(m,kind));
    $('messages').replaceChildren(...items.map(article));
    if (!items.length) $('messages').append(empty('没有匹配的消息'));
    syncLatest();
    requestAnimationFrame(syncLatest);
    drawSpeakers();
  }
  function drawSpeakers() {
    const tally = new Map();
    for (const m of messages) tally.set(m.from,(tally.get(m.from) ?? 0)+1);
    const rows = [...tally].sort((a,b)=>b[1]-a[1]), top = rows[0]?.[1] ?? 1;
    $('speakers').replaceChildren(...rows.map(([name,count])=>{
      const row = el('div',undefined,'speaker');
      row.append(el('span','@'+name),bar(count/top*100),el('b',String(count)));
      return row;
    }));
    if (!rows.length) $('speakers').append(empty('尚无消息'));
  }
  function reveal(seq) {
    if (seq>cursor) { pendingJump=seq; return; }
    show('feed');
    if (!$('m'+seq)) {
      $('filter').value=''; $('search').value=''; setKind(''); drawFeed();
    }
    $('messages').querySelector('.focused')?.classList.remove('focused');
    const target = $('m'+seq);
    target?.classList.add('focused'); target?.scrollIntoView({block:'center'});
  }
  function draw() {
    $('delete-board').disabled = !board;
    $('title').textContent = board?.title ?? 'Codex Swarm';
    $('board-path').textContent = board?.workspace ?? '';
    $('total').textContent = board?.head ?? 0;
    $('member-count').textContent = board?.members.length ?? 0;
    const selectedName = $('filter').value;
    $('filter').replaceChildren(new Option('全部成员',''),...(board?.members ?? []).map(m=>new Option('@'+m.name,m.name)));
    $('filter').value = selectedName;
    drawOverview(); drawPeople(); drawFeed();
    if (page==='relations') relations.draw();
  }
  function status(label,live=false) {
    $('status').textContent=label; $('status').dataset.state=live?'live':'idle';
  }
  function reset() {
    if ($('viewer').open) $('viewer').close();
    $('large').removeAttribute('src'); $('caption').textContent='';
    board=undefined; cursor=0; dataSignature=undefined;
    pendingJump=0; messages.length=0; latestByName.clear(); expanded.clear(); imageCache.clear(); relations.reset();
    $('filter').value=''; $('search').value=''; $('people-search').value=''; setKind('');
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
  for (const b of document.querySelectorAll('[data-kind]')) b.onclick=()=>{setKind(b.dataset.kind);drawFeed();};
  $('latest').onclick=()=>$('messages').querySelector('article:last-of-type')?.scrollIntoView({block:'end',behavior:'smooth'});
  window.addEventListener('scroll',syncLatest,{passive:true});
  window.addEventListener('resize',syncLatest,{passive:true});
  window.addEventListener('hashchange',jump);
  jump();
  async function poll() {await refresh();setTimeout(poll,2000);}
  poll();
  return selectBoard;
}
