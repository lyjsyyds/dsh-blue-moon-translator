function newTurn(turn, at) {
  return {
    turn,
    active: true,
    step: null,
    lastResponseTextOnly: false,
    lastTextAt: at,
    silentSteps: 0,
    silentToolCalls: 0,
    pendingInput: false,
    inputMissed: false,
    ackAttempts: 0,
    misses: 0,
    backoffUntil: 0,
    stuckSent: false,
    hint: null,
    remindersSent: 0,
    lastReminderSteps: null,
    lastReminderAt: 0,
    lastCompactionKey: null,
  };
}

function isCompactionDone(event) {
  const type = String(event?.type ?? '');
  if (!type.startsWith('compaction/')) return false;
  if (type === 'compaction/end') return !event?.data?.error;
  return /(complete|completed|summary|done|success|prune)$/.test(type);
}

export function isUserInput(message) {
  return message?.source?.kind === 'user';
}

export function createObserver() {
  const sessions = new WeakMap();

  function sessionFor(session) {
    if (!sessions.has(session)) sessions.set(session, { seq: -1, turn: null });
    return sessions.get(session);
  }

  function enter(session, turn, at) {
    const record = sessionFor(session);
    if (record.turn?.turn !== turn) record.turn = newTurn(turn, at);
    return record.turn;
  }

  function stateOf(session) {
    return sessions.get(session)?.turn;
  }

  function settle(state, gotText, at) {
    const hint = state.hint;
    state.hint = null;
    if (!hint?.admitted) return null;
    if (gotText) return 'answered';

    state.misses += 1;
    state.backoffUntil = at + Math.min(600_000, hint.backoffMs * 2 ** Math.min(5, state.misses - 1));
    return 'missed';
  }

  function observe(session, event, at = Date.now()) {
    const record = sessionFor(session);
    if (Number.isSafeInteger(event.seq)) {
      if (event.seq <= record.seq) return;
      record.seq = event.seq;
    }

    const data = event.data ?? {};
    if (event.type === 'turn/start') {
      record.turn = newTurn(data.turn, at);
      return;
    }

    const state = record.turn;
    if (!state?.active || (data.turn != null && data.turn !== state.turn)) return;

    // 只有明确的压缩完成事件才重置额度；同一次压缩的多条收尾事件按 ID / 首条去重。
    if (isCompactionDone(event)) {
      const key = data.compactionId ?? data.id ?? null;
      if (key != null && state.lastCompactionKey === key) return;
      if (key != null) state.lastCompactionKey = key;
      state.silentSteps = 0;
      state.silentToolCalls = 0;
      state.lastTextAt = at;
      state.remindersSent = 0;
      state.lastReminderSteps = null;
      state.lastReminderAt = 0;
      state.misses = 0;
      state.backoffUntil = 0;
      state.hint = null;
      return { kind: 'compaction-reset' };
    }

    switch (event.type) {
      case 'step/start':
        state.step = { number: data.step, attempt: null, firstTextAt: null, receivedInput: false, settled: false };
        state.lastResponseTextOnly = false;
        if (state.hint?.step !== data.step) state.hint = null;
        break;
      case 'user/message':
        if (!state.step || state.step.settled) break;
        if (isUserInput(data)) {
          state.step.receivedInput = true;
          state.pendingInput = true;
          state.inputMissed = false;
          state.ackAttempts = 0;
          return { kind: 'user-input' };
        }
        if (data.source?.kind === 'runtime-context' && state.hint && !state.hint.admitted
            && data.source.sections?.some(section => section.name === state.hint.name && section.text === state.hint.text)) {
          state.hint.admitted = true;
          if (state.hint.reason === 'ack') state.ackAttempts += 1;
          if (state.hint.reason === 'stuck') state.stuckSent = true;
          return { kind: 'hint-admitted', reason: state.hint.reason, hit: state.hint.hit };
        }
        break;
      case 'assistant/message': {
        const step = state.step;
        if (step?.number !== data.step || step.settled || data.interrupted) break;
        step.settled = true;
        const blocks = data.message?.content ?? [];
        const gotText = blocks.some(block => block.type === 'text' && block.text.trim());
        const firstReply = step.receivedInput ? (gotText ? 'withText' : 'withoutText') : null;
        const calls = blocks.filter(block => block.type === 'tool-call');
        state.lastResponseTextOnly = gotText && calls.length === 0;
        const uniqueCalls = new Set(calls.map(block => block.id || block)).size;
        const hint = settle(state, gotText, at);
        if (gotText) {
          state.pendingInput = false;
          state.inputMissed = false;
          state.silentSteps = 0;
          state.silentToolCalls = 0;
          state.lastTextAt = at;
          state.misses = 0;
          state.backoffUntil = 0;
          state.lastReminderSteps = null;
          state.lastReminderAt = 0;
          return {
            kind: calls.length ? 'commentary' : 'text-only',
            firstReply,
            streamed: step.firstTextAt !== null,
            hint,
          };
        }
        if (calls.length) {
          state.silentSteps += 1;
          state.silentToolCalls += uniqueCalls;
          state.inputMissed = state.pendingInput;
          return { kind: 'silent-tool-step', firstReply, hint };
        }
        return { kind: 'empty-response', firstReply, hint };
      }
      case 'step/end': {
        if (state.step?.number !== data.step) break;
        const admitted = state.hint?.admitted;
        state.hint = null;
        state.step = null;
        if (admitted) return { kind: 'hint-interrupted' };
        break;
      }
      case 'turn/end':
        state.active = false;
        state.hint = null;
        state.step = null;
        return { kind: 'turn-end', finalReply: data.reason?.kind === 'completed' && state.lastResponseTextOnly };
    }
  }

  function observeStream(session, frame, at = Date.now()) {
    const state = stateOf(session);
    const step = state?.step;
    if (!state?.active || !step || step.settled) return;
    if (frame.type === 'start' && frame.turn === state.turn && frame.step === step.number) {
      step.attempt = frame.attemptId;
      step.firstTextAt = null;
    } else if (frame.type === 'chunk' && step.attempt === frame.attemptId && step.firstTextAt === null) {
      const chunk = frame.chunk;
      if ((chunk.type === 'text-delta' && chunk.text.trim())
          || (chunk.type === 'block-end' && chunk.block.type === 'text' && chunk.block.text.trim())) {
        step.firstTextAt = at;
        return true;
      }
    }
  }

  return { enter, stateOf, observe, observeStream };
}
