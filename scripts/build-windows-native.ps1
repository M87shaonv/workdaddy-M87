[CmdletBinding()]
param(
  [string]$OutputPath = '',
  [string]$GoPath = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$scriptsRoot = $PSScriptRoot
$repoRoot = Split-Path -Parent $scriptsRoot
$packageDir = Join-Path $scriptsRoot 'windows-native'
if (-not $OutputPath) { $OutputPath = Join-Path $scriptsRoot 'WorkDaddyLauncher.exe' }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)

if (-not $GoPath) {
  $command = Get-Command go.exe -ErrorAction SilentlyContinue
  if ($command) { $GoPath = $command.Source }
}
if (-not $GoPath) {
  $userToolchain = Join-Path $env:USERPROFILE '.workdaddy-toolchains\go1.27.0\bin\go.exe'
  if (Test-Path -LiteralPath $userToolchain -PathType Leaf) { $GoPath = $userToolchain }
}
if (-not $GoPath -or -not (Test-Path -LiteralPath $GoPath -PathType Leaf)) {
  throw 'Go 1.27+ was not found. Install Go or pass -GoPath.'
}

$versionOutput = & $GoPath version
if ($LASTEXITCODE -ne 0 -or $versionOutput -notmatch 'go version go(?<major>\d+)\.(?<minor>\d+)') {
  throw 'Unable to read the Go version.'
}
if ([int]$matches.major -lt 1 -or ([int]$matches.major -eq 1 -and [int]$matches.minor -lt 24)) {
  throw "Go version is too old: $versionOutput"
}

$outputDir = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
# 必须用目录模式（GO111MODULE=off + 包目录）编译，不能传 main.go：
# 传 .go 文件走的是「文件列表」模式，会静默忽略同目录的 rsrc.syso，
# 打出来的 EXE 就没有图标。与 scripts/build-win-zip.sh 的编译方式保持一致。
if (-not (Test-Path -LiteralPath (Join-Path $packageDir 'rsrc.syso') -PathType Leaf)) {
  throw "Missing rsrc.syso in $packageDir; the launcher EXE would lose its icon."
}
$env:CGO_ENABLED = '0'
$env:GO111MODULE = 'off'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
Push-Location -LiteralPath $repoRoot
try {
  & $GoPath build -trimpath -ldflags '-s -w -H=windowsgui' -o $OutputPath './scripts/windows-native'
} finally {
  Pop-Location
}
if ($LASTEXITCODE -ne 0) { throw "Native launcher build failed with exit code $LASTEXITCODE." }
if (-not (Test-Path -LiteralPath $OutputPath -PathType Leaf) -or (Get-Item -LiteralPath $OutputPath).Length -le 0) {
  throw "Native launcher output is missing: $OutputPath"
}
Write-Host "Created $OutputPath"
