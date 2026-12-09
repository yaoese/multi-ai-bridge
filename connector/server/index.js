#!/usr/bin/env node
// ai-bridge shell: 本地 MCP 服务器(stdio)的外壳。
// 负责 MCP 协议通信、后台任务(job_id / job_result)和核心文件的加载。
// 工具的定义和实现都在 core.mjs 里。
//
// 核心文件的查找顺序:
//   1. 环境变量 AI_BRIDGE_HOME 指向的文件夹里的 ai-bridge-core.mjs 或 core.mjs(开发用,改了自动热更新)
//   2. 与本文件同目录的 core.mjs(安装包自带)
//
// 无第三方依赖,只需要 Node.js 18+。

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SHELL_VERSION = "2.7.0";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WAIT_MS = Math.min(Math.max(Number(process.env.AI_BRIDGE_WAIT_SEC) || 55, 5), 600) * 1000;
const JOB_KEEP_MS = 60 * 60 * 1000;

function log(...a) {
  process.stderr.write("[ai-bridge] " + a.join(" ") + "\n");
}

// ---------- 核心加载与热更新 ----------

function findCore() {
  const home = (process.env.AI_BRIDGE_HOME || "").trim();
  if (home && !home.includes("${")) {
    for (const name of ["ai-bridge-core.mjs", "core.mjs"]) {
      const f = path.join(home, name);
      if (fs.existsSync(f)) return { file: f, external: true };
    }
    log(`AI_BRIDGE_HOME=${home} 里没有找到核心文件,改用安装包自带的版本`);
  }
  // 独立运行时(例如给 Codex / Antigravity 当 MCP 服务器),核心文件和本文件放在同一个文件夹
  const side = path.join(HERE, "ai-bridge-core.mjs");
  if (fs.existsSync(side)) return { file: side, external: true };
  return { file: path.join(HERE, "core.mjs"), external: false };
}

const coreState = { mod: null, file: null, external: false, mtime: 0, loadedAt: null, error: null };

async function loadCore(force = false) {
  const { file, external } = findCore();
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch (e) {
    if (!coreState.mod) throw new Error("找不到核心文件: " + file);
    coreState.error = "核心文件不可读: " + e.message;
    return false;
  }
  if (!force && coreState.mod && coreState.file === file && coreState.mtime === mtime) return false;
  try {
    const mod = await import(pathToFileURL(file).href + "?v=" + mtime);
    if (!Array.isArray(mod.TOOLS) || typeof mod.callToolDirect !== "function")
      throw new Error("核心文件缺少 TOOLS 或 callToolDirect 导出");
    const changed = !!coreState.mod;
    Object.assign(coreState, { mod, file, external, mtime, loadedAt: new Date(), error: null });
    log(`已加载核心 ${mod.VERSION || "?"}: ${file}`);
    return changed;
  } catch (e) {
    coreState.error = `新核心加载失败,继续使用上一个版本: ${e?.message || e}`;
    log(coreState.error);
    if (!coreState.mod) throw e;
    return false;
  }
}

// 只在使用外部核心(开发模式)时检查文件变化
async function maybeReload() {
  if (!coreState.external) return;
  const changed = await loadCore();
  if (changed) send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
}

// ---------- 后台任务 ----------

const jobs = new Map();
let jobSeq = 0;

function waitJob(job, ms) {
  return Promise.race([
    job.promise.then(() => true),
    new Promise((res) => setTimeout(() => res(false), ms)),
  ]);
}

function pruneJobs() {
  const now = Date.now();
  for (const [id, j] of jobs) if (j.done && now - j.finished > JOB_KEEP_MS) jobs.delete(id);
}

async function runAsJob(name, fn) {
  pruneJobs();
  const id = "j" + ++jobSeq + "-" + Math.random().toString(36).slice(2, 6);
  const job = { id, name, started: Date.now(), done: false, ok: false, text: "", finished: 0 };
  job.promise = Promise.resolve()
    .then(fn)
    .then(
      (t) => Object.assign(job, { done: true, ok: true, text: String(t), finished: Date.now() }),
      (e) => Object.assign(job, { done: true, ok: false, text: e?.message || String(e), finished: Date.now() })
    );
  jobs.set(id, job);
  return finishOrPending(job);
}

async function finishOrPending(job) {
  await waitJob(job, WAIT_MS);
  if (job.done) {
    if (!job.ok) throw new Error(job.text);
    return job.text;
  }
  const sec = Math.round((Date.now() - job.started) / 1000);
  return `任务仍在运行(${job.name},已 ${sec} 秒)。job_id=${job.id}\n请稍后调用 job_result 并传入这个 job_id 取结果;不要重新发起同一个任务。`;
}

function shellStatus() {
  const running = [...jobs.values()].filter((j) => !j.done).length;
  const lines = [
    `外壳 v${SHELL_VERSION}` + (coreState.external ? "(开发模式:核心文件改动后自动热更新)" : ""),
    `核心文件: ${coreState.file}(v${coreState.mod?.VERSION || "?"},加载于 ${coreState.loadedAt?.toLocaleString() || "-"})`,
    `核心加载: ${coreState.error ? coreState.error : "正常"}`,
    `后台任务: 运行中 ${running} 个`,
  ];
  return lines.join("\n");
}

async function callTool(name, a = {}) {
  await maybeReload();
  const core = coreState.mod;
  if (name === "job_result") {
    const job = jobs.get(String(a.job_id || ""));
    if (!job) throw new Error("找不到这个 job_id(连接器重启后旧任务会丢失): " + a.job_id);
    return finishOrPending(job);
  }
  if (name === "bridge_status") {
    const body = typeof core.checkStatus === "function" ? await core.checkStatus() : "";
    return shellStatus() + "\n\n" + body;
  }
  if (!core.TOOLS.some((t) => t.name === name)) throw new Error("未知工具: " + name);
  return runAsJob(name, () => core.callToolDirect(name, a));
}

// ---------- MCP(JSON-RPC 2.0,每行一条消息) ----------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case "initialize":
        return send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || "2025-06-18",
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: "ai-bridge", version: SHELL_VERSION },
            instructions: coreState.mod?.INSTRUCTIONS || "",
          },
        });
      case "ping":
        return send({ jsonrpc: "2.0", id, result: {} });
      case "tools/list":
        await maybeReload();
        return send({ jsonrpc: "2.0", id, result: { tools: coreState.mod.TOOLS } });
      case "tools/call": {
        let text;
        let isError = false;
        try {
          text = await callTool(params?.name, params?.arguments || {});
        } catch (e) {
          isError = true;
          text = e?.message || String(e);
        }
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError } });
      }
      case "resources/list":
        return send({ jsonrpc: "2.0", id, result: { resources: [] } });
      case "prompts/list":
        return send({ jsonrpc: "2.0", id, result: { prompts: [] } });
      default:
        if (isRequest)
          send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } });
    }
  } catch (e) {
    log("error", e?.stack || e);
    if (isRequest) send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e?.message || e) } });
  }
}

await loadCore(true);

let pending = 0;
let closing = false;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  line = line.trim();
  if (!line) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  for (const m of Array.isArray(msg) ? msg : [msg]) {
    pending++;
    handle(m).finally(() => {
      pending--;
      if (closing && pending === 0) process.exit(0);
    });
  }
});
rl.on("close", () => {
  closing = true;
  if (pending === 0) process.exit(0);
});
log(`shell v${SHELL_VERSION} started`);
