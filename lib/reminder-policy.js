const defaults = {
  brief: { maxSilentSteps: 6, maxSilentToolCalls: 10, maxSilenceMs: 90_000, stuckSteps: 40, ackAttempts: 1 },
  standard: { maxSilentSteps: 6, maxSilentToolCalls: 10, maxSilenceMs: 60_000, stuckSteps: 40, ackAttempts: 1 },
  verbose: { maxSilentSteps: 3, maxSilentToolCalls: 6, maxSilenceMs: 45_000, stuckSteps: 25, ackAttempts: 1 },
};

const messages = {
  ack: '开工后已有工具动作，但还没有公开正文承接最新的用户输入。用一句话具体回应用户说的内容，再发出需要的工具调用。如果可以交付，直接给出结果。',
  threshold: '在下一批工具动作前，简短说明一项已经确认的发现及其影响，或交代现在正在解决的问题。随后继续工作。如果可以交付，直接给出结果。',
  stuck: '这轮已有多步工具操作。请先说明当前结论、尚未解决的问题和下一步，再继续已经获得授权的工作。',
};

export function thresholds(intensity, override) {
  return Object.fromEntries(Object.entries(defaults[intensity] ?? defaults.standard).map(([key, fallback]) => {
    const value = override?.[key];
    return [key, Number.isSafeInteger(value) && value >= 0 ? value : fallback];
  }));
}

export function decide(state, limits, now) {
  if (!state?.active || state.hint || state.silentSteps === 0) return null;
  const elapsed = now - state.lastTextAt;
  const backoffMs = Math.max(20_000, Math.floor(limits.maxSilenceMs / 2));
  const hint = (reason, hit = []) => ({ reason, hit, text: messages[reason], backoffMs });

  if (!state.stuckSent && limits.stuckSteps > 0 && state.silentSteps >= limits.stuckSteps) {
    return hint('stuck', ['steps']);
  }
  if (now < state.backoffUntil) return null;
  if (state.inputMissed && state.ackAttempts < limits.ackAttempts) return hint('ack');

  const hit = [];
  if (limits.maxSilentSteps > 0 && state.silentSteps >= limits.maxSilentSteps) hit.push('steps');
  if (limits.maxSilentToolCalls > 0 && state.silentToolCalls >= limits.maxSilentToolCalls) hit.push('calls');
  if (limits.maxSilenceMs > 0 && elapsed >= limits.maxSilenceMs) hit.push('elapsed');
  return hit.length ? hint('threshold', hit) : null;
}
