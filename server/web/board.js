import { mountBoard } from './board-view.mjs';
import { workspaceKey } from './workspace.mjs';
import { mountRelations } from './relations.mjs';
import { prose, tokens } from './text.mjs';

async function get(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('看板读取失败（' + response.status + '）');
  return response.json();
}

mountBoard({
  initialSwarm: new URL(location.href).searchParams.get('swarm'),
  initialWorkspace: new URL(location.href).searchParams.get('workspace'),
  workspaceKey,
  history: () => get('/api/swarms?include=unavailable'),
  board: (id, since) => get('/api/swarms/' + id + '?since=' + since),
  imageUrl: async (id, image) => '/api/swarms/' + id + '/images/' + image,
  async remove(id, force) {
    const response = await fetch('/api/swarms/' + id + (force ? '?force=1' : ''), {
      method: 'DELETE', headers: { 'X-Codex-Swarm': '1' },
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
  },
  remember(id, workspace) {
    const url = new URL(location.href);
    for (const [key,value] of [['swarm',id], ['workspace',workspace]]) {
      if (value) url.searchParams.set(key,value);
      else url.searchParams.delete(key);
    }
    url.hash = '';
    history.replaceState(null,'',url);
  },
}, prose, tokens, mountRelations);
