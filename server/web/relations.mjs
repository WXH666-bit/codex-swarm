// Both the browser and the offline MCP App embed this module.
const graphStates = {working:'进行中', done:'已完成', waiting:'等待中', killed:'已终止'};
const groupRoles = {coordinator:'协调者', worker:'开发成员', verifier:'验收成员'};
// A flat-top hexagon with tips at ±72 and horizontal faces at y = ±54.
const hexOutline = 'M -32 -54 H 32 Q 36 -54 38 -51 L 70 -3 Q 72 0 70 3 '
  + 'L 38 51 Q 36 54 32 54 H -32 Q -36 54 -38 51 L -70 3 Q -72 0 -70 -3 '
  + 'L -38 -51 Q -36 -54 -32 -54 Z';

function svgElement(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

// Message positions and pair occurrences are appended once per topology. Seeking
// only counts occurrences up to the playhead, including when the user scrubs back.
function through(positions, index) {
  let lo = 0, hi = positions.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (positions[mid] <= index) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function topology(board, mode, mentions) {
  const nodes = [], owners = new Map(), pairs = new Map(), frames = [];
  function add(label, names, description, kind, first = -1) {
    const node = {id:nodes.length, label, names:[...new Set(names)], description, kind, first, activity:[]};
    nodes.push(node);
    for (const name of node.names) {
      if (!owners.has(name)) owners.set(name, []);
      owners.get(name).push(node);
    }
    return node;
  }
  add('Coordinator',['coordinator'],'协调者','member');
  if (mode === 'groups') {
    for (const group of board.plan?.threads ?? []) add(group.title,group.tasks,group.goal,'group');
    const others = board.members.filter(m => !owners.has(m.name)).map(m => m.name);
    if (others.length) add('其他成员',others,'尚未分组的成员','group');
  } else {
    for (const m of board.members) {
      if (m.name !== 'coordinator') add('@'+m.name,[m.name],groupRoles[m.role] ?? m.role,'member');
    }
  }

  function extend(messages) {
    for (let i = frames.length; i < messages.length; i++) {
      const m = messages[i], targets = mentions(m);
      const broadcast = m.broadcast_recipients;
      const directNames = targets.filter(name => name !== 'all' &&
        (!broadcast || name === m.from || broadcast.includes(name)));
      for (const name of [m.from,...directNames,...(broadcast ?? [])]) {
        if (!owners.has(name)) add('@'+name,[name],'未登记的提及','mention',i);
      }
      const senders = new Set(owners.get(m.from));
      const direct = new Set(directNames.flatMap(name => owners.get(name)));
      const receivers = broadcast ? new Set(broadcast.flatMap(name => owners.get(name))) : direct;
      // Explicit self-mentions keep their loop without implying a doorbell to the sender.
      const endpoints = new Set([...direct,...receivers]);
      const routes = new Set();
      for (const from of senders) {
        for (const to of endpoints) {
          const key = from.id+'>'+to.id;
          if (!pairs.has(key)) pairs.set(key,{from,to,positions:[],direct:[]});
          pairs.get(key).positions.push(i);
          if (direct.has(to)) pairs.get(key).direct.push(i);
          routes.add(key);
        }
      }
      for (const n of new Set([...senders,...receivers])) {
        n.activity.push({index:i, sent:senders.has(n), received:receivers.has(n)});
      }
      frames.push({senders,receivers,routes});
    }
  }
  return {nodes,pairs,frames,extend};
}

// Narrow panels use a tighter ring so the whole map can scale to the panel width.
function layout(nodes, narrow) {
  const points = [{x:0,y:0}], rx = narrow ? 150 : 207, ry = narrow ? 128 : 133;
  for (let ring=1; points.length<nodes.length; ring++) {
    const count = Math.min(6*ring,nodes.length-points.length);
    for (let i=0;i<count;i++) {
      const angle = 2*Math.PI*i/count - (narrow || count!==2 ? Math.PI/2 : 0);
      points.push({x:Math.round(Math.cos(angle)*ring*rx), y:Math.round(Math.sin(angle)*ring*ry)});
    }
  }
  return points;
}

// Intersect a ray with the horizontal and slanted faces, then leave an arrow gap.
function hexPort(center, vx, vy) {
  const boundary = 1 / Math.max(Math.abs(vy) / 54, (Math.abs(vx) + Math.abs(vy) * 36 / 54) / 72);
  const t = boundary + 4 / Math.hypot(vx, vy);
  return {x:center.x + t*vx, y:center.y + t*vy};
}

// Trim each directed curve against its endpoint hexagons. Reversing the direction
// reverses its normal, giving replies their own lane.
export function routeGeometry(a,b,points) {
  const dx=b.x-a.x, dy=b.y-a.y;
  const distance=Math.hypot(dx,dy);
  if (!distance) {
    const start=hexPort(a,1,-1), end=hexPort(a,1,.1);
    return {d:`M ${start.x} ${start.y} C ${a.x+126} ${a.y-80}, ${a.x+122} ${a.y+21}, ${end.x} ${end.y}`,
      x:a.x+102,y:a.y-31};
  }
  const mx=(a.x+b.x)/2, my=(a.y+b.y)/2, nx=-dy/distance, ny=dx/distance;
  const obstacles=points.filter(p=>p!==a && p!==b);
  const base=Math.min(148,Math.max(35,distance*.30));
  // Prefer the normal pointing away from Coordinator when the original lane is blocked.
  const outward=nx*(mx-points[0].x)+ny*(my-points[0].y)<0 ? -1 : 1;
  let best, bestCost=Infinity;
  function tryBend(bend) {
    const control={x:mx+nx*bend,y:my+ny*bend};
    const start=hexPort(a,control.x-a.x,control.y-a.y), end=hexPort(b,control.x-b.x,control.y-b.y);
    const at=t=>({x:(1-t)**2*start.x+2*t*(1-t)*control.x+t*t*end.x,
      y:(1-t)**2*start.y+2*t*(1-t)*control.y+t*t*end.y});
    const mid=at(.5);
    let cost=0;
    for (const p of obstacles) {
      // Keep space for the badge and check the approach on each side of it.
      // The hexagon is bounded by |y| <= 54 and |x| + 2/3 |y| <= 72.
      const overlaps=(q,halfWidth,halfHeight)=>{
        const y=Math.max(0,Math.abs(q.y-p.y)-halfHeight);
        return y<=54 && Math.max(0,Math.abs(q.x-p.x)-halfWidth)+2*y/3<=72;
      };
      if (overlaps(mid,20,11)) cost+=10;
      for (const t of [.25,.375,.625,.75]) if (overlaps(at(t),2,2)) cost++;
    }
    if (cost<bestCost) {
      bestCost=cost;
      best={...mid,d:`M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`};
    }
    return cost===0;
  }
  if (tryBend(base)) return best;
  for (const extra of [0,40,80,140,220,320]) {
    for (const side of [outward,-outward]) {
      if (!extra && side===1) continue;
      // A flipped lane should not coincide with the original lane of its reply.
      if (tryBend(side*(base+extra+(side<0 ? 18 : 0)))) return best;
    }
  }
  return best;
}

export function mountRelations({ $, el, avatar, ref, mentions, prose, tokens, getBoard, getMessages }) {
  const map=$('graph').querySelector('svg.map');
  const defs=svgElement('defs');
  const shadow=svgElement('filter',{id:'node-shadow',x:'-30%',y:'-30%',width:'160%',height:'175%'});
  shadow.append(svgElement('feDropShadow',{dx:0,dy:2,stdDeviation:2,'flood-color':'#253b54','flood-opacity':.12}));
  const gradient=svgElement('linearGradient',{id:'node-border',x2:1,y2:1});
  gradient.append(svgElement('stop',{offset:'0%','stop-color':'#e3eaf1'}),svgElement('stop',{offset:'100%','stop-color':'#acbac9'}));
  const arrow=svgElement('marker',{id:'graph-arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:5,markerHeight:5,orient:'auto'});
  arrow.append(svgElement('path',{d:'M1 1 9 5 1 9Z',fill:'#377ac2'}));
  defs.append(shadow,gradient,arrow);
  const trails=svgElement('g'), signals=svgElement('g'), cards=svgElement('g');
  const badges=svgElement('g',{class:'badge-layer'});
  map.append(defs,trails,signals,cards,badges);

  let mode='groups', selected=null, pointer=null, focus=null, position=null, timer;
  let model, signature, geometryKey;
  const rendered=new Map();
  const routes=new Map();
  const viewport=map.parentElement;

  function accentNeighbors() {
    const active=pointer ?? focus;
    const related=new Set([active]);
    for (const layer of [trails,signals,badges]) {
      for (const edge of layer.children) {
        const from=Number(edge.dataset.from), to=Number(edge.dataset.to);
        const touches=active===from || active===to;
        if (touches) { related.add(from); related.add(to); }
        edge.classList.toggle('is-related',touches);
        edge.classList.toggle('dim',active!==null && !touches);
      }
    }
    for (const [id,view] of rendered) view.root.classList.toggle('dim',active!==null && !related.has(id));
  }

  function choose(id) {
    selected=selected===id ? null : id;
    for (const [key,view] of rendered) {
      view.root.classList.toggle('active',key===selected);
      view.root.setAttribute('aria-pressed',String(key===selected));
    }
    drawDetail();
  }

  function makeNode(n) {
    const captain=n.id===0 ? ' captain' : '';
    const root=svgElement('g',{class:'node kind-'+n.kind+captain,role:'button',tabindex:0,'aria-label':n.label,'aria-pressed':false});
    const lift=svgElement('g',{class:'node-lift'});
    lift.append(svgElement('path',{d:hexOutline,class:'bell-ring',transform:'scale(1.075)'}),
      svgElement('path',{d:hexOutline,class:'node-shell'}));
    const face=svgElement('foreignObject',{x:-48,y:-40,width:96,height:80});
    const label=el('div',undefined,'node-label');
    const portrait=el('span',undefined,'node-portrait');
    if (n.names.length) portrait.append(avatar(n.names[0]));
    const dot=el('i',undefined,'node-status');
    portrait.append(dot);
    const title=el('strong',n.label);
    title.title=n.label;
    const progress=el('progress',undefined,'node-progress');
    label.append(portrait,title,progress);
    face.append(label); lift.append(face); root.append(lift);
    root.onclick=()=>choose(n.id);
    root.onkeydown=e=>{
      if (e.key==='Enter' || e.key===' ') { e.preventDefault(); choose(n.id); }
      if (e.key==='Escape' && selected!==null) choose(selected);
    };
    root.onpointerenter=()=>{pointer=n.id;accentNeighbors();};
    root.onpointerleave=()=>{pointer=null;accentNeighbors();};
    root.onfocus=()=>{focus=n.id;accentNeighbors();};
    root.onblur=()=>{focus=null;accentNeighbors();};
    cards.append(root);
    return {root,dot,progress};
  }

  function syncNodes(nodes,points,frame,members) {
    for (const [id,view] of rendered) {
      if (id<nodes.length) continue;
      view.root.remove(); rendered.delete(id);
      if (pointer===id) pointer=null;
      if (focus===id) focus=null;
      if (selected===id) selected=null;
    }
    for (const n of nodes) {
      if (!rendered.has(n.id)) rendered.set(n.id,makeNode(n));
      const {root,dot,progress}=rendered.get(n.id), p=points[n.id];
      root.setAttribute('transform',`translate(${p.x} ${p.y})`);
      root.classList.toggle('sender',!!frame?.senders.has(n));
      root.classList.toggle('target',!!frame?.receivers.has(n));
      const states=n.names.map(name=>members.get(name)?.state);
      const done=states.filter(s=>s==='done').length;
      let state=states[0];
      if (n.kind==='group') {
        if (states.includes('working')) state='working';
        else if (states.length && done===states.length) state='done';
        else if (states.length && states.every(s=>s==='killed')) state='killed';
        else state='waiting';
      }
      dot.hidden=position!==null || !state;
      dot.dataset.state=state ?? '';
      dot.title=graphStates[state] ?? '';
      progress.hidden=position!==null || n.kind!=='group' || !states.length;
      progress.max=Math.max(1,states.length); progress.value=done;
      progress.setAttribute('aria-label',`已完成 ${done} / ${states.length}`);
      progress.title=progress.getAttribute('aria-label');
    }
  }

  // Summarise both directions of each pair up to the playhead for the side list.
  function drawPairs(totals,index) {
    const box=$('pairs'), messages=getMessages();
    const rows=[...totals.values()].sort((a,b)=>b.count-a.count).slice(0,6);
    const top=rows[0]?.count ?? 1;
    box.replaceChildren(...rows.map(row=>{
      const a=model.nodes[row.a], b=model.nodes[row.b];
      const label=row.a===row.b ? a.label+' ↺' : row.dirs.size>1 ? a.label+' ⇄ '+b.label
        : row.dirs.has(row.a+'>'+row.b) ? a.label+' → '+b.label : b.label+' → '+a.label;
      const seqs=[...new Set(row.positions)].sort((x,y)=>x-y).slice(-4).map(i=>'#'+messages[i].seq).join(' ');
      const item=el('div',undefined,'pair'), text=el('span'), track=el('span',undefined,'bar'), fill=el('i');
      fill.style.width=row.count/top*100+'%'; track.append(fill);
      text.append(el('b',label),el('small',seqs));
      item.append(text,track,el('b',String(row.count)));
      return item;
    }));
    if (!rows.length) box.append(el('p',index<0 ? '暂无消息' : '暂无成员往来','quiet'));
  }

  function drawEdges(index,frame,event,points) {
    const history=document.createDocumentFragment(), current=document.createDocumentFragment();
    const labels=document.createDocumentFragment();
    const cachedCount=routes.size, totals=new Map();
    for (const [key,pair] of model.pairs) {
      const count=through(pair.positions,index);
      if (!count) continue;
      const from=pair.from.id,to=pair.to.id;
      const pairKey=Math.min(from,to)+'-'+Math.max(from,to);
      if (!totals.has(pairKey)) totals.set(pairKey,{a:Math.min(from,to),b:Math.max(from,to),count:0,dirs:new Set(),positions:[]});
      const total=totals.get(pairKey);
      total.count+=count; total.dirs.add(from+'>'+to); total.positions.push(...pair.positions.slice(0,count));
      if (!routes.has(key)) routes.set(key,routeGeometry(points[from],points[to],points));
      const curve=routes.get(key);
      const ends={'data-from':from,'data-to':to};
      const broadcast=!through(pair.direct,index);
      const trail=svgElement('path',{...ends,class:'edge-history'+(broadcast ? ' broadcast' : ''),d:curve.d,'data-count':count,
        'stroke-opacity':Math.min(.9,.45+.12*Math.log2(count)), 'stroke-width':broadcast ? 1.4 : Math.min(6,1.8+1.1*Math.log2(count))});
      history.append(trail);
      if (!frame.routes.has(key)) continue;
      const signal=svgElement('g',{...ends,class:'signal'});
      const path=svgElement('path',{class:'edge',d:curve.d,'marker-end':'url(#graph-arrow)'});
      const flow=svgElement('path',{class:'edge-flow',d:curve.d});
      const badge=svgElement('g',{...ends,class:'seq-badge',transform:`translate(${curve.x} ${curve.y})`});
      const caption='#'+event.seq, width=caption.length*7+14;
      const text=svgElement('text',{y:4,'text-anchor':'middle'}); text.textContent=caption;
      badge.append(svgElement('rect',{x:-width/2,y:-9,width,height:18,rx:9}),text);
      signal.append(path,flow); current.append(signal); labels.append(badge);
    }
    trails.replaceChildren(history); signals.replaceChildren(current); badges.replaceChildren(labels);
    drawPairs(totals,index);
    // A wider detour can extend outside the original node-based viewBox.
    // Grow it only when discovering a route, so stepping back does not zoom in.
    if (routes.size!==cachedCount) {
      const box=map.viewBox.baseVal, extent=trails.getBBox();
      const labelMargin=String(getBoard().head).length*3.5+16;
      const left=Math.min(box.x,extent.x-labelMargin), top=Math.min(box.y,extent.y-13);
      const width=Math.max(box.x+box.width,extent.x+extent.width+labelMargin)-left;
      const height=Math.max(box.y+box.height,extent.y+extent.height+13)-top;
      if (width!==box.width || height!==box.height) sizeMap(left,top,width,height);
    }
    accentNeighbors();
  }

  // Wide boards keep a readable fixed scale; narrow panels fit the whole map to their width.
  function sizeMap(left,top,width,height) {
    map.setAttribute('viewBox',[left,top,width,height].join(' '));
    const narrow=$('graph').classList.contains('narrow');
    map.style.minWidth=narrow ? '' : Math.round(width*.73)+'px';
    map.style.width=narrow ? '' : Math.round(width*1.06)+'px';
  }

  const tickKinds=new WeakMap();
  function tickKind(m) {
    if (!tickKinds.has(m)) {
      let found='';
      for (const match of tokens(prose(m.text))) {
        if (match[0]==='[blocked]') { found='blocked'; break; }
        if (match[0]==='[done]') found='done';
      }
      tickKinds.set(m,found);
    }
    return tickKinds.get(m);
  }
  function drawTicks(messages,index) {
    const strip=$('ticks');
    if (strip.childElementCount!==messages.length) {
      strip.replaceChildren(...messages.map(m=>el('i',undefined,tickKind(m))));
      strip.classList.toggle('dense',messages.length>60);
    }
    Array.from(strip.children).forEach((tick,i)=>{
      tick.classList.toggle('now',i===index);
      tick.classList.toggle('future',i>index);
    });
  }

  function drawEvent(m) {
    const card=$('graph-event');
    card.replaceChildren();
    if (!m) { card.append(el('p','暂无回放消息','quiet')); return; }
    const top=el('div',undefined,'event-head');
    const route=el('div',undefined,'event-route');
    route.append(el('strong','@'+m.from));
    const targets=mentions(m);
    if (targets.length) route.append(el('span','→','route-arrow'),el('span',targets.map(n=>'@'+n).join('、')));
    if (targets.includes('all') && !m.broadcast_recipients) route.append(el('small','未记录广播名单'));
    const time=el('time',new Date(m.timestamp).toLocaleString()); time.dateTime=m.timestamp;
    top.append(ref(m.seq),route,time);
    const summary=el('p',undefined,'event-summary');
    let start=0;
    for (const match of tokens(prose(m.text))) {
      if (!match[1] && !match[0].startsWith('[')) continue;
      summary.append(m.text.slice(start,match.index));
      summary.append(el('mark',match[0],match[1]?'mention':match[0].slice(1,-1)));
      start=match.index+match[0].length;
    }
    summary.append(m.text.slice(start)); card.append(top,summary);
  }

  function drawDetail() {
    const detail=$('graph-detail'), n=model?.nodes[selected];
    detail.replaceChildren(); detail.hidden=!n;
    if (!n) return;
    const head=el('div',undefined,'detail-head'), close=el('button','×','detail-close');
    close.setAttribute('aria-label','取消选中');
    close.onclick=()=>{choose(n.id);rendered.get(n.id)?.root.focus();};
    head.append(el('strong',n.label),close); detail.append(head);
    const board=getBoard(), members=new Map(board.members.map(m=>[m.name,m]));
    const member=members.get(n.names[0]);
    const desc=n.kind==='member' ? [member?.owns].flat().filter(Boolean).join(' · ') || n.description : n.description;
    detail.append(el('p',desc,'desc'));
    const chips=el('div',undefined,'member-states');
    for (const name of n.names) {
      const state=members.get(name)?.state;
      const liveState=position===null ? graphStates[state] : '';
      chips.append(el('span','@'+name+(liveState?' · '+liveState:''),'member-chip '+(liveState?state:'')));
    }
    detail.append(chips);
    const links=el('div',undefined,'graph-links'), messages=getMessages();
    const index=position ?? messages.length-1;
    for (const row of n.activity) {
      if (row.index>index) break;
      const link=ref(messages[row.index].seq);
      link.prepend(el('span',row.sent && row.received ? '收发' : row.sent ? '发出' : '收到'));
      links.append(link);
    }
    if (!links.childElementCount) links.append(el('span','暂无关联消息','quiet'));
    detail.append(links);
  }

  function stop() {
    clearInterval(timer); timer=undefined;
    $('play').dataset.playing='false';
    $('play').setAttribute('aria-label','播放'); $('play').title='播放';
  }
  function draw() {
    const board=getBoard(),messages=getMessages(),last=messages.length-1;
    const index=position ?? last,event=messages[index];
    const slider=$('timeline');
    slider.max=Math.max(1,messages.length); slider.value=Math.max(1,index+1);
    slider.style.setProperty('--played',(last>0 ? index/last*100 : 0)+'%');
    slider.disabled=!messages.length; $('previous').disabled=index<=0; $('next').disabled=index>=last;
    $('play').disabled=messages.length<2; $('live').setAttribute('aria-pressed',String(position===null));
    $('graph').classList.toggle('historical',position!==null);
    $('moment').textContent=event ? (position===null?'最新':'回放')+' · #'+event.seq+' / '+messages.length : '尚无消息';
    drawEvent(event);
    drawTicks(messages,index);
    if (!board) { reset(); return; }
    const key=JSON.stringify([mode,board.swarm_id,board.members.map(m=>[m.name,m.role]),board.plan?.threads]);
    if (key!==signature) {
      signature=key; model=topology(board,mode,mentions); selected=pointer=focus=null;
      cards.replaceChildren(); rendered.clear(); geometryKey=undefined;
    }
    model.extend(messages);
    const visible=model.nodes.filter(n=>n.first<=index);
    const narrow=viewport.clientWidth<520;
    $('graph').classList.toggle('narrow',narrow);
    const points=layout(visible,narrow);
    const geometry=visible.length+':'+narrow;
    if (geometry!==geometryKey) {
      geometryKey=geometry;
      routes.clear();
      const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
      const [padLeft,padTop,padRight,padBottom]=narrow ? [84,70,84,70] : [100,85,132,76];
      const left=Math.min(...xs)-padLeft,top=Math.min(...ys)-padTop;
      const width=Math.max(...xs)+padRight-left,height=Math.max(...ys)+padBottom-top;
      sizeMap(left,top,width,height);
    }
    const frame=model.frames[index];
    syncNodes(visible,points,frame,new Map(board.members.map(m=>[m.name,m])));
    drawEdges(index,frame,event,points); drawDetail();
  }
  function reset() {
    stop(); selected=pointer=focus=position=null; model=signature=geometryKey=undefined;
    rendered.clear(); routes.clear(); cards.replaceChildren(); trails.replaceChildren(); signals.replaceChildren(); badges.replaceChildren();
    $('graph-detail').replaceChildren(); $('graph-detail').hidden=true;
    $('ticks').replaceChildren(); $('pairs').replaceChildren(el('p','暂无消息','quiet'));
    drawEvent(null);
  }
  function seek(index) {
    stop(); position=Math.max(0,Math.min(getMessages().length-1,index)); draw();
  }
  $('previous').onclick=()=>seek((position ?? getMessages().length-1)-1);
  $('next').onclick=()=>seek((position ?? getMessages().length-1)+1);
  $('timeline').oninput=()=>seek(Number($('timeline').value)-1);
  $('live').onclick=()=>{stop(); position=null; draw();};
  $('play').onclick=()=>{
    if (timer) { stop(); return; }
    if (position===null || position>=getMessages().length-1) position=0;
    $('play').dataset.playing='true'; $('play').setAttribute('aria-label','暂停'); $('play').title='暂停';
    draw();
    timer=setInterval(()=>{
      position++;
      if (position>=getMessages().length-1) stop();
      draw();
    },1000);
  };
  for (const button of document.querySelectorAll('[data-mode]')) button.onclick=()=>{
    mode=button.dataset.mode;
    for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed',String(b===button));
    draw();
  };
  let previousNarrow;
  new ResizeObserver(()=>{
    const narrow=viewport.clientWidth<520;
    if (viewport.clientWidth && narrow!==previousNarrow) { previousNarrow=narrow; draw(); }
  }).observe(viewport);
  return {draw,stop,reset};
}
