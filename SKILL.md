---
name: multi-model-workflow
description: Planner–Executor–Reviewer 多模型协作工作流：主会话只做分析、拆解、写任务规格和审查，把执行循环隔离到执行器（DeepSeek Harness 的 dsh_run 或 Claude Code 子代理）。当用户提到多模型协作、Planner-Executor-Reviewer、把任务派发给 DeepSeek Harness / DSH / dsh_run、用便宜模型干活、主会话省 token、批量重构、补测试、代码探索定位、按规格让另一个 Agent 执行再审查时，务必使用本 Skill——即使没有明说"多模型"或"派发"字样，只要任务"能写成可机械验收的规格"且执行量大，就应使用。
---

# 多模型协作工作流（Planner–Executor–Reviewer）

主会话（当前 Claude Code 会话）只做三件事：**规划、写规格、审查**。执行过程中的读文件、改代码、跑编译、重试循环全部隔离到执行器上下文里，主会话不看过程、只消费结果。

这样做有两个收益，与模型价格无关：

1. **上下文隔离**：执行过程的 token 不滞留主会话，不会在后续每一轮反复计费。
2. **并行与专注**：主会话保持规划者视角；多个执行任务可并行。

模型分配由用户在 Magpie（模型网关）中手动切换，**不锁定**。核查实际路由一律以 Magpie 路由日志为准（见第 7 节）。

---

## 0. 环境自检（换机/换环境后首次使用必做）

本 Skill 不依赖固定安装路径：路径一律用 `%USERPROFILE%` / `$env:USERPROFILE` 表达（Linux/macOS 用 `~`），DSH 可执行文件等由 MCP 服务器的环境变量覆盖。换机后先确认以下四项，缺哪项补哪项（详细步骤见 `references/setup.md`）：

1. **`dsh_run` 工具可加载**：用 `ToolSearch` 查 `mcp__dsh__dsh_run`。加载不到 = dsh MCP 服务器未安装/未注册——服务器源码已随本 Skill 提供（`scripts/dsh-mcp/`），按 `references/setup.md` 第 3–4 节安装并注册，或本次改用通道 A。
2. **DSH 已安装并初始化**：`%USERPROFILE%\.dsh\settings.yaml`（provider 配置）与 `%USERPROFILE%\.dsh\profiles\headless\cordis.patch.yml`（headless 默认模型）存在。
3. **路径覆盖已核对**：MCP 服务器读取 `DSH_MCP_EXE`（DSH 可执行文件）、`DSH_MCP_CLI_JS`（app.asar 内 cli.js）、`DSH_MCP_PROFILE`（默认 headless）。新机器安装路径不同时用环境变量覆盖，不要改脚本。
4. **Magpie 可选**：若本机没有 Magpie，跳过第 7 节成本核查；模型分配不适用时通道 B 仍可用（DSH 直连其 provider）。

工具名里的 `dsh` 是 MCP 服务器注册名；换注册名时工具名随之变化（`mcp__<服务器名>__dsh_run`）。

---

## 1. 任务分流：先判断，再动手

**判断口诀：我能把验收标准写成可机械检查的清单吗？**

能 → 派发。不能 → 先细化规格，或主会话自己做。

| 必须派发 | 主会话亲自做 |
|----------|--------------|
| 规格明确、执行量大：批量重构、按模式补代码、接口迁移 | 需求模糊、需先澄清或做架构决策 |
| 补单元测试 / 按模板生成测试 | 硬件时序、内存分区、并发竞态等高精度调试 |
| 代码探索与定位（找文件、grep 调用链、列依赖）——**探索类一律派发** | 跨模块疑难 bug 定位（执行器容易无限打转） |
| 文档整理、注释补全、格式化、changelog | 安全敏感改动（权限、加密、数据删除） |
| 同一模式应用到 N 个文件 | 对执行器产出的最终审查 |

**小任务不派发**：执行量低于主会话约 5 分钟工作量的任务，派发固定开销（写规格 + 进程启动 + 审查）占比过高，亲自做更划算。

---

## 2. 两条执行通道

### 执行者选择（首次派发前必做）

到达执行步骤时，不要按场景表自行决定，先用 `AskUserQuestion` 让用户手动选择：

1. **执行者**：通道 B（DSH `dsh_run`）/ 通道 A（Claude 子代理）/ 主会话自己执行
2. **生效范围**：本次会话始终 / 仅此一次

规则：

- **本次会话始终**：记住该选择，本会话后续派发不再询问；**会话关闭重开（新会话）后必须重新询问**。
- **仅此一次**：只对本次任务生效，下一次派发重新询问。
- 下方场景表只作为选项描述里的推荐依据，**用户选择优先**。
- 该选择只决定「谁来执行」，**不替代**第 3 节硬规则 3 的逐任务授权（`approval_policy=never` 仍需用户明确同意本次任务范围）。
- 会话被压缩且选择已不在上下文中时，按新会话处理，重新询问。

### 通道 A：Claude Code 原生子代理（同进程、同文件系统）

用 `Agent` 工具拉起子代理。控制模型的两个原生机制：

1. `.claude/agents/<名字>.md` 的 frontmatter `model:` 字段（`haiku` / `sonnet` / `opus` 档位，实际模型由 `ANTHROPIC_DEFAULT_*_MODEL` 环境变量映射）。
2. 全局兜底 `CLAUDE_CODE_SUBAGENT_MODEL`。

> 不显式指定 `model:`，子代理继承主会话模型——以为在省钱，实际全额计费。

**适用**：需要读写本机文件、跑编译/测试、与主会话共享 git 状态；需要后台并行（Agent 工具本身是后台任务）。

### 通道 B：派发给 DeepSeek Harness（DSH）

通过 MCP 工具 `mcp__dsh__dsh_run` 调用 DSH 的一次性 Agent（headless profile）。执行过程完全隔离在主会话上下文之外，有独立的工具链与会话系统。

**适用**：跨工具链的大任务、上下文隔离要求高、不需要主会话实时看过程。

| 场景 | 选通道 |
|------|--------|
| 改代码 + 编译 + 测试，本机项目 | A |
| 探索代码库、批量改名、补测试 | A |
| 任务量大、上下文隔离优先 | B |
| 需要 DSH 自带工具链（bash/文件/网络） | B |

---

## 3. dsh_run 调用要点（通道 B 必读）

| 参数 | 说明 |
|------|------|
| `task` | 任务文本（必填），用第 4 节模板写全 |
| `cwd` | **DSH 工作目录（绝对路径）**。决定写权限根目录与 Session 命名空间 |
| `session_id` | 复用已有 DSH Session（打回/续跑） |
| `permission_mode` | `workspace-write`（要改文件）/ `read-only`（只探索） |
| `approval_policy` | 无需人工确认时传 `never`，避免 headless 挂到超时 |
| `add_dirs` | 额外授权目录（仅授权，不改变 cwd） |
| `timeout_ms` | 默认 900000（15 分钟）；长任务加大 |

**硬规则：**

1. **任务涉及特定目录就显式传 `cwd`**。不传则继承 MCP 服务器进程目录，跨目录任务会因无写权限失败。会话文件在 `%USERPROFILE%\.dsh\sessions\<编码后的 cwd>\`。
2. **打回必须带 `session_id` 且 `cwd` 与首轮一致**。否则是新会话，执行器拿不到上一轮上下文，修改意见等于白写。
3. **`approval_policy=never` 每次新任务都需要用户明确授权**。auto mode 的权限分类器会以 `[Create Unsafe Agents]` 为由拒绝未经授权的 `dsh_run`——这是预期行为，不是故障。用 `AskUserQuestion` 向用户确认本次任务范围后重试；不要让用户去猜为什么被拒。
4. **`dsh_run` 是阻塞调用**，执行期间主会话干等。需要并行时改用通道 A，或把多个独立任务拆成多个通道 A 子代理。

---

## 4. 任务规格模板（派发前填完整）

规格越详尽，一次通过率越高。缺项就补，不要发半成品规格。

```markdown
# TASK-XXX：<一句话任务名>

## 目标
<要达成什么，一段话>

## 工作目录
<绝对路径；通道 B 派发时作为 cwd 传入>

## 允许改动的文件（白名单）
- path/to/file_a.c
- path/to/file_b.h

## 禁止改动
- 其余一切文件；尤其禁止改动：<关键配置/硬件相关文件>

## 接口与约定
<函数签名、命名风格、依赖的现有接口、需要遵循的代码模式，贴参考示例>

## 执行步骤
1. ...
2. ...

## 验收标准（可机械检查）
- [ ] 编译通过：`<具体命令>`
- [ ] 测试通过：`<具体命令>`
- [ ] <其他可检查项，如"不引入新的全局变量">

## 返回格式（必须遵守）
完成后只输出以下内容，不要贴过程日志：
1. 改动文件清单（每个文件一句话说明改了什么）
2. 编译/测试命令的最终输出（截取结论部分）
3. 遇到的问题与未解决项（如无写"无"）
```

**注意**：白名单之外的既有未提交改动是用户的工作，派发前先 `git diff` 备份基线（如存到 `.tmp/<task>/baseline.patch`），防止执行器误删或审查时混淆。

---

## 5. 审查流程（主会话执行，顺序固定）

前一道通过才进下一道：

1. **机械审查（不花模型 token）**：跑编译、测试、lint。失败直接打回，附错误输出。**核查命令的统计口径必须与规格一致**（如"总行数含空行"就不能用 `Measure-Object -Line`，它不计空行）；结果对不上时先怀疑自己的核查命令，再怀疑执行器。
2. **diff 审查**：只读 `git diff`，检查：
   - 是否越出文件白名单
   - 是否偏离规格中的接口约定
   - 是否引入规格禁止的模式
3. **抽查**：仅对 diff 中可疑片段读原文件上下文。**禁止重新通读整个仓库或全部改动文件。**

审查结论只有三种：`通过` / `打回（附具体修改点）` / `升级（主会话亲自接管）`。

**还原测试改动时**：若目标仓库 `core.autocrlf=true`（Windows 常见），DSH 写文件用 LF，`git apply` 会因行尾不匹配报 "patch does not apply"。加 `--ignore-whitespace`；还原后与基线 diff 逐行比对确认（忽略 `index` 行）。

---

## 6. 止损与升级

- 同一任务执行器失败重试**上限 2 次**。第 3 次必须升级：主会话亲自做，或重新细化规格后再派发一次（仅限规格本身有缺陷时）。
- 执行器单次执行超时/无进展 → 立即终止，不等它自己收敛。
- 打回必须附**具体、可执行的修改点**（文件、行号、期望行为），禁止只说"不对，重做"。
- 连续 2 个同类任务失败 → 该类任务临时改为主会话亲自做，并记录教训。

---

## 7. 成本与路由自查

路由日志：`%USERPROFILE%\.config\magpie\routing\YYYY-MM-DD.jsonl`（历史为 `.jsonl.gz`；路径以 Magpie 实际配置为准）。每条记录看 `agent`、`model`、`kind`、`usage[].credits`、`session`。

**必须按 `agent` + `kind` 分组统计，否则会误判：**

| 字段 | 含义 |
|------|------|
| `agent=dsh` | 执行器（DSH）的调用 |
| `agent=claude` 且带 tools | 主会话推理调用 |
| `kind=auto_mode_check_inferred` | **auto mode 权限分类器**：每次工具调用前跑一次，不属于主会话推理 |

**关键教训（2026-12-10 实测）**：主会话用付费模型时，分类器开销与工具调用次数成正比、约占一半（qwen4-max 单日 99.85 credits；minimax-m4-max 窗口内 53%）。**应建议用户在 Magpie 中把分类器类请求单独配规则路由到免费模型**（LongCat-2.5 / doubao flash 即可胜任），主会话推理仍走付费模型。

派发前自查：

- [ ] 执行器已显式指定模型，没有依赖默认继承
- [ ] 已核对路由日志确认执行器请求确实路由到了预期模型
- [ ] 主会话没有亲自执行"读大量文件 → 改 → 跑 → 再改"的循环
- [ ] 审查只看 diff + 测试结果，没有全文重读
- [ ] 探索类操作全部派发
- [ ] 通道 B 传了 `cwd`；打回传了 `session_id`

PowerShell 快速核查（按 agent/model/kind 聚合当日记录）：

```powershell
$lines = Get-Content "$env:USERPROFILE\.config\magpie\routing\$(Get-Date -Format 'yyyy-MM-dd').jsonl"
$rows = foreach ($l in $lines) {
  try { $j = $l | ConvertFrom-Json } catch { continue }
  $credits = if ($j.usage -and $j.usage.Count -gt 0 -and $null -ne $j.usage[0].credits) { [math]::Round($j.usage[0].credits, 2) } else { 0 }
  [pscustomobject]@{ time=[datetime]$j.time; agent=$j.agent; model=$j.model; kind=$j.kind; credits=$credits }
}
$rows | Group-Object agent, model, kind | ForEach-Object {
  $g = $_.Group
  "{0} | n={1} | credits={2}" -f $_.Name, $g.Count, ($g | Measure-Object credits -Sum).Sum
}
```

---

## 8. 已知坑

1. **模型接口不稳会阻塞所有需分类器的工具**。症状：`dsh_run` / PowerShell 报 "temporarily unavailable (timed out)"，Read/Grep/Glob 正常。排查：看路由日志分类器条目的 `status` 与 `tries[].error`（实测 amd-token/GLM-5.3-Flash 返回 504 网页而非 API 响应）。处置：换稳定模型即恢复，不要误判为额度或配置问题。
2. **模型切换会作废 prompt cache**：切换后第一次调用几乎全额重新读入上下文（实测 cache_read 从 60k 掉到 512），切换本身有成本。
3. **`dsh_run` 需要用户逐次授权**（见第 3 节硬规则 3）。
4. **DSH 额度与主会话独立**：DSH 走 `%USERPROFILE%\.dsh\settings.yaml` 的 provider，一边额度耗尽另一边看不到。派发前若知道 DSH 侧额度紧张，改用通道 A。
5. **模型分配是用户手动配置，会变**。不要在 Skill 或文档里写死"主会话用 X、执行器用 Y"；每次成本核算都以路由日志为准。

---

## 9. 经验记录（每次使用后追加）

格式：`日期 | 任务类型 | 结论`

- 2026-12-10 | ESP-IDF 示例硬编码常量改 Kconfig 配置项（通道 B 全流程） | 一次通过，2 分 11 秒。DSH 侧 LongCat-2.5：fresh input 15,685 + output 1,197，credits=0；主会话侧 3 次调用约 4.91 credits。执行 token 全部隔离在免费模型上，闭环成立；耗时约为主会话亲自做的 2 倍，小任务固定开销占比高。
- 2026-12-10 | 模型接口稳定性 | GLM-5.3-Flash 上游 504 导致分类器超时、工具调用全阻塞；deepseek-v4.1-flash 复测分类器 3.8s/200/0 credits 正常——确认是模型侧问题，与工作流无关。
- 2026-12-10 | Skill 端到端测试（主会话 qwen4-max + DSH deepseek-v4.1-flash，写脚本+跑脚本任务） | 一次通过。DSH 6 次调用 fresh in 16,155 + out 1,608，credits=0；主会话 4 次 8.26 credits，分类器 5 次 12.21（占 60%）。**审查教训：`Measure-Object -Line` 不计空行，与"总行数（含空行）"口径不一致会误判执行器结果错误——机械审查的统计口径必须与规格一致，先怀疑自己的核查命令再打回。**

> 若所在工作区存在 `Doc/MULTI_MODEL_WORKFLOW.md`（本用户工作区的完整实测记录），可参考其中的推导与数据；其他环境可忽略。

---

## 10. 与 superpowers 等流程技能配合

superpowers（brainstorm → plan → TDD → 审查 → 收尾）管**流程与质量**，本 Skill 管**执行**（谁做、按什么规格、怎么审）。两者可组合，但**同一计划只能有一个执行器**。

| superpowers 环节 | 本 Skill 对应物 |
|------|------|
| writing-plans 的任务结构（Files / Interfaces / 步骤 / Expected） | 第 4 节规格模板，可 1:1 翻译 |
| executing-plans / subagent-driven-development 的执行者 | 通道 A / B——二选一，不可同时驱动 |
| TDD 的 RED→GREEN 证据 | 第 5 节机械审查：返回格式必须要求「附失败测试输出」 |
| 最终整分支审查 | 第 5 节 diff 审查 + 抽查；整分支审查只做一次，不重复 |
| ledger 的 Ruling 纪律 | 审查结论：通过 / 打回（附具体修改点）/ 升级 |

推荐分工：superpowers 负责规划与 ledger；每个任务按第 1 节分流——可机械验收且量大 → 派发，小任务/需判断 → 主会话 inline；审查走第 5 节并记入 ledger；收尾做一次整分支审查后 finishing-a-development-branch。

**摩擦点：**

1. **执行权唯一**：inline、子代理、`dsh_run` 三者不能同时驱动一个计划。
2. **TDD 证据链**：DSH 过程不可见，规格必须显式要求先展示失败测试输出，否则退化为测试后补。
3. **`dsh_run` 逐次授权**（第 3 节硬规则 3）：长计划会频繁打断；任务多时通道 A 更顺，通道 B 留给大批量隔离任务。
4. **触发冲突**：两个 Skill 的 description 都宽（「补测试」「批量重构」双方都会命中），会话里要显式指定分工。
