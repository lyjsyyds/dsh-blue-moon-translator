// 宿主激活测试：不启动 DSH，用最小 ctx 验证三件事——
// 1) 宿主缺服务时插件仍能激活（不再整插件失效）；
// 2) 有 systemPrompt 时契约与提醒正常注册；
// 3) webServer 可缺省，存在时路由可用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const entry = path.join(root, 'lib', 'index.js');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'blue-moon-host-'));

function makeHost(services) {
  const rec = { sections: [], contexts: [], events: {}, routes: [], effects: [] };
  const ctx = {
    systemPrompt: services.systemPrompt ? {
      section(value) { rec.sections.push(value); return () => {}; },
      context(value) { rec.contexts.push(value); return () => {}; },
    } : undefined,
    webServer: services.webServer ? {
      register(value) { rec.routes.push(value); return () => {}; },
    } : undefined,
    on(event, listener) { (rec.events[event] ||= []).push(listener); return () => {}; },
    inject(deps, callback) {
      if (deps.every((dep) => Boolean(services[dep]))) return callback(ctx);
      return undefined;
    },
    effect(callback) {
      const dispose = callback();
      rec.effects.push(dispose);
      return dispose;
    },
  };
  return { ctx, rec };
}

async function loadPlugin(tag) {
  return import(pathToFileURL(entry).href + '?case=' + tag + '-' + Date.now());
}

test('缺服务时不抛错，也不注册任何东西', async () => {
  const before = fs.readdirSync(temp).length;
  const mod = await loadPlugin('bare');
  const { ctx, rec } = makeHost({});
  assert.doesNotThrow(() => mod.apply(ctx, {}));
  assert.equal(rec.sections.length, 0);
  assert.equal(rec.contexts.length, 0);
  assert.equal(Object.keys(rec.events).length, 0);
  assert.equal(rec.routes.length, 0);
  assert.equal(fs.readdirSync(temp).length, before);
});

test('只有 systemPrompt 时：契约、提醒、事件、状态全部就位', async () => {
  const stateFile = path.join(temp, 'state-only.json');
  process.env.BLUE_MOON_STATE_FILE = stateFile;
  const mod = await loadPlugin('prompt');
  const { ctx, rec } = makeHost({ systemPrompt: true });
  mod.apply(ctx, { intensity: 'standard' });

  assert.equal(rec.sections.length, 1);
  assert.equal(rec.sections[0].name, 'blue-moon:contract');
  assert.equal(rec.contexts.length, 1);
  assert.equal(rec.contexts[0].name, 'blue-moon:progress');
  assert.deepEqual(Object.keys(rec.events).sort(), ['agent/assistant-stream', 'agent/pre-step', 'session/event', 'tools/post-execute']);
  assert.equal(rec.routes.length, 0);

  const text = rec.sections[0].text({ agent: undefined });
  assert.match(text, /执行中的沟通/);
  assert.match(text, /标准档/);

  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.version, mod.VERSION);
  assert.equal(state.template.source, 'file');
  assert.ok(state.template.bytes > 0);
  delete process.env.BLUE_MOON_STATE_FILE;
});

test('有 webServer 时路由可用，GET 返回当前档位', async () => {
  const mod = await loadPlugin('route');
  const { ctx, rec } = makeHost({ systemPrompt: true, webServer: true });
  mod.apply(ctx, { intensity: 'brief' });

  assert.equal(rec.routes.length, 1);
  const route = rec.routes[0];
  assert.equal(route.path, '/api/blue-moon-translator/config');
  assert.equal(route.kind, 'exact');

  const res = { status: 0, body: '', setHeader() {}, writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
  await route.handler({ method: 'GET', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:55607' } }, res);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).intensity, 'brief');
});

test('compact 模式（dsh-go）走精简契约', async () => {
  process.env.DSH_GO = '1';
  const mod = await loadPlugin('compact');
  const { ctx, rec } = makeHost({ systemPrompt: true });
  mod.apply(ctx, {});
  const text = rec.sections[0].text({ agent: undefined });
  assert.match(text, /手机精简版/);
  assert.doesNotMatch(text, /多步工作通常每完成一至三步/);
  delete process.env.DSH_GO;
});

test('enabled=false 时契约与提醒均为空串', async () => {
  const mod = await loadPlugin('off');
  const { ctx, rec } = makeHost({ systemPrompt: true });
  mod.apply(ctx, { enabled: false });
  assert.equal(rec.sections[0].text({ agent: undefined }), '');
  assert.equal(rec.contexts[0].text({ agent: undefined, signal: undefined }), '');
});
