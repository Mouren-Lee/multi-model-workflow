#requires -Version 5.1
<#
.SYNOPSIS
  一条命令安装 multi-model-workflow Skill。

.DESCRIPTION
  下载仓库 zip（默认 GitHub main 分支），校验 SKILL.md 后安装到
  %USERPROFILE%\.claude\skills\multi-model-workflow；设置了 CLAUDE_CONFIG_DIR
  时安装到 %CLAUDE_CONFIG_DIR%\skills\multi-model-workflow。

.PARAMETER Force
  覆盖已存在的安装（用于更新）。

.PARAMETER Source
  zip 下载地址或本地 zip 路径。默认 GitHub main.zip；网络受限时可指向镜像。

.PARAMETER WithDshMcp
  额外配置通道 B：复制 dsh MCP 服务器到 ~/.dsh/dsh-mcp、安装依赖并尝试注册。

.EXAMPLE
  iex "& { $((irm https://raw.githubusercontent.com/Mouren-Lee/multi-model-workflow/main/install.ps1).TrimStart([char]0xFEFF)) }"

.EXAMPLE
  .\install.ps1 -Force -WithDshMcp
#>
[CmdletBinding()]
param(
  [switch]$Force,
  [string]$Source = 'https://github.com/Mouren-Lee/multi-model-workflow/archive/refs/heads/main.zip',
  [switch]$WithDshMcp
)

$ErrorActionPreference = 'Stop'

$claudeDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }
$target = Join-Path $claudeDir 'skills\multi-model-workflow'
$temp = Join-Path $env:TEMP ('mmw-install-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $temp 'repo.zip'

function Write-Step([string]$Message) { Write-Host "==> $Message" }

try {
  if ((Test-Path $target) -and (-not $Force)) {
    throw "已安装：$target`n使用 -Force 更新。"
  }

  New-Item -ItemType Directory -Path $temp -Force | Out-Null

  Write-Step "下载 $Source"
  try {
    if (Test-Path $Source) {
      Copy-Item -Path $Source -Destination $zip -Force
    } else {
      $iwr = @{ Uri = $Source; OutFile = $zip; UseBasicParsing = $true }
      $proxy = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } elseif ($env:HTTP_PROXY) { $env:HTTP_PROXY } else { $null }
      if ($proxy) { $iwr['Proxy'] = $proxy }
      Invoke-WebRequest @iwr
    }
  } catch {
    throw ("下载失败：{0}`n请配置系统代理（如 FlClash 开启系统代理）、设置 HTTPS_PROXY 环境变量，或使用 -Source 指定镜像地址。" -f $_.Exception.Message)
  }

  Write-Step '解压并校验'
  try {
    # 固定用宿主自带的 Archive 模块：PSModulePath 若混入其它 PowerShell 版本的
    # 模块目录（如从 PowerShell 7 环境经 cmd 启动），5.1 会加载不兼容的版本。
    $archiveModule = Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Archive'
    if (Test-Path $archiveModule) {
      Import-Module $archiveModule -ErrorAction SilentlyContinue
    }
    Expand-Archive -Path $zip -DestinationPath $temp -Force
  } catch {
    throw "解压失败：$($_.Exception.Message)"
  }
  $root = Get-ChildItem -Path $temp -Directory |
    Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') } |
    Select-Object -First 1
  if (-not $root) {
    throw '压缩包中未找到 SKILL.md，已中止（现有安装未改动）。'
  }

  Write-Step "安装到 $target"
  New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
  if (Test-Path $target) { Remove-Item -Recurse -Force $target }
  Move-Item -Path $root.FullName -Destination $target

  if ($WithDshMcp) {
    Write-Step '配置通道 B（dsh MCP）'
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
      Write-Warning '未检测到 Node.js，跳过通道 B 配置。Skill 安装不受影响。'
    } else {
      try {
        $dshDir = Join-Path $env:USERPROFILE '.dsh\dsh-mcp'
        New-Item -ItemType Directory -Path $dshDir -Force | Out-Null
        Copy-Item -Path (Join-Path $target 'scripts\dsh-mcp\*') -Destination $dshDir -Recurse -Force

        Push-Location $dshDir
        try {
          npm install --no-fund --no-audit
          if ($LASTEXITCODE -ne 0) { throw "npm install 失败（exit $LASTEXITCODE）" }
        } finally {
          Pop-Location
        }

        if (Get-Command claude -ErrorAction SilentlyContinue) {
          $registered = $false
          try {
            claude mcp get dsh *> $null
            $registered = ($LASTEXITCODE -eq 0)
          } catch {
            $registered = $false
          }
          if ($registered) {
            Write-Host 'MCP 服务器 dsh 已注册，跳过。'
          } else {
            claude mcp add dsh -- node (Join-Path $dshDir 'server.js')
            if ($LASTEXITCODE -ne 0) { throw "claude mcp add 失败（exit $LASTEXITCODE）" }
          }
        } else {
          Write-Host "未检测到 claude CLI。手动注册：claude mcp add dsh -- node `"$(Join-Path $dshDir 'server.js')`""
        }
      } catch {
        Write-Warning "通道 B 配置未完成：$($_.Exception.Message)"
        Write-Warning 'Skill 已安装，可稍后按 references/setup.md 手动配置。'
      }
    }
  }

  Write-Host ''
  Write-Host "安装完成：$target"
  Write-Host '重启 Claude Code 会话后生效。'
} finally {
  Remove-Item -Recurse -Force $temp -ErrorAction SilentlyContinue
}
