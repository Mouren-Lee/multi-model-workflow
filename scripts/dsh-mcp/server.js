#!/usr/bin/env node
// dsh-mcp — 把 DeepSeek Harness 的一次性 Agent（dsh --profile headless）暴露为 MCP 工具，
// 让 Claude Code 在对话里直接调用 DSH。
//
// 协议：MCP stdio（newline-delimited JSON-RPC）。用 @modelcontextprotocol/sdk 实现。
// 每次工具调用都会启动一个独立的 DSH headless 进程，把任务写进它的 stdin，解析 --json 事件。

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const EXE = process.env.DSH_MCP_EXE
  || 'F:\\CodeAPP\\DeepSeekHarness\\DeepSeek Harness.exe'
// 注意：CLI_JS 是 app.asar 归档**内部**的路径，磁盘上并不存在（Test-Path 为 False），
// 但 Electron 启动时会自行解析 asar 内路径，所以这样传是可行的。
// 升级 Harness 后若路径变化，用环境变量 DSH_MCP_CLI_JS 覆盖，不必改本文件。
const CLI_JS = process.env.DSH_MCP_CLI_JS
  || 'F:\\CodeAPP\\DeepSeekHarness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js'
const PROFILE = process.env.DSH_MCP_PROFILE || 'headless'
const DEFAULT_TIMEOUT_MS = 900000

function log(...args) {
  process.stderr.write(`[dsh-mcp] ${args.join(' ')}\n`)
}

function runDsh({ task, session_id, permission_mode, approval_policy, add_dirs, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const args = ['--expose-internals', CLI_JS, '--profile', PROFILE, '--json']
    if (session_id) args.push('--session-id', session_id)
    if (permission_mode) args.push('--permission-mode', permission_mode)
    if (approval_policy) args.push('--approval-policy', approval_policy)
    for (const dir of add_dirs || []) args.push('--add-dir', dir)

    const child = spawn(EXE, args, {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      // cwd 决定 DSH 的 workspace-write 授权根目录与 Session 命名空间（~/.dsh/sessions/<cwd>/）。
      // 不传则继承本进程 cwd，跨目录任务会因权限不足而失败。
      ...(cwd ? { cwd } : {}),
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill() } catch {}
      resolve({ ok: false, error: `timeout after ${timeoutMs}ms`, stdout, stderr })
    }, timeoutMs)

    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: false, error: `spawn failed: ${err.message}`, stdout, stderr })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: code === 0, code, stdout, stderr })
    })

    child.stdin.on('error', () => {})
    child.stdin.end(task)
  })
}

function parseEvents(stdout) {
  const events = []
  for (const line of stdout.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try { events.push(JSON.parse(s)) } catch {}
  }
  return events
}

function summarize(events) {
  const session = events.find((e) => e.type === 'session') || null
  const final = events.find((e) => e.type === 'final') || null
  const texts = events.filter((e) => e.type === 'text').map((e) => e.text)
  const thinking = events.filter((e) => e.type === 'thinking').map((e) => e.text).join('')
  return {
    sessionId: (final && final.sessionId) || (session && session.sessionId) || null,
    cwd: (session && session.cwd) || null,
    reason: (final && final.reason) || null,
    text: (final && final.text != null) ? final.text : texts.join('\n'),
    thinking,
    eventCount: events.length,
  }
}

const server = new McpServer({ name: 'dsh', version: '1.0.0' })

server.registerTool('dsh_run', {
  title: 'Run DeepSeek Harness',
  description:
    '把一个任务交给 DeepSeek Harness 的一次性 Agent（dsh --profile headless）执行，返回它的最终回答。'
    + '适合：跨语言/跨工具的复杂任务、需要 DSH 的 bash/文件/网络工具链的工作。'
    + '长任务请设置较大的 timeout_ms。',
  inputSchema: {
    task: z.string().describe('要 DSH 执行的任务文本'),
    session_id: z.string().optional().describe('复用一个已存在的 DSH Session（续跑/多轮）。注意 Session 按 cwd 命名空间隔离，续跑必须传与原任务相同的 cwd'),
    cwd: z.string().optional().describe('DSH 的工作目录（绝对路径）。决定它的 workspace-write 授权根目录与 Session 命名空间。任务涉及其他目录时必传，否则 DSH 无写权限'),
    permission_mode: z.string().optional().describe('权限预设，如 workspace-write / read-only'),
    approval_policy: z.string().optional().describe('审批策略：ask / never。任务无需人工确认时传 never，避免挂到超时'),
    add_dirs: z.array(z.string()).optional().describe('额外允许 DSH 访问的绝对目录（可重复）。仅授权，不改变工作目录'),
    include_events: z.boolean().optional().describe('是否连同 thinking/状态事件一起返回（默认只给最终回答）'),
    timeout_ms: z.number().optional().describe(`超时毫秒数，默认 ${DEFAULT_TIMEOUT_MS}`),
  },
}, async ({ task, session_id, permission_mode, approval_policy, add_dirs, cwd, include_events, timeout_ms }) => {
  const timeoutMs = timeout_ms || DEFAULT_TIMEOUT_MS
  log(`run: session=${session_id || '(new)'} cwd=${cwd || '(inherit)'} timeout=${timeoutMs} taskLen=${task.length}`)
  const res = await runDsh({ task, session_id, permission_mode, approval_policy, add_dirs, cwd, timeoutMs })
  const events = parseEvents(res.stdout)
  const summary = summarize(events)

  if (!res.ok && !summary.text) {
    const errText = [
      `DSH headless 调用失败（exit ${res.code ?? 'n/a'}）`,
      res.error || '',
      res.stderr.trim().split('\n').slice(-20).join('\n'),
    ].filter(Boolean).join('\n')
    return { content: [{ type: 'text', text: errText }], isError: true }
  }

  const payload = {
    sessionId: summary.sessionId,
    cwd: summary.cwd,
    reason: summary.reason,
    text: summary.text,
  }
  if (include_events) {
    payload.thinking = summary.thinking
    payload.events = events
  }

  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
})

const transport = new StdioServerTransport()
await server.connect(transport)
if (!existsSync(EXE)) {
  log(`警告：找不到 EXE（${EXE}）。请设置环境变量 DSH_MCP_EXE 指向 DeepSeek Harness.exe`)
}
log(`ready: profile=${PROFILE} exe=${EXE}`)
