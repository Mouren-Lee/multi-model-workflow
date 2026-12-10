# 换机/换环境适配清单（通道 B：DSH）

SKILL.md 正文不依赖固定安装路径。本文件用于在新环境启用通道 B；只做通道 A（子代理）则无需任何配置。

## 1. 前提

- Node.js（MCP 服务器用 `node` 启动）
- DeepSeek Harness（DSH，Electron 应用）已安装，且至少初始化过一次（生成配置目录）
- 可选：Magpie（模型网关）——没有它时跳过成本核查，通道 B 仍可用（DSH 直连其 provider）

## 2. 目录约定

| 内容 | 位置 |
|------|------|
| DSH 配置 | `%USERPROFILE%\.dsh\`（`settings.yaml`、`profiles\headless\cordis.patch.yml`） |
| dsh-mcp 服务器 | `%USERPROFILE%\.dsh\dsh-mcp\server.js` |
| DSH 会话 | `%USERPROFILE%\.dsh\sessions\<编码后的 cwd>\` |
| Magpie 路由日志 | `%USERPROFILE%\.config\magpie\routing\YYYY-MM-DD.jsonl` |

Linux/macOS 下 `%USERPROFILE%` 对应 `~`。

## 3. 安装 dsh-mcp 服务器（新机器没有时）

本 Skill 已自带服务器源码：`scripts/dsh-mcp/server.js` + `package.json`（依赖 `@modelcontextprotocol/sdk`）。新机器上：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.dsh\dsh-mcp"
Copy-Item "<本 Skill 目录>\scripts\dsh-mcp\*" "$env:USERPROFILE\.dsh\dsh-mcp\" -Recurse
Set-Location "$env:USERPROFILE\.dsh\dsh-mcp"
npm install
```

已有 `%USERPROFILE%\.dsh\dsh-mcp\server.js` 的环境跳过本节。

## 4. 注册 MCP 服务器

方式一（CLI）：

```powershell
claude mcp add dsh -- node "$env:USERPROFILE\.dsh\dsh-mcp\server.js"
```

方式二（直接写 Claude Code 配置，`mcpServers` 节）：

```json
"dsh": {
  "type": "stdio",
  "command": "node",
  "args": ["C:\\Users\\<用户名>\\.dsh\\dsh-mcp\\server.js"],
  "env": {}
}
```

服务器注册名 `dsh` 决定工具名 `mcp__dsh__dsh_run`；换注册名则工具名随之变化。

## 5. 路径覆盖（server.js 读取的环境变量）

| 变量 | 作用 | 默认值来源 |
|------|------|-----------|
| `DSH_MCP_EXE` | DSH 可执行文件（如 `...\DeepSeek Harness.exe`） | server.js 内置（本机安装路径） |
| `DSH_MCP_CLI_JS` | app.asar 内 `cli.js` 路径 | server.js 内置；DSH 升级后路径可能变化 |
| `DSH_MCP_PROFILE` | profile 名 | `headless` |

优先级：环境变量 > server.js 内置默认值。**换机时优先在 MCP 配置的 `env` 里设置这三个变量，不改脚本**：

```json
"dsh": {
  "type": "stdio",
  "command": "node",
  "args": ["C:\\Users\\<用户名>\\.dsh\\dsh-mcp\\server.js"],
  "env": {
    "DSH_MCP_EXE": "D:\\Apps\\DeepSeekHarness\\DeepSeek Harness.exe",
    "DSH_MCP_CLI_JS": "D:\\Apps\\DeepSeekHarness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js"
  }
}
```

`cli.js` 是 app.asar 归档**内部**路径，磁盘上不存在是正常的；Electron 会自行解析。

## 6. 验证（按顺序）

1. `ToolSearch` 查 `mcp__dsh__dsh_run` 能加载。
2. 只读冒烟测试：

```
dsh_run(
  task="连通性测试，不要修改任何文件。只回复一行：DSH_OK | 你的模型名",
  cwd="<任意可读目录的绝对路径>",
  permission_mode="read-only",
  approval_policy="never",
  timeout_ms=300000
)
```

期望返回 `reason.kind = completed` 且 `text` 含 `DSH_OK`。

3. 有 Magpie 时核对路由日志：应出现 `agent=dsh` 的记录，`model` 与 DSH headless profile 的默认模型一致。

## 7. 常见问题

- **`dsh_run` 加载不到**：MCP 服务器未注册或 node 不在 PATH；先手动跑 `node server.js` 看报错。
- **任务失败提示无写权限**：没传 `cwd`，或 `cwd` 与实际目标目录不一致（授权根目录锚定在进程工作目录）。
- **打回报 unknown session id**：`session_id` 与首轮 `cwd` 命名空间不一致；续跑必须带相同 `cwd`。
- **DSH 升级后调用失败**：`cli.js` 路径变化，更新 `DSH_MCP_CLI_JS`。
- **auto mode 拒绝 `approval_policy=never`**：这是权限分类器的预期行为，需用户逐次明确授权（见 SKILL.md 第 3 节硬规则 3）。
