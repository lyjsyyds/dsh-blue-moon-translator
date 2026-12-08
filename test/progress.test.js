import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createObserver } from '../lib/session-observer.js';
import { decide, thresholds } from '../lib/reminder-policy.js';

const text = value => ({ type: 'text', text: value });
const tool = id => ({ type: 'tool-call', id });
const user = { role: 'user', source: { kind: 'user' }, content: [text('继续')] };
const contextSource = sections => ({ kind: 'runtime-context', form: 'snapshot', sections });

function eventDriver(deliver) {
  let seq = 0;
  return (type, data, now = seq * 100) => deliver({ type, data, seq: ++seq }, now);
}

test('a real user input marks the first response, not the prior silent steps', () => {
  const observer = createObserver();
  const session = {};
  const emit = eventDriver((event, now) => observer.observe(session, event, now));
  const limits = thresholds('standard', {});
  emit('turn/start', { turn: 1 });
  emit('step/start', { turn: 1, step: 1 });
  emit('user/message', user);
  const state = observer.stateOf(session);
  assert.equal(decide(state, limits, 120_000), null);
  emit('user/message', { source: contextSource([]) });
  const silent = emit('assistant/message', {
    turn: 1, step: 1, message: { content: [{ type: 'reasoning', text: 'private' }, tool('one'), tool('one'), tool('two')] },
  });
  emit('step/end', { turn: 1, step: 1 });
  assert.equal(silent.firstReply, 'withoutText');
  assert.equal(state.silentToolCalls, 2);
  assert.equal(decide(state, limits, 500).reason, 'ack');
});

test('a missed acknowledgement leaves cadence and the independent stuck guard reachable', () => {
  const limits = thresholds('standard', {});
  const state = {
    active: true, inputMissed: true, ackAttempts: 1, silentSteps: 6, silentToolCalls: 9,
    lastTextAt: 0, backoffUntil: 20_000,
  };
  assert.equal(decide(state, limits, 500), null);
  assert.deepEqual(decide(state, limits, 20_000).hit, ['steps']);
  state.silentSteps = 40;
  assert.equal(decide(state, limits, 500).reason, 'stuck');
  state.stuckSent = true;
  assert.equal(decide(state, limits, 500), null);
});

test('only matching public text is observed across attempts and the committed step counts once', () => {
  const observer = createObserver();
  const session = {};
  const emit = eventDriver((event, now) => observer.observe(session, event, now));
  emit('turn/start', { turn: 1 });
  emit('step/start', { turn: 1, step: 1 });
  emit('user/message', user);
  observer.observeStream(session, { type: 'start', attemptId: 'a', turn: 1, step: 1 });
  assert.equal(observer.observeStream(session, {
    type: 'chunk', attemptId: 'a', chunk: { type: 'reasoning-delta', text: 'private' },
  }), undefined);
  assert.equal(observer.observeStream(session, { type: 'chunk', attemptId: 'a', chunk: { type: 'text-delta', text: '候选' } }), true);
  emit('assistant/attempt', { turn: 1, step: 1 });
  observer.observeStream(session, { type: 'start', attemptId: 'b', turn: 1, step: 1 });
  assert.equal(observer.observeStream(session, { type: 'chunk', attemptId: 'a', chunk: { type: 'text-delta', text: 'stale' } }), undefined);
  assert.equal(observer.observeStream(session, { type: 'chunk', attemptId: 'b', chunk: { type: 'text-delta', text: '我先复查。' } }), true);
  const message = { turn: 1, step: 1, message: { content: [text('我先复查。'), tool('one')] } };
  const change = emit('assistant/message', message);
  assert.equal(change.kind, 'commentary');
  assert.equal(change.firstReply, 'withText');
  assert.equal(change.streamed, true);
  assert.equal(emit('assistant/message', message), undefined);
  emit('step/end', { turn: 1, step: 1 });
  assert.equal(observer.stateOf(session).silentSteps, 0);
});

test('cancelled steps and new turns discard their pending hint and backoff', () => {
  const observer = createObserver();
  const session = {};
  const emit = eventDriver((event, now) => observer.observe(session, event, now));
  emit('turn/start', { turn: 1 });
  emit('step/start', { turn: 1, step: 1 });
  const state = observer.stateOf(session);
  state.hint = { step: 1, name: 'blue-moon:progress', text: '进展', reason: 'ack', backoffMs: 20_000 };
  emit('user/message', { source: contextSource([{ name: state.hint.name, text: state.hint.text }]) });
  emit('assistant/message', { turn: 1, step: 1, interrupted: true, message: { content: [text('部分答复')] } });
  assert.equal(emit('step/end', { turn: 1, step: 1 }).kind, 'hint-interrupted');
  assert.equal(state.hint, null);
  emit('turn/end', { turn: 1, reason: { kind: 'aborted' } });
  assert.equal(state.active, false);
  emit('turn/start', { turn: 2 });
  assert.equal(observer.stateOf(session).ackAttempts, 0);
  assert.equal(observer.stateOf(session).backoffUntil, 0);
  assert.equal(observer.stateOf({}), undefined);
});

test('plugin hooks preserve native decisions and stage at most one prompt-context hint', async (t) => {
  const temp = path.resolve(os.tmpdir());
  const folder = await fs.mkdtemp(path.join(temp, 'dsh-progress-test-'));
  assert.equal(path.dirname(folder), temp);
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const source = path.resolve(import.meta.dirname, '..');
  for (const item of ['lib', 'prompt', 'package.json']) {
    await fs.cp(path.join(source, item), path.join(folder, item), { recursive: true });
  }
  const plugin = await import(pathToFileURL(path.join(folder, 'lib', 'index.js')));
  const listeners = {};
  let section, runtime;
  const ctx = {
    systemPrompt: {
      section: entry => { section = entry; },
      context: entry => { runtime = entry; },
    },
    on: (event, callback) => { listeners[event] = callback; },
    effect: callback => callback(),
    inject: (deps, callback) => callback(ctx),
    webServer: { register: () => {} },
  };
  plugin.apply(ctx);
  const agent = { session: { header: {} } };
  const child = { session: { header: { delegationDepth: 1 } } };
  const signal = new AbortController().signal;
  const scope = { agent, signal };
  assert.match(section.text(scope), /执行中的沟通/);
  assert.equal(section.text({ agent: child }), '');
  const emit = eventDriver(event => listeners['session/event'](agent.session, event));
  const step = (number, messages) => {
    const decision = { kind: 'enter', messages };
    return listeners['agent/pre-step']({ ...scope, turn: 1, step: number }, async () => decision)
      .then(actual => assert.equal(actual, decision));
  };
  emit('turn/start', { turn: 1 });
  await step(1, [user]);
  assert.equal(runtime.text(scope), '');
  emit('step/start', { turn: 1, step: 1 });
  emit('user/message', user);
  emit('assistant/message', { turn: 1, step: 1, message: { content: [tool('one')] } });
  emit('step/end', { turn: 1, step: 1 });

  await step(2, []);
  const hint = runtime.text(scope);
  assert.match(hint, /承接最新的用户输入/);
  assert.equal(runtime.text({ agent, signal: new AbortController().signal }), '');
  emit('step/start', { turn: 1, step: 2 });
  emit('user/message', { source: contextSource([{ name: runtime.name, text: hint }]) });
  emit('assistant/message', { turn: 1, step: 2, message: { content: [text('复查已经完成。')] } });
  assert.equal(runtime.text(scope), '');
  emit('step/end', { turn: 1, step: 2 });
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } });

  const state = JSON.parse(await fs.readFile(path.join(folder, '.state.json'), 'utf8'));
  assert.equal(state.version, plugin.VERSION);
  assert.deepEqual(state.metrics.firstReplies, { withText: 0, withoutText: 1 });
  assert.equal(state.metrics.reminders.ack, 1);
  assert.equal(state.metrics.reminders.answered, 1);
  assert.equal(state.metrics.finalReplies, 1);
  plugin.apply(ctx, { enabled: false });
  assert.equal(section.text(scope), '');
  assert.equal(runtime.text(scope), '');
});
