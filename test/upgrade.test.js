// 0.10.0 升级：尾部 notice 提醒、额度/间隔/工作区过滤、压缩重置、off 档持久化。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createObserver } from '../lib/session-observer.js';
import { decide, thresholds, isWorkspaceEnabled, NOTICE_KIND } from '../lib/reminder-policy.js';

const text = value => ({ type: 'text', text: value });
const tool = id => ({ type: 'tool-call', id });
const user = { role: 'user', source: { kind: 'user' }, content: [text('继续')] };

test('每回合额度、重复步数与最短间隔限制补提醒，卡住兜底不受额度限制', () => {
  const limits = thresholds('standard', { maxPerTurn: 2, repeatAfterSteps: 4, minReminderIntervalMs: 10_000 });
  const base = { active: true, silentSteps: 10, silentToolCalls: 10, lastTextAt: 0, backoffUntil: 0 };
  assert.ok(decide({ ...base, remindersSent: 0, lastReminderSteps: null, lastReminderAt: 0 }, limits, 100_000));
  assert.equal(decide({ ...base, remindersSent: 1, lastReminderSteps: 8, lastReminderAt: 0 }, limits, 100_000), null);
  assert.equal(decide({ ...base, remindersSent: 1, lastReminderSteps: 6, lastReminderAt: 95_000 }, limits, 100_000), null);
  assert.equal(decide({ ...base, remindersSent: 1, lastReminderSteps: 6, lastReminderAt: 80_000 }, limits, 100_000).reason, 'threshold');
  assert.equal(decide({ ...base, remindersSent: 2, silentSteps: 12, lastReminderSteps: 8, lastReminderAt: 0 }, limits, 100_000), null);
  assert.equal(decide({ ...base, remindersSent: 2, silentSteps: 40, stuckSent: false }, limits, 100_000).reason, 'stuck');
});

test('工作区黑白名单按路径前缀匹配，未知工作区遵守策略', () => {
  const session = { header: { cwd: 'D:\\Work\\proj' } };
  assert.equal(isWorkspaceEnabled(session, {}), true);
  assert.equal(isWorkspaceEnabled(session, { disabledWorkspaces: ['D:\\Work'] }), false);
  assert.equal(isWorkspaceEnabled(session, { disabledWorkspaces: ['D:\\Workshop'] }), true);
  assert.equal(isWorkspaceEnabled(session, { enabledWorkspaces: ['D:\\Work'] }), true);
  assert.equal(isWorkspaceEnabled(session, { enabledWorkspaces: ['D:\\Other'] }), false);
  assert.equal(isWorkspaceEnabled({}, { enabledWorkspaces: ['D:\\Work'] }), true);
  assert.equal(isWorkspaceEnabled({}, { enabledWorkspaces: ['D:\\Work'], unknownWorkspacePolicy: 'deny' }), false);
});

test('只有明确的压缩完成事件才重置额度并按 ID 去重', () => {
  const observer = createObserver();
  const session = {};
  let seq = 0;
  const emit = (type, data) => observer.observe(session, { type, data, seq: ++seq }, 1000 + seq);
  emit('turn/start', { turn: 1 });
  emit('step/start', { turn: 1, step: 1 });
  emit('user/message', user);
  emit('assistant/message', { turn: 1, step: 1, message: { content: [tool('a')] } });
  const state = observer.stateOf(session);
  state.remindersSent = 2;
  state.lastReminderSteps = 1;
  state.backoffUntil = 999_999;
  assert.equal(emit('compaction/start', { turn: 1, compactionId: 'c1' }), undefined);
  assert.equal(state.silentSteps, 1);
  assert.equal(emit('compaction/summary', { turn: 1, compactionId: 'c1' }).kind, 'compaction-reset');
  assert.equal(state.silentSteps, 0);
  assert.equal(state.remindersSent, 0);
  assert.equal(state.backoffUntil, 0);
  assert.equal(emit('compaction/end', { turn: 1, compactionId: 'c1' }), undefined);
  emit('assistant/message', { turn: 1, step: 1, interrupted: true });
  emit('step/start', { turn: 1, step: 2 });
  emit('assistant/message', { turn: 1, step: 2, message: { content: [tool('b')] } });
  assert.equal(state.silentSteps, 1);
  assert.equal(emit('compaction/end', { turn: 1, compactionId: 'c2', error: 'failed' }), undefined);
  assert.equal(state.silentSteps, 1);
});

async function loadPlugin(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'blue-moon-upgrade-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const source = path.resolve(import.meta.dirname, '..');
  for (const item of ['lib', 'prompt', 'package.json']) {
    await fs.cp(path.join(source, item), path.join(folder, item), { recursive: true });
  }
  process.env.BLUE_MOON_STATE_FILE = path.join(folder, 'state.json');
  const plugin = await import(pathToFileURL(path.join(folder, 'lib', 'index.js')).href + '?v=' + Date.now());
  const rec = { events: {}, sections: [], contexts: [], routes: [] };
  const ctx = {
    systemPrompt: {
      section: entry => { rec.sections.push(entry); return () => {}; },
      context: entry => { rec.contexts.push(entry); return () => {}; },
    },
    webServer: { register: entry => { rec.routes.push(entry); return () => {}; } },
    on: (name, listener) => { (rec.events[name] ||= []).push(listener); return () => {}; },
    inject: (deps, callback) => { callback(ctx); },
    effect: callback => callback(),
  };
  plugin.apply(ctx, { intensity: 'standard', reminder: { maxSilentSteps: 1, maxSilentToolCalls: 0, maxSilenceMs: 0, maxPerTurn: 2, repeatAfterSteps: 1 } });
  return { plugin, rec, folder };
}

test('tools/post-execute 在工具返回时追加 notice，且同一待消费提醒不重复挂', async t => {
  const { plugin, rec } = await loadPlugin(t);
  t.after(() => { delete process.env.BLUE_MOON_STATE_FILE; });
  const agent = { session: { header: {} } };
  let seq = 0;
  const emit = (type, data) => { for (const listener of rec.events['session/event'] || []) listener(agent.session, { type, data, seq: ++seq }); };
  emit('turn/start', { turn: 1 });
  emit('step/start', { turn: 1, step: 1 });
  emit('user/message', user);
  emit('assistant/message', { turn: 1, step: 1, message: { content: [tool('one')] } });
  const downstream = { additionalContexts: [{ id: 'keep', role: 'user', content: [] }] };
  const hook = rec.events['tools/post-execute'][0];
  const result = await hook({ agent }, {}, async () => downstream);
  assert.equal(result.additionalContexts.length, 2);
  assert.equal(result.additionalContexts[1], downstream.additionalContexts[0]);
  const notice = result.additionalContexts[0];
  assert.equal(notice.role, 'user');
  assert.equal(notice.source.kind, NOTICE_KIND);
  assert.equal(notice.source.form, 'notice');
  assert.match(notice.content[0].text, /过程汇报提醒：你已连续 1 个执行步骤没有公开正文/);
  assert.equal(agent.session ? true : true, true);
  const again = await hook({ agent }, {}, async () => downstream);
  assert.equal(again, downstream);
  const state = JSON.parse(await fs.readFile(process.env.BLUE_MOON_STATE_FILE, 'utf8'));
  assert.equal(state.version, plugin.VERSION);
  assert.equal(state.metrics.reminders.ack, 1);
  assert.equal(state.lastReminder.channel, 'notice');
});

test('配置路由支持 off 档写入与回读，非法档位给出原因', async t => {
  const { rec, folder } = await loadPlugin(t);
  t.after(() => { delete process.env.BLUE_MOON_STATE_FILE; });
  const route = rec.routes[0];
  const call = async (method, payload) => {
    const raw = payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))];
    const req = {
      method, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:59998' },
      async *[Symbol.asyncIterator]() { for (const chunk of raw) yield chunk; },
    };
    const res = { status: 0, body: '', headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
    await route.handler(req, res);
    return { status: res.status, body: JSON.parse(res.body) };
  };
  const off = await call('POST', { intensity: 'off' });
  assert.equal(off.status, 200);
  assert.equal(off.body.intensity, 'off');
  assert.equal(off.body.active, false);
  assert.equal(rec.sections[0].text({ agent: undefined }), '');
  const got = await call('GET');
  assert.equal(got.body.intensity, 'off');
  const saved = JSON.parse(await fs.readFile(path.join(folder, '.config.json'), 'utf8'));
  assert.equal(saved.intensity, 'off');
  const on = await call('POST', { intensity: 'verbose' });
  assert.equal(on.body.intensity, 'verbose');
  assert.match(rec.sections[0].text({ agent: undefined }), /详细档/);
  const bad = await call('POST', { intensity: 'turbo' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.ok, false);
  assert.equal(bad.body.message, '未知的播报档位');
});
