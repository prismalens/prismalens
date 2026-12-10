# End-to-end check of install.ps1 against local archives (#717): install, PATH,
# downgrade guard, upgrade from an older build, uninstall.
param(
	[Parameter(Mandatory)][string]$NewDir,
	[Parameter(Mandatory)][string]$NewVersion,
	[string]$OldDir,
	[string]$OldVersion
)
$ErrorActionPreference = "Stop"
$installer = Join-Path $PSScriptRoot "install.ps1"
$work = Join-Path ([System.IO.Path]::GetTempPath()) ("pl-smoke-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $work | Out-Null
$env:LOCALAPPDATA = Join-Path $work "appdata"
$env:CI = "true"
$bin = Join-Path $env:LOCALAPPDATA "prismalens\bin"
$port = 3943

function Fail([string]$m) { Write-Error "SMOKE FAIL: $m"; exit 1 }
function Pass([string]$m) { Write-Host "ok - $m" }

# The cross-version path starts at 0.6.0: 0.5.x has no upgrade path. Only major.minor.patch
# counts, so 0.6.0-nightly.X is at the floor and 0.5.7-nightly.Y is below it.
if ($OldVersion) {
	if ($OldVersion -notmatch '^(\d+)\.(\d+)\.(\d+)([-+].*)?$') { Fail "the old version '$OldVersion' is not major.minor.patch" }
	if (([int]$Matches[1] -eq 0) -and ([int]$Matches[2] -lt 6)) {
		Fail "cross-version smoke starts at 0.6.0; 0.5.x has no upgrade path"
	}
}

function Stage([string]$dir, [string]$v, [string]$label) {
	$d = Join-Path $work "base-$label\v$v"
	New-Item -ItemType Directory $d -Force | Out-Null
	$zip = Get-ChildItem (Join-Path $dir "prismalens-$v-*.zip") | Select-Object -First 1
	Copy-Item $zip.FullName $d
	"$((Get-FileHash $zip.FullName -Algorithm SHA256).Hash.ToLower())  $($zip.Name)" | Out-File (Join-Path $d "SHA256SUMS") -Encoding ascii
	return "file:///" + (Join-Path $work "base-$label").Replace('\', '/')
}

function Install([string]$base, [string[]]$more) {
	$env:PRISMALENS_RELEASE_BASE_URL = $base
	$log = & pwsh -NoProfile -File $installer @more 2>&1 | Out-String
	Write-Host $log
	return $LASTEXITCODE
}

# pl.cmd runs node.exe as a child; killing only cmd.exe leaves node holding the runtime open.
function Stop-Tree($p) { & taskkill /PID $p.Id /T /F 2>&1 | Out-Null; Start-Sleep 2 }

function Healthy([string]$ws) {
	$script:port++
	$out = Join-Path $work "up-$script:port.out"
	$err = Join-Path $work "up-$script:port.err"
	$p = Start-Process -FilePath (Join-Path $bin "pl.cmd") -ArgumentList "up", "--port", "$script:port", "--home", $ws `
		-PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
	for ($i = 0; $i -lt 90; $i++) {
		try {
			if ((Invoke-WebRequest "http://127.0.0.1:$script:port/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) {
				Stop-Tree $p; return $true
			}
		} catch {}
		if ($p.HasExited) { break }
		Start-Sleep 1
	}
	Stop-Tree $p
	Write-Host "--- pl up stdout ---"; Get-Content $out -ErrorAction SilentlyContinue | Write-Host
	Write-Host "--- pl up stderr ---"; Get-Content $err -ErrorAction SilentlyContinue | Write-Host
	return $false
}

# `pl upgrade` run from the old install, as a person runs it (#920). Its two reads of the network are
# redirected, as smoke-installer.sh does: the release check answers for the staged archive, and the
# `irm https://prismalens.io/install.ps1` it hands PowerShell reads this checkout's installer.
# A release whose pl has no `upgrade` is moved by the installer.
function UpgradeWithPl([string]$base) {
	$hook = Join-Path $work "ready.mjs"
	@'
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
	const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
	if (init?.method === "HEAD" && /\/releases\/download\/v[^/]+\/SHA256SUMS$/.test(url))
		return Promise.resolve(new Response(null, { status: 200 }));
	return real(input, init);
};
const local = `Get-Content -Raw -LiteralPath '${process.env.PL_SMOKE_INSTALLER}'`;
const spawnSync = childProcess.spawnSync;
childProcess.spawnSync = (cmd, args, opts) =>
	spawnSync(cmd, Array.isArray(args) ? args.map((a) => String(a).replace(/irm https:\/\/prismalens\.io\/install\.ps1/g, local)) : args, opts);
syncBuiltinESMExports();
'@ | Out-File $hook -Encoding utf8
	$saved = @{}
	# PSModulePath is dropped, as in a cmd or Windows PowerShell terminal: pwsh 7's own value reaches the
	# powershell.exe that pl spawns and hides Get-FileHash from it. Released pl copies pass it on (#965).
	$set = @{
		PRISMALENS_RELEASE_BASE_URL = $base; PRISMALENS_UPDATE_CHECK = "off"; PRISMALENS_TELEMETRY = "off"
		PL_SMOKE_INSTALLER = $installer; NODE_OPTIONS = "--import=file:///$($hook.Replace('\', '/'))"
		PSModulePath = $null
	}
	foreach ($k in $set.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $set[$k]) }
	try {
		$log = & (Join-Path $bin "pl.cmd") upgrade --version $NewVersion 2>&1 | Out-String
		$rc = $LASTEXITCODE
	} finally {
		foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
	}
	Write-Host $log
	if ($rc -eq 0) { return "pl upgrade" }
	if ($log -match "(?i)unknown command") {
		Write-Host "note: $OldVersion has no pl upgrade; the installer moves it"
		if ((Install $base @("-Version", $NewVersion, "-NoModifyPath")) -ne 0) { Fail "upgrading to $NewVersion with the installer" }
		return "the installer"
	}
	Fail "upgrading $OldVersion to $NewVersion with pl upgrade"
}

$newBase = Stage $NewDir $NewVersion "new"

if ($OldDir) {
	$oldBase = Stage $OldDir $OldVersion "old"
	if ((Install $oldBase @("-Version", $OldVersion, "-NoModifyPath")) -ne 0) { Fail "installing $OldVersion" }
	$ws = Join-Path $work "workspace"
	if (-not (Healthy $ws)) { Fail "$OldVersion pl up" }
	$by = UpgradeWithPl $newBase
	if ((& (Join-Path $bin "pl.cmd") --version).Trim() -ne $NewVersion) { Fail "pl --version after the upgrade" }
	if (-not (Healthy $ws)) { Fail "$NewVersion pl up on the $OldVersion workspace" }
	Pass "upgrade $OldVersion -> $NewVersion by ${by}: pl up healthy on the old workspace"
	& pwsh -NoProfile -File $installer -Uninstall | Out-Null
}

$out = Install $newBase @("-Version", $NewVersion)
if ($out -ne 0) { Fail "fresh install" }
if ((& (Join-Path $bin "pl.cmd") --version).Trim() -ne $NewVersion) { Fail "pl --version" }
if (([Environment]::GetEnvironmentVariable("Path", "User") -split ';') -notcontains $bin) { Fail "bin dir not on the user PATH" }
if (-not (Select-String -Path (Join-Path $env:LOCALAPPDATA "prismalens\receipt") -Pattern "^version=$NewVersion$" -Quiet)) { Fail "receipt" }
Pass "fresh install: pl $NewVersion, user PATH, receipt written"

$receipt = Join-Path $env:LOCALAPPDATA "prismalens\receipt"
(Get-Content $receipt) -replace '^version=.*', 'version=99.0.0' | Set-Content $receipt -Encoding ascii
if ((Install $newBase @("-Version", $NewVersion)) -eq 0) { Fail "downgrade from 99.0.0 was not refused" }
(Get-Content $receipt) -replace '^version=.*', "version=$NewVersion" | Set-Content $receipt -Encoding ascii
Pass "downgrade guard"

& pwsh -NoProfile -File $installer -Uninstall | Out-Null
if (Test-Path (Join-Path $bin "pl.cmd")) { Fail "pl wrapper left behind" }
if (([Environment]::GetEnvironmentVariable("Path", "User") -split ';') -contains $bin) { Fail "user PATH entry left behind" }
if (Test-Path (Join-Path $env:LOCALAPPDATA "prismalens")) { Fail "runtime left behind" }
Pass "uninstall: wrappers, PATH entry and runtime gone"
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
