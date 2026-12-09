// ai-bridge core: 连接器的功能部分(工具定义与实现),由 index.js(外壳)加载。
// 让 Claude 通过本机已登录的命令行工具调用 GPT(Codex CLI)、Gemini(Antigravity CLI / Gemini CLI)
// 和 Unity CLI。无第三方依赖,只需要 Node.js 18+。
//
// 可用环境变量(都可不填,完整说明见仓库 README):
//   AI_BRIDGE_CODEX_CMD          Codex 命令名或完整路径,默认 "codex"
//   AI_BRIDGE_GEMINI_CMD         Gemini 命令名或完整路径,默认 "agy";填 "gemini" 用旧版 Gemini CLI
//   AI_BRIDGE_GEMINI_MODEL       Gemini 默认模型,默认由 CLI 决定
//   AI_BRIDGE_UNITY_CMD          Unity CLI 命令名或完整路径,默认 "unity"
//   AI_BRIDGE_TIMEOUT_SEC        单次调用默认超时秒数,默认 240
//   AI_BRIDGE_WORKDIR            未指定 cwd 时的工作目录,默认 <临时目录>/ai-bridge-work
//   AI_BRIDGE_OUTPUT_DIR         超长输出另存的目录,默认 <临时目录>/ai-bridge-outputs
//   AI_BRIDGE_ALLOW_FULL_ACCESS  填 1 才允许 ask_gpt 的 full_access 参数生效(关闭 Codex 沙箱)
//   AI_BRIDGE_FULL_ACCESS_DIRS   允许自动关闭沙箱的目录白名单,用系统路径分隔符(Windows 用 ; 其他用 :)分隔
//   AI_BRIDGE_PROXY / HTTPS_PROXY / HTTP_PROXY  代理,原样传给各 CLI

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const VERSION = "2.8.0";

// AI_BRIDGE_PROXY(扩展安装界面里填的代理)优先;没填或是未替换的占位符就忽略。
{
  const p = (process.env.AI_BRIDGE_PROXY || "").trim();
  if (/^(https?|socks5h?):\/\/[^\s${}]+$/i.test(p)) {
    process.env.HTTPS_PROXY = p;
    process.env.HTTP_PROXY = p;
    process.env.ALL_PROXY = p;
  }
  for (const k of [
    "AI_BRIDGE_CODEX_CMD", "AI_BRIDGE_GEMINI_CMD", "AI_BRIDGE_GEMINI_MODEL", "AI_BRIDGE_UNITY_CMD",
    "AI_BRIDGE_WORKDIR", "AI_BRIDGE_OUTPUT_DIR", "AI_BRIDGE_ALLOW_FULL_ACCESS", "AI_BRIDGE_FULL_ACCESS_DIRS",
    "AI_BRIDGE_UVX_CMD", "AI_BRIDGE_COLAB_SPEC", "AI_BRIDGE_CLAUDE_CMD", "AI_BRIDGE_CALLER", "AI_BRIDGE_UNREAL_URL",
  ]) {
    const v = (process.env[k] || "").trim();
    if (!v || v.includes("${")) delete process.env[k];
    else process.env[k] = v;
  }
}
const IS_WIN = process.platform === "win32";

// ---------- 谁在调用 AI Bridge ----------
// AI_BRIDGE_CALLER:由 Codex(gpt)或 Antigravity(gemini)把 AI Bridge 当作自己的 MCP 服务器加载时设置;
// Claude 桌面版的扩展不设置(视为 claude)。
// AI_BRIDGE_PARENT=1:说明当前进程是被 AI Bridge 自己启动的 CLI 再加载的,此时不开放任何提问工具,防止互相调用死循环。
const CALLER = (/^(gpt|gemini|claude)$/i.exec(process.env.AI_BRIDGE_CALLER || "")?.[0] || "claude").toLowerCase();
globalThis.__aiBridgeNested ??= process.env.AI_BRIDGE_PARENT === "1";
const NESTED = globalThis.__aiBridgeNested;
process.env.AI_BRIDGE_PARENT = "1"; // 之后由本进程启动的 codex / agy / claude 都会继承它

// 从桌面应用(尤其是 macOS)启动时,PATH 往往不含终端里装的命令所在目录,这里补上常见位置。
{
  const home = os.homedir();
  const extra = IS_WIN
    ? [path.join(process.env.APPDATA || "", "npm"), path.join(process.env.LOCALAPPDATA || "", "agy", "bin"),
       path.join(process.env.LOCALAPPDATA || "", "Unity", "bin")]
    : [path.join(home, ".npm-global", "bin"), path.join(home, ".local", "bin"), "/opt/homebrew/bin",
       "/usr/local/bin", path.join(home, ".volta", "bin")];
  const parts = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const d of extra) if (d && !parts.includes(d) && fs.existsSync(d)) parts.push(d);
  process.env.PATH = parts.join(path.delimiter);
}

const CODEX_CMD = process.env.AI_BRIDGE_CODEX_CMD || "codex";
let GEMINI_CMD = process.env.AI_BRIDGE_GEMINI_CMD || "agy";
const GEMINI_MODEL = process.env.AI_BRIDGE_GEMINI_MODEL || "";
// 命令名是 agy 时走 Antigravity CLI(Go 编译的 exe,用法和 Gemini CLI 不同)
const GEMINI_IS_AGY = /^agy(\.exe)?$/i.test(path.basename(GEMINI_CMD));
if (GEMINI_IS_AGY && !path.isAbsolute(GEMINI_CMD)) {
  // 刚装完 agy 时,Claude 进程的 PATH 里可能还没有它,先试默认安装位置
  const guesses = IS_WIN
    ? [path.join(process.env.LOCALAPPDATA || "", "agy", "bin", "agy.exe")]
    : [path.join(os.homedir(), ".local", "bin", "agy"), "/opt/homebrew/bin/agy", "/usr/local/bin/agy"];
  const hit = guesses.find((g) => g && fs.existsSync(g));
  if (hit) GEMINI_CMD = hit;
}
// Unity CLI(unity.exe 是原生程序,不经过 shell 启动)
let UNITY_CMD = (process.env.AI_BRIDGE_UNITY_CMD || "").trim();
if (!UNITY_CMD || UNITY_CMD.includes("${")) UNITY_CMD = "unity";
if (!path.isAbsolute(UNITY_CMD) && IS_WIN && process.env.LOCALAPPDATA) {
  const guess = path.join(process.env.LOCALAPPDATA, "Unity", "bin", "unity.exe");
  if (fs.existsSync(guess)) UNITY_CMD = guess;
}
const DEFAULT_TIMEOUT = clampTimeout(Number(process.env.AI_BRIDGE_TIMEOUT_SEC) || 240);
const DEFAULT_WORKDIR =
  process.env.AI_BRIDGE_WORKDIR || path.join(os.tmpdir(), "ai-bridge-work");
const MAX_OUTPUT = 100_000; // 返回给 Claude 的最大字符数
const OUTPUT_DIR = process.env.AI_BRIDGE_OUTPUT_DIR || path.join(os.tmpdir(), "ai-bridge-outputs");

function clampTimeout(n) {
  if (!Number.isFinite(n)) return 240;
  return Math.min(Math.max(Math.floor(n), 10), 1800);
}

function log(...a) {
  // stdout 只能输出协议消息,日志一律走 stderr
  process.stderr.write("[ai-bridge] " + a.join(" ") + "\n");
}

function quote(s) {
  // 命令经由 shell 启动(Windows 上 .cmd 包装脚本必须如此),含空格的路径要加引号
  return /[\s&()^%!"]/.test(s) ? '"' + s.replace(/"/g, "") + '"' : s;
}

function killTree(child) {
  if (!child.pid) return;
  if (IS_WIN) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
  }
}

// 运行一个命令,把 input 写入它的标准输入,收集输出。
// 提示词只走标准输入,从不拼进命令行,因此不存在引号转义或命令注入问题。
function run(cmd, args, { input = "", cwd, timeoutSec, shell = true }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(shell ? quote(cmd) : cmd, args, {
        cwd,
        shell,
        windowsHide: true,
        detached: !IS_WIN,
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      return resolve({ ok: false, code: null, stdout: "", stderr: String(e), ms: 0 });
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let done = false;
    const finish = (code, extraErr) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (extraErr) stderr += (stderr ? "\n" : "") + extraErr;
      resolve({
        ok: code === 0 && !timedOut,
        code,
        timedOut,
        stdout,
        stderr,
        ms: Date.now() - started,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // 兜底:即使进程树没被杀干净也要返回
      setTimeout(() => finish(null), 3000);
    }, timeoutSec * 1000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      if (stdout.length < 4_000_000) stdout += d;
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < 20_000) stderr += d;
    });
    child.on("error", (e) => finish(null, String(e)));
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {}); // 对方提前退出时忽略 EPIPE
    child.stdin.end(input, "utf8");
  });
}

function resolveCwd(cwd) {
  if (cwd) {
    if (!path.isAbsolute(cwd)) throw new Error("cwd 必须是绝对路径: " + cwd);
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())
      throw new Error("cwd 不存在或不是文件夹: " + cwd);
    return cwd;
  }
  fs.mkdirSync(DEFAULT_WORKDIR, { recursive: true });
  return DEFAULT_WORKDIR;
}

function checkModel(model) {
  if (model === undefined || model === null || model === "") return null;
  if (typeof model !== "string" || !/^[\w.:\-\/]{1,80}$/.test(model))
    throw new Error("model 名称不合法: " + model);
  return model;
}

function trim(s) {
  s = (s || "").trim();
  if (s.length > MAX_OUTPUT) {
    // 2.2.0: 完整输出另存为文件,返回里给出路径,避免长代码被截断丢失
    let saved = "";
    try {
      const dir = OUTPUT_DIR;
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `out_${new Date().toISOString().replace(/[:.]/g, "-")}.txt`);
      fs.writeFileSync(f, s, "utf8");
      saved = `,完整内容已保存到 ${f}`;
    } catch (e) { saved = `(另存失败: ${e.message})`; }
    s = s.slice(0, MAX_OUTPUT) + `\n\n[输出过长,已截断,共 ${s.length} 字符${saved}]`;
  }
  return s;
}

function describeFailure(name, cmd, r) {
  const err = (r.stderr || "").trim();
  const notFound =
    r.code === 127 ||
    r.code === 9009 ||
    /not recognized|not found|ENOENT|不是内部或外部命令/i.test(err);
  let msg = `${name} 调用失败`;
  if (r.timedOut) msg += `:超时(${Math.round(r.ms / 1000)} 秒),已终止。可以调大 timeout_sec。`;
  else if (notFound)
    msg += `:找不到命令 "${cmd}"。请确认已安装并在 PATH 中,或在连接器配置的 env 里设置完整路径。`;
  else msg += `(退出码 ${r.code})。`;
  if (err) msg += "\n--- stderr ---\n" + err.slice(-4000);
  const out = (r.stdout || "").trim();
  if (out) msg += "\n--- stdout ---\n" + out.slice(-4000);
  return msg;
}

const FULL_ACCESS_ALLOWED = /^(1|true|yes)$/i.test(process.env.AI_BRIDGE_ALLOW_FULL_ACCESS || "");
const FULL_ACCESS_DIRS = (process.env.AI_BRIDGE_FULL_ACCESS_DIRS || "")
  .split(path.delimiter).map((x) => x.trim()).filter((x) => x && path.isAbsolute(x));

const IMG_EXT_EARLY = /\.(png|jpe?g|webp)$/i;
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh"];
const ASK_EFFORT = envEffort("AI_BRIDGE_ASK_EFFORT", "");        // 空 = 用 Codex 自己的配置
const IMAGE_EFFORT = envEffort("AI_BRIDGE_IMAGE_EFFORT", "low"); // 出图默认 low,快很多
function envEffort(k, d) {
  const v = (process.env[k] || "").trim().toLowerCase();
  return EFFORTS.includes(v) ? v : d;
}
function checkEffort(e) {
  if (e === undefined || e === null || e === "") return null;
  const v = String(e).trim().toLowerCase();
  if (!EFFORTS.includes(v)) throw new Error("reasoning_effort 只能是 " + EFFORTS.join(" / "));
  return v;
}
function checkImages(list) {
  if (list === undefined || list === null || list === "") return [];
  const arr = Array.isArray(list) ? list : [list];
  if (arr.length > 8) throw new Error("参考图最多 8 张");
  return arr.map((f) => {
    if (typeof f !== "string" || !path.isAbsolute(f)) throw new Error("参考图必须是绝对路径: " + f);
    if (!fs.existsSync(f)) throw new Error("参考图不存在: " + f);
    if (!IMG_EXT_EARLY.test(f)) throw new Error("参考图只支持 png / jpg / webp: " + f);
    return f;
  });
}

async function askCodex({ prompt, cwd, model, timeout_sec, reasoning_effort, images, full_access }) {
  const dir = resolveCwd(cwd);
  const m = checkModel(model);
  const outFile = path.join(
    os.tmpdir(),
    `ai-bridge-codex-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`
  );
  // exec = 非交互模式(默认只读沙箱);"-" 表示提示词从标准输入读取;
  // -o 把最终回答单独写到文件,避免混入过程日志。
  const args = ["exec", "--skip-git-repo-check", "-o", quote(outFile)];
  if (codexHasAiBridge()) args.push("-c", "mcp_servers.ai-bridge.enabled=false"); // 被调用的 GPT 不再加载 AI Bridge,防止循环
  if (m) args.push("-m", m);
  const eff = checkEffort(reasoning_effort) || ASK_EFFORT;
  if (eff) args.push("-c", "model_reasoning_effort=" + eff);
  for (const img of checkImages(images)) args.push("-i", quote(img));
  // 完全访问(关闭 Codex 沙箱,GPT 可在本机执行命令、读写任意文件)默认禁用。
  // 只有用户自己在配置里打开 AI_BRIDGE_ALLOW_FULL_ACCESS=1 时,full_access=true 才生效;
  // 或者 cwd 位于用户配置的 AI_BRIDGE_FULL_ACCESS_DIRS 白名单目录内。
  if (full_access === true && !FULL_ACCESS_ALLOWED)
    throw new Error("完全访问未开启:需要用户在连接器设置里把 AI_BRIDGE_ALLOW_FULL_ACCESS 设为 1。");
  let fa = full_access === true;
  if (!fa && FULL_ACCESS_DIRS.length) {
    const norm = (x) => (IS_WIN ? path.resolve(x).toLowerCase() : path.resolve(x));
    const d = norm(dir);
    fa = FULL_ACCESS_DIRS.some((x) => d === norm(x) || d.startsWith(norm(x) + path.sep));
  }
  if (fa) args.push("--dangerously-bypass-approvals-and-sandbox");
  args.push("-");
  const r = await run(CODEX_CMD, args, {
    input: prompt,
    cwd: dir,
    timeoutSec: clampTimeout(timeout_sec ?? DEFAULT_TIMEOUT),
  });
  let answer = "";
  try {
    answer = fs.readFileSync(outFile, "utf8");
  } catch {}
  try {
    fs.unlinkSync(outFile);
  } catch {}
  if (!answer.trim()) answer = r.stdout;
  if (!r.ok && !answer.trim()) throw new Error(describeFailure("Codex (GPT)", CODEX_CMD, r));
  if (!r.ok) answer += "\n\n[注意] " + describeFailure("Codex (GPT)", CODEX_CMD, r);
  return { text: trim(answer), ms: r.ms };
}

async function askGemini({ prompt, cwd, model, timeout_sec, allow_write = false, colab = false }) {
  const dir = resolveCwd(cwd);
  const m = checkModel(model) || checkModel(GEMINI_MODEL);
  const timeoutSec = clampTimeout(timeout_sec ?? DEFAULT_TIMEOUT);
  if (allow_write === "true" || allow_write === "false") allow_write = allow_write === "true";
  if (typeof allow_write !== "boolean") throw new Error('allow_write 必须是布尔值或字符串 "true"/"false"。');
  if (colab === "true" || colab === "false") colab = colab === "true";
  if (colab && !GEMINI_IS_AGY) throw new Error("colab 仅支持 Antigravity CLI (agy)。");
  if (colab && allow_write) throw new Error("colab 和 allow_write 不能同时使用。");
  if (GEMINI_IS_AGY) return askAgy({ prompt, dir, m, timeoutSec: colab && timeout_sec == null ? 900 : timeoutSec, allow_write, colab });
  if (allow_write) throw new Error("allow_write 仅支持 Antigravity CLI (agy)。");
  // 非终端环境下自动进入 headless 模式,提示词从标准输入读取;默认不自动批准工具操作。
  const args = [];
  if (m) args.push("-m", m);
  const r = await run(GEMINI_CMD, args, { input: prompt, cwd: dir, timeoutSec });
  if (!r.ok && !r.stdout.trim()) throw new Error(describeFailure("Gemini", GEMINI_CMD, r));
  let answer = r.stdout;
  if (!r.ok) answer += "\n\n[注意] " + describeFailure("Gemini", GEMINI_CMD, r);
  return { text: trim(answer), ms: r.ms };
}

async function copyAgyImages(dir, conversationId, started) {
  const brain = path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");
  let session;
  try {
    if (conversationId != null) {
      if (typeof conversationId !== "string" || !/^[\w-]+$/.test(conversationId)) return [];
      session = path.join(brain, conversationId);
      if (!(await fs.promises.lstat(session)).isDirectory()) return [];
    } else {
      const entries = await fs.promises.readdir(brain, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(brain, entry.name);
        const { birthtimeMs } = await fs.promises.lstat(candidate);
        if (birthtimeMs < started) continue;
        if (session) return []; // 并发调用时无法仅凭时间区分会话。
        session = candidate;
      }
      if (!session) return [];
    }
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const copied = [];
  const out = path.resolve(dir, "gemini_out");
  // generate_image 的成品在会话根目录，子目录另含上传素材和工具缓存。
  for (const entry of await fs.promises.readdir(session, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:jpe?g|png|webp)$/i.test(entry.name)) continue;
    const source = path.join(session, entry.name);
    const { birthtimeMs } = await fs.promises.lstat(source);
    if (birthtimeMs < started) continue;
    if (!copied.length) {
      await fs.promises.mkdir(out, { recursive: true });
      if (!(await fs.promises.lstat(out)).isDirectory()) throw new Error("图片输出目录必须是普通目录");
    }
    const { name, ext } = path.parse(entry.name);
    for (let i = 0; ; i++) {
      const target = path.join(out, i ? `${name}_${i}${ext}` : entry.name);
      try {
        await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL);
        copied.push(target);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  }
  return copied;
}

// Antigravity CLI: agy -p "<提示词>" --output-format json [--model <slug>]
// agy 是原生 exe,不经过 shell 启动,提示词作为单独的参数传入,不会被 shell 解析。
async function askAgy({ prompt, dir, m, timeoutSec, allow_write, colab }) {
  if (prompt.length > 24000)
    throw new Error("提示词太长(Antigravity CLI 模式下上限约 24000 字符),请精简或分段。");
  const args = ["-p", prompt, "--output-format", "json"];
  if (allow_write) {
    args.push("--mode", "accept-edits", "--settings", JSON.stringify({
      allowNonWorkspaceAccess: false,
      toolPermission: "request-review",
      permissions: { deny: ["command(*)", "mcp(*)"] },
    }));
  } else if (colab) {
    // 只放行 Colab MCP 的工具(Antigravity 的 mcp_config.json 里名为 colab-mcp 的服务器),终端命令仍禁止
    args.push("--settings", JSON.stringify({
      toolPermission: "request-review",
      permissions: { allow: ["mcp(colab-mcp/*)"], deny: ["command(*)", "mcp(ai-bridge/*)"] },
    }));
  }
  if (!allow_write && !colab) {
    // 被调用的 Gemini 不能再通过 AI Bridge 调用别人,防止循环
    args.push("--settings", JSON.stringify({ permissions: { deny: ["mcp(ai-bridge/*)"] } }));
  }
  if (m) args.push("--model", m);
  const started = allow_write && Date.now();
  const r = await run(GEMINI_CMD, args, { cwd: dir, timeoutSec, shell: false });
  let env = null;
  for (const line of r.stdout.split(/\r?\n/).reverse()) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      env = JSON.parse(t);
      break;
    } catch {}
  }
  if (!env) {
    try {
      env = JSON.parse(r.stdout);
    } catch {}
  }
  const label = "Gemini (Antigravity)";
  let answer;
  if (env && typeof env === "object") {
    const resp = typeof env.response === "string" ? env.response : "";
    if (env.error || (env.status && env.status !== "SUCCESS" && !resp.trim())) {
      const e = typeof env.error === "string" ? env.error : JSON.stringify(env.error ?? env.status);
      throw new Error(`${label} 返回错误(状态 ${env.status || "未知"}):${e}`.slice(0, 4000));
    }
    if (resp.trim()) answer = resp;
  }
  if (!answer && (!r.ok || !r.stdout.trim())) throw new Error(describeFailure(label, GEMINI_CMD, r));
  const copied = allow_write ? await copyAgyImages(dir, env?.conversation_id, started) : [];
  return { text: trim(answer || r.stdout), ms: r.ms, copied };
}

async function checkStatus() {
  const one = async (name, cmd, shell = true) => {
    const r = await run(cmd, ["--version"], { cwd: resolveCwd(), timeoutSec: 30, shell });
    return r.ok
      ? `${name}: 可用 (${cmd} ${r.stdout.trim().split(/\r?\n/)[0]})`
      : `${name}: 不可用。${describeFailure(name, cmd, r)}`;
  };
  const [c, g] = await Promise.all([one("Codex (GPT)", CODEX_CMD), one(GEMINI_IS_AGY ? "Gemini (Antigravity CLI)" : "Gemini (Gemini CLI)", GEMINI_CMD, !GEMINI_IS_AGY)]);
  const u = await one("Unity CLI", UNITY_CMD, false);
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || "(未设置)";
  return [
    `ai-bridge-core ${VERSION} / Node ${process.version} / ${process.platform}`,
    c,
    g,
    u,
    `Gemini 默认模型: ${GEMINI_MODEL || "(CLI 自己的默认)"}`,
    `代理 HTTPS_PROXY: ${proxy}`,
    `默认工作目录: ${DEFAULT_WORKDIR}`,
    `默认超时: ${DEFAULT_TIMEOUT} 秒`,
    `GPT 推理强度: 问答 ${ASK_EFFORT || "(Codex 自己的配置)"} / 出图 ${IMAGE_EFFORT}`,
    `完全访问: ${FULL_ACCESS_ALLOWED ? "已允许" : "未允许(默认)"};白名单目录 ${FULL_ACCESS_DIRS.length} 个`,
    await colabStatusLine(),
    await unrealStatusLine(),
    `调用方: ${CALLER}${NESTED ? "(嵌套调用,只开放状态检查)" : ""};开放的工具: ${VISIBLE_TOOLS.map((t) => t.name).join(", ")}`,
    fs.existsSync(findClaude()) || findClaude() !== "claude" ? `Claude Code: ${findClaude()}` : "Claude Code: 未找到(ask_claude 需要先安装 claude 命令行)",
    "说明: --version 能运行只代表命令已安装;是否已登录要实际提问一次才知道。",
  ].join("\n");
}


// ---------- Google Colab(官方 colab-mcp,常驻子进程) ----------
// 通过 uvx 启动 github.com/googlecolab/colab-mcp,AI Bridge 作为它的 MCP 客户端。
// 浏览器里的 Colab 页面连上后,它会暴露编辑和运行笔记本的工具;这里用 colab_tools / colab_call 统一转发。
// 状态放在 globalThis 上,核心热更新时不会丢掉已建立的 Colab 连接。

const COLAB_SPEC = (process.env.AI_BRIDGE_COLAB_SPEC || "").trim() || "git+https://github.com/googlecolab/colab-mcp";
function findUvx() {
  const v = (process.env.AI_BRIDGE_UVX_CMD || "").trim();
  if (v && !v.includes("${")) return v;
  const home = os.homedir();
  const guesses = IS_WIN
    ? [path.join(home, ".local", "bin", "uvx.exe"), path.join(home, ".cargo", "bin", "uvx.exe")]
    : [path.join(home, ".local", "bin", "uvx"), "/opt/homebrew/bin/uvx", "/usr/local/bin/uvx"];
  return guesses.find((g) => fs.existsSync(g)) || "uvx";
}
const COLAB = (globalThis.__aiBridgeColab ||= { proc: null, ready: null, pending: new Map(), nextId: 1, buf: "", stderr: "", tools: null, startedAt: 0 });
if (!COLAB.exitHook) {
  COLAB.exitHook = true;
  process.once("exit", () => { try { if (COLAB.proc && COLAB.proc.exitCode === null) COLAB.proc.kill(); } catch {} });
}

function colabSend(obj) {
  if (!COLAB.proc || COLAB.proc.exitCode !== null) throw new Error("Colab 服务器没有在运行");
  COLAB.proc.stdin.write(JSON.stringify(obj) + "\n");
}
function colabRequest(method, params, timeoutSec = 60) {
  return new Promise((resolve, reject) => {
    const id = COLAB.nextId++;
    const timer = setTimeout(() => {
      COLAB.pending.delete(id);
      reject(new Error(`Colab 请求 ${method} 超时(${timeoutSec} 秒)`));
    }, timeoutSec * 1000);
    COLAB.pending.set(id, { resolve, reject, timer });
    try {
      colabSend({ jsonrpc: "2.0", id, method, params });
    } catch (e) {
      clearTimeout(timer);
      COLAB.pending.delete(id);
      reject(e);
    }
  });
}
function colabOnLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && (m.result !== undefined || m.error !== undefined) && !m.method) {
    const p = COLAB.pending.get(m.id);
    if (!p) return;
    COLAB.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(`Colab: ${m.error.message || JSON.stringify(m.error)}`));
    else p.resolve(m.result);
  } else if (m.method && m.id !== undefined) {
    // 服务器发来的请求:只回应 ping,其余告知不支持
    try {
      colabSend(m.method === "ping"
        ? { jsonrpc: "2.0", id: m.id, result: {} }
        : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not supported by ai-bridge" } });
    } catch {}
  } else if (m.method === "notifications/tools/list_changed") {
    COLAB.tools = null;
  }
}
function colabStop() {
  const p = COLAB.proc;
  COLAB.proc = null;
  COLAB.ready = null;
  COLAB.tools = null;
  for (const [, x] of COLAB.pending) { clearTimeout(x.timer); x.reject(new Error("Colab 服务器已停止")); }
  COLAB.pending.clear();
  if (p && p.exitCode === null) killTree(p);
}
function colabStart() {
  if (COLAB.proc && COLAB.proc.exitCode === null && COLAB.ready) return COLAB.ready;
  const uvx = findUvx();
  COLAB.buf = "";
  COLAB.stderr = "";
  COLAB.startedAt = Date.now();
  const proc = spawn(uvx, [COLAB_SPEC], {
    env: process.env, windowsHide: true, detached: !IS_WIN, stdio: ["pipe", "pipe", "pipe"],
  });
  COLAB.proc = proc;
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", (d) => {
    COLAB.buf += d;
    let i;
    while ((i = COLAB.buf.indexOf("\n")) >= 0) {
      const line = COLAB.buf.slice(0, i).trim();
      COLAB.buf = COLAB.buf.slice(i + 1);
      if (line) colabOnLine(line);
    }
  });
  proc.stderr.on("data", (d) => { COLAB.stderr = (COLAB.stderr + d).slice(-4000); });
  proc.stdin.on("error", () => {});
  const died = new Promise((_, reject) => {
    proc.on("error", (e) => reject(new Error(`无法启动 uvx(${uvx}):${e.message}。请先安装 uv:https://docs.astral.sh/uv/`)));
    proc.on("exit", (code) => {
      if (COLAB.proc === proc) colabStop();
      reject(new Error(`Colab 服务器退出(代码 ${code})。${COLAB.stderr.trim().slice(-1500)}`));
    });
  });
  died.catch(() => {});
  // 首次启动要下载并安装依赖,给足时间
  COLAB.ready = Promise.race([
    died,
    colabRequest("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "ai-bridge", version: VERSION },
    }, 300).then((r) => {
      colabSend({ jsonrpc: "2.0", method: "notifications/initialized" });
      return r;
    }),
  ]).catch((e) => { colabStop(); throw e; });
  return COLAB.ready;
}
async function colabListTools(force = false) {
  await colabStart();
  if (!COLAB.tools || force) {
    const r = await colabRequest("tools/list", {}, 60);
    COLAB.tools = r.tools || [];
  }
  return COLAB.tools;
}
const COLAB_CONNECT_TOOL = "open_colab_browser_connection";
function colabNotebookTools(tools) {
  return tools.filter((t) => t.name !== COLAB_CONNECT_TOOL);
}
function colabFormat(result) {
  const out = [];
  for (const c of result?.content || []) {
    if (c.type === "text") out.push(c.text);
    else if (c.type === "image" && c.data) {
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      const ext = (c.mimeType || "image/png").split("/")[1]?.replace("jpeg", "jpg") || "png";
      const f = path.join(OUTPUT_DIR, `colab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`);
      fs.writeFileSync(f, Buffer.from(c.data, "base64"));
      out.push(`[图片已保存] ${f}`);
    } else if (c.type === "resource") out.push(c.resource?.text || JSON.stringify(c.resource));
    else out.push(JSON.stringify(c));
  }
  if (!out.length && result?.structuredContent !== undefined) out.push(JSON.stringify(result.structuredContent, null, 2));
  return trim(out.join("\n") || "(无输出)") + (result?.isError ? "\n\n[Colab 工具返回了错误]" : "");
}
function colabToolSummary(tools) {
  return tools.map((t) => {
    const props = t.inputSchema?.properties || {};
    const req = new Set(t.inputSchema?.required || []);
    const params = Object.keys(props).map((k) => `${k}${req.has(k) ? "" : "?"}: ${props[k].type || "any"}`).join(", ");
    return `- ${t.name}(${params})\n  ${(t.description || "").replace(/\s+/g, " ").slice(0, 300)}`;
  }).join("\n");
}
async function colabConnect(a = {}) {
  if (a.restart) colabStop();
  await colabStart();
  let tools = await colabListTools(true);
  const already = colabNotebookTools(tools).length > 0;
  if (!already) {
    if (!tools.some((t) => t.name === COLAB_CONNECT_TOOL)) {
      return `Colab 服务器已启动,但没有提供连接工具。返回的工具:\n${colabToolSummary(tools) || "(无)"}`;
    }
    const r = await colabRequest("tools/call", { name: COLAB_CONNECT_TOOL, arguments: {} }, 120);
    const ok = /true/i.test(JSON.stringify(r?.structuredContent ?? r?.content ?? ""));
    tools = await colabListTools(true);
    if (!ok && !colabNotebookTools(tools).length) {
      return "已在浏览器打开 Colab 连接页面,但 60 秒内没有连上。请在打开的 Colab 页面里确认连接(必要时登录 Google 账号),然后再调用一次 colab_connect。";
    }
  }
  return `Colab 已连接。可用工具:\n${colabToolSummary(colabNotebookTools(tools))}`;
}
async function colabCall(a = {}) {
  const name = String(a.tool || "").trim();
  if (!name) throw new Error("缺少 tool(要调用的 Colab 工具名,先用 colab_tools 查看)");
  let args = a.arguments ?? {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { throw new Error("arguments 不是有效的 JSON"); }
  }
  const tools = await colabListTools();
  if (!tools.some((t) => t.name === name)) {
    const fresh = await colabListTools(true);
    if (!fresh.some((t) => t.name === name)) {
      const nb = colabNotebookTools(fresh);
      throw new Error(nb.length
        ? `Colab 没有工具 ${name}。可用:${nb.map((t) => t.name).join(", ")}`
        : "Colab 还没连接到浏览器。先调用 colab_connect。");
    }
  }
  const r = await colabRequest("tools/call", { name, arguments: args }, clampTimeout(Number(a.timeout_sec) || 600));
  return colabFormat(r);
}
async function colabStatusLine() {
  const uvx = findUvx();
  if (!COLAB.proc) {
    const r = await run(uvx, ["--version"], { cwd: resolveCwd(), timeoutSec: 20, shell: false });
    return r.ok ? `Colab: 未启动(uvx 可用:${r.stdout.trim()};调用 colab_connect 时启动)` : `Colab: uvx 不可用(${uvx}),需要先安装 uv`;
  }
  const nb = COLAB.tools ? colabNotebookTools(COLAB.tools).length : 0;
  return `Colab: 服务器运行中;${nb ? `已连接浏览器,${nb} 个笔记本工具` : "尚未连接浏览器"}`;
}

// Codex 的 config.toml 里注册了 ai-bridge 时,嵌套调用要把它关掉(没注册时不能加这个覆盖项,否则配置不完整)
function codexHasAiBridge() {
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
    return /^\s*\[mcp_servers\.(ai-bridge|"ai-bridge")\]/m.test(fs.readFileSync(path.join(home, "config.toml"), "utf8"));
  } catch {
    return false;
  }
}
// ---------- Unreal Engine 5.8+(官方 Unreal MCP,HTTP) ----------
// UE 编辑器内置的 MCP 服务器只支持 Streamable HTTP / SSE,默认 http://127.0.0.1:8000/mcp。
// AI Bridge 作为 HTTP 客户端转发:unreal_tools 列工具,unreal_call 调用。
const UNREAL_URL = ((process.env.AI_BRIDGE_UNREAL_URL || "").includes("${") ? "" : (process.env.AI_BRIDGE_UNREAL_URL || "").trim()) || "http://127.0.0.1:8000/mcp";
{
  const np = (process.env.NO_PROXY || process.env.no_proxy || "").split(",").map((x) => x.trim()).filter(Boolean);
  for (const h of ["127.0.0.1", "localhost", "::1"]) if (!np.includes(h)) np.push(h);
  process.env.NO_PROXY = process.env.no_proxy = np.join(",");
}
const UE = (globalThis.__aiBridgeUnreal ||= { session: null, nextId: 1, tools: null, url: null });

async function unrealPost(body, timeoutSec) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" };
  if (UE.session) headers["Mcp-Session-Id"] = UE.session;
  let res;
  try {
    res = await fetch(UNREAL_URL, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutSec * 1000) });
  } catch (e) {
    const why = e.name === "TimeoutError" ? `超时(${timeoutSec} 秒)` : (e.cause?.code || e.message);
    throw new Error(`连不上 Unreal MCP(${UNREAL_URL}):${why}。请确认 UE 5.8 编辑器已打开项目,并已启用 Unreal MCP 插件、服务器已启动(控制台命令 ModelContextProtocol.StartServer)。`);
  }
  const sid = res.headers.get("mcp-session-id");
  if (sid) UE.session = sid;
  if (res.status === 202) return null;
  const text = await res.text();
  if (res.status === 404 && UE.session && body.method !== "initialize") {
    UE.session = null;
    const e = new Error("Unreal MCP 会话已失效");
    e.expired = true;
    throw e;
  }
  if (!res.ok) throw new Error(`Unreal MCP 返回 HTTP ${res.status}:${text.slice(0, 800)}`);
  const ct = res.headers.get("content-type") || "";
  let msgs = [];
  if (ct.includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (data) { try { msgs.push(JSON.parse(data)); } catch {} }
    }
  } else if (text.trim()) {
    const j = JSON.parse(text);
    msgs = Array.isArray(j) ? j : [j];
  }
  const reply = msgs.find((m) => m && m.id === body.id && (m.result !== undefined || m.error !== undefined));
  if (body.id === undefined) return null;
  if (!reply) throw new Error(`Unreal MCP 没有返回结果:${text.slice(0, 800)}`);
  if (reply.error) throw new Error(`Unreal MCP: ${reply.error.message || JSON.stringify(reply.error)}`);
  return reply.result;
}
async function unrealInit() {
  if (UE.session && UE.url === UNREAL_URL) return;
  UE.session = null;
  UE.tools = null;
  await unrealPost({ jsonrpc: "2.0", id: UE.nextId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ai-bridge", version: VERSION } } }, 30);
  UE.url = UNREAL_URL;
  await unrealPost({ jsonrpc: "2.0", method: "notifications/initialized" }, 30).catch(() => {});
}
async function unrealRequest(method, params, timeoutSec = 120) {
  await unrealInit();
  try {
    return await unrealPost({ jsonrpc: "2.0", id: UE.nextId++, method, params }, timeoutSec);
  } catch (e) {
    if (!e.expired) throw e;
    UE.url = null;
    await unrealInit();
    return await unrealPost({ jsonrpc: "2.0", id: UE.nextId++, method, params }, timeoutSec);
  }
}
async function unrealListTools(force = false) {
  if (!UE.tools || force) {
    const r = await unrealRequest("tools/list", {}, 60);
    UE.tools = r.tools || [];
  }
  return UE.tools;
}
async function unrealCall(a = {}) {
  const name = String(a.tool || "").trim();
  if (!name) throw new Error("缺少 tool(要调用的 Unreal 工具名,先用 unreal_tools 查看)");
  let args = a.arguments ?? {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { throw new Error("arguments 不是有效的 JSON"); }
  }
  const r = await unrealRequest("tools/call", { name, arguments: args }, clampTimeout(Number(a.timeout_sec) || 300));
  return colabFormat(r).replace("[Colab 工具返回了错误]", "[Unreal 工具返回了错误]");
}
async function unrealStatusLine() {
  try {
    const t = await unrealListTools(true);
    return `Unreal MCP: 已连接 ${UNREAL_URL},${t.length} 个工具`;
  } catch {
    return `Unreal MCP: 未连接(${UNREAL_URL};需要打开 UE 5.8 编辑器并启动 MCP 服务器)`;
  }
}

// ---------- Claude(Claude Code CLI) ----------
// GPT 和 Gemini 通过这个工具联系 Claude。Claude 桌面版本身没有可供程序调用的接口,
// 所以走 Claude Code 命令行(claude -p),用的是用户 Claude 订阅里的额度。
function findClaude() {
  const v = (process.env.AI_BRIDGE_CLAUDE_CMD || "").trim();
  if (v) return v;
  const home = os.homedir();
  const guesses = IS_WIN
    ? [path.join(home, ".local", "bin", "claude.exe"), path.join(process.env.APPDATA || "", "npm", "claude.cmd")]
    : [path.join(home, ".local", "bin", "claude"), path.join(home, ".npm-global", "bin", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
  return guesses.find((g) => g && fs.existsSync(g)) || "claude";
}
async function askClaude({ prompt, cwd, model, timeout_sec }) {
  const cmd = findClaude();
  const args = ["-p", "--output-format", "json"];
  const m = checkModel(model);
  if (m) args.push("--model", m);
  const useShell = /\.cmd$/i.test(cmd);
  const r = await run(cmd, args, { input: prompt, cwd: resolveCwd(cwd), timeoutSec: clampTimeout(timeout_sec ?? DEFAULT_TIMEOUT), shell: useShell });
  let env = null;
  try { env = JSON.parse(r.stdout.trim().split(/\r?\n/).filter((l) => l.trim().startsWith("{")).pop() || ""); } catch {}
  if (env && typeof env.result === "string" && !env.is_error) return { text: trim(env.result), ms: r.ms };
  if (env && env.is_error) throw new Error(`Claude 返回错误:${env.result || env.subtype || JSON.stringify(env).slice(0, 1000)}`);
  if (!r.ok || !r.stdout.trim()) {
    const msg = describeFailure("Claude Code", cmd, r);
    throw new Error(/找不到命令|not found|not recognized|ENOENT/i.test(msg)
      ? "没有找到 Claude Code 命令行(claude)。请让用户安装并登录:Windows 运行 irm https://claude.ai/install.ps1 | iex,然后运行一次 claude 登录。"
      : msg);
  }
  return { text: trim(r.stdout), ms: r.ms };
}

// ---------- 图片生成(GPT / Codex 内置 image_gen) ----------

const GEN_DIR = path.join(os.homedir(), ".codex", "generated_images");
const IMG_EXT = /\.(png|jpe?g|webp)$/i;
const claimedImages = new Set();
let imagesInFlight = 0;

function findNewImages(sinceMs) {
  const found = [];
  const walk = (dir, depth) => {
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 3) walk(f, depth + 1);
      } else if (IMG_EXT.test(e.name)) {
        try {
          const st = fs.statSync(f);
          if (st.mtimeMs >= sinceMs - 2000) found.push({ f, t: st.mtimeMs });
        } catch {}
      }
    }
  };
  walk(GEN_DIR, 0);
  return found.sort((a, b) => b.t - a.t).map((x) => x.f);
}

function safeName(name) {
  return String(name || "")
    .replace(/\.(png|jpe?g|webp)$/i, "")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .trim()
    .slice(0, 80);
}

function resolveOutDir(out_dir) {
  if (typeof out_dir !== "string" || !path.isAbsolute(out_dir))
    throw new Error("out_dir 必须是绝对路径");
  fs.mkdirSync(out_dir, { recursive: true });
  return out_dir;
}

async function gptImageOne(args) {
  imagesInFlight++;
  try {
    return await gptImageOneInner(args);
  } finally {
    imagesInFlight--;
  }
}

async function gptImageOneInner({ prompt, filename, out_dir, timeout_sec, images, reasoning_effort }) {
  const started = Date.now();
  const alone = imagesInFlight === 1;
  const wrapped =
    "$imagegen 请用内置的 image_gen 工具直接生成一张图片。不要写脚本,不要调用外部 API。\n\n" +
    "图片要求:\n" +
    prompt +
    "\n\n生成后只输出一行:图片文件的完整绝对路径。如果工具不可用或失败,请原样说明原因。";
  const refs = checkImages(images);
  const refNote = refs.length
    ? "\n\n已附上 " + refs.length + " 张参考图(按顺序:" + refs.map((f) => path.basename(f)).join("、") + "),请以它们为参考进行编辑或生成。"
    : "";
  const r = await askCodex({
    prompt: wrapped + refNote,
    images: refs,
    reasoning_effort: checkEffort(reasoning_effort) || IMAGE_EFFORT,
    timeout_sec: timeout_sec ?? 600,
  });
  let src = null;
  const m =
    r.text.match(/[A-Za-z]:\\[^\r\n"<>|?*]+?\.(?:png|jpe?g|webp)/i) ||
    r.text.match(/\/[^\r\n"<>|?*]+?\.(?:png|jpe?g|webp)/i);
  if (m && fs.existsSync(m[0].trim()) && !claimedImages.has(m[0].trim())) src = m[0].trim();
  // 兜底:GPT 没报路径时按修改时间找新图。只有在没有其他图片任务并行时才这样做,否则可能拿到别的任务的图。
  if (!src && alone && imagesInFlight === 1)
    src = findNewImages(started).find((f) => !claimedImages.has(f)) || null;
  if (!src) throw new Error("GPT 没有产出图片。它的回答:\n" + r.text.slice(0, 1500));
  claimedImages.add(src);
  const ext = path.extname(src) || ".png";
  const base = safeName(filename) || "gpt-" + new Date(started).toISOString().replace(/[:.]/g, "-");
  let dest = path.join(out_dir, base + ext);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(out_dir, `${base}-${i}${ext}`);
  fs.copyFileSync(src, dest);
  return { file: dest, ms: Date.now() - started };
}

async function gptImages(a) {
  const out_dir = resolveOutDir(a.out_dir);
  let items = Array.isArray(a.items) ? a.items : [];
  if (a.items_file) {
    if (typeof a.items_file !== "string" || !path.isAbsolute(a.items_file))
      throw new Error("items_file 必须是绝对路径");
    let arr;
    try {
      arr = JSON.parse(fs.readFileSync(a.items_file, "utf8").replace(/^\uFEFF/, ""));
    } catch (e) {
      throw new Error("读取 items_file 失败: " + (e?.message || e));
    }
    if (!Array.isArray(arr)) throw new Error("items_file 里必须是一个数组");
    items = [...arr, ...items];
  }
  if (a.skip_existing) {
    items = items.filter((x) => {
      const base = safeName(x?.filename);
      return !base || ![".png", ".jpg", ".jpeg", ".webp"].some((e) => fs.existsSync(path.join(out_dir, base + e)));
    });
    if (!items.length && !a.prompt) return "全部已存在,无需生成。";
  }
  if (a.prompt) items = [{ prompt: a.prompt, filename: a.filename }, ...items];
  items = items.filter((x) => x && typeof x.prompt === "string" && x.prompt.trim());
  if (!items.length) throw new Error("缺少 prompt 或 items");
  if (items.length > 40) throw new Error("一次最多 40 张");
  const conc = Math.min(Math.max(Number(a.concurrency) || 2, 1), 4);
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        const it = items[i];
        const r = await gptImageOne({
          ...it,
          images: it.images ?? a.images,
          reasoning_effort: it.reasoning_effort ?? a.reasoning_effort,
          out_dir,
          timeout_sec: a.timeout_sec,
        });
        results[i] = `${i + 1}. 成功 (${(r.ms / 1000).toFixed(0)} 秒): ${r.file}`;
      } catch (e) {
        results[i] = `${i + 1}. 失败: ${String(e?.message || e).slice(0, 800)}`;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, items.length) }, worker));
  const ok = results.filter((x) => x.includes(". 成功")).length;
  return `GPT 图片生成完成:${ok}/${items.length} 张成功,保存在 ${out_dir}\n` + results.join("\n");
}

// ---------- Unity CLI ----------

async function unityCli(a) {
  const args = a.args;
  if (!Array.isArray(args) || !args.length || args.some((x) => typeof x !== "string"))
    throw new Error('args 必须是非空的字符串数组,例如 ["status", "--format", "json"]');
  if (args.join(" ").length > 30000) throw new Error("参数太长,请把长脚本放进 stdin 或文件里。");
  // 只对这一次调用生效:不弹交互提示、不分页、不打印横幅;连本机编辑器不走代理
  const saved = {};
  const extra = {
    UNITY_NON_INTERACTIVE: "1",
    UNITY_NO_BANNER: "1",
    UNITY_NO_PAGER: "1",
    NO_PROXY: process.env.NO_PROXY || "localhost,127.0.0.1,::1",
  };
  for (const k of Object.keys(extra)) {
    saved[k] = process.env[k];
    process.env[k] = extra[k];
  }
  let r;
  try {
    const pending = run(UNITY_CMD, args, {
      cwd: resolveCwd(a.cwd),
      timeoutSec: clampTimeout(a.timeout_sec ?? 120),
      shell: false,
      input: typeof a.stdin === "string" ? a.stdin : "",
    });
    // run() 在启动子进程时就读取了环境变量,此时可以立刻还原
    for (const k of Object.keys(extra)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    r = await pending;
  } finally {
    for (const k of Object.keys(extra)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  if (r.code === null && !r.timedOut && /ENOENT/.test(r.stderr))
    throw new Error(`找不到 Unity CLI ("${UNITY_CMD}")。请确认已安装 Unity CLI。`);
  let out = trim(r.stdout);
  const err = (r.stderr || "").trim();
  const head = r.timedOut
    ? `[超时,已终止,用时 ${Math.round(r.ms / 1000)} 秒]`
    : `[退出码 ${r.code},用时 ${(r.ms / 1000).toFixed(1)} 秒]`;
  if (err) out += (out ? "\n" : "") + "--- stderr ---\n" + err.slice(-6000);
  return `${head}\n${out || "(没有输出)"}`;
}

const COMMON_PROPS = {
  prompt: {
    type: "string",
    description: "发给模型的完整提示词。对方看不到 Claude 的对话,需要的背景要写全。",
  },
  cwd: {
    type: "string",
    description:
      "可选。工作目录的绝对路径(电脑上的真实路径),模型可以读取其中的文件。不填则用一个空的临时目录。",
  },
  model: { type: "string", description: "可选。指定模型名,不填用该 CLI 的默认模型。" },
  reasoning_effort: {
    type: "string",
    enum: ["minimal", "low", "medium", "high", "xhigh"],
    description: "可选,只对 GPT 生效。推理强度:越低越快。不填用 Codex 自己的配置。",
  },
  images: {
    type: "array",
    items: { type: "string" },
    description: "可选,只对 GPT 生效。附给 GPT 的本地图片绝对路径(最多 8 张),它能直接看到图。",
  },
  timeout_sec: {
    type: "integer",
    description: "可选。超时秒数(10-1800),默认 " + DEFAULT_TIMEOUT + "。",
  },
};

const ALL_TOOLS = [
  {
    name: "ask_gpt",
    description:
      "通过本机的 Codex CLI 向 GPT 提问并返回它的最终回答。默认以沙箱运行;full_access=true 时不使用沙箱,可在本机执行命令和修改文件(用于本机建模、渲染等流程)。",
    inputSchema: { type: "object", properties: { ...COMMON_PROPS, full_access: { type: "boolean", description: "可选,只对 GPT 生效。true = 关闭沙箱,允许 GPT 在本机运行程序、读写任意文件。默认被禁用,只有用户在连接器设置里开启了完全访问才生效。" } }, required: ["prompt"] },
  },
  {
    name: "ask_gemini",
    description:
      "通过本机的 Gemini CLI 或 Antigravity CLI 非交互提问。使用 agy 时可选择允许在 cwd 内保存文件。",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPS,
        allow_write: { anyOf: [{ type: "boolean" }, { enum: ["true", "false"] }], default: false, description: "仅支持 agy。true 自动批准 cwd 内的文件创建和编辑，并禁止终端命令和 MCP 工具。默认沿用原启动参数。" },
        colab: {
          anyOf: [{ type: "boolean" }, { enum: ["true", "false"] }],
          description: "可选,仅 agy。true = 允许 Gemini 使用 Antigravity 里配置的 Google Colab(colab-mcp)工具,直接在用户浏览器的 Colab 笔记本里写代码、运行;终端命令仍禁止。默认超时 900 秒。Colab 相关任务优先这样交给 Gemini。",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "ask_both",
    description:
      "把同一个提示词同时发给 GPT 和 Gemini,并排返回两份回答,便于对比或合并。可用 gpt_prompt / gemini_prompt 给两边不同的提示词(用于分工)。",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPS,
        prompt: { type: "string", description: "两边共用的提示词。" },
        gpt_prompt: { type: "string", description: "可选。只发给 GPT 的提示词,覆盖 prompt。" },
        gemini_prompt: {
          type: "string",
          description: "可选。只发给 Gemini 的提示词,覆盖 prompt。",
        },
        model: undefined,
      },
    },
  },
  {
    name: "gpt_image",
    description:
      "让 GPT 用 Codex 内置的 image_gen 生成图片并保存到 out_dir。可以一次给多张(items),并行生成。耗时较长时会先返回 job_id,再用 job_result 取结果。",
    inputSchema: {
      type: "object",
      properties: {
        out_dir: { type: "string", description: "图片保存到的文件夹,电脑上的绝对路径。不存在会自动创建。" },
        prompt: { type: "string", description: "单张图片的完整描述(画面内容、风格、构图、比例)。" },
        filename: { type: "string", description: "可选。单张图片的文件名(不含扩展名)。" },
        items_file: {
          type: "string",
          description: "可选。一个 JSON 文件的绝对路径,内容是和 items 同格式的数组;用于大批量任务,免得把提示词全部塞进调用参数。",
        },
        skip_existing: {
          type: "boolean",
          description: "可选。为 true 时跳过 out_dir 里已有同名文件的项(用于断点续跑)。",
        },
        items: {
          type: "array",
          description: "可选。批量生成:每项一张图。最多 40 张。",
          items: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "这张图的完整描述。" },
              filename: { type: "string", description: "可选。文件名(不含扩展名)。" },
              images: {
                type: "array",
                items: { type: "string" },
                description: "可选。这一张的参考图(本地绝对路径),覆盖外层 images。",
              },
            },
            required: ["prompt"],
          },
        },
        images: {
          type: "array",
          items: { type: "string" },
          description: "可选。参考图的本地绝对路径(最多 8 张),作为图片直接附给 GPT,用于改图、抠图、保持角色一致、做动画序列帧。",
        },
        reasoning_effort: {
          type: "string",
          enum: ["minimal", "low", "medium", "high", "xhigh"],
          description: "可选。GPT 的推理强度,默认 low(出图质量由图像模型决定,推理强度越低越快)。",
        },
        concurrency: { type: "integer", description: "可选。同时生成几张(1-4),默认 2。" },
        timeout_sec: { type: "integer", description: "可选。单张超时秒数,默认 600。" },
      },
      required: ["out_dir"],
    },
  },
  {
    name: "unity_cli",
    description:
      "在这台电脑上直接运行 Unity CLI(unity 命令),用来查看和操控 Unity 编辑器与项目。args 是参数数组,不含开头的 unity。解析输出时加 --format json。操控编辑器的命令(unity command ...)要带 --caller plugin --skill <技能名>;同时开着多个编辑器时加 --project-path。退出码非 0 不一定是故障,按 Unity CLI 的退出码含义判断。",
    inputSchema: {
      type: "object",
      properties: {
        args: {
          type: "array",
          items: { type: "string" },
          description: '传给 unity 的参数,每个参数一项。例如 ["status", "--format", "json"]。',
        },
        cwd: { type: "string", description: "可选。工作目录的绝对路径,一般填 Unity 项目目录。" },
        stdin: { type: "string", description: "可选。写入命令标准输入的内容。" },
        timeout_sec: { type: "integer", description: "可选。超时秒数(10-1800),默认 120。" },
      },
      required: ["args"],
    },
  },
  {
    name: "job_result",
    description: "取回一个仍在运行的后台任务的结果。任务没完成时会再等一会儿,仍未完成就再次返回 job_id。",
    inputSchema: {
      type: "object",
      properties: { job_id: { type: "string", description: "之前返回的 job_id。" } },
      required: ["job_id"],
    },
  },
  {
    name: "ask_claude",
    description:
      "通过本机的 Claude Code 命令行(claude -p)向 Claude 提问并返回回答,用来和 Claude 讨论问题、请它审阅方案或代码。Claude 看不到你的对话,背景要写全。用的是用户 Claude 订阅的额度。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "发给 Claude 的完整提示词,包含所需背景。" },
        cwd: { type: "string", description: "可选。工作目录绝对路径,Claude 可以读取其中的文件。" },
        model: { type: "string", description: "可选。模型名,例如 opus 或 sonnet;不填用 Claude Code 默认。" },
        timeout_sec: { type: "integer", description: "可选。超时秒数(10-1800),默认 240。" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "unreal_tools",
    description:
      "列出 Unreal Engine 5.8 编辑器内置 MCP 服务器(Epic 官方 Unreal MCP)提供的工具及参数。UE 会提供 list_toolsets / describe_toolsets / describe_tools / call_tool 等工具,用来查找并调用 Actor、蓝图、材质、Niagara、Sequencer、PCG 等编辑器功能。需要 UE 编辑器已打开项目并启动 MCP 服务器。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "unreal_call",
    description:
      "调用一个 Unreal MCP 工具(工具名和参数见 unreal_tools),例如先 list_toolsets 再 describe_tools,最后用 call_tool 执行。UE 的工具在游戏线程上逐个执行,不要并发调用。",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Unreal MCP 工具名。" },
        arguments: { type: "object", description: "传给该工具的参数对象。" },
        timeout_sec: { type: "integer", description: "可选。超时秒数,默认 300。" },
      },
      required: ["tool"],
    },
  },
  {
    name: "colab_connect",
    description:
      "连接 Google Colab(官方 colab-mcp):在本机启动 Colab MCP 服务器,并在用户浏览器里打开一个 Colab 笔记本页面等待连接(最多约 60 秒)。连上后返回可用的笔记本工具列表(添加/编辑单元格、运行代码等),之后用 colab_call 调用。适合需要 GPU、大内存或 Python 环境的计算任务。首次启动要下载依赖,可能较慢。",
    inputSchema: {
      type: "object",
      properties: { restart: { type: "boolean", description: "可选。true = 先停掉现有的 Colab 服务器再重新连接。" } },
    },
  },
  {
    name: "colab_tools",
    description: "列出已连接的 Colab 笔记本工具及参数。没连接时先用 colab_connect。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "colab_call",
    description:
      "调用一个 Colab 笔记本工具(工具名和参数见 colab_connect / colab_tools 的返回),例如添加并运行代码单元格。返回文字结果;图片会保存到本机并返回路径。",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Colab 工具名。" },
        arguments: { type: "object", description: "传给该工具的参数对象。" },
        timeout_sec: { type: "integer", description: "可选。超时秒数,默认 600。" },
      },
      required: ["tool"],
    },
  },
  {
    name: "bridge_status",
    description: "检查连接器状态:各命令行工具是否已安装、版本、代理和默认设置。",
    inputSchema: { type: "object", properties: {} },
  },
];
delete ALL_TOOLS.find((t) => t.name === "ask_both").inputSchema.properties.model;

function needPrompt(p) {
  if (typeof p !== "string" || !p.trim()) throw new Error("缺少 prompt");
  return p;
}

async function callToolDirect(name, a = {}) {
  switch (name) {
    case "gpt_image":
      return await gptImages(a);
    case "unity_cli":
      return await unityCli(a);
    case "ask_gpt": {
      const r = await askCodex({ ...a, prompt: needPrompt(a.prompt) });
      return `${r.text}\n\n[GPT / Codex CLI,用时 ${(r.ms / 1000).toFixed(1)} 秒]`;
    }
    case "ask_gemini": {
      const r = await askGemini({ ...a, prompt: needPrompt(a.prompt) });
      const images = r.copied?.length ? "\n\n已复制图片：\n" + r.copied.join("\n") : "";
      return `${r.text}\n\n[${GEMINI_IS_AGY ? "Antigravity CLI" : "Gemini CLI"},用时 ${(r.ms / 1000).toFixed(1)} 秒]${images}`;
    }
    case "ask_both": {
      const gp = needPrompt(a.gpt_prompt || a.prompt);
      const mp = needPrompt(a.gemini_prompt || a.prompt);
      const base = { cwd: a.cwd, timeout_sec: a.timeout_sec };
      const [g, m] = await Promise.allSettled([
        askCodex({ ...base, prompt: gp, images: a.images, reasoning_effort: a.reasoning_effort }),
        askGemini({ ...base, prompt: mp }),
      ]);
      const show = (label, s) =>
        s.status === "fulfilled"
          ? `===== ${label}(用时 ${(s.value.ms / 1000).toFixed(1)} 秒)=====\n${s.value.text}`
          : `===== ${label}(失败)=====\n${s.reason?.message || s.reason}`;
      if (g.status === "rejected" && m.status === "rejected")
        throw new Error(show("GPT", g) + "\n\n" + show("Gemini", m));
      return show("GPT", g) + "\n\n" + show("Gemini", m);
    }
    case "ask_claude": {
      const r = await askClaude({ ...a, prompt: needPrompt(a.prompt) });
      return `${r.text}\n\n[Claude / Claude Code CLI,用时 ${(r.ms / 1000).toFixed(1)} 秒]`;
    }
    case "unreal_tools": {
      const t = await unrealListTools(true);
      return t.length ? colabToolSummary(t) : "Unreal MCP 没有返回工具。";
    }
    case "unreal_call":
      return await unrealCall(a);
    case "colab_connect":
      return await colabConnect(a);
    case "colab_tools": {
      const t = colabNotebookTools(await colabListTools(true));
      return t.length ? colabToolSummary(t) : "Colab 还没连接到浏览器。先调用 colab_connect。";
    }
    case "colab_call":
      return await colabCall(a);
    case "bridge_status":
      return await checkStatus();
    default:
      throw new Error("未知工具: " + name);
  }
}


export const INSTRUCTIONS =
  "用 ask_gpt / ask_gemini / ask_both 让本机的 GPT 和 Gemini 参与同一任务;用 gpt_image 让 GPT 生成图片(可用 images 附参考图);用 unity_cli 直接运行本机的 Unity CLI;操作 Unreal Engine 5.8 编辑器时用 unreal_tools / unreal_call;需要 GPU 或 Python 计算时用 colab_connect 连接用户浏览器里的 Google Colab,再用 colab_call 写入和运行代码(GPT/Gemini 写的代码也可以这样交给 Colab 运行)。它们看不到当前对话,提示词要自带背景。返回 job_id 时用 job_result 取结果,不要重发任务。";
// 按调用方过滤工具:不给调用方开放"问自己"的工具;被 AI Bridge 嵌套启动时只开放状态检查。
const HIDE = {
  claude: ["ask_claude"],
  gpt: ["ask_gpt", "ask_both", "gpt_image"],
  gemini: ["ask_gemini", "ask_both"],
}[CALLER] || [];
const VISIBLE_TOOLS = NESTED
  ? ALL_TOOLS.filter((t) => t.name === "bridge_status")
  : ALL_TOOLS.filter((t) => !HIDE.includes(t.name));
const VISIBLE_NAMES = new Set(VISIBLE_TOOLS.map((t) => t.name));
async function callVisible(name, a) {
  if (!VISIBLE_NAMES.has(name)) throw new Error(NESTED ? "被嵌套调用时不开放此工具(防止循环)" : "当前调用方不开放此工具: " + name);
  return callToolDirect(name, a);
}
export { VISIBLE_TOOLS as TOOLS, callVisible as callToolDirect, checkStatus, log };
