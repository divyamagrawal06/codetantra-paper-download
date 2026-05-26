$ErrorActionPreference = "Stop"

$repoRoot = Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")
$manifestPath = Join-Path $repoRoot "manifest.json"
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$releaseName = "codetantra-answer-pdf-extension-v$($manifest.version)"
$distDir = Join-Path $repoRoot "dist"
$stageDir = Join-Path $distDir $releaseName
$zipPath = Join-Path $distDir "$releaseName.zip"

if (Test-Path -LiteralPath $stageDir) {
  Remove-Item -LiteralPath $stageDir -Recurse -Force
}

New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

$items = @(
  "manifest.json",
  "README.md",
  "package.json",
  "src"
)

foreach ($item in $items) {
  $source = Join-Path $repoRoot $item
  $destination = Join-Path $stageDir $item

  if (Test-Path -LiteralPath $source -PathType Container) {
    Copy-Item -LiteralPath $source -Destination $destination -Recurse -Force
  } else {
    Copy-Item -LiteralPath $source -Destination $destination -Force
  }
}

if (Test-Path -LiteralPath $zipPath) {
  Remove-Item -LiteralPath $zipPath -Force
}

Compress-Archive -Path (Join-Path $stageDir "*") -DestinationPath $zipPath -Force
Write-Output "Created $zipPath"
