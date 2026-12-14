#Requires -Version 5.1
<#
.SYNOPSIS
  Junction a local or network customer snapshot folder into outputs/ (optional; not required for scenario absorb).

.PARAMETER Source
  Absolute path to the snapshot folder (e.g. .../customer-code-snapshots/2026-11-11).
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$Source
)

$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$repoRoot = Split-Path -Parent $PSScriptRoot
$parent = Join-Path $repoRoot 'outputs\kintone-env-steward\customer-code-snapshots'
$leaf = Split-Path -Leaf $Source
$target = Join-Path $parent $leaf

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
Write-Host "Check local mount notes under $target then link business-research if needed."