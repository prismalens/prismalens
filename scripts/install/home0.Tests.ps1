# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Sumit Patel

# HOME0 tests for install.ps1 under Windows PowerShell 5.1 (Invoke-Pester scripts/install).

BeforeAll {
	if ($PSVersionTable.PSEdition -ne "Desktop") { throw "needs Windows PowerShell 5.1, not $($PSVersionTable.PSEdition)" }
	$installer = Join-Path $PSScriptRoot "install.ps1"
	$system32 = Join-Path $env:SystemRoot "System32"
	$version = "0.6.0"
	$archive = "prismalens-$version-win32-x64.zip"
	$cross = [string][char]0x2718

	function New-Home0Release([string]$Root, [string]$Says) {
		$top = "prismalens-$version-win32-x64"
		$stage = Join-Path $Root "stage"
		New-Item -ItemType Directory -Path (Join-Path $stage "$top\bin") -Force | Out-Null
		foreach ($name in "pl", "prismalens") {
			Set-Content -Path (Join-Path $stage "$top\bin\$name.cmd") -Encoding ASCII -Value "@echo $Says"
		}
		$dir = Join-Path $Root "v$version"
		New-Item -ItemType Directory -Path $dir -Force | Out-Null
		$zip = Join-Path $dir $archive
		& (Join-Path $system32 "tar.exe") -a -cf $zip -C $stage $top
		if ($LASTEXITCODE -ne 0) { throw "tar could not build $zip" }
		$digest = (Get-FileHash -Path $zip -Algorithm SHA256).Hash.ToLower()
		Set-Content -Path (Join-Path $dir "SHA256SUMS") -Encoding ASCII -Value "$digest  $archive"
	}

	function New-LegacyFixture([string]$Dir) {
		New-Item -ItemType Directory -Path (Join-Path $Dir "logs") -Force | Out-Null
		New-Item -ItemType Directory -Path (Join-Path $Dir "runs\r1") -Force | Out-Null
		Set-Content -Path (Join-Path $Dir "prismalens.db") -Encoding ASCII -Value "sqlite-05x"
		Set-Content -Path (Join-Path $Dir "instance.json") -Encoding ASCII -Value '{"port":6480}'
		Set-Content -Path (Join-Path $Dir "logs\prismalens.1.log") -Encoding ASCII -Value "log-line"
		Set-Content -Path (Join-Path $Dir "runs\r1\transcript.jsonl") -Encoding ASCII -Value "{}"
	}

	function Get-TreeHashes([string]$Dir) {
		$items = Get-ChildItem -LiteralPath $Dir -Recurse -File | Sort-Object FullName
		$lines = foreach ($f in $items) {
			$rel = $f.FullName.Substring($Dir.Length).TrimStart('\')
			$h = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash
			"$rel=$h"
		}
		$lines -join "`n"
	}

	function Invoke-Home0Installer([string]$Work, [hashtable]$EnvVars, [string]$Arguments = "") {
		$envLines = @(
			"`$ErrorActionPreference = 'Stop'",
			"`$env:NO_COLOR = '1'",
			"`$env:CI = '1'",
			"`$env:PRISMALENS_VERSION = '$version'",
			"`$env:PRISMALENS_NO_MODIFY_PATH = '1'",
			"`$env:PRISMALENS_DESKTOP = '0'",
			"`$env:PRISMALENS_ALLOW_DOWNGRADE = ''",
			"`$env:PRISMALENS_WORKSPACE_DIR = ''",
			"`$env:PRISMALENS_HOME = ''",
			"`$env:PRISMALENS_INSTALL_DIR = ''",
			"`$env:PRISMALENS_INSTALL_BIN_DIR = '$Work\bin'",
			"`$env:PRISMALENS_SHORTCUT_DIR = '$Work\Programs'",
			"`$env:http_proxy = ''",
			"`$env:Path = '$system32'",
			"function global:Test-Path { if (`"`$args`" -like '*\System32\curl.exe') { return `$false }; Microsoft.PowerShell.Management\Test-Path @args }",
			"function global:Invoke-WebRequest { param(`$Uri, `$OutFile, `$Method, `$TimeoutSec, `$Headers, [switch]`$UseBasicParsing) Add-Content -Path '$Work\requests.log' -Value `$Uri; throw 'unexpected download' }"
		)
		foreach ($k in $EnvVars.Keys) {
			$v = $EnvVars[$k].Replace("'", "''")
			$envLines += "`$env:$k = '$v'"
		}
		$envLines += "& '$installer' $Arguments"

		$wrapper = Join-Path $Work "run-home0.ps1"
		Set-Content -Path $wrapper -Encoding UTF8 -Value ($envLines -join "`r`n")
		$err = Join-Path $Work "stderr.txt"
		$out = Join-Path $Work "stdout.txt"
		$p = Start-Process -FilePath (Join-Path $system32 "WindowsPowerShell\v1.0\powershell.exe") `
			-ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-NonInteractive", "-File", "`"$wrapper`"") `
			-RedirectStandardError $err -RedirectStandardOutput $out -NoNewWindow -PassThru
		$null = $p.Handle
		if (-not $p.WaitForExit(60000)) {
			& (Join-Path $system32 "taskkill.exe") /T /F /PID $p.Id | Out-Null
			throw "install.ps1 hung"
		}
		@{
			ExitCode = $p.ExitCode
			Stderr = [string](Get-Content $err -Raw -Encoding UTF8)
			Requests = if (Test-Path (Join-Path $Work "requests.log")) { @(Get-Content (Join-Path $Work "requests.log")) } else { @() }
		}
	}
}

Describe "HOME0: install.ps1 home and install dir roots, refusals, and preservation" {
	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
		New-Item -ItemType Directory -Path $work -Force | Out-Null
	}

	It "refuses <ActionName> on <CaseName> before lock or download" -ForEach @(
		@{ ActionName = "install"; CliArgs = ""; CaseName = "R1 retired PRISMALENS_WORKSPACE_DIR"; Kind = "R1" },
		@{ ActionName = "uninstall"; CliArgs = "-Uninstall"; CaseName = "R1 retired PRISMALENS_WORKSPACE_DIR"; Kind = "R1" },
		@{ ActionName = "install"; CliArgs = ""; CaseName = "R2 relative PRISMALENS_HOME"; Kind = "R2" },
		@{ ActionName = "uninstall"; CliArgs = "-Uninstall"; CaseName = "R2 relative PRISMALENS_HOME"; Kind = "R2" },
		@{ ActionName = "install"; CliArgs = ""; CaseName = "R3 equal H and I"; Kind = "R3Equal" },
		@{ ActionName = "uninstall"; CliArgs = "-Uninstall"; CaseName = "R3 equal H and I"; Kind = "R3Equal" },
		@{ ActionName = "install"; CliArgs = ""; CaseName = "R3 H inside I"; Kind = "R3HInI" },
		@{ ActionName = "uninstall"; CliArgs = "-Uninstall"; CaseName = "R3 H inside I"; Kind = "R3HInI" },
		@{ ActionName = "install"; CliArgs = ""; CaseName = "R3 I inside H"; Kind = "R3IInH" },
		@{ ActionName = "uninstall"; CliArgs = "-Uninstall"; CaseName = "R3 I inside H"; Kind = "R3IInH" }
	) {
		$user = Join-Path $work "user"
		$install = Join-Path $work "install"
		$envVars = @{
			USERPROFILE = $user
			LOCALAPPDATA = (Join-Path $work "local")
			PRISMALENS_INSTALL_DIR = $install
		}
		if ($Kind -eq "R1") {
			$oldWs = Join-Path $work "old-ws"
			$envVars["PRISMALENS_WORKSPACE_DIR"] = $oldWs
			$expected = "PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to $oldWs; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; set PRISMALENS_HOME only to choose a folder other than the default"
		} elseif ($Kind -eq "R2") {
			$envVars["PRISMALENS_HOME"] = "rel-win-home"
			$expected = 'PRISMALENS_HOME must be an absolute path, got "rel-win-home"'
		} elseif ($Kind -eq "R3Equal") {
			$envVars["PRISMALENS_HOME"] = $install
			$expected = "The home ($install) and the install folder ($install) overlap; choose two separate folders with PRISMALENS_HOME and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed."
		} elseif ($Kind -eq "R3HInI") {
			$h = Join-Path $install "sub"
			$envVars["PRISMALENS_HOME"] = $h
			$expected = "The home ($h) and the install folder ($install) overlap; choose two separate folders with PRISMALENS_HOME and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed."
		} else {
			$h = Join-Path $work "parent-home"
			$i = Join-Path $h "install"
			$install = $i
			$envVars["PRISMALENS_INSTALL_DIR"] = $i
			$envVars["PRISMALENS_HOME"] = $h
			$expected = "The home ($h) and the install folder ($i) overlap; choose two separate folders with PRISMALENS_HOME and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed."
		}

		$run = Invoke-Home0Installer $work $envVars $CliArgs
		$run.ExitCode | Should -Not -Be 0
		$run.Stderr | Should -Match ([regex]::Escape("  $cross $expected"))
		$run.Requests | Should -Be @()
		Test-Path "$install.install-lock" | Should -BeFalse
		Test-Path $install | Should -BeFalse
	}

	It "refuses junction PRISMALENS_HOME pointing inside I on <ActionName>" -ForEach @(
		@{ ActionName = "install"; CliArgs = "" },
		@{ ActionName = "uninstall"; CliArgs = "-Uninstall" }
	) {
		$install = Join-Path $work "install"
		$target = Join-Path $install "sub"
		$link = Join-Path $work "junction-home"
		New-Item -ItemType Directory -Path $target -Force | Out-Null
		New-Item -ItemType Junction -Path $link -Target $target | Out-Null

		$run = Invoke-Home0Installer $work @{
			USERPROFILE = (Join-Path $work "user")
			LOCALAPPDATA = (Join-Path $work "local")
			PRISMALENS_HOME = $link
			PRISMALENS_INSTALL_DIR = $install
		} $CliArgs

		$expected = "The home ($link) and the install folder ($install) overlap; choose two separate folders with PRISMALENS_HOME and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed."
		$run.ExitCode | Should -Not -Be 0
		$run.Stderr | Should -Match ([regex]::Escape("  $cross $expected"))
		$run.Requests | Should -Be @()
		Test-Path "$install.install-lock" | Should -BeFalse
	}

	It "installs into PRISMALENS_INSTALL_DIR, preserves 0.5.x home bytes, and -Uninstall prints 'Your PrismaLens home is kept: <H>'" {
		$releaseDir = Join-Path $work "release"
		New-Home0Release $releaseDir "genuine"
		$baseUrl = "file:///" + $releaseDir.Replace('\', '/')
		$user = Join-Path $work "user"
		$homeDir = Join-Path $work "home"
		$install = Join-Path $work "install"
		New-LegacyFixture $homeDir
		$before = Get-TreeHashes $homeDir

		$envVars = @{
			USERPROFILE = $user
			LOCALAPPDATA = (Join-Path $work "local")
			PRISMALENS_HOME = $homeDir
			PRISMALENS_INSTALL_DIR = $install
			PRISMALENS_RELEASE_BASE_URL = $baseUrl
		}
		$inst = Invoke-Home0Installer $work $envVars ""
		$inst.ExitCode | Should -Be 0 -Because $inst.Stderr
		Test-Path (Join-Path $install "receipt") | Should -BeTrue
		Get-TreeHashes $homeDir | Should -BeExactly $before

		$un = Invoke-Home0Installer $work $envVars "-Uninstall"
		$un.ExitCode | Should -Be 0 -Because $un.Stderr
		Get-TreeHashes $homeDir | Should -BeExactly $before
		$un.Stderr | Should -Match ([regex]::Escape("Your PrismaLens home is kept: $homeDir"))
		$un.Stderr | Should -Not -Match "Your workspace is kept"
	}

	It "defaults I to LOCALAPPDATA\\prismalens and H to USERPROFILE\\.prismalens when both env vars are unset" {
		$releaseDir = Join-Path $work "release"
		New-Home0Release $releaseDir "genuine"
		$baseUrl = "file:///" + $releaseDir.Replace('\', '/')
		$user = Join-Path $work "user"
		$local = Join-Path $work "local"
		$expectedHome = Join-Path $user ".prismalens"
		$expectedInstall = Join-Path $local "prismalens"

		$envVars = @{
			USERPROFILE = $user
			LOCALAPPDATA = $local
			PRISMALENS_RELEASE_BASE_URL = $baseUrl
		}
		$inst = Invoke-Home0Installer $work $envVars ""
		$inst.ExitCode | Should -Be 0 -Because $inst.Stderr
		Test-Path (Join-Path $expectedInstall "receipt") | Should -BeTrue

		$un = Invoke-Home0Installer $work $envVars "-Uninstall"
		$un.ExitCode | Should -Be 0 -Because $un.Stderr
		$un.Stderr | Should -Match ([regex]::Escape("Your PrismaLens home is kept: $expectedHome"))
	}
}

Describe "install.ps1 -Uninstall and -Purge" {
	BeforeAll {
		# An installed copy laid out by hand. Its pl accepts only `reset --yes`, needs the receipt and
		# wrapper still in place, and removes only the fixture home. No path_added: the user PATH is untouched.
		function New-InstalledFixture([string]$Work, [switch]$DefaultHome) {
			$f = @{
				Work = $Work
				Install = Join-Path $Work "install"
				Bin = Join-Path $Work "bin"
				User = Join-Path $Work "user"
				Roaming = Join-Path $Work "roaming"
				Local = Join-Path $Work "local"
			}
			$f.Home = if ($DefaultHome) { Join-Path $f.User ".prismalens" } else { Join-Path $Work "custom-home" }
			$f.Profile = Join-Path $f.Roaming "PrismaLens"
			$f.Cache = Join-Path $f.Local "@prismalensdesktop-updater"
			$f.Data = @($f.Home, $f.Profile, $f.Cache | ForEach-Object { Join-Path $_ "data" })
			$f.Neighbors = @(
				"$($f.Home)-neighbor\keep", "$($f.Roaming)\PrismaLens-neighbor\keep",
				"$($f.Local)\@prismalensdesktop-updater-neighbor\keep", "$($f.Local)\prismalens-updater\keep",
				"$($f.Roaming)\keep", "$($f.Local)\keep")
			foreach ($file in $f.Data + $f.Neighbors) {
				New-Item -ItemType Directory -Path (Split-Path $file) -Force | Out-Null
				$text = if ($f.Data -contains $file) { "mine" } else { "theirs" }
				Set-Content -LiteralPath $file -Encoding ASCII -Value $text
			}
			$runtimeBin = Join-Path $f.Install "runtime\$version\bin"
			New-Item -ItemType Directory -Path $runtimeBin, $f.Bin -Force | Out-Null
			$f.Calls = Join-Path $Work "calls.log"
			$f.RuntimePl = Join-Path $runtimeBin "pl.cmd"
			$f.Receipt = Join-Path $f.Install "receipt"
			$f.Wrappers = @((Join-Path $f.Bin "pl.cmd"), (Join-Path $f.Bin "prismalens.cmd"))
			Set-Content -LiteralPath $f.RuntimePl -Encoding ASCII -Value @(
				"@echo off",
				">>`"$($f.Calls)`" echo %*",
				"if not `"%~1 %~2`"==`"reset --yes`" exit /b 9",
				"if not `"%~3`"==`"`" exit /b 9",
				"if not exist `"$($f.Receipt)`" exit /b 8",
				"if not exist `"$($f.Wrappers[0])`" exit /b 8",
				"set `"target=%PRISMALENS_HOME%`"",
				"if not defined target set `"target=%USERPROFILE%\.prismalens`"",
				"if /i not `"%target%`"==`"$($f.Home)`" exit /b 7",
				"if `"%STUB_REFUSE%`"==`"1`" exit /b 1",
				"rmdir /s /q `"%target%`""
			)
			foreach ($w in $f.Wrappers) {
				Set-Content -LiteralPath $w -Encoding ASCII -Value "@echo off", "rem Added by the PrismaLens installer", "call `"$($f.RuntimePl)`" %*"
			}
			Set-Content -LiteralPath $f.Receipt -Encoding ASCII -Value "version=$version", "channel=installer", "target=win32-x64", "bin_dir=$($f.Bin)", "desktop=0", "desktop_app=", "desktop_app_id="
			$f.Env = @{
				USERPROFILE = $f.User
				APPDATA = $f.Roaming
				LOCALAPPDATA = $f.Local
				PRISMALENS_INSTALL_DIR = $f.Install
				PRISMALENS_RELEASE_BASE_URL = "file:///" + (Join-Path $Work "no-release").Replace('\', '/')
			}
			if (-not $DefaultHome) { $f.Env.PRISMALENS_HOME = $f.Home }
			$f
		}
		function Get-Installed($f) { @($f.RuntimePl, $f.Receipt) + $f.Wrappers | ForEach-Object { Get-Content -LiteralPath $_ -Raw } }
		function Get-Calls($f) { @(if (Test-Path -LiteralPath $f.Calls) { Get-Content -LiteralPath $f.Calls }) }
	}

	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
		New-Item -ItemType Directory -Path $work -Force | Out-Null
	}

	It "-Uninstall without -Purge removes the install, runs no reset and keeps H, E and the updater cache" {
		$f = New-InstalledFixture $work
		$run = Invoke-Home0Installer $work $f.Env "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		@(@($f.Install) + $f.Wrappers | Where-Object { Test-Path -LiteralPath $_ }) | Should -BeExactly @()
		Get-Calls $f | Should -BeExactly @()
		@($f.Data | ForEach-Object { Get-Content -LiteralPath $_ }) | Should -BeExactly @("mine", "mine", "mine")
		@($f.Neighbors | ForEach-Object { Get-Content -LiteralPath $_ }) | Should -BeExactly @(, "theirs" * 6)
		$run.Stderr | Should -Match ([regex]::Escape("Your PrismaLens home is kept: $($f.Home)"))
	}

	It "-Uninstall -Purge (<Name>) resets through the installed pl, then prints and removes H, E and the updater cache, leaving neighbors" -ForEach @(
		@{ Name = "PRISMALENS_HOME set"; DefaultHome = $false },
		@{ Name = "default home"; DefaultHome = $true }
	) {
		$f = New-InstalledFixture $work -DefaultHome:$DefaultHome
		$run = Invoke-Home0Installer $work $f.Env "-Uninstall -Purge"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Calls $f | Should -BeExactly @("reset --yes")
		@($f.Home, $f.Profile, $f.Cache | Where-Object { Test-Path -LiteralPath $_ }) | Should -BeExactly @()
		@(@($f.Install) + $f.Wrappers | Where-Object { Test-Path -LiteralPath $_ }) | Should -BeExactly @()
		@($f.Neighbors | ForEach-Object { Get-Content -LiteralPath $_ }) | Should -BeExactly @(, "theirs" * 6)
		$output = $run.Stderr + (Get-Content -LiteralPath (Join-Path $work "stdout.txt") -Raw)
		foreach ($path in $f.Home, $f.Profile, $f.Cache) { $output | Should -Match ([regex]::Escape($path)) }
		$output | Should -Not -Match "home is kept"
	}

	It "-Uninstall -Purge reports completed data removal and keeps the CLI when desktop removal fails" {
		$f = New-InstalledFixture $work
		$before = Get-Installed $f
		$desktop = Join-Path $f.Install "desktop"
		New-Item -ItemType Directory -Path $desktop | Out-Null
		$held = [IO.File]::Open((Join-Path $desktop "locked"), "Create", "Write", "None")
		try {
			$run = Invoke-Home0Installer $work $f.Env "-Uninstall -Purge"
			$run.ExitCode | Should -Not -Be 0
			Get-Calls $f | Should -BeExactly @("reset --yes")
			@($f.Home, $f.Profile, $f.Cache | Where-Object { Test-Path -LiteralPath $_ }) | Should -BeExactly @()
			Get-Installed $f | Should -BeExactly $before
			$run.Stderr | Should -Match ([regex]::Escape("The home, desktop profile and updater cache were already purged. The CLI and its receipt remain."))
			$run.Stderr | Should -Not -Match "Nothing (else )?was removed"
		} finally {
			$held.Dispose()
		}
	}

	It "-Purge without -Uninstall is refused, saying it needs -Uninstall, and changes nothing" {
		$f = New-InstalledFixture $work
		$before = Get-Installed $f
		$run = Invoke-Home0Installer $work $f.Env "-Purge"

		$run.ExitCode | Should -Not -Be 0
		$run.Stderr | Should -Match '-Purge[^\r\n]*-Uninstall|-Uninstall[^\r\n]*-Purge'
		Get-Calls $f | Should -BeExactly @()
		Get-Installed $f | Should -BeExactly $before
		@($f.Data | ForEach-Object { Get-Content -LiteralPath $_ }) | Should -BeExactly @("mine", "mine", "mine")
	}

	It "-Uninstall -Purge stops when pl reset refuses: the install, H, E and the updater cache all stay" {
		$f = New-InstalledFixture $work
		$before = Get-Installed $f
		$f.Env.STUB_REFUSE = "1"
		$run = Invoke-Home0Installer $work $f.Env "-Uninstall -Purge"

		$run.ExitCode | Should -Not -Be 0
		Get-Calls $f | Should -BeExactly @("reset --yes")
		Get-Installed $f | Should -BeExactly $before
		@($f.Data | ForEach-Object { Get-Content -LiteralPath $_ }) | Should -BeExactly @("mine", "mine", "mine")
		@($f.Neighbors | ForEach-Object { Get-Content -LiteralPath $_ }) | Should -BeExactly @(, "theirs" * 6)
	}
}
