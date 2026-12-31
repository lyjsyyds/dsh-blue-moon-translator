# 蓝月翻译 0.10.0

> Codex 风格的执行沟通：开工承接、阶段更新、结果与影响；只在长时间没有公开正文时补一句进阶提醒。

DSH 桌面端与手机端（dsh-go / `web` profile）通用的执行沟通插件。安装名 `dsh-blue-moon-translator`；桌面端头部是「关 / 低 / 中 / 高」四个胶囊按钮，点一次直达目标档；窄屏收成「播报·档 ✓ ▾」下拉，同样直达。切换成功显示“已生效”，失败保留原档并给出原因。

| Codex 的公开行为 | 插件在 DSH 中的实现 |
| --- | --- |
| 工具前简短承接，相同目的的动作合并说明 | 系统提示节引导模型先说眼下要做什么，再在同一响应发出工具调用。简单问答直接交付。 |
| 执行中流式显示公开正文，关键节点讲结果和影响 | 使用 DSH 的 `agent/assistant-stream` 和 `assistant/message`，由原生会话界面显示模型正文。 |
| 阶段更新与最终答复分别处理 | DSH 现有循环用工具调用继续执行。插件把正文和工具并存的响应计为阶段更新，完成状态以原生 `turn/end` 为准。 |

参考 [Codex 默认提示词](https://github.com/openai/codex/blob/662a634e88fcc809d77da393d75572c3d814cb27/codex-rs/protocol/src/prompts/base_instructions/default.md#preamble-messages)、[Codex Prompting Guide](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide#preambles--personality) 和 [Codex App Server 的正文流事件](https://learn.chatgpt.com/docs/app-server#item-deltas)。

首次响应由任务模型生成。模型发出纯工具响应后，插件会在工具返回时通过 `tools/post-execute` 的 `additionalContexts` 追加一条 `notice` 消息（不改系统提示前缀，不打断工具）；`agent/pre-step` 仍作补充通道，走 `systemPrompt.context`，收到真正的新用户输入时让出优先级。成功、未遵循和中断分别结算；普通提醒受每回合额度、重复步数、最短间隔与退避约束，卡住兜底每轮一次。

DeepSeek 当前输出是否含公开正文取决于模型和路由。DSH 现有循环会在纯文字响应后结束执行，因此进行中的更新须与必要的工具调用一起输出。时长阈值在下一安全步骤检查，单次长推理或长工具可以超过该阈值。插件直接使用任务模型和原生正文流。

## 原理：一条插件从装到生效要过三关

**第一关，装载。** DSH 启动时读 `profiles/<name>/package.json` 里的 `dsh.profile.bundles`，按顺序取每个 bundle 包的 `cordis.patch.yml` 叠加，每条 patch 的 `insert` 声明一个插件条目（`id` + 包名）。**没进 bundles 的包，即使已经躺在 `node_modules` 里也不会被加载**；宿主只会打印一行 `skipping profile bundle ...`。DSH 自带的 `dsh plugin --profile <name> add` 会在装完后把声明了 `dsh.bundle` 的依赖追加进 bundles；直接 `pnpm add`、手工解压到 `node_modules`、或从别的 profile 拷贝，都不会登记。

**第二关，激活。** Cordis 实例化条目时，`inject` 里列出的服务必须全部就绪，否则整条插件 fiber 不启动——不是懒加载，是整插件静默缺席。所以本插件 `inject = []`，把 `systemPrompt` 和 `webServer` 都改成运行期用 `ctx.inject([...], cb)` 按需挂载：有就接上，没有就只少一块功能。

**第三关，运行。** 契约走 `systemPrompt.section`，每轮提示装配时拼进去；提醒优先在工具返回时以 `notice` 消息追加到 `additionalContexts`，pre-step 的 `systemPrompt.context` 通道只在 `state.hint.signal` 与当前 step 的 signal 相同时返回文本；事件钩子只观察和记账，不改原生决策；头部面板通过回环 HTTP 改 `.config.json`（支持 `off` 持久化），路由不存在时契约与提醒照常工作。

## 安装

目标宿主为 DSH 0.2.2-rc.1 至 0.4.x（`engines.dsh: >=0.2.2-rc.1 <0.5.0-0`）。0.10.0 已在桌面端 0.4.0-rc.2 实测安装与登记，并核对宿主 API（`systemPrompt.section/context`、`webServer.register`、`agent/pre-step`、`agent/assistant-stream`、`session/event`、`tools/post-execute`、`slots.register`）；0.4 起 `webServer` 路由省略 `auth` 默认要求已认证 Peer，本插件路由仍由处理器自行校验回环地址。插件不绑定 profile 名称。

桌面端：插件页 → 添加插件 → 粘贴 tgz 地址；或命令行：

```bash
dsh plugin --profile desktop add <tgz 路径或 URL>
```

手机端 dsh-go 不能动 `desktop` profile（由桌面应用独占），要装进它自己的 `web` profile：

```bash
dsh plugin --profile web add <tgz 路径或 URL>
```

这条命令会装包并登记 bundles。若安装方式绕过了 dsh（裸 pnpm、手工拷贝、从别处同步目录），再补一步登记与自检：

```bash
node install/enable.mjs web          # 幂等追加 dsh.profile.bundles
node install/enable.mjs web --check   # 只检查：已登记 + 入口可加载
```

包内 `install/install-mobile.sh` 把这两件事和三步自检串在一起：`sh install/install-mobile.sh <tgz> web`。

装完**彻底重启** dsh-go（不是返回桌面）。判断是否真的加载了：日志里不再出现 `skipping profile bundle "dsh-blue-moon-translator"`，会话头部出现「播报·中」。

全新 profile 也可以手工补 patch，但正常安装不需要——包自带的 `cordis.patch.yml` 已经包含注册条目：

```yaml
- insert:
    - id: blue-moon-translator
      name: dsh-blue-moon-translator
```

## 配置与核对

- `enabled` 默认为 `true`。设为 `false` 可关闭插件的沟通契约及运行时提示。
- `intensity` 支持 `brief`、`standard`、`verbose` 和 `off`。会话头部四档均可点选并持久化到 `.config.json`，切换后下一次提示装配即生效。
- `compact` 默认为 `false`；设置环境变量 `DSH_GO=1` 或 `DSH_MOBILE=1` 时自动开启，改用 `prompt/mobile.md` 的精简契约（少一段长句，手机上下文更省）。
- `subagents` 默认为 `false`。`language` 默认为中文。
- 可覆盖 `reminder.maxSilentSteps`、`maxSilentToolCalls`、`maxSilenceMs`、`stuckSteps`、`ackAttempts`、`maxPerTurn`、`repeatAfterSteps`、`minReminderIntervalMs`、`enabledWorkspaces`、`disabledWorkspaces`、`unknownWorkspacePolicy`。标准档默认为 6 步、10 次、60 秒、40 步、一次，每回合最多 3 次、补提醒至少间隔 4 个沉默步、最短间隔 0（由退避保底）。单项填 0 可关闭相应触发条件；`maxPerTurn: 0` 为不限次数。
- 插件目录的 `.state.json` 记录首步有无正文、流式正文步骤和提示送达、结算数。这里记录的是主机可观察事件。

源码目录用 `node test/progress.test.js`、`node test/host-activation.test.js` 与 `node test/upgrade.test.js` 跑回归，用 `npm pack --ignore-scripts` 打包。

## 仓库结构

| 路径 | 作用 |
| --- | --- |
| `lib/index.js` | 宿主入口：按需挂载 systemPrompt/webServer、系统提示区段、事件结算、档位路由 |
| `lib/session-observer.js` | 会话事件归约：首步、流式正文、静默步、提示送达 |
| `lib/reminder-policy.js` | 触发阈值与退避决策 |
| `lib/template.js` | 提示词模板读取、修订号与档位语气 |
| `lib/client.js` | 会话头部面板（桌面四档直选 + 成功/失败回执；窄屏下拉） |
| `prompt/zh.md` | 桌面端沟通契约正文 |
| `prompt/mobile.md` | 手机端精简契约 |
| `install/` | 手机端安装脚本：`install-mobile.sh`、`enable.mjs`（登记 + 自检） |
| `locale/` | 插件管理中的名称与描述 |
| `test/progress.test.js` | 会话归约与提醒策略回归 |
| `test/host-activation.test.js` | 宿主激活回归：缺服务、只有 systemPrompt、带 webServer、compact、关闭 |
| `test/upgrade.test.js` | 0.10.0 回归：notice 通道、额度与间隔、工作区过滤、压缩重置、off 路由 |

## 许可

MIT，见 [LICENSE](LICENSE)。
