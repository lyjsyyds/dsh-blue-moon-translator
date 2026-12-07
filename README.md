# 蓝月翻译 0.9.0

> Codex 风格的执行沟通：开工承接、阶段更新、结果与影响；只在长时间没有公开正文时补一句进阶提醒。

DSH 桌面端的执行沟通插件。沿用安装名 `dsh-blue-moon-translator` 和会话头部的三个沟通档位。

| Codex 的公开行为 | 插件在 DSH 中的实现 |
| --- | --- |
| 工具前简短承接，相同目的的动作合并说明 | 系统提示节引导模型先说眼下要做什么，再在同一响应发出工具调用。简单问答直接交付。 |
| 执行中流式显示公开正文，关键节点讲结果和影响 | 使用 DSH 的 `agent/assistant-stream` 和 `assistant/message`，由原生会话界面显示模型正文。 |
| 阶段更新与最终答复分别处理 | DSH 现有循环用工具调用继续执行。插件把正文和工具并存的响应计为阶段更新，完成状态以原生 `turn/end` 为准。 |

参考 [Codex 默认提示词](https://github.com/openai/codex/blob/662a634e88fcc809d77da393d75572c3d814cb27/codex-rs/protocol/src/prompts/base_instructions/default.md#preamble-messages)、[Codex Prompting Guide](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide#preambles--personality) 和 [Codex App Server 的正文流事件](https://learn.chatgpt.com/docs/app-server#item-deltas)。

首次响应由任务模型生成。模型发出纯工具响应后，插件只在宿主准备下一步时决定是否补充一条运行时提示。提示通过 DSH 的 `systemPrompt.context` 入账，收到真正的新用户输入时让出优先级。成功、未遵循和中断分别结算，普通提醒采用退避，长时间无正文的提醒每轮最多一次。

DeepSeek 当前输出是否含公开正文取决于模型和路由。DSH 现有循环会在纯文字响应后结束执行，因此进行中的更新须与必要的工具调用一起输出。时长阈值在下一安全步骤检查，单次长推理或长工具可以超过该阈值。插件直接使用任务模型和原生正文流。

## 安装

目标宿主为 DSH 0.2.2-rc.1 及以上。桌面包与手机端 dsh-go 用的是同一套宿主 API（`systemPrompt.section/context`、`webServer.register`、`agent/pre-step`、`agent/assistant-stream`、`session/event` 在 rc.1 与 rc.5 实现一致），插件不绑定 profile 名称，`desktop`、`web` 均可安装。安装包遵循 DSH 的包与插件注册方式。已有同名插件时可用此包升级。手动安装可将包内容放到本机的同名本地插件目录，保留 profile 对该包的链接及插件配置。重新加载插件后，契约在下一次正常提示装配中生效。

```bash
git clone https://github.com/lyjsyyds/dsh-blue-moon-translator.git
dsh plugin install --path ./dsh-blue-moon-translator
```

手机端 dsh-go 不能对 `desktop` profile 动手（该 profile 由桌面应用独占），装到它自己的 profile 上：

```bash
dsh plugin --profile web add https://github.com/lyjsyyds/dsh-blue-moon-translator/releases/download/v0.9.1/dsh-blue-moon-translator-0.9.1.tgz
```

全新用于已有 DSH profile 时，需要让 profile 解析到这个包，并在该 profile 的 `cordis.patch.yml` 启用同名插件。包自带的 patch 已包含注册条目，使用自动注册方式时直接复用。

```yaml
- insert:
    - id: blue-moon-translator
      name: dsh-blue-moon-translator
```

## 配置与核对

- `enabled` 默认为 `true`。设为 `false` 可关闭插件的沟通契约及运行时提示。
- `intensity` 支持 `brief`、`standard`、`verbose` 和 `off`。会话头部可全局切换前三档，影响下一次提示装配。
- `subagents` 默认为 `false`。`language` 默认为中文。
- 可覆盖 `reminder.maxSilentSteps`、`maxSilentToolCalls`、`maxSilenceMs`、`stuckSteps` 和 `ackAttempts`。标准档默认为 6 步、10 次、60 秒、40 步和一次。单项填 0 可关闭相应触发条件。
- 插件目录的 `.state.json` 记录首步有无正文、流式正文步骤和提示送达、结算数。这里记录的是主机可观察事件。

源码目录用 `npm test` 运行回归测试，用 `npm pack` 打包。

## 仓库结构

| 路径 | 作用 |
| --- | --- |
| `lib/index.js` | 宿主入口：系统提示区段、提示上下文、事件结算、档位路由 |
| `lib/session-observer.js` | 会话事件归约：首步、流式正文、静默步、提示送达 |
| `lib/reminder-policy.js` | 触发阈值与退避决策 |
| `lib/template.js` | 提示词模板读取与修订号 |
| `lib/client.js` | 会话头部三档面板（`conversation.session.header.utilities`） |
| `prompt/zh.md` | 沟通契约正文 |
| `locale/` | 插件管理中的名称与描述 |
| `test/progress.test.js` | 回归测试（`node test/progress.test.js` 或 `npm test`） |

## 许可

MIT，见 [LICENSE](LICENSE)。
