import fs from 'node:fs';
import { createHash } from 'node:crypto';

const cadence = {
  brief: '简洁档。说明开工方向、影响任务的关键变化和结果。',
  standard: '标准档。多步工作通常每完成一至三步，或得到关键发现时，简短更新一次；换方向、开始编辑、卡住或完成阶段时务必更新。长任务在六个执行步骤或十次工具调用内应有一次更新，连续重复的读取或搜索不必逐步解说。',
  verbose: '详细档。多步工作每一至三步说明这批操作的结果、关键依据和下一步；换方向、开始编辑、卡住或完成阶段时务必更新，连续重复的读取或搜索不必逐步解说。简单问答直接回答。',
};

// 手机端不重复长句：模板正文已经写明节奏，这里只补一句档位语气。
const compactCadence = {
  brief: '当前为简洁档：只报方向、关键变化和结果。',
  standard: '当前为标准档：每完成一至三步或遇到关键变化时更新。',
  verbose: '当前为详细档：每一至三步说明结果、依据和下一步。',
};

export function createTemplateReader(file) {
  let cache;
  return () => {
    try {
      const stat = fs.statSync(file);
      if (cache?.mtimeMs === stat.mtimeMs && cache?.size === stat.size) return cache;
      const text = fs.readFileSync(file, 'utf8').trim();
      if (!text) throw new Error('沟通契约为空');
      cache = {
        text, mtimeMs: stat.mtimeMs, size: stat.size, source: 'file',
        revision: createHash('sha256').update(text).digest('hex').slice(0, 12),
        bytes: Buffer.byteLength(text, 'utf8'),
      };
      return cache;
    } catch (error) {
      return { ...cache, text: cache?.text ?? '', source: cache ? 'stale' : 'unavailable', error: error.message };
    }
  };
}

export function renderContract(text, intensity, language, compact = false) {
  if (!text || intensity === 'off') return '';
  const table = compact ? compactCadence : cadence;
  return [
    text,
    table[intensity] ?? table.standard,
    `采用${language}作为默认沟通语言。`,
  ].join('\n\n');
}
