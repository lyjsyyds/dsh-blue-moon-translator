#!/usr/bin/env node
// 把已安装的插件登记进 profile 的 dsh.profile.bundles。
// DSH 启动时只加载 bundles 列表里的包；`dsh plugin add` 会自动登记，
// 但裸 pnpm、手工拷贝、从别的 profile 同步目录都不会。本脚本用于兜底与自检。
// 用法：
//   node enable.mjs [profile]          登记（幂等）
//   node enable.mjs [profile] --check  只检查，不写
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PACKAGE = 'dsh-blue-moon-translator';
const args = process.argv.slice(2).filter((value) => value !== '--check');
const check = process.argv.includes('--check');
const profile = args[0] || process.env.DSH_PROFILE || 'web';
const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const dir = path.join(home, 'profiles', profile);
const manifestFile = path.join(dir, 'package.json');
const installed = path.join(dir, 'node_modules', PACKAGE);

function fail(message, code = 1) {
  process.stderr.write(`蓝月翻译：${message}\n`);
  process.exit(code);
}

if (!fs.existsSync(manifestFile)) {
  fail(`找不到 profile ${JSON.stringify(profile)} 的 package.json（${manifestFile}）。先让 dsh 创建这个 profile。`);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
} catch (error) {
  fail(`profile 的 package.json 无法解析：${error.message}`);
}

const bundles = manifest?.dsh?.profile?.bundles;
if (!Array.isArray(bundles)) {
  fail('profile 缺少 dsh.profile.bundles 数组，可能是手工改坏了；用 dsh --from-default-profile 重建后再装。');
}

if (!fs.existsSync(path.join(installed, 'package.json'))) {
  fail(`插件没有装进 profile：${installed} 不存在。先执行 dsh plugin --profile ${profile} add <包路径或 URL>。`);
}

let version = '?';
try { version = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version; } catch {}

if (bundles.includes(PACKAGE)) {
  process.stdout.write(`已在 bundles 中（profile=${profile}，version=${version}）。\n`);
  if (!check) process.exit(0);
} else if (check) {
  process.stdout.write(`未登记（profile=${profile}，version=${version}，已安装）。\n`);
  process.exit(2);
} else {
  const next = { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles: [...bundles, PACKAGE] } } };
  const tmp = manifestFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, manifestFile);
  process.stdout.write(`已登记到 bundles（profile=${profile}，version=${version}）。\n`);
}

// 能加载才算数：直接 import 插件的宿主入口，确认导出齐全。
try {
  const entry = path.join(installed, 'lib', 'index.js');
  const mod = await import(pathToFileURL(entry).href + '?check=' + Date.now());
  const missing = ['apply', 'name', 'VERSION'].filter((key) => mod[key] === undefined);
  if (missing.length) fail(`插件入口缺少导出：${missing.join(', ')}`);
  process.stdout.write(`入口可加载：name=${mod.name} version=${mod.VERSION} inject=${mod.inject.length} 项\n`);
} catch (error) {
  fail(`插件入口加载失败：${error.message}`);
}

process.stdout.write(check ? '检查通过。\n' : `完成。重启 DSH 后生效（profile=${profile}）。\n`);
