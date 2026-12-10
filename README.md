# multi-model-workflow

Claude Code × DeepSeek Harness 多模型协作 Skill：Planner–Executor–Reviewer 工作流，主会话规划审查、执行器隔离干活。

Planner–Executor–Reviewer workflow for Claude Code: the main session plans, writes specs and reviews; execution loops run in an isolated executor (DeepSeek Harness via MCP, or a Claude Code subagent).

## 它解决什么问题

把"读大量文件 → 改代码 → 跑测试 → 再改"的执行循环从主会话上下文中隔离出去：

- **上下文隔离**：执行过程的 token 不滞留主会话，不会在后续每一轮反复计费
- **专注与并行**：主会话保持规划者视角；多个执行任务可并行
- **可机械验收**：任务规格写成可检查的清单，审查只看 diff + 测试结果

## 特性

- 任务分流规则：什么该派发、什么必须主会话亲自做
- 两条执行通道：Claude Code 原生子代理（通道 A）/ DeepSeek Harness MCP `dsh_run`（通道 B）
- 完整任务规格模板与三步审查流程（机械审查 → diff → 抽查）
- 止损规则：同一任务重试上限 2 次，超限升级
- 成本自查：按路由日志 `agent` + `kind` 分组，识别 auto mode 权限分类器的隐性开销
- 换机适配：路径全部用 `%USERPROFILE%` / `~` 表达，附新环境配置清单

## 安装

一条命令自动下载安装（Windows PowerShell）：

```powershell
iex "& { $((irm https://raw.githubusercontent.com/Mouren-Lee/multi-model-workflow/main/install.ps1).TrimStart([char]0xFEFF)) }"
```

cmd 中运行等价命令：

```cmd
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = (irm https://raw.githubusercontent.com/Mouren-Lee/multi-model-workflow/main/install.ps1).TrimStart([char]0xFEFF); iex $s"
```

更新已安装版本（带 `-Force`）：

```powershell
iex "& { $((irm https://raw.githubusercontent.com/Mouren-Lee/multi-model-workflow/main/install.ps1).TrimStart([char]0xFEFF)) } -Force"
```

同时配置通道 B（dsh MCP，需要 Node.js）：

```powershell
iex "& { $((irm https://raw.githubusercontent.com/Mouren-Lee/multi-model-workflow/main/install.ps1).TrimStart([char]0xFEFF)) } -WithDshMcp"
```

脚本会下载仓库 zip、校验 `SKILL.md` 后安装到 `%USERPROFILE%\.claude\skills\multi-model-workflow`（设置了 `CLAUDE_CONFIG_DIR` 时安装到 `$CLAUDE_CONFIG_DIR\skills\multi-model-workflow`），重启会话后生效。

> `TrimStart([char]0xFEFF)` 用于去掉脚本文件开头的 UTF-8 BOM——Windows PowerShell 5.1 需要 BOM 才能正确读取中文，而 BOM 直接进入 `iex` 会破坏解析。
>
> 网络受限（无法直连 GitHub）时：开启系统代理（FlClash 等客户端），或设置 `HTTPS_PROXY` 环境变量（脚本会显式使用），或把 `install.ps1` 与仓库 zip 镜像到可访问的位置，再用 `-Source` 指向镜像 zip：
>
> ```powershell
> iex "& { $((irm <镜像上的 install.ps1 地址>).TrimStart([char]0xFEFF)) } -Source <镜像 zip 地址>"
> ```

**备选：git clone**

```powershell
# Windows
git clone https://github.com/Mouren-Lee/multi-model-workflow.git "$env:USERPROFILE\.claude\skills\multi-model-workflow"
```

```bash
# macOS / Linux
git clone https://github.com/Mouren-Lee/multi-model-workflow.git ~/.claude/skills/multi-model-workflow
```

重启会话后，Skill 会出现在可用技能列表中。

## 前置条件

| 项 | 要求 |
|----|------|
| Claude Code | 已安装 |
| 通道 A（子代理） | 无额外依赖 |
| 通道 B（DSH） | Node.js + DeepSeek Harness 已安装；dsh MCP 服务器源码已内置 `scripts/dsh-mcp/`，安装与注册步骤见 [references/setup.md](references/setup.md) |
| Magpie（可选） | 模型网关；没有它时通道 B 仍可用，只是跳过成本核查 |

## 使用

当任务"能写成可机械验收的规格"且执行量大时，Claude 会自动使用本 Skill；也可以显式要求，例如：

> 用多模型工作流把「把 12_I2SCodec 的统计间隔改成 Kconfig 可配置项」派发给 DSH 执行，完成后审查 diff。

## 目录结构

```
multi-model-workflow/
├── SKILL.md                 # 工作流主体（触发后加载）
├── install.ps1              # 一条命令安装脚本
├── references/
│   └── setup.md             # 换机/换环境配置清单（dsh MCP 安装、注册、路径覆盖）
└── scripts/
    └── dsh-mcp/             # dsh MCP 服务器（Node.js，stdio）
        ├── server.js
        └── package.json
```

## 已知注意事项

- `dsh_run` 的 `approval_policy=never` 需要用户逐次明确授权（auto mode 权限分类器会拒绝未授权调用，属预期行为）
- 模型接口不稳定时，需要权限分类器的工具调用会被阻塞；排查方法见 SKILL.md 第 8 节
- 模型分配由用户在网关中手动切换，不锁定具体模型

## License

[MIT](LICENSE)
