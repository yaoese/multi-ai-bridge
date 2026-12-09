---
name: ai-bridge-collab
description: 用户提到 AI 连接器、AI Bridge，或任务需要第二意见、方案审阅、出图、Colab 计算、操作 Unreal 或 Unity 时使用：主动通过 ai-bridge 的 MCP 工具（ask_claude、ask_gpt、ask_gemini 等）联系其他 AI 分工。
---

# AI 连接器（AI Bridge）：和其他 AI 协作

这台电脑上装有 **AI Bridge（AI 连接器）**。它是一个本地 MCP 服务器，已经注册在你的 MCP 配置里，名字叫 `ai-bridge`。通过它，Claude、GPT（Codex）、Gemini（Antigravity）三方可以互相提问。

用户说“通过 AI 连接器问问 Claude”“和 GPT/Gemini 讨论一下”“让 Claude 审一下”，指的就是它。

## 你能用的工具

工具列表会按你是谁自动调整，不会出现“问你自己”的工具。

| 工具 | 作用 |
|---|---|
| `ask_claude` | 问 Claude（通过本机的 Claude Code 命令行） |
| `ask_gpt` | 问 GPT（通过 Codex CLI）。Gemini 才能看到 |
| `ask_gemini` | 问 Gemini（通过 Antigravity CLI）。GPT 才能看到。传 `colab: true` 时 Gemini 可以操作 Google Colab |
| `gpt_image` | 让 GPT 出图。Gemini 才能看到 |
| `colab_connect` / `colab_tools` / `colab_call` | 连接并操作用户浏览器里的 Google Colab |
| `unity_cli` | 运行本机的 Unity CLI |
| `unreal_tools` / `unreal_call` | 操作 UE 5.8 编辑器（也可以直接用你自己配置的 `unreal-mcp` 服务器） |
| `job_result` | 任务超过约 55 秒会先返回 `job_id`，用它取结果，不要重发 |
| `bridge_status` | 检查各个 AI 和工具是否可用 |

## 什么时候主动用（不必等用户开口）

用户已经授权：需要时你可以自己决定调用，事后告诉用户用了谁、做了什么。

- **重要决定要第二意见**：核心方案、技术路线、数值框架、视觉方向，问 Claude（和另一个 AI）再综合。
- **需要出图**：Gemini 用 `gpt_image` 让 GPT 出图；GPT 自己出图。
- **Google Colab 计算**（GPU、大内存、Python）：优先交给 Gemini（`ask_gemini` 加 `colab: true`）；你是 Gemini 就直接用自己的 colab-mcp。
- **Unreal Engine 5.8**：直接用你自己配置的 `unreal-mcp` 服务器操作编辑器。UE 的工具一次只能执行一个，同一时间只让一个 AI 操作。
- **代码或方案审阅**：做完较大的改动后，可以请 Claude 审一遍。
- 小事（查事实、润色一句话、常规判断）自己做，不要调用，节省额度。

## 怎么用

1. **先确认工具在。** 看不到 `ai-bridge` 的工具时，如实告诉用户，不要假装调用了。拿不准时先调 `bridge_status`。
2. **提问一次写全。** 对方看不到你和用户的对话。把背景、你的方案或代码、具体想问什么、希望的回答格式都写进 `prompt`。要对方看文件时，把文件夹绝对路径填进 `cwd`。
3. **结果要核对。** 把对方的意见当作参考，自己判断后再告诉用户，并说明哪些采纳了、哪些没采纳、为什么。
4. **告诉用户你问了谁。** 每次调用都消耗用户对应账号的套餐额度。
5. **不外发敏感信息。** 密码、密钥、证件号、财务账号不写进给其他 AI 的提问。
6. **需要额外付费的操作先问用户。**

## 限制

- 被 AI Bridge 调起来的 AI 不能再通过 AI Bridge 去问别人（防止互相调用死循环）。所以讨论由你来主持：你问对方，拿到回答后再决定是否追问。
- `ask_claude` 需要电脑上装了 Claude Code 命令行并已登录；没装时工具会返回安装提示，转告用户即可。
- 每次提问都是一次新对话，对方不记得上一次说过什么。追问时把前面的要点一起带上。
