#Requires -Version 5.1
<#
.SYNOPSIS
  Create a directory junction so absorb can find portfolio research under outputs/ (optional; set-research-root works too).

.PARAMETER Source
  Absolute path to the research root on local disk or any reachable share
  (must contain portfolio-review/selection-proposal.json and source-triage-checkpoint.json).

.PARAMETER TargetName
  Folder name under outputs/kintone-env-steward/business-research/ (default: 2026-11-15-source-derived-12).
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$Source,
  [string]$TargetName = '2026-11-15-source-derived-12'
)

$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$repoRoot = Split-Path -Parent $PSScriptRoot
$parent = Join-Path $repoRoot 'outputs\kintone-env-steward\business-research'
$target = Join-Path $parent $TargetName

$marker = Join-Path $Source 'portfolio-review\selection-proposal.json'
$checkpoint = Join-Path $Source 'source-triage-checkpoint.json'
if (-not (Test-Path -LiteralPath $marker)) {
  throw "Missing selection marker: $marker"
}
if (-not (Test-Path -LiteralPath $checkpoint)) {
  throw "Missing triage checkpoint: $checkpoint"
}

New-Item -ItemType Directory -Force -Path $parent | Out-Null
if (Test-Path -LiteralPath $target) {
  $item = Get-Item -LiteralPath $target -Force
  $junctionTarget = @($item.Target)[0]
  if ($item.LinkType -eq 'Junction' -and $junctionTarget -ieq $Source) {
    Write-Host "Junction already points to $Source"
    exit 0
  }
  throw "Target already exists and is not this junction: $target"
}

cmd /c mklink /J "$target" "$Source" | Out-Null
Write-Host "Linked $target -> $Source"
Write-Host "Run: npm run absorb:customer-scenarios"