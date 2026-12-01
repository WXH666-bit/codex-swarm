import { createInterface } from 'node:readline';
import { tools, validate, coordinatorId } from './contracts.mjs';
import { createBoard, operate, withBoard, deleteBoard, listBoards } from './store.mjs';
import { ensureDashboard, dashboardUrl } from './dashboard-process.mjs';
import { panelHtml, panelResource, readPanelData } from './panel.mjs';

import { workspaceKey } from './web/workspace.mjs';

const catalog = new Map(tools.map(tool => [tool.name, tool]));
async function callTool({ name, arguments: args = {}, _meta } = {}) {
  const tool = catalog.get(name);
  if (!tool) throw new Error('未知工具 ' + name);
  validate(tool.inputSchema, args);
  if (name === 'swarm_list') return listBoards(args);
  if (name === 'swarm_delete') return deleteBoard(args.swarm_id, args.force);
  if (name === 'swarm_init') {
    const id = coordinatorId(_meta, args.coordinator_thread_id);
    const info = await ensureDashboard();
    const swarm_id = createBoard(args, id);
    return { swarm_id, dashboard_url: dashboardUrl(info.port, swarm_id), status: 'running' };
  }
  if (name === 'swarm_open_board') {
    if (args.swarm_id) withBoard(args.swarm_id, false, db => {
      if (args.workspace && workspaceKey(args.workspace) !== workspaceKey(db.prepare('SELECT workspace FROM swarm').get().workspace))
        throw new Error('Swarm 不属于指定目录');
    });
    const info = await ensureDashboard();
    return { dashboard_url: dashboardUrl(info.port, args.swarm_id, args.workspace) };
  }
  const result = operate(name, args);
  if (name === 'swarm_status') {
    const info = await ensureDashboard();
    result.dashboard_url = dashboardUrl(info.port, args.swarm_id);
  }
  return result;
}

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const errorReply = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
async function handle(line) {
  let packet;
  try { packet = JSON.parse(line); }
  catch { return errorReply(null, -32700, 'Parse error'); }
  if (packet?.jsonrpc !== '2.0' || typeof packet.method !== 'string')
    return errorReply(null, -32600, 'Invalid request');
  const { id, method, params } = packet;
  if (id === undefined) return;
  let result;
  switch (method) {
    case 'initialize':
      result = {
        protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'codex-swarm', version: '0.4.5' },
      };
      break;
    case 'ping': result = {}; break;
    case 'tools/list': result = { tools }; break;
    case 'resources/list': result = { resources: [panelResource] }; break;
    case 'resources/templates/list': result = { resourceTemplates: [] }; break;
    case 'resources/read':
      if (![panelResource.uri, 'ui://codex-swarm/board-v1.html'].includes(params?.uri)) return errorReply(id, -32002, 'Resource not found');
      result = { contents: [{ uri: params.uri, mimeType: panelResource.mimeType, text: await panelHtml() }] };
      break;
    case 'tools/call':
      try {
        if (params?.name === 'swarm_board_data') {
          const args = params.arguments ?? {};
          validate(catalog.get(params.name).inputSchema, args);
          result = await readPanelData(args);
          break;
        }
        const data = await callTool(params);
        result = { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
      } catch (error) {
        result = { isError: true, content: [{ type: 'text', text: error.message }], structuredContent: { error: error.message } };
      }
      break;
    default: return errorReply(id, -32601, 'Method not found');
  }
  return { jsonrpc: '2.0', id, result };
}

// One JSON-RPC frame per line. Child HTTP processes never inherit these streams.
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  const reply = await handle(line);
  if (reply !== undefined) process.stdout.write(JSON.stringify(reply) + '\n');
}
