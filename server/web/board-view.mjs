export function mountBoard(api, prose, tokens) {
  const $ = id => document.getElementById(id);
  const el = (tag, value, css) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (css) node.className = css;
    return node;
  };
  const empty = text => el('p', text, 'quiet');
  let selected = api.initialSwarm;
  let board, cursor = 0, revision = 0, focused = 0;
  const cache = new Map();
  const messages = [];
  function changed(key, value) {
    const signature = JSON.stringify(value);
    if (cache.get(key) === signature) return false;
    cache.set(key, signature);
    return true;
  }
  function options(select, entries, value) {
    select.replaceChildren(...entries.map(([label, id]) => new Option(label, id)));
    select.value = value;
  }
  function drawDetails(b) {
    $('title').textContent = b.title;
    $('status').textContent = b.status === 'completed' ? 'Completed' : 'Running';
    $('summary').textContent = b.summary ?? '';
    $('active').textContent = b.members.filter(m => m.state === 'working').length;
    $('total').textContent = b.head;
    if (changed('plan', b.plan)) {
      const plan = $('plan');
      plan.replaceChildren();
      if (b.plan) {
        plan.append(el('h3', b.plan.goal.title), el('p', b.plan.goal.line));
        for (const group of b.plan.threads) {
          const block = el('div', undefined, 'group');
          block.append(el('h3', group.title), el('p', group.goal), el('small', group.tasks.join(' · ')));
          plan.append(block);
        }
      } else plan.append(empty('尚未登记计划'));
    }
    if (changed('roster', b.members)) {
      $('roster').replaceChildren(...b.members.map(m => {
        const item = el('div', undefined, 'member');
        const head = el('div', undefined, 'member-head');
        head.append(el('strong', m.name), el('span', m.state, 'state ' + m.state));
        const owns = Array.isArray(m.owns) ? m.owns.join('、') : m.owns;
        item.append(head, el('small', [m.role, owns].filter(Boolean).join(' · ')),
          el('small', '聊天 ' + m.thread_id), el('small', '已读 #' + m.last_read_seq));
        return item;
      }));
    }
    const names = b.members.map(m => m.name);
    if (changed('names', names)) options($('filter'), [['全部成员', ''], ...names.map(n => [n, n])], $('filter').value);
    if (changed('shots', b.screenshots)) {
      const timeline = $('shots');
      timeline.replaceChildren(...b.screenshots.map(s => {
        const button = el('button', undefined, 'shot');
        const img = el('img');
        button.disabled = true;
        api.imageUrl(selected, s.id).then(url => {
          img.src = url;
          button.disabled = false;
        }).catch(() => { img.alt = s.caption + '（截图不可用）'; });
        img.loading = 'lazy';
        img.alt = s.caption;
        button.append(img, el('span', '#' + s.seq + ' · ' + s.caption));
        button.onclick = () => {
          $('large').src = img.src;
          $('large').alt = s.caption;
          $('caption').textContent = '#' + s.seq + ' · ' + s.caption;
          $('viewer').showModal();
        };
        return button;
      }));
      if (!b.screenshots.length) timeline.append(empty('尚无验收截图'));
    }
  }
  function ref(seq) {
    const a = el('a', '#' + seq, 'seq');
    a.href = '#m' + seq;
    if (!api.remember) a.onclick = event => {
      event.preventDefault();
      reveal(Number(seq));
    };
    return a;
  }
  function article(m) {
    const item = el('article');
    item.id = 'm' + m.seq;
    const meta = el('div', undefined, 'meta');
    const time = el('time', new Date(m.timestamp).toLocaleString());
    time.dateTime = m.timestamp;
    meta.append(ref(m.seq), el('strong', m.from), el('small', m.channel), time);
    const body = el('p');
    let start = 0;
    for (const match of tokens(prose(m.text))) {
      body.append(m.text.slice(start, match.index));
      body.append(match[0][0] === '#' ? ref(match[0].slice(1)) :
        el('mark', match[0], match[0] === '[blocked]' ? 'blocked' : ''));
      start = match.index + match[0].length;
    }
    body.append(m.text.slice(start));
    item.append(meta, body);
    return item;
  }
  function drawMessages(reset = false, additions = messages) {
    const flow = $('messages'), from = $('filter').value;
    const atEnd = flow.scrollTop + flow.clientHeight >= flow.scrollHeight - 12;
    if (reset) flow.replaceChildren();
    flow.querySelector('.quiet')?.remove();
    flow.append(...additions.filter(m => !from || m.from === from).map(article));
    if (!flow.childElementCount) flow.append(empty('暂无匹配消息'));
    if (atEnd && !location.hash) flow.scrollTop = flow.scrollHeight;
  }
  function jump() {
    const match = /^#m(\d+)$/.exec(location.hash);
    if (match) reveal(Number(match[1]));
  }
  function reveal(seq) {
    if (seq > cursor) return;
    if (!$('m' + seq) && $('filter').value) {
      $('filter').value = '';
      drawMessages(true);
    }
    $('m' + focused)?.classList.remove('focused');
    const target = $('m' + seq);
    target?.classList.add('focused');
    target?.scrollIntoView({ block: 'nearest' });
    focused = seq;
  }
  async function refresh() {
    const current = ++revision;
    try {
      const { boards: list, unavailable } = await api.history();
      if (current !== revision) return;
      const warning = unavailable.length ? '暂时无法读取的 Swarm：' + unavailable.join('、') : '';
      if (!selected) selected = list[0]?.swarm_id;
      if (changed('history', list)) options($('history'), list.map(s => [s.title, s.swarm_id]), selected ?? '');
      if (!selected || unavailable.includes(selected)) {
        $('notice').textContent = warning || '尚无 Swarm';
        return;
      }
      do {
        const data = await api.board(selected, cursor);
        if (current !== revision) return;
        board = data;
        drawDetails(board);
        if (board.messages.length) {
          messages.push(...board.messages);
          cursor = messages.at(-1).seq;
          drawMessages(false, board.messages);
        } else if (!messages.length) drawMessages(true);
        if (!focused && location.hash) jump();
      } while (cursor < board.head);
      $('notice').textContent = warning;
    } catch (error) {
      if (current === revision) $('notice').textContent = error.message;
    }
  }
  function selectBoard(id) {
    if (!id || id === selected) return;
    selected = id;
    api.remember?.(id);
    revision++; focused = 0; cursor = 0;
    cache.clear(); messages.length = 0; $('filter').value = ''; drawMessages(true);
    refresh();
  }
  $('history').onchange = () => selectBoard($('history').value);
  $('filter').onchange = () => drawMessages(true);
  window.addEventListener('hashchange', jump);
  async function poll() { await refresh(); setTimeout(poll, 2000); }
  poll();
  return selectBoard;
}
