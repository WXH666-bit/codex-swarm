// Runs inside the MCP App iframe. The host forwards these tool calls to this plugin.
export async function startPanel() {
  let nextId = 0, origin = '*', selected, workspace, selectBoard;
  const pending = new Map();
  // Follow the host's light or dark theme when it reports one; otherwise the system setting applies.
  function applyTheme(context) {
    const theme = context?.theme;
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  }
  function send(message) {
    window.parent.postMessage({ jsonrpc: '2.0', ...message }, origin);
  }
  function request(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Codex 看板请求超时'));
      }, 20000);
      pending.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }
  window.addEventListener('message', event => {
    if (event.source !== window.parent || (origin !== '*' && event.origin !== origin)) return;
    const msg = event.data;
    if (msg?.jsonrpc !== '2.0') return;
    const job = pending.get(msg.id);
    if (job && !msg.method) {
      if (origin === '*' && event.origin !== 'null') origin = event.origin;
      clearTimeout(job.timer);
      pending.delete(msg.id);
      if (msg.error) job.reject(new Error(msg.error.message));
      else job.resolve(msg.result);
    } else if (msg.method === 'ui/notifications/tool-input') {
      selected = msg.params?.arguments?.swarm_id;
      workspace = msg.params?.arguments?.workspace;
      selectBoard?.(selected, workspace ?? '');
    } else if (msg.method === 'ui/notifications/host-context-changed') {
      applyTheme(msg.params);
    } else if (msg.method === 'ui/resource-teardown' && msg.id !== undefined) {
      send({ id: msg.id, result: {} });
    } else if (msg.method === 'ping' && msg.id !== undefined) {
      send({ id: msg.id, result: {} });
    }
  });
  async function call(name, args) {
    const result = await request('tools/call', { name, arguments: args });
    if (result.isError) throw new Error(result.content?.[0]?.text || '看板读取失败');
    return result;
  }
  const read = args => call('swarm_board_data', args);
  try {
    const init = await request('ui/initialize', {
      appInfo: { name: 'codex-swarm', version: '0.4.1' }, appCapabilities: {}, protocolVersion: '2026-01-26',
    });
    applyTheme(init?.hostContext);
    send({ method: 'ui/notifications/initialized', params: {} });
    selectBoard = mountBoard({
      initialSwarm: selected,
      initialWorkspace: workspace,
      workspaceKey,
      remove: (swarm_id, force) => call('swarm_delete', {swarm_id, force}),
      history: async () => (await read({})).structuredContent,
      board: async (swarm_id, since) => (await read({ swarm_id, since })).structuredContent,
      imageUrl: async (swarm_id, image_id) => {
        const result = await read({ swarm_id, image_id });
        const image = result.content.find(item => item.type === 'image');
        if (!image) throw new Error('截图不可用');
        return 'data:' + image.mimeType + ';base64,' + image.data;
      },
    }, prose, tokens, mountRelations);
  } catch (error) {
    document.getElementById('notice').textContent = error.message;
  }
}
