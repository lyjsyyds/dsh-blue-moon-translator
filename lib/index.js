import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createTemplateReader, renderContract } from './template.js';
import { createObserver, isUserInput } from './session-observer.js';
import { thresholds, decide, isWorkspaceEnabled, noticeText, NOTICE_KIND } from './reminder-policy.js';

const root = path.dirname(import.meta.dirname);
const configFile = path.join(root, '.config.json');
const stateFile = process.env.BLUE_MOON_STATE_FILE || path.join(root, '.state.json');
const templateFiles = {
  full: path.join(root, 'prompt', 'zh.md'),
  compact: path.join(root, 'prompt', 'mobile.md'),
};
const route = '/api/blue-moon-translator/config';
const levels = ['brief', 'standard', 'verbose'];
const intensities = [...levels, 'off'];
const reminderName = 'blue-moon:progress';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const SECTION = 'blue-moon:contract';
export const name = 'dsh-blue-moon-translator';
export const inject = [];

// Preserve the settings schema in whichever profile actually ships the optional schema package.
// Profiles are named freely (`desktop`, `web`, a phone build, a CI profile), so scan them all
// instead of pinning one name, and cover the pnpm store layout as well as hoisted installs.
async function loadSchema() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const profiles = path.join(dshHome, 'profiles');
  const folders = [];
  try {
    for (const entry of fs.readdirSync(profiles, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const modules = path.join(profiles, entry.name, 'node_modules');
      folders.push(path.join(modules, '@deepseek-ai', 'schemastery', 'lib'));
      try {
        for (const store of fs.readdirSync(path.join(modules, '.pnpm'))) {
          if (!store.startsWith('@deepseek-ai+schemastery@')) continue;
          folders.push(path.join(modules, '.pnpm', store, 'node_modules', '@deepseek-ai', 'schemastery', 'lib'));
        }
      } catch {}
    }
  } catch {}
  for (const folder of folders) {
    for (const filename of ['index.mjs', 'index.cjs', 'index.js']) {
      const file = path.join(folder, filename);
      if (fs.existsSync(file)) return (await import(pathToFileURL(file).href)).default;
    }
  }
  try {
    return (await import('@deepseek-ai/schemastery')).default;
  } catch {
    return undefined;
  }
}

const schema = await loadSchema().catch(() => undefined);
export const Config = schema?.object({
  enabled: schema.boolean().default(true).description('总开关'),
  intensity: schema.union([...levels, 'off']).default('standard').description('沟通详细度'),
  subagents: schema.boolean().default(false).description('对子代理应用沟通约定'),
  language: schema.string().default('中文').description('默认沟通语言'),
  compact: schema.boolean().default(false).description('手机端精简契约'),
});

function getFileConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[蓝月翻译] 读取配置失败', error.message);
    return {};
  }
}

function isSubagent(session) {
  const header = session?.header;
  return header?.origin === 'subagent' || header?.delegationDepth > 0;
}

function respond(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function installLevelRoute(ctx, settings, writeState) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: route,
    async handler(req, res) {
      const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');
      if (!localAddress && !localHost) return respond(res, 403, { ok: false });
      if (req.method === 'GET' || req.method === 'HEAD') {
        return respond(res, 200, { ok: true, intensity: settings.intensity, enabled: settings.enabled, active: settings.enabled && settings.intensity !== 'off', subagents: settings.subagents });
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, HEAD, POST');
        return respond(res, 405, { ok: false });
      }

      let body;
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 4096) {
            respond(res, 413, { ok: false });
            return;
          }
          chunks.push(chunk);
        }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return respond(res, 400, { ok: false });
      }
      if (!intensities.includes(body?.intensity)) return respond(res, 400, { ok: false, message: '未知的播报档位' });
      try {
        const file = configFile + '.tmp';
        fs.writeFileSync(file, JSON.stringify({ ...getFileConfig(), intensity: body.intensity }, null, 2) + '\n');
        fs.renameSync(file, configFile);
      } catch (error) {
        return respond(res, 500, { ok: false, message: error.message });
      }
      settings.intensity = body.intensity;
      writeState();
      return respond(res, 200, { ok: true, intensity: settings.intensity, enabled: settings.enabled, active: settings.enabled && settings.intensity !== 'off' });
    },
  }), 'blue-moon-translator: level route');
}

export function apply(ctx, config = {}) {
  const saved = getFileConfig();
  const savedLevel = intensities.includes(saved?.intensity) ? saved.intensity : null;
  const settings = {
    enabled: config.enabled !== false,
    intensity: savedLevel ?? (config.intensity === 'off' ? 'off' : config.intensity ?? 'standard'),
    subagents: config.subagents === true,
    language: typeof config.language === 'string' && config.language.trim() ? config.language.trim() : '中文',
    compact: config.compact === true || process.env.DSH_GO === '1' || process.env.DSH_MOBILE === '1',
    reminder: { ...config.reminder, ...saved?.reminder },
  };
  const readTemplate = createTemplateReader(settings.compact ? templateFiles.compact : templateFiles.full);
  const observer = createObserver();
  const metrics = {
    inputs: 0, commentary: 0, finalReplies: 0, streamedSteps: 0, silentToolSteps: 0,
    compactions: 0,
    firstReplies: { withText: 0, withoutText: 0 },
    reminders: { ack: 0, threshold: 0, stuck: 0, answered: 0, missed: 0, interrupted: 0 },
  };
  const allowed = agent => settings.enabled && settings.intensity !== 'off'
    && (!agent || settings.subagents || !isSubagent(agent.session));
  const workspaceAllowed = agent => isWorkspaceEnabled(agent?.session, settings.reminder);
  let reportedWriteError = false;
  let lastReminder;

  function armHint(state, hint, now, extra = {}) {
    state.hint = { ...hint, ...extra };
    state.remindersSent = (state.remindersSent ?? 0) + 1;
    state.lastReminderSteps = state.silentSteps;
    state.lastReminderAt = now;
  }

  function writeState() {
    const { source, revision, bytes, error } = readTemplate();
    const state = {
      version: VERSION,
      at: new Date().toISOString(),
      pid: process.pid,
      enabled: settings.enabled && settings.intensity !== 'off',
      intensity: settings.intensity,
      subagents: settings.subagents,
      template: { source, revision, bytes, error },
      metrics,
      lastReminder,
    };
    try {
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n');
      reportedWriteError = false;
    } catch (writeError) {
      if (!reportedWriteError) console.warn('[蓝月翻译] 写入运行状态失败', writeError.message);
      reportedWriteError = true;
    }
  }

  // systemPrompt carries the contract itself. Attach through ctx.inject so a host that
  // never provides the service leaves this plugin inert instead of refusing to activate.
  ctx.inject(['systemPrompt'], (ctx) => {
    // The system prompt registry owns the effect and removes it when Cordis unloads this plugin.
    ctx.systemPrompt.section({
      name: SECTION, order: 10202, interpolate: false,
      text: ({ agent }) => allowed(agent) ? renderContract(readTemplate().text, settings.intensity, settings.language, settings.compact) : '',
    });
    ctx.systemPrompt.context({
      name: reminderName, order: 10202, interpolate: false,
      text: ({ agent, signal }) => {
        if (!agent || !allowed(agent) || signal?.aborted) return '';
        const hint = observer.stateOf(agent.session)?.hint;
        return hint && hint.signal === signal ? hint.text : '';
      },
    });

    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next();
      const { agent, signal, turn, step } = payload;
      if (!allowed(agent) || signal.aborted || decision.kind !== 'enter') return decision;

      const state = observer.enter(agent.session, turn, Date.now());
      if (decision.messages.some(isUserInput)) return decision;
      if (!workspaceAllowed(agent)) return decision;
      const now = Date.now();
      const hint = decide(state, thresholds(settings.intensity, settings.reminder), now);
      if (hint) armHint(state, hint, now, { signal, step, name: reminderName, admitted: false });
      return decision;
    });

    // 工具返回时直接挂一条 notice 到 additionalContexts：不打断工具、不改系统提示前缀，
    // 也比等下一步 pre-step 更早把提醒交到模型手里。
    ctx.on('tools/post-execute', async (exec, _result, next) => {
      const downstream = await next();
      try {
        const agent = exec?.agent;
        if (!allowed(agent) || !workspaceAllowed(agent) || exec?.signal?.aborted) return downstream;
        const state = observer.stateOf(agent.session);
        if (!state?.active) return downstream;
        const now = Date.now();
        const hint = decide(state, thresholds(settings.intensity, settings.reminder), now);
        if (!hint) return downstream;
        const text = noticeText(hint, state);
        const message = {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text }],
          source: Object.freeze({ kind: NOTICE_KIND, form: 'notice', summary: '蓝月翻译提醒' }),
        };
        armHint(state, { ...hint, text }, now, { name: reminderName, channel: 'notice', admitted: true });
        metrics.reminders[hint.reason] += 1;
        lastReminder = { reason: hint.reason, hit: hint.hit, at: new Date(now).toISOString(), channel: 'notice' };
        writeState();
        return { ...downstream, additionalContexts: [message, ...(downstream?.additionalContexts ?? [])] };
      } catch (error) {
        console.warn('[蓝月翻译] post-execute 提醒失败', error?.message || error);
        return downstream;
      }
    });

    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (allowed(agent)) observer.observeStream(agent.session, frame);
    });

    ctx.on('session/event', (session, event) => {
      if (!settings.enabled || settings.intensity === 'off' || (!settings.subagents && isSubagent(session))) return;
      const change = observer.observe(session, event);
      if (!change) return;
      switch (change.kind) {
        case 'user-input': metrics.inputs += 1; break;
        case 'commentary': metrics.commentary += 1; break;
        case 'silent-tool-step': metrics.silentToolSteps += 1; break;
        case 'hint-admitted':
          metrics.reminders[change.reason] += 1;
          lastReminder = { reason: change.reason, hit: change.hit, at: new Date().toISOString() };
          writeState();
          break;
        case 'hint-interrupted': metrics.reminders.interrupted += 1; break;
        case 'compaction-reset': metrics.compactions += 1; writeState(); break;
        case 'turn-end':
          if (change.finalReply) metrics.finalReplies += 1;
          writeState();
          break;
      }
      if (change.streamed) metrics.streamedSteps += 1;
      if (change.firstReply) metrics.firstReplies[change.firstReply] += 1;
      if (change.hint) metrics.reminders[change.hint] += 1;
    });

    writeState();
  });

  // The level route is optional: dsh-go's web profile may expose no webServer service at all.
  // Without it the contract and reminders still work; only the header panel loses its request path.
  ctx.inject(['webServer'], (ctx) => installLevelRoute(ctx, settings, writeState));
}
