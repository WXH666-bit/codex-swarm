import { readFile } from 'node:fs/promises';
import { ensureDashboard, dashboardUrl } from './dashboard-process.mjs';
import { databasePath } from './store.mjs';

export const panelResource = {
  uri: 'ui://codex-swarm/board-v2.html', name: 'Swarm 看板', mimeType: 'text/html;profile=mcp-app',
};

export async function panelHtml() {
  const asset = name => readFile(new URL('./web/' + name, import.meta.url), 'utf8');
  const [page, css, text, paths, graph, view, bridge] = await Promise.all(
    ['index.html', 'board.css', 'text.mjs', 'workspace.mjs', 'relations.mjs', 'board-view.mjs', 'panel-bridge.mjs'].map(asset));
  // Embed the artwork for the sandboxed panel alongside its styles and scripts.
  let styles = css;
  for (const name of ['worker', 'coordinator', 'verifier']) {
    const data = await readFile(new URL('./web/' + name + '.png', import.meta.url));
    styles = styles.replace('/' + name + '.png', 'data:image/png;base64,' + data.toString('base64'));
  }
  const logo = await readFile(new URL('../assets/swarm.png', import.meta.url));
  const brandedPage = page.replaceAll('"/swarm.png"', '"data:image/png;base64,' + logo.toString('base64') + '"');
  return brandedPage.replace('<link rel="stylesheet" href="/board.css">', () => '<style>' + styles + '</style>')
    .replace('<script src="/board.js" type="module"></script>', () =>
      '<script type="module">' + [text, paths, graph, view, bridge, 'startPanel();'].join('\n') + '</script>');
}

export async function readPanelData({ swarm_id, workspace, since = 0, image_id }) {
  let path = 'api/swarms?include=unavailable';
  if (workspace) path += '&workspace=' + encodeURIComponent(workspace);
  if (swarm_id) {
    databasePath(swarm_id); // The local API accepts only validated swarm and image IDs.
    path = 'api/swarms/' + swarm_id + (image_id ? '/images/' + image_id : '?since=' + since);
  } else if (image_id || since) {
    throw new Error('缺少 swarm_id');
  }
  const { port } = await ensureDashboard();
  const response = await fetch(dashboardUrl(port) + path, { redirect: 'error' });
  if (!response.ok) throw new Error('看板数据不可用（' + response.status + '）');
  if (image_id) {
    const mimeType = response.headers.get('content-type');
    if (!['image/png','image/jpeg','image/gif','image/webp'].includes(mimeType)) throw new Error('截图格式不可用');
    return { content: [{ type: 'image', mimeType, data: Buffer.from(await response.arrayBuffer()).toString('base64') }] };
  }
  const data = await response.json();
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}
