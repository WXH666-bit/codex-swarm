import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function client(config, packageRoot, dataRoot) {
  const expand = text => text.replaceAll('${PLUGIN_ROOT}', packageRoot);
  const child = spawn(config.command, config.args.map(expand), {
    cwd: expand(config.cwd), windowsHide: true, stdio: 'pipe',
    env: { ...process.env, CODEX_SWARM_DATA_DIR: dataRoot },
  });
  const waiting = new Map(), protocolErrors = [];
  let sequence = 0, stderr = '';
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  createInterface({ input: child.stdout }).on('line', raw => {
    try {
      const frame = JSON.parse(raw);
      assert.equal(frame.jsonrpc, '2.0');
      assert.equal(Object.hasOwn(frame, 'result') !== Object.hasOwn(frame, 'error'), true);
      const handler = waiting.get(frame.id);
      assert.ok(handler, 'unexpected stdout frame: ' + raw);
      waiting.delete(frame.id);
      handler.resolve(frame);
    } catch (error) { protocolErrors.push(error); }
  });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      for (const job of waiting.values()) job.reject(new Error('子进程结束 ' + code + ' ' + stderr));
      resolve(code);
    });
  });
  function exchange(id, raw) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { waiting.delete(id); reject(new Error('stdio 超时 ' + raw + ' ' + stderr)); }, 14000);
      waiting.set(id, {
        resolve: frame => { clearTimeout(timeout); resolve(frame); },
        reject: error => { clearTimeout(timeout); reject(error); },
      });
      child.stdin.write(raw + '\n');
    });
  }
  function request(method, params) {
    const id = ++sequence;
    return exchange(id, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  }
  async function call(name, args = {}, meta) {
    const frame = await request('tools/call', { name, arguments: args, _meta: meta });
    assert.ok(frame.result, JSON.stringify(frame.error));
    if (frame.result.isError) throw new Error(frame.result.content[0].text);
    const data = frame.result.structuredContent;
    assert.deepEqual(JSON.parse(frame.result.content[0].text), data);
    return data;
  }
  return {
    call, request, exchange,
    notify(method) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'); },
    async stop() {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
      assert.equal(await closed, 0, stderr);
      assert.deepEqual(protocolErrors, []);
    },
  };
}
