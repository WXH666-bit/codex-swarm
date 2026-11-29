// Axial coordinates keep the coordinator in the middle as new rings of groups are added.
function hexCenters(count) {
  const centers = [[0, 0]];
  const directions = [[1,0], [0,1], [-1,1], [-1,0], [0,-1], [1,-1]];
  for (let ring = 1; centers.length < count; ring++) {
    let q = 0, r = -ring;
    for (const [dq, dr] of directions) {
      for (let step = 0; step < ring; step++) {
        centers.push([132 * q, 148 * (r + q / 2)]);
        q += dq;
        r += dr;
      }
    }
  }
  return centers.slice(0, count);
}

export function mountRelations({ $, el, avatar, ref, mentions, getBoard, getMessages }) {
  let mode = 'groups', selected = '', position = null, timer;
  const svg = (tag, attrs = {}) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  function stop() {
    clearInterval(timer);
    timer = undefined;
    $('play').textContent = '播放';
  }
  function seek(index) {
    stop();
    position = Math.max(0, Math.min(getMessages().length - 1, index));
    draw();
  }
  function draw() {
    const b = getBoard(), messages = getMessages(), last = messages.length - 1;
    const index = position ?? last, event = messages[index];
    $('timeline').max = Math.max(messages.length, 1);
    $('timeline').value = index + 1;
    $('timeline').disabled = !messages.length;
    $('previous').disabled = index <= 0;
    $('next').disabled = index >= last;
    $('play').disabled = messages.length < 2;
    $('live').setAttribute('aria-pressed', String(position === null));
    $('moment').textContent = event ? (position === null ? '最新' : '回放') + ' · #' + event.seq + ' / ' + messages.length + ' · ' + new Date(event.timestamp).toLocaleTimeString() : '尚无消息';
    const graph = $('graph'), detail = $('graph-detail');
    graph.replaceChildren();
    detail.hidden = true;
    if (!b) return;
    const names = new Set(b.members.map(m => m.name));
    const nodes = [{ key:'coordinator', label:'Coordinator', names:['coordinator'] }];
    if (mode === 'groups') {
      const grouped = new Set(['coordinator']);
      for (const [i, g] of (b.plan?.threads ?? []).entries()) {
        nodes.push({key:'group-' + i, label:g.title, names:g.tasks, desc:g.goal});
        for (const name of g.tasks) grouped.add(name);
      }
      const others = [...names].filter(n => !grouped.has(n));
      if (others.length) nodes.push({key:'others', label:'其他成员', names:others});
    } else {
      for (const name of names) if (name !== 'coordinator') nodes.push({key:name, label:'@' + name, names:[name]});
    }
    const eventTargets = event ? mentions(event) : [];
    const external = eventTargets.filter(name => name === 'all' || !nodes.some(n => n.names.includes(name)));
    for (const name of external) nodes.push({key:'mention-' + name, label:'@' + name, names:[name]});
    const centers = hexCenters(nodes.length);
    const x = centers.map(p => p[0]), y = centers.map(p => p[1]);
    const width = Math.max(...x) - Math.min(...x) + 180;
    const height = Math.max(...y) - Math.min(...y) + 158;
    const map = svg('svg', {class:'map', viewBox:[Math.min(...x)-90,Math.min(...y)-79,width,height].join(' '), 'aria-label':'协作关系图'});
    if (nodes.length > 7) map.style.maxHeight = 'none';
    map.style.minWidth = Math.max(0, width * .63) + 'px';
    const defs = svg('defs'), marker = svg('marker', {id:'arrow',viewBox:'0 0 10 10',refX:8,refY:5,markerWidth:5,markerHeight:5,orient:'auto'});
    marker.append(svg('path',{d:'M0 0 L10 5 L0 10 Z',fill:'#4a73a3'})); defs.append(marker); map.append(defs);
    for (const [i,n] of nodes.entries()) {
      const [cx,cy] = centers[i];
      const g = svg('g',{transform:'translate('+cx+' '+cy+')',class:'node' + (selected === n.key ? ' active' : ''),role:'button',tabindex:0,'aria-label':n.label,'aria-pressed':selected===n.key});
      const face = svg('foreignObject',{x:-62,y:-51,width:124,height:102});
      const label = el('div',undefined,'node-label');
      if (n.names.length) label.append(avatar(n.names[0]));
      label.append(el('strong',n.label));
      if (position === null && n.key.startsWith('group-')) {
        label.append(el('small',n.names.filter(name => b.members.some(m=>m.name===name && m.state==='done')).length + ' / ' + n.names.length));
      }
      face.append(label);
      g.append(svg('polygon',{class:'hex',points:'84,0 42,72 -42,72 -84,0 -42,-72 42,-72'}),face);
      const choose = () => { selected = selected === n.key ? '' : n.key; draw(); };
      g.addEventListener('click',choose);
      g.addEventListener('keydown',e=>{ if (e.key==='Enter' || e.key===' ') { e.preventDefault(); choose(); } });
      map.append(g);
    }
    if (event) {
      const senders = nodes.flatMap((n,i)=>n.names.includes(event.from) ? [i] : []);
      for (const from of senders) for (const [to,n] of nodes.entries()) {
        if (!n.names.some(name => eventTargets.includes(name))) continue;
        const [ax,ay] = centers[from], [bx,by] = centers[to];
        let d;
        if (from === to) d = 'M '+(ax+32)+' '+(ay-23)+' q 46 -25 19 36';
        else {
          const length = Math.hypot(bx-ax,by-ay), dx=(bx-ax)/length, dy=(by-ay)/length;
          d = 'M '+(ax+dx*53)+' '+(ay+dy*53)+' L '+(bx-dx*53)+' '+(by-dy*53);
        }
        map.append(svg('path',{class:'edge',d,'marker-end':'url(#arrow)'}));
      }
    }
    graph.append(map);
    const node = nodes.find(n=>n.key===selected);
    if (!node) return;
    detail.hidden = false;
    detail.replaceChildren(el('strong',node.label));
    if (node.desc) detail.append(el('p',node.desc,'desc'));
    detail.append(el('p',node.names.map(n=>'@'+n).join(' · '),'desc'));
    const links = el('div',undefined,'graph-links');
    for (const m of messages.slice(0,index+1)) {
      if (node.names.includes(m.from) || mentions(m).some(n=>node.names.includes(n))) links.append(ref(m.seq));
    }
    if (!links.childElementCount) links.append(el('span','暂无关联消息','quiet'));
    detail.append(links);
  }
  $('previous').onclick = () => seek((position ?? getMessages().length - 1) - 1);
  $('next').onclick = () => seek((position ?? getMessages().length - 1) + 1);
  $('timeline').oninput = () => seek(Number($('timeline').value) - 1);
  $('live').onclick = () => {stop(); position=null; draw();};
  $('play').onclick = () => {
    if (timer) return stop();
    if (position === null || position >= getMessages().length - 1) position = 0;
    $('play').textContent = '暂停';
    draw();
    timer = setInterval(() => {
      position++;
      if (position >= getMessages().length - 1) {position=getMessages().length-1;stop();}
      draw();
    },1000);
  };
  for (const button of document.querySelectorAll('[data-mode]')) button.onclick = () => {
    mode = button.dataset.mode;
    selected = '';
    for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed',String(b===button));
    draw();
  };
  return {draw,stop,reset(){stop();selected='';position=null;}};
}
