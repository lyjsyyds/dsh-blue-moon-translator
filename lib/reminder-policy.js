import path from 'node:path';

export const NOTICE_KIND = 'blue-moon:progress-notice';

const defaults = {
  brief: { maxSilentSteps: 6, maxSilentToolCalls: 10, maxSilenceMs: 90_000, stuckSteps: 40, ackAttempts: 1, maxPerTurn: 3, repeatAfterSteps: 4, minReminderIntervalMs: 0 },
  standard: { maxSilentSteps: 6, maxSilentToolCalls: 10, maxSilenceMs: 60_000, stuckSteps: 40, ackAttempts: 1, maxPerTurn: 3, repeatAfterSteps: 4, minReminderIntervalMs: 0 },
  verbose: { maxSilentSteps: 3, maxSilentToolCalls: 6, maxSilenceMs: 45_000, stuckSteps: 25, ackAttempts: 1, maxPerTurn: 3, repeatAfterSteps: 4, minReminderIntervalMs: 0 },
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

function strings(value) {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
    : [];
}

export function workspacePathOf(session) {
  if (session == null || typeof session !== 'object') return undefined;
  const meta = session.meta;
  const header = session.header;
  const candidates = [
    session.cwd, session.workspace, session.workspacePath,
    meta?.cwd, meta?.workspace, meta?.workspacePath,
    header?.cwd, header?.workspace, header?.workspacePath,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

function normalizeWorkspace(value) {
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  try { return path.resolve(trimmed); } catch { return trimmed.replace(/[/\\]+$/, ''); }
}

function matchesPrefix(workspace, prefix) {
  if (!workspace || !prefix) return false;
  const fold = (text) => (process.platform === 'win32' ? text.toLowerCase() : text);
  const ws = fold(normalizeWorkspace(workspace));
  const pre = fold(normalizeWorkspace(prefix));
  if (!ws || !pre) return false;
  if (ws === pre) return true;
  const boundary = pre.endsWith(path.sep) ? pre : pre + path.sep;
  return ws.startsWith(boundary);
}

export function isWorkspaceEnabled(session, config = {}) {
  const disabled = strings(config?.disabledWorkspaces);
  const enabled = strings(config?.enabledWorkspaces);
  const workspace = workspacePathOf(session);
  if (disabled.some((prefix) => matchesPrefix(workspace, prefix))) return false;
  if (enabled.length === 0) return true;
  if (!workspace) return config?.unknownWorkspacePolicy !== 'deny';
  return enabled.some((prefix) => matchesPrefix(workspace, prefix));
}

export function noticeText(hint, state) {
  return `过程汇报提醒：你已连续 ${state.silentSteps} 个执行步骤没有公开正文，期间记录了 ${state.silentToolCalls} 次工具调用。`
    + hint.text + '已经说明过的进展不要重复。';
}

export function decide(state, limits, now) {
  if (!state?.active || state.hint || state.silentSteps === 0) return null;
  const elapsed = now - state.lastTextAt;
  const backoffMs = Math.max(20_000, Math.floor(limits.maxSilenceMs / 2));
  const hint = (reason, hit = []) => ({ reason, hit, text: messages[reason], backoffMs });

  // 卡住兜底不受每回合额度与重复门槛限制，但一轮只发一次。
  if (!state.stuckSent && limits.stuckSteps > 0 && state.silentSteps >= limits.stuckSteps) {
    return hint('stuck', ['steps']);
  }
  if (limits.maxPerTurn > 0 && (state.remindersSent ?? 0) >= limits.maxPerTurn) return null;
  if (now < state.backoffUntil) return null;
  if (state.lastReminderSteps != null) {
    const repeat = Math.max(1, limits.repeatAfterSteps ?? 4);
    if (state.silentSteps - state.lastReminderSteps < repeat) return null;
  }
  if (limits.minReminderIntervalMs > 0 && state.lastReminderAt
      && now - state.lastReminderAt < limits.minReminderIntervalMs) return null;
  if (state.inputMissed && state.ackAttempts < limits.ackAttempts) return hint('ack');

  const hit = [];
  if (limits.maxSilentSteps > 0 && state.silentSteps >= limits.maxSilentSteps) hit.push('steps');
  if (limits.maxSilentToolCalls > 0 && state.silentToolCalls >= limits.maxSilentToolCalls) hit.push('calls');
  if (limits.maxSilenceMs > 0 && elapsed >= limits.maxSilenceMs) hit.push('elapsed');
  return hit.length ? hint('threshold', hit) : null;
}
