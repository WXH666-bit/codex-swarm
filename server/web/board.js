import { mountBoard } from './board-view.mjs';
import { mountRelations } from './relations.mjs';
import { prose, tokens } from './text.mjs';

async function get(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('看板读取失败（' + response.status + '）');
  return response.json();
}

mountBoard({
  initialSwarm: new URL(location.href).searchParams.get('swarm'),
  history: () => get('/api/swarms?include=unavailable'),
  board: (id, since) => get('/api/swarms/' + id + '?since=' + since),
  imageUrl: async (id, image) => '/api/swarms/' + id + '/images/' + image,
  remember: id => history.replaceState(null, '', '?swarm=' + encodeURIComponent(id)),
}, prose, tokens, mountRelations);
