#Requires -Version 5.1
<#
.SYNOPSIS
  在 7z 下载/解压完成后，从快照目录生成 55 仓 manifest、刷新研究卷并 absorb。

.PARAMETER SnapshotRoot
  已解压的客户源码根目录（含 55 个一级子文件夹）。默认从 incoming 7z 解压到 customer-code-snapshots/2026-11-11。

.PARAMETER SkipExtract
  跳过 7z 解压（SnapshotRoot 已就绪时使用）。
#>
param(
  [string]$Archive7z = (Join-Path (Split-Path $PSScriptRoot -Parent) 'outputs/kintone-env-steward/incoming/SH-SE客户自定义项目合集-2026-11-11.7z'),
  [string]$SnapshotRoot = '',
  [switch]$SkipExtract
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
if (-not $SnapshotRoot) {
  $SnapshotRoot = Join-Path $repoRoot 'outputs/kintone-env-steward/customer-code-snapshots/2026-11-11'
}

if (-not $SkipExtract) {
  if (-not (Test-Path -LiteralPath $Archive7z)) { throw "Missing archive: $Archive7z" }
  $state = Get-Content -LiteralPath ($Archive7z + '.transfer.json') -Raw | ConvertFrom-Json
  if (-not $state.complete) { throw '7z transfer not complete; finish Notion download first.' }
  New-Item -ItemType Directory -Force -Path $SnapshotRoot | Out-Null
  $seven = Get-Command 7z -ErrorAction Stop
  & $seven.Source x -y "-o$SnapshotRoot" $Archive7z | Out-Host
}

Push-Location $repoRoot
try {
  node tools/sh-se-portfolio-manifest.mjs from-dir --dir $SnapshotRoot --write
  if ($LASTEXITCODE -ne 0) { throw 'manifest from-dir failed (expected 55 directories).' }
  npm run refresh:customer-scenarios-research
  if ($LASTEXITCODE -ne 0) { throw 'research refresh failed.' }
  npm run enrich:customer-scenarios-snapshots
  if ($LASTEXITCODE -ne 0) { throw 'snapshot enrich reported missing related links.' }
  npm run triage:customer-scenarios-snapshots
  npm run absorb:customer-scenarios
  npm run validate:customer-scenarios
  npm run audit:customer-scenarios
} finally {
  Pop-Location
}