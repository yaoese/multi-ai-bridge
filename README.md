# Multi-AI Bridge

让 Claude 桌面版在你自己的电脑上指挥 **GPT** 和 **Gemini** 一起干活：问答、两方并排对比、GPT 出图、操作 Unity，还能借用 **Google Colab** 的 GPU 运行代码。

它是一个本地 MCP 连接器（`.mcpb` 扩展）。它不调用任何付费 API，而是借用你电脑上已经登录好的命令行工具，用的是你各个订阅套餐里已有的额度：

| 工具 | 用来调用 | 需要的账号 |
|---|---|---|
| [Codex CLI](https://github.com/openai/codex) | GPT（问答、看图、出图） | ChatGPT 账号（Plus / Pro 等） |
| [Antigravity CLI](https://antigravity.google/docs/cli)（`agy`） | Gemini | Google 账号 |
| [Unity CLI](https://unity.com)（`unity`，可选） | Unity 编辑器和项目 | Unity 账号 |
| [uv](https://docs.astral.sh/uv/)（`uvx`，可选） | 启动 Google 官方 [colab-mcp](https://github.com/googlecolab/colab-mcp)，连接浏览器里的 Colab | Google 账号 |

仓库里还附带四个技能（skill），教 AI 怎么分工：

- `multi-ai-work-routing`：Claude 什么时候自己做、什么时候问 GPT 或 Gemini、怎么不浪费额度。
- `ai-bridge-collab`：装给 Codex 和 Antigravity，让 GPT、Gemini 知道可以通过 AI Bridge 联系 Claude 和对方。
- `game-character-sheet`：从一张角色图出 3D 建模用的正面设定图和部件拆分图。
- `game-asset-production`：把特效、界面、动画、音效、关卡接进游戏并在实机里验收。

> English summary at the bottom.

## 连接器提供的工具

| 工具 | 作用 |
|---|---|
| `ask_gpt` | 通过 Codex CLI 问 GPT，可附图片 |
| `ask_gemini` | 通过 Antigravity CLI 问 Gemini；`colab: true` 时 Gemini 可以直接操作 Google Colab |
| `ask_both` | 同一个问题同时问两边，并排返回 |
| `gpt_image` | 让 GPT 出图并保存到指定文件夹，支持参考图、批量并发（最多 40 张）、断点续跑 |
| `ask_claude` | 通过 Claude Code 命令行问 Claude（给 GPT、Gemini 用；需要安装 Claude Code） |
| `unity_cli` | 运行 Unity CLI |
| `unreal_tools` / `unreal_call` | 转发到 UE 5.8 编辑器内置的官方 Unreal MCP（HTTP，默认 `http://127.0.0.1:8000/mcp`），操作 Actor、蓝图、材质、Niagara、Sequencer 等 |
| `colab_connect` | 启动 colab-mcp，在浏览器里打开 Colab 并等待连接（连接会一直保持，核心热更新也不断开） |
| `colab_tools` | 列出 Colab 笔记本工具（添加、编辑、运行单元格等） |
| `colab_call` | 调用某个 Colab 笔记本工具；图片结果会保存到本机 |
| `job_result` | 取回长任务的结果（超过约 55 秒的任务会先返回 `job_id`） |
| `bridge_status` | 检查各个命令行工具是否可用 |

## 安装

### 1. 装 Node.js

到 <https://nodejs.org> 下载安装 LTS 版。装好后在终端里运行 `node --version` 确认。

### 2. 装并登录 Codex CLI（GPT）

```bash
npm install -g @openai/codex
codex login
```

macOS 上如果 `npm install -g` 报 `EACCES` 权限错误，先把全局安装目录改到自己家目录下：

```bash
mkdir -p ~/.npm-global
npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
```

### 3. 装并登录 Antigravity CLI（Gemini）

Windows（PowerShell）：

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

macOS / Linux：

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

装好后运行一次 `agy`，按提示用 Google 账号登录。

> 还在用旧版 Gemini CLI 的话，可以在连接器设置里把“Gemini 命令”改成 `gemini`。

### 4. （可选）装 Unity CLI

Windows（PowerShell）：

```powershell
irm https://unity.com/install.ps1 | iex
```

macOS / Linux：

```bash
curl -fsSL https://unity.com/install.sh | bash
```

### 5. （可选）装 uv，用于 Google Colab

Windows（PowerShell）：

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

macOS / Linux：

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

还需要 git。有两种用法：

- **交给 Gemini（推荐）**：在 Antigravity 的 MCP 配置 `~/.gemini/config/mcp_config.json` 里加入：

  ```json
  {
    "mcpServers": {
      "colab-mcp": {
        "command": "uvx",
        "args": ["git+https://github.com/googlecolab/colab-mcp"],
        "timeoutSeconds": 600
      }
    }
  }
  ```

  Windows 上 `command` 建议写完整路径，例如 `C:\\Users\\<你>\\.local\\bin\\uvx.exe`；需要代理时加 `"env": {"HTTPS_PROXY": "http://127.0.0.1:7890"}`。之后 Claude 调用 `ask_gemini` 并传 `colab: true`，Gemini 就会直接操作浏览器里的 Colab。
- **Claude 自己操作**：调用 `colab_connect`，它会在浏览器里打开一个 Colab 笔记本，连上后用 `colab_call` 写入和运行代码。

### 6. 装连接器

1. 到 [Releases](../../releases) 下载 `ai-bridge.mcpb`（或者自己打包，见下文）。
2. 打开 Claude 桌面版：**设置 → 扩展 → 高级设置 → 安装扩展**，选这个文件。
3. 安装后打开一个新对话，让 Claude 调用 `bridge_status`，确认 GPT、Gemini 都显示可用。

### 7. 装技能

- **Claude**：把 `skills/` 下的文件夹打包成 zip，在 Claude 设置的技能页面上传；或者直接把 SKILL.md 内容发给 Claude，让它帮你保存成技能。
- **Codex**：复制到 `~/.agents/skills/`。
- **Antigravity**：复制到 `~/.gemini/config/skills/`。

## 让 GPT 和 Gemini 也能用（三方互通）

AI Bridge 也可以注册成 Codex 和 Antigravity 自己的 MCP 服务器，这样你在 GPT 或 Gemini 的会话里，也能让它们通过 AI Bridge 去问 Claude 或对方。

1. 把 `connector/server/index.js` 复制成 `ai-bridge-server.mjs`，和 `core.mjs`（改名为 `ai-bridge-core.mjs`）放在同一个文件夹，例如 `E:\ai-bridge\`。
2. 想让它们联系 Claude，需要装 Claude Code 命令行并登录（用你的 Claude 订阅额度）：Windows 运行 `irm https://claude.ai/install.ps1 | iex`，macOS/Linux 运行 `curl -fsSL https://claude.ai/install.sh | bash`，然后运行一次 `claude` 登录。
3. **Codex**：在 `~/.codex/config.toml` 末尾加：

   ```toml
   [mcp_servers.ai-bridge]
   command = "node"
   args = ['E:\ai-bridge\ai-bridge-server.mjs']
   env_vars = ["AI_BRIDGE_PARENT"]
   tool_timeout_sec = 1800

   [mcp_servers.ai-bridge.env]
   AI_BRIDGE_CALLER = "gpt"
   AI_BRIDGE_GEMINI_CMD = "agy"
   ```

4. **Antigravity**：在 `~/.gemini/config/mcp_config.json` 的 `mcpServers` 里加：

   ```json
   "ai-bridge": {
     "command": "node",
     "args": ["E:\\ai-bridge\\ai-bridge-server.mjs"],
     "env": { "AI_BRIDGE_CALLER": "gemini" },
     "timeoutSeconds": 1800
   }
   ```

5. 把 `skills/ai-bridge-collab` 复制到 `~/.agents/skills/`（Codex）和 `~/.gemini/config/skills/`（Antigravity），它们就知道什么时候、怎么用。

`AI_BRIDGE_CALLER` 决定开放哪些工具：GPT 看不到 `ask_gpt`，Gemini 看不到 `ask_gemini`，Claude 桌面版看不到 `ask_claude`。被 AI Bridge 调起的 AI 再加载 AI Bridge 时只开放状态检查，并且 AI Bridge 调用 Codex、Antigravity 时会关掉它们身上的 ai-bridge，所以不会互相调用陷入死循环。

## 设置项

安装后在扩展设置里可以改：

| 设置 | 说明 |
|---|---|
| 代理地址 | 需要代理才能访问 OpenAI / Google 时填，例如 `http://127.0.0.1:7890` |
| Codex 命令 / Gemini 命令 / Unity 命令 / uvx 命令 | 命令名或完整路径。找不到命令时填完整路径 |
| Gemini 默认模型 | 留空用 agy 的默认模型 |
| 允许完全访问 | **危险，默认关闭**。见下方安全说明 |
| 完全访问目录 | 只在这些目录里自动关闭 GPT 的沙箱（多个目录用 `;` 分隔，macOS/Linux 用 `:`） |
| Unreal MCP 地址 | 环境变量 `AI_BRIDGE_UNREAL_URL`，默认 `http://127.0.0.1:8000/mcp`。UE 里要启用 Unreal MCP 和 All Toolsets 插件 |
| 核心目录（开发用） | 指向一个放着 `ai-bridge-core.mjs` 的文件夹，改了文件会自动热更新，不用重装扩展 |

### macOS 找不到命令？

从程序坞启动的桌面应用拿不到终端里的 PATH。连接器已经会自动查找 `~/.npm-global/bin`、`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`。还是找不到的话，在终端运行 `which codex agy`，把完整路径填进设置。

## 安全说明

- **默认在沙箱里运行。** GPT 通过 Codex 运行时默认用 Codex 自带的沙箱；Gemini 默认只读。
- **完全访问默认关闭。** 打开“允许完全访问”后，Claude 才能在调用 `ask_gpt` 时传 `full_access: true`，让 GPT 不经沙箱直接运行程序、读写任意文件。只在你信任当前任务时打开。
- **额度。** 所有调用都走你自己账号的套餐额度，连接器不会自己发起付费请求。`multi-ai-work-routing` 技能也要求 Claude 在任何额外花钱的操作前先问你。
- **隐私。** 发给 GPT 和 Gemini 的内容会经过 OpenAI 和 Google 的服务，遵守它们各自的隐私条款。不要让 AI 把密码、密钥发给其他模型。

## 自己打包

```bash
cd connector
npx @anthropic-ai/mcpb pack . ../dist/ai-bridge.mcpb
```

或者直接把 `manifest.json` 和 `server/` 打成 zip，扩展名改成 `.mcpb`。

## 结构

```
connector/
  manifest.json        扩展清单和设置项
  server/index.js      外壳：MCP 协议、后台任务、核心热更新
  server/core.mjs      核心：调用 Codex / agy / unity 的具体逻辑
skills/
  multi-ai-work-routing/
  game-character-sheet/
  game-asset-production/
```

外壳负责协议和长任务。改功能一般只需要改 `core.mjs`；开发时把“核心目录”指向你的工作副本，保存后自动生效。

## 许可

MIT。游戏制作技能改编自 Mr. Mak Workspace 的技能包（MIT），见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本项目与 OpenAI、Google、Anthropic、Unity 均无关联。各工具的名称和商标归其所有者。

---

## English summary

**Multi-AI Bridge** is a local MCP extension (`.mcpb`) for Claude Desktop that lets Claude coordinate **GPT** (via the Codex CLI) and **Gemini** (via the Antigravity CLI, `agy`) on your own machine, plus drive Unity through the Unity CLI. It uses the CLIs you've already signed into, so calls come out of your existing subscriptions rather than pay-per-use APIs.

Tools: `ask_gpt`, `ask_gemini`, `ask_both`, `gpt_image` (batch image generation with reference images), `unity_cli`, `colab_connect` / `colab_tools` / `colab_call` (drives a Colab notebook in your browser through Google's official colab-mcp, launched with `uvx`), `job_result` (long tasks return a job id after ~55 s), `bridge_status`.

**Setup:** install Node.js → `npm install -g @openai/codex && codex login` → install `agy` (`curl -fsSL https://antigravity.google/cli/install.sh | bash` or the PowerShell script) and sign in → install `ai-bridge.mcpb` from Releases via Claude Desktop → Settings → Extensions → Advanced → Install extension. On macOS, if a command isn't found, put its full path (`which codex`) in the extension settings.

**Safety:** Codex runs sandboxed by default. "Full access" (bypassing the sandbox) is off by default and must be enabled in the extension settings.

The `skills/` folder contains Chinese-language skills for multi-AI task routing and game asset production. Licensed MIT.
