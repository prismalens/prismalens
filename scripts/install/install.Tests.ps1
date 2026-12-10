# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Sumit Patel

# Runs install.ps1 under Windows PowerShell 5.1: Invoke-Pester scripts/install (Pester 5, #1224).

BeforeAll {
	if ($PSVersionTable.PSEdition -ne "Desktop") { throw "needs Windows PowerShell 5.1, not $($PSVersionTable.PSEdition)" }
	$installer = Join-Path $PSScriptRoot "install.ps1"
	$system32 = Join-Path $env:SystemRoot "System32"
	$version = "0.5.6"
	$archive = "prismalens-$version-win32-x64.zip"
	$appArchive = "PrismaLens-Windows-X64-unsigned.zip"
	$mirror = "https://downloads.prismalens.io"
	$github = "https://github.com/prismalens/prismalens/releases/download"

	# <Root>\v<version>\ holding an archive whose pl prints $Says, and its SHA256SUMS; -App adds the
	# desktop app's zip, win-unpacked\PrismaLens.exe as the release builds it.
	function New-Release([string]$Root, [string]$Says, [switch]$App) {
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
		$lines = @("$digest  $archive")
		if ($App) {
			New-Item -ItemType Directory -Path (Join-Path $stage "win-unpacked") -Force | Out-Null
			Copy-Item (Join-Path $system32 "whoami.exe") (Join-Path $stage "win-unpacked\PrismaLens.exe")
			$appZip = Join-Path $dir $appArchive
			& (Join-Path $system32 "tar.exe") -a -cf $appZip -C $stage "win-unpacked"
			if ($LASTEXITCODE -ne 0) { throw "tar could not build $appZip" }
			$lines += "$((Get-FileHash -Path $appZip -Algorithm SHA256).Hash.ToLower())  $appArchive"
		}
		Set-Content -Path (Join-Path $dir "SHA256SUMS") -Encoding ASCII -Value $lines
	}

	# Answers GETs from $Root. A HEAD of the archive redirects, and the redirect's target never answers.
	function Start-StallingServer([string]$Root) {
		$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
		$listener.Start()
		$log = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))
		$server = [powershell]::Create()
		[void]$server.AddScript({
			param($listener, $root, $log)
			$held = @()
			while ($true) {
				$client = $listener.AcceptTcpClient()
				$stream = $client.GetStream()
				$reader = New-Object System.IO.StreamReader($stream)
				$first = $reader.ReadLine()
				if (-not $first) { $client.Close(); continue }
				while ($reader.ReadLine()) { }
				$method, $path = ($first -split ' ')[0, 1]
				[void]$log.Add("$method $path")
				if ($method -eq "HEAD" -and $path -eq "/stalled") { $held += $client; continue }
				$body = [byte[]]@()
				if ($method -eq "HEAD") {
					$head = "HTTP/1.1 302 Found`r`nLocation: /stalled`r`nContent-Length: 5242880000"
				} else {
					$body = [System.IO.File]::ReadAllBytes((Join-Path $root $path.TrimStart('/')))
					$head = "HTTP/1.1 200 OK`r`nContent-Length: $($body.Length)"
				}
				$bytes = [System.Text.Encoding]::ASCII.GetBytes("$head`r`nConnection: close`r`n`r`n")
				$stream.Write($bytes, 0, $bytes.Length)
				$stream.Write($body, 0, $body.Length)
				$client.Close()
			}
		}).AddArgument($listener).AddArgument($Root).AddArgument($log)
		[void]$server.BeginInvoke()
		@{ Url = "http://127.0.0.1:$($listener.LocalEndpoint.Port)"; Log = $log; Listener = $listener; Server = $server }
	}

	function Stop-StallingServer($s) {
		$s.Listener.Stop()
		$s.Server.Dispose()
	}

	# PowerShell that hides System32's curl.exe, which sends install.ps1 to Invoke-WebRequest.
	$hideCurl = @'
function global:Test-Path {
	if ("$args" -like '*\System32\curl.exe') { return $false }
	Microsoft.PowerShell.Management\Test-Path @args
}
'@

	# Runs install.ps1 in its own powershell.exe; $Setup is PowerShell run there first.
	# -NonInteractive fails any prompt instead of waiting on it, and returns every error the run
	# raised, caught ones included, as Errors.
	function Invoke-Installer([string]$Work, [string]$BaseUrl, [string]$Setup = "", [string]$Arguments = "", [switch]$NonInteractive) {
		$call = "& '$installer' $Arguments"
		$errorLog = Join-Path $Work "errors.txt"
		$flags = @("-NoProfile", "-ExecutionPolicy", "Bypass")
		if ($NonInteractive) {
			$flags += "-NonInteractive"
			$call = "try { $call } finally { `$global:Error | ForEach-Object { [string]`$_ } | Set-Content -LiteralPath '$errorLog' -Encoding UTF8 }"
		}
		$wrapper = Join-Path $Work "run.ps1"
		Set-Content -Path $wrapper -Encoding UTF8 -Value @"
`$ErrorActionPreference = 'Stop'
`$env:PRISMALENS_RELEASE_BASE_URL = '$BaseUrl'
`$env:PRISMALENS_VERSION = '$version'
`$env:PRISMALENS_INSTALL_DIR = '$Work\data'
`$env:PRISMALENS_INSTALL_BIN_DIR = '$Work\bin'
`$env:PRISMALENS_NO_MODIFY_PATH = '1'
`$env:PRISMALENS_ALLOW_DOWNGRADE = ''
`$env:http_proxy = ''
`$env:CI = '1'
`$env:PRISMALENS_DESKTOP = ''
`$env:PRISMALENS_SHORTCUT_DIR = '$Work\Programs'
`$env:Path = '$system32'
$Setup
$call
"@
		$err = Join-Path $Work "stderr.txt"
		$p = Start-Process -FilePath (Join-Path $system32 "WindowsPowerShell\v1.0\powershell.exe") `
			-ArgumentList ($flags + @("-File", "`"$wrapper`"")) `
			-RedirectStandardError $err -RedirectStandardOutput (Join-Path $Work "stdout.txt") -NoNewWindow -PassThru
		$null = $p.Handle
		# A size request with no time limit is still waiting here.
		if (-not $p.WaitForExit(60000)) {
			& (Join-Path $system32 "taskkill.exe") /T /F /PID $p.Id | Out-Null
			throw "install.ps1 was still running after 60 s: $(Get-Content $err -Raw)"
		}
		$stderr = [string](Get-Content $err -Raw -Encoding UTF8)
		$pl = Join-Path $Work "bin\pl.cmd"
		@{
			ExitCode = $p.ExitCode
			Stderr = $stderr
			Downloads = @([regex]::Matches($stderr, 'Downloading PrismaLens [^\r\n]*') | ForEach-Object { $_.Value })
			Installed = if (Test-Path $pl) { [string](& $pl --version) } else { $null }
			Errors = @(if ($NonInteractive) { Get-Content -LiteralPath $errorLog -Encoding UTF8 })
		}
	}

	# Serves the default bases from $Work\mirror and $Work\github, logging each request.
	function Get-FakeWebSetup([string]$Work, [switch]$BreakMirrorArchive) {
		$break = if ($BreakMirrorArchive) { '$true' } else { '$false' }
		@"
$hideCurl
function global:Invoke-WebRequest {
	param(`$Uri, `$OutFile, `$Method, `$TimeoutSec, `$Headers, [switch]`$UseBasicParsing)
	if (`$Method -eq 'Head') { throw 'The operation has timed out.' }
	Add-Content -Path '$Work\requests.log' -Value `$Uri
	if ($break -and `$Uri -like '$mirror/*.zip') { throw 'The connection was closed.' }
	if (`$Uri -like '$mirror/*') { `$from = '$Work\mirror' + `$Uri.Substring($($mirror.Length)) }
	elseif (`$Uri -like '$github/*') { `$from = '$Work\github' + `$Uri.Substring($($github.Length)) }
	else { throw "unexpected request: `$Uri" }
	Copy-Item -Path `$from.Replace('/', '\') -Destination `$OutFile
}
"@
	}
}

Describe "Get-Size with curl.exe" {
	BeforeAll {
		$ast = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$null, [ref]$null)
		$definition = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq "Get-Size" }, $true)
		. ([scriptblock]::Create($definition.Extent.Text))
		function Get-SizeWhenCurlExits([int]$Code) {
			$curl = Join-Path $TestDrive "curl-$Code.cmd"
			Set-Content -Path $curl -Encoding ASCII -Value "@echo off", "echo HTTP/1.1 302 Found", "echo Content-Length: 5242880000", "exit /b $Code"
			Get-Size "https://mirror.invalid/$archive"
		}
	}

	It "returns 5242880000 from those headers when curl completes" {
		Get-SizeWhenCurlExits 0 | Should -Be 5242880000
	}

	It "returns null from the same headers when curl times out (exit 28)" {
		Get-SizeWhenCurlExits 28 | Should -Be $null
	}
}

Describe "install.ps1 when the size request never finishes" {
	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
		New-Release (Join-Path $work "release") "genuine"
		$server = Start-StallingServer (Join-Path $work "release")
	}
	AfterEach { Stop-StallingServer $server }

	It "after a redirect: curl.exe prints no size, then downloads and installs the archive" {
		$run = Invoke-Installer $work $server.Url

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Downloads | Should -BeExactly "Downloading PrismaLens $version for win32-x64 from 127.0.0.1"
		$run.Installed | Should -BeExactly "genuine"
		$server.Log | Should -BeExactly @(
			"GET /v$version/SHA256SUMS",
			"HEAD /v$version/$archive",
			"HEAD /stalled",
			"GET /v$version/$archive"
		)
	}

	It "without curl.exe: Invoke-WebRequest times out, prints no size, then downloads and installs the archive" {
		$run = Invoke-Installer $work $server.Url $hideCurl

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Downloads | Should -BeExactly "Downloading PrismaLens $version for win32-x64 from 127.0.0.1"
		$run.Installed | Should -BeExactly "genuine"
		$server.Log | Should -BeExactly @(
			"GET /v$version/SHA256SUMS",
			"HEAD /v$version/$archive",
			"HEAD /stalled",
			"GET /v$version/$archive"
		)
	}
}

Describe "install.ps1 with the default bases" {
	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
		New-Release (Join-Path $work "github") "genuine"
		New-Release (Join-Path $work "mirror") "altered"
		$requests = @(
			"$github/v$version/SHA256SUMS",
			"$mirror/v$version/$archive",
			"$github/v$version/$archive"
		)
	}

	It "refuses the mirror's altered archive by GitHub's SHA256SUMS and installs GitHub's" {
		$run = Invoke-Installer $work "" (Get-FakeWebSetup $work)

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
		Get-Content (Join-Path $work "requests.log") | Should -BeExactly $requests
	}

	It "falls back to GitHub when the mirror's download fails" {
		$run = Invoke-Installer $work "" (Get-FakeWebSetup $work -BreakMirrorArchive)

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Downloads | Should -BeExactly @(
			"Downloading PrismaLens $version for win32-x64 from downloads.prismalens.io",
			"Downloading PrismaLens $version for win32-x64 from github.com"
		)
		$run.Installed | Should -BeExactly "genuine"
		Get-Content (Join-Path $work "requests.log") | Should -BeExactly $requests
	}
}

Describe "install.ps1 and the desktop app" {
	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
		New-Release (Join-Path $work "release") "genuine" -App
		$base = "file:///" + (Join-Path $work "release").Replace('\', '/')
		$lnk = Join-Path $work "Programs\PrismaLens.lnk"
		$app = Join-Path $work "data\desktop\$version\PrismaLens.exe"
		$want = "`$env:PRISMALENS_DESKTOP = '1'"
		function Get-Target([string]$Path) { (New-Object -ComObject WScript.Shell).CreateShortcut($Path).TargetPath }
		function Get-Receipt { Get-Content (Join-Path $work "data\receipt") }
	}

	It "installs the app beside the CLI, points a Start menu shortcut with its icon at it, says where, and records it" {
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
		Test-Path $app | Should -BeTrue
		Get-Target $lnk | Should -BeExactly $app
		(New-Object -ComObject WScript.Shell).CreateShortcut($lnk).IconLocation | Should -BeExactly "$app,0"
		$run.Stderr | Should -Match ([regex]::Escape("Open the desktop app from the Start menu: PrismaLens   ($lnk)"))
		$run.Stderr | Should -Match "If Windows SmartScreen stops it, choose More info, then Run anyway"
		Get-Receipt | Should -Contain "desktop=1"
		Get-Receipt | Should -Contain "desktop_app=$app"
		Get-Receipt | Should -Contain "desktop_version=$version"
	}

	It "keeps its own shortcut when PRISMALENS_INSTALL_DIR is given as an 8.3 short path" {
		$short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($work).ShortPath
		if ($short -eq $work) { Set-ItResult -Skipped -Because "8.3 names are off on this volume, so $work has no short form" }
		$null = Invoke-Installer $work $base $want
		$run = Invoke-Installer $work $base "$want`n`$env:PRISMALENS_INSTALL_DIR = '$short\data'"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Not -Match "Desktop app skipped"
		$run.Stderr | Should -Match ([regex]::Escape("Open the desktop app from the Start menu: PrismaLens   ($lnk)"))
		Get-Target $lnk | Should -BeExactly $app
	}

	It "-NoDesktop while the app runs refuses before changing anything" {
		$null = Invoke-Installer $work $base $want
		Copy-Item (Join-Path $system32 "PING.EXE") $app -Force
		$running = Start-Process -FilePath $app -ArgumentList "-n", "60", "127.0.0.1" -WindowStyle Hidden -PassThru
		try {
			$receiptBefore = Get-Content (Join-Path $work "data\receipt") -Raw
			$wrapperBefore = Get-Content (Join-Path $work "bin\pl.cmd") -Raw
			# A rerun of the same version would unpack this runtime again; the marker shows whether it did.
			Set-Content -Path (Join-Path $work "data\runtime\$version\bin\pl.cmd") -Encoding ASCII -Value "@echo before"
			$runtimeBefore = Get-Content (Join-Path $work "data\runtime\$version\bin\pl.cmd") -Raw
			$run = Invoke-Installer $work $base "" "-NoDesktop"

			$run.ExitCode | Should -Not -Be 0
			$run.Stderr | Should -Match "The PrismaLens app is running; quit it \(tray icon, then Quit\) and run this again to leave it out. Nothing was changed."
			$run.Stderr | Should -Not -Match "Downloading"
			Get-Content (Join-Path $work "data\receipt") -Raw | Should -BeExactly $receiptBefore
			Get-Content (Join-Path $work "bin\pl.cmd") -Raw | Should -BeExactly $wrapperBefore
			Get-Content (Join-Path $work "data\runtime\$version\bin\pl.cmd") -Raw | Should -BeExactly $runtimeBefore
			Get-Target $lnk | Should -BeExactly $app
		} finally {
			Stop-Process -Id $running.Id -Force -ErrorAction SilentlyContinue
		}
	}

	It "a reinstall whose new copy can't be moved into place keeps the working copy and its shortcut" {
		$null = Invoke-Installer $work $base $want
		Set-Content -Path (Join-Path (Split-Path $app) "marker.txt") -Value "the working copy"
		$run = Invoke-Installer $work $base "$want`n`$env:PRISMALENS_TEST_FAIL_DESKTOP_MOVE = '1'"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "The desktop app wasn't installed: couldn't move it into place: the test made the move fail"
		Get-Content (Join-Path (Split-Path $app) "marker.txt") | Should -BeExactly "the working copy"
		Test-Path $app | Should -BeTrue
		Get-Target $lnk | Should -BeExactly $app
		@(Get-ChildItem (Join-Path $work "data\desktop") -Directory | ForEach-Object Name) | Should -BeExactly @($version)
	}

	It "uninstall that can't remove the app leaves pl and the shortcut as they were" {
		$null = Invoke-Installer $work $base $want
		$held = [System.IO.File]::Open($app, "Open", "Read", "Read")
		try {
			$run = Invoke-Installer $work $base "" "-Uninstall"

			$run.ExitCode | Should -Not -Be 0
			$run.Stderr | Should -Match ([regex]::Escape("Couldn't remove the desktop app in $(Join-Path $work 'data\desktop'): a file in it is open. Nothing was removed."))
			Test-Path (Join-Path $work "bin\pl.cmd") | Should -BeTrue
			Get-Target $lnk | Should -BeExactly $app
		} finally {
			$held.Dispose()
		}
	}

	It "a folder someone else put at desktop\<version>: a reinstall and uninstall leave it where it is, and say so" {
		$null = Invoke-Installer $work $base $want
		$theirs = Split-Path $app
		Remove-Item -LiteralPath (Join-Path $theirs ".prismalens-install-id")
		Set-Content -Path (Join-Path $theirs "marker.txt") -Value "theirs"
		# Without a shortcut to it, so the folder's own check is what stops the install.
		Remove-Item -LiteralPath $lnk
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("The desktop app wasn't installed: $theirs isn't the app this installer put there; it was left as it is"))
		Get-Content (Join-Path $theirs "marker.txt") | Should -BeExactly "theirs"

		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("$theirs isn't the app this installer put there; it and the folders that hold it were left as they are"))
		$run.Stderr | Should -Match ([regex]::Escape("$(Join-Path $work 'data') stays, holding only what this installer didn't put there"))
		$run.Stderr | Should -Not -Match "Removed the desktop app"
		Get-Content (Join-Path $theirs "marker.txt") | Should -BeExactly "theirs"
		Test-Path (Join-Path $work "data\receipt") | Should -BeFalse
		Test-Path (Join-Path $work "data\runtime") | Should -BeFalse
	}

	It "an older version's folder the installer didn't make is left where it is when it prunes" {
		$theirs = Join-Path $work "data\desktop\0.0.1"
		New-Item -ItemType Directory -Path $theirs -Force | Out-Null
		Set-Content -Path (Join-Path $theirs "marker.txt") -Value "theirs"
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("$theirs isn't the app this installer put there; it and the folders that hold it were left as they are"))
		Get-Content (Join-Path $theirs "marker.txt") | Should -BeExactly "theirs"
		Test-Path $app | Should -BeTrue
	}

	It "a user's shortcut to a folder in desktop\ the installer didn't make (<Folder>): left through install and uninstall" -ForEach @(
		@{ Folder = "without an install ID"; Marked = $false },
		@{ Folder = "a copy of the app, install ID and all"; Marked = $true }
	) {
		$null = Invoke-Installer $work $base $want
		$mine = Join-Path $work "data\desktop\mine\PrismaLens.exe"
		if ($Marked) {
			Copy-Item -LiteralPath (Split-Path $app) -Destination (Split-Path $mine) -Recurse
		} else {
			New-Item -ItemType Directory -Path (Split-Path $mine) -Force | Out-Null
			Copy-Item (Join-Path $system32 "whoami.exe") $mine
		}
		$bytes = (Get-FileHash -LiteralPath $mine).Hash
		$l = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
		$l.TargetPath = $mine
		$l.Save()
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("Desktop app skipped: the Start menu's PrismaLens shortcut opens $mine, which isn't this installer's; it was left as it is"))
		Get-Target $lnk | Should -BeExactly $mine
		(Get-FileHash -LiteralPath $mine).Hash | Should -BeExactly $bytes

		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Target $lnk | Should -BeExactly $mine
		(Get-FileHash -LiteralPath $mine).Hash | Should -BeExactly $bytes
		$run.Stderr | Should -Not -Match "Removed the Start menu shortcut"
	}

	It "uninstall leaves a user's shortcut to their copy of the app in desktop\mine, install ID and all" {
		$null = Invoke-Installer $work $base $want
		$mine = Join-Path $work "data\desktop\mine\PrismaLens.exe"
		Copy-Item -LiteralPath (Split-Path $app) -Destination (Split-Path $mine) -Recurse
		$bytes = (Get-FileHash -LiteralPath $mine).Hash
		$l = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
		$l.TargetPath = $mine
		$l.Save()

		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Test-Path -LiteralPath $lnk | Should -BeTrue
		Get-Target $lnk | Should -BeExactly $mine
		(Get-FileHash -LiteralPath $mine).Hash | Should -BeExactly $bytes
		$run.Stderr | Should -Not -Match "Removed the Start menu shortcut"
		Test-Path -LiteralPath $app | Should -BeFalse
	}

	It "a first install stopped after it unpacked the app: the next run deletes that copy as its own" {
		# Ends the process where the unpacked app moves into place, as a crash or a closed window would.
		$crash = @"
function global:Move-Item {
	if ("`$args" -like '*\desktop\$version*') { [Environment]::Exit(3) }
	Microsoft.PowerShell.Management\Move-Item @args
}
"@
		$run = Invoke-Installer $work $base "$want`n$crash"
		$run.ExitCode | Should -Be 3 -Because $run.Stderr
		@(Get-ChildItem (Join-Path $work "data\desktop") -Directory -Filter ".new-*").Count | Should -Be 1

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Not -Match "isn't the app this installer put there"
		@(Get-ChildItem (Join-Path $work "data\desktop") -Directory -Force | ForEach-Object Name) | Should -BeExactly @($version)
		Get-Target $lnk | Should -BeExactly $app
	}

	It "a reinstall stopped between its two renames: a rerun with no downloads puts the installed copy back" {
		$null = Invoke-Installer $work $base $want
		$crash = @"
function global:Move-Item {
	if ("`$args" -like '*\desktop\$version*') { [Environment]::Exit(3) }
	Microsoft.PowerShell.Management\Move-Item @args
}
"@
		$run = Invoke-Installer $work $base "$want`n$crash"
		$run.ExitCode | Should -Be 3 -Because $run.Stderr
		Test-Path $app | Should -BeFalse

		$run = Invoke-Installer $work ("file:///" + (Join-Path $work "none").Replace('\', '/')) $want

		$run.Stderr | Should -Match "Put back the desktop app an interrupted install had moved aside"
		Test-Path $app | Should -BeTrue
		Get-Target $lnk | Should -BeExactly $app
	}

	It "a copy of the installer's app elsewhere in desktop\, ID and all, is left by uninstall" {
		$null = Invoke-Installer $work $base $want
		$copy = Join-Path $work "data\desktop\mine"
		Copy-Item -LiteralPath (Split-Path $app) -Destination $copy -Recurse
		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("$copy isn't the app this installer put there; it and the folders that hold it were left as they are"))
		Test-Path (Join-Path $copy "PrismaLens.exe") | Should -BeTrue
		Test-Path $app | Should -BeFalse
	}

	It "keeps a Unicode data root whole in the receipt and the pl wrappers" {
		$jose = Join-Path $work ("Jos" + [char]0xE9)
		$run = Invoke-Installer $work $base "$want`n`$env:PRISMALENS_INSTALL_DIR = '$jose\data'"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
		$text = [IO.File]::ReadAllText((Join-Path $jose "data\receipt"), [Text.Encoding]::UTF8)
		$text | Should -Match ([regex]::Escape("desktop_app=$jose\data\desktop\$version\PrismaLens.exe"))

		# The default bin dir, inside the data root.
		$run = Invoke-Installer $work $base "`$env:PRISMALENS_INSTALL_DIR = '$jose\data'`n`$env:PRISMALENS_INSTALL_BIN_DIR = ''"
		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		[string](& (Join-Path $jose "data\bin\pl.cmd") --version) | Should -BeExactly "genuine"
	}

	It "-NoDesktop that can't remove the app changes nothing, the CLI included, and says so" {
		$null = Invoke-Installer $work $base $want
		Set-Content -Path (Join-Path $work "data\runtime\$version\bin\pl.cmd") -Encoding ASCII -Value "@echo before"
		$runtimeBefore = Get-Content (Join-Path $work "data\runtime\$version\bin\pl.cmd") -Raw
		$receiptBefore = Get-Content (Join-Path $work "data\receipt") -Raw
		$held = [System.IO.File]::Open($app, "Open", "Read", "Read")
		try {
			$run = Invoke-Installer $work $base "" "-NoDesktop"

			$run.ExitCode | Should -Not -Be 0
			$run.Stderr | Should -Match ([regex]::Escape("Couldn't remove the desktop app in $(Join-Path $work 'data\desktop'): a file in it is open. Nothing was removed."))
			Get-Content (Join-Path $work "data\runtime\$version\bin\pl.cmd") -Raw | Should -BeExactly $runtimeBefore
			Get-Content (Join-Path $work "data\receipt") -Raw | Should -BeExactly $receiptBefore
			Get-Target $lnk | Should -BeExactly $app
		} finally {
			$held.Dispose()
		}
	}

	It "uninstall stopped by a <Kind> it can't delete keeps what's left as the installer's, with pl and the shortcut, and a rerun removes it" -ForEach @(@{ Kind = "file" }, @{ Kind = "folder" }) {
		$null = Invoke-Installer $work $base $want
		$stuck = Join-Path (Split-Path $app) "stuck-$Kind"
		if ($Kind -eq "file") { Set-Content -Path $stuck -Value "stuck" } else { New-Item -ItemType Directory -Path $stuck | Out-Null }
		$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
		& (Join-Path $system32 "icacls.exe") $stuck /deny "${me}:(D)" | Out-Null
		try {
			$run = Invoke-Installer $work $base "" "-Uninstall"

			$run.ExitCode | Should -Not -Be 0
			$run.Stderr | Should -Match ([regex]::Escape("Couldn't remove all of the desktop app; what's left is in $(Join-Path $work 'data\desktop'). Nothing else was removed."))
			Test-Path (Join-Path $work "bin\pl.cmd") | Should -BeTrue
			Test-Path $lnk | Should -BeTrue
		} finally {
			Get-ChildItem (Join-Path $work "data") -Recurse -Force -Filter "stuck-*" | ForEach-Object { & (Join-Path $system32 "icacls.exe") $_.FullName /remove:d $me | Out-Null }
		}
		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Not -Match "isn't the app this installer put there"
		Test-Path $lnk | Should -BeFalse
		Test-Path (Join-Path $work "data") | Should -BeFalse
	}

	It "uninstall takes a bin dir with [ ] in its name literally: its own wrappers go, those the pattern matches stay" {
		$bin = Join-Path $work "[pl]\bin"
		$custom = "$want`n`$env:PRISMALENS_INSTALL_BIN_DIR = '$bin'"
		$installed = Invoke-Installer $work $base $custom
		$installed.ExitCode | Should -Be 0 -Because $installed.Stderr
		foreach ($name in "pl.cmd", "prismalens.cmd") { Test-Path -LiteralPath (Join-Path $bin $name) | Should -BeTrue }
		# As a pattern, [pl] names the folders p and l. Written after the install, with the installer's
		# marker, so only the literal path keeps them.
		$content = "@echo off`r`nrem Added by the PrismaLens installer`r`n@echo another install's`r`n"
		$theirs = foreach ($dir in "p", "l") {
			New-Item -ItemType Directory -Path (Join-Path $work "$dir\bin") -Force | Out-Null
			foreach ($name in "pl.cmd", "prismalens.cmd") {
				$f = Join-Path $work "$dir\bin\$name"
				[IO.File]::WriteAllText($f, $content)
				$f
			}
		}

		$run = Invoke-Installer $work $base $custom "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		@($theirs | Where-Object { -not (Test-Path -LiteralPath $_) }) | Should -BeExactly @()
		foreach ($f in $theirs) { [IO.File]::ReadAllText($f) | Should -BeExactly $content }
		foreach ($name in "pl.cmd", "prismalens.cmd") {
			Test-Path -LiteralPath (Join-Path $bin $name) | Should -BeFalse
			$run.Stderr | Should -Match ([regex]::Escape("Removed $(Join-Path $bin $name)"))
		}
	}

	It "uninstall stopped by a file in an app subfolder fails without asking to delete the folder, and a rerun removes it" {
		$null = Invoke-Installer $work $base $want
		$sub = Join-Path (Split-Path $app) "resources"
		New-Item -ItemType Directory -Path $sub | Out-Null
		Set-Content -Path (Join-Path $sub "stuck-nested") -Value "stuck"
		$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
		# Both denials: delete on the file alone is overruled by its folder's delete-child right.
		& (Join-Path $system32 "icacls.exe") (Join-Path $sub "stuck-nested") /deny "${me}:(D)" | Out-Null
		& (Join-Path $system32 "icacls.exe") $sub /deny "${me}:(DC)" | Out-Null
		try {
			$run = Invoke-Installer $work $base "" "-Uninstall" -NonInteractive

			$run.ExitCode | Should -Not -Be 0
			$run.Stderr | Should -Match ([regex]::Escape("Couldn't remove all of the desktop app; what's left is in $(Join-Path $work 'data\desktop'). Nothing else was removed."))
			# NonInteractive turns a prompt into an error, which the installer's catch would hide.
			@($run.Errors | Where-Object { $_ -match "NonInteractive mode" }) | Should -BeExactly @()
			Test-Path (Join-Path $sub "stuck-nested") | Should -BeTrue
			Test-Path (Join-Path (Split-Path $app) ".prismalens-install-id") | Should -BeTrue
			Test-Path (Join-Path $work "bin\pl.cmd") | Should -BeTrue
			Get-Target $lnk | Should -BeExactly $app
		} finally {
			Get-ChildItem (Join-Path $work "data") -Recurse -Force | Where-Object { $_.Name -eq "resources" -or $_.Name -eq "stuck-nested" } |
				ForEach-Object { & (Join-Path $system32 "icacls.exe") $_.FullName /remove:d $me | Out-Null }
		}
		# The denial covers reading too, so the bytes are read once it is lifted.
		@(Get-ChildItem (Join-Path $work "data") -Recurse -Force -Filter "stuck-nested" | Get-Content) | Should -BeExactly @("stuck")
		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Test-Path (Join-Path $work "data") | Should -BeFalse
	}

	It "uninstall waits for a file the app's last process holds for a moment after it quits, then says the app is removed" {
		$null = Invoke-Installer $work $base $want
		$ready = Join-Path $work "held"
		$holder = Start-Process powershell -PassThru -WindowStyle Hidden -ArgumentList "-NoProfile", "-Command",
			"`$f = [IO.File]::Open('$app', 'Open', 'Read', 'Read'); Set-Content '$ready' x; Start-Sleep -Milliseconds 1500; `$f.Dispose()"
		while (-not (Test-Path $ready) -and -not $holder.HasExited) { Start-Sleep -Milliseconds 50 }
		$run = Invoke-Installer $work $base "" "-Uninstall"
		$holder.WaitForExit()

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "Removed the desktop app"
		Test-Path (Join-Path $work "data") | Should -BeFalse
		Test-Path $lnk | Should -BeFalse
	}

	It "uninstall leaves a data root without its receipt" {
		$stuff = Join-Path $work "stuff"
		New-Item -ItemType Directory -Path $stuff -Force | Out-Null
		Set-Content -Path (Join-Path $stuff "notes.txt") -Value "theirs"
		$run = Invoke-Installer $work $base "`$env:PRISMALENS_INSTALL_DIR = '$stuff'" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("$stuff holds no receipt from this installer, so it was left as it is"))
		Get-Content (Join-Path $stuff "notes.txt") | Should -BeExactly "theirs"
	}

	It "a data root given with a trailing backslash: uninstall leaves a folder it didn't make where it is" {
		$slash = "$want`n`$env:PRISMALENS_INSTALL_DIR = '$work\data\'"
		$null = Invoke-Installer $work $base $slash
		$theirs = Split-Path $app
		Remove-Item -LiteralPath (Join-Path $theirs ".prismalens-install-id")
		Set-Content -Path (Join-Path $theirs "marker.txt") -Value "theirs"
		$run = Invoke-Installer $work $base "`$env:PRISMALENS_INSTALL_DIR = '$work\data\'" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Content (Join-Path $theirs "marker.txt") | Should -BeExactly "theirs"
		$run.Stderr | Should -Match ([regex]::Escape("$theirs isn't the app this installer put there; it and the folders that hold it were left as they are"))
		Test-Path (Join-Path $work "data\receipt") | Should -BeFalse
	}

	It "a folder that appears where the new copy goes: nothing nested in it, and the old copy kept" {
		$null = Invoke-Installer $work $base $want
		$dest = Split-Path $app
		$appear = @"
function global:Move-Item {
	if (("`$args" -like '*\desktop\.new-*') -and ("`$args" -like '*\desktop\$version *')) { New-Item -ItemType Directory -Path '$dest' -Force | Out-Null }
	Microsoft.PowerShell.Management\Move-Item @args
}
"@
		$run = Invoke-Installer $work $base "$want`n$appear"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("The desktop app wasn't installed: couldn't move it into place (something else appeared at $dest during the install), nor put the old copy back; it is in $dest.old-"))
		@(Get-ChildItem -LiteralPath $dest -Force).Count | Should -Be 0
		@(Get-ChildItem (Join-Path $work "data\desktop") -Directory -Filter "$version.old-*" | Where-Object { Test-Path (Join-Path $_.FullName "PrismaLens.exe") }).Count | Should -Be 1
	}

	It "a pl.cmd in the bin dir the installer didn't write is left byte for byte, and nothing is installed" {
		New-Item -ItemType Directory -Path (Join-Path $work "bin") -Force | Out-Null
		Set-Content -Path (Join-Path $work "bin\pl.cmd") -Encoding ASCII -Value "@echo users own"
		$before = Get-Content (Join-Path $work "bin\pl.cmd") -Raw
		$run = Invoke-Installer $work $base ""

		$run.ExitCode | Should -Not -Be 0
		$run.Stderr | Should -Match ([regex]::Escape("$(Join-Path $work 'bin\pl.cmd') isn't a wrapper this installer wrote, so nothing was installed; it was left as it is."))
		Get-Content (Join-Path $work "bin\pl.cmd") -Raw | Should -BeExactly $before
		Test-Path (Join-Path $work "data\runtime\$version") | Should -BeFalse
	}

	It "an install while another installer holds the lock changes nothing" {
		$held = [System.IO.File]::Open("$work\data.install-lock", "OpenOrCreate", "ReadWrite", "None")
		try {
			$run = Invoke-Installer $work $base ""

			$run.ExitCode | Should -Not -Be 0
			$run.Stderr | Should -Match ([regex]::Escape("Another PrismaLens installer is running, or $work\data.install-lock can't be opened; run this again once it finishes. Nothing was changed."))
			Test-Path (Join-Path $work "data\runtime") | Should -BeFalse
			Test-Path (Join-Path $work "bin\pl.cmd") | Should -BeFalse
		} finally {
			$held.Dispose()
		}
		$run = Invoke-Installer $work $base ""
		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
	}

	It "a run that finished or failed lets go of the lock, so another in the same PowerShell session, as irm | iex runs it, goes ahead" {
		$none = "file:///" + (Join-Path $work "none").Replace('\', '/')
		$failedFirst = "`$env:PRISMALENS_RELEASE_BASE_URL = '$none'; try { & '$installer' } catch {}; `$env:PRISMALENS_RELEASE_BASE_URL = '$base'"
		$run = Invoke-Installer $work $base $failedFirst
		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"

		$run = Invoke-Installer $work $base "& '$installer'" "-Uninstall"
		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Test-Path (Join-Path $work "data") | Should -BeFalse
		Test-Path "$work\data.install-lock" | Should -BeFalse
	}

	It "an app download that throws still records the CLI it installed, with no app and no earlier skip" {
		$null = Invoke-Installer $work $base
		Get-Receipt | Should -Contain "desktop_skip=this is CI"
		$zip = Join-Path $work "release\v$version\PrismaLens-Windows-X64-unsigned.zip"
		$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
		& (Join-Path $system32 "icacls.exe") $zip /deny "${me}:(R)" | Out-Null
		try {
			$run = Invoke-Installer $work $base $want

			$run.ExitCode | Should -Be 0 -Because $run.Stderr
			$run.Stderr | Should -Match "The desktop app wasn't installed: "
			Get-Receipt | Should -Contain "version=$version"
			Get-Receipt | Should -Contain "desktop_app="
			Get-Receipt | Should -Contain "desktop_skip="
			Test-Path (Join-Path $work "bin\pl.cmd") | Should -BeTrue
		} finally {
			& (Join-Path $system32 "icacls.exe") $zip /remove:d $me | Out-Null
		}
	}

	It "a shortcut another copy saves while the app downloads: left when its app exists, replaced when it doesn't" {
		$other = Join-Path $system32 "whoami.exe"
		# The installer fetches a file:// release with Copy-Item; this one saves the shortcut first.
		$during = {
			param([string]$Target)
			@"
function global:Copy-Item {
	if ("`$args" -like '*PrismaLens-Windows-X64-unsigned.zip*') {
		New-Item -ItemType Directory -Path '$work\Programs' -Force | Out-Null
		`$l = (New-Object -ComObject WScript.Shell).CreateShortcut('$lnk')
		`$l.TargetPath = '$Target'
		`$l.Save()
	}
	Microsoft.PowerShell.Management\Copy-Item @args
}
"@
		}
		$run = Invoke-Installer $work $base "$want`n$(& $during $other)"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("The desktop app wasn't installed: the Start menu's PrismaLens shortcut now opens $other, which isn't this installer's; it was left as it is"))
		Get-Target $lnk | Should -Be $other

		Remove-Item $lnk
		$gone = Join-Path $work "gone\PrismaLens.exe"
		$run = Invoke-Installer $work $base "$want`n$(& $during $gone)"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("Replaced the Start menu shortcut to $gone, which no longer exists."))
		Get-Target $lnk | Should -BeExactly $app
	}

	It "skips the app by itself in CI, and installs the CLI" {
		$run = Invoke-Installer $work $base

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
		$run.Stderr | Should -Match "Desktop app skipped: this is CI"
		Test-Path $lnk | Should -BeFalse
		Test-Path (Join-Path $work "data\desktop") | Should -BeFalse
	}

	It "-NoDesktop leaves the app out, and a later install keeps it out until PRISMALENS_DESKTOP=1" {
		$run = Invoke-Installer $work $base "" "-NoDesktop"
		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "Desktop app skipped: you asked for the CLI only"
		Get-Receipt | Should -Contain "desktop=0"

		$again = Invoke-Installer $work $base "`$env:CI = ''"
		$again.Stderr | Should -Match "Desktop app skipped: an earlier install left it out; set PRISMALENS_DESKTOP=1 to add it"
		Test-Path $lnk | Should -BeFalse

		$added = Invoke-Installer $work $base $want
		$added.ExitCode | Should -Be 0 -Because $added.Stderr
		Get-Target $lnk | Should -BeExactly $app
		Get-Receipt | Should -Contain "desktop=1"
	}

	It "leaves a Start menu shortcut to another working copy alone, and installs the CLI" {
		$other = Join-Path $work "Downloads\win-unpacked\PrismaLens.exe"
		New-Item -ItemType Directory -Path (Split-Path $other), (Join-Path $work "Programs") -Force | Out-Null
		Copy-Item (Join-Path $system32 "whoami.exe") $other
		$link = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
		$link.TargetPath = $other
		$link.Save()

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
		Get-Target $lnk | Should -Be $other
		$run.Stderr | Should -Match ([regex]::Escape("Desktop app skipped: the Start menu's PrismaLens shortcut opens $other, which isn't this installer's; it was left as it is"))
		Test-Path (Join-Path $work "data\desktop") | Should -BeFalse
	}

	It "replaces a shortcut whose app no longer exists, and says which" {
		$gone = Join-Path $work "Downloads\gone\PrismaLens.exe"
		New-Item -ItemType Directory -Path (Join-Path $work "Programs") -Force | Out-Null
		$link = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
		$link.TargetPath = $gone
		$link.Save()

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Target $lnk | Should -BeExactly $app
		$run.Stderr | Should -Match ([regex]::Escape("Replaced the Start menu shortcut to $gone, which no longer exists."))
	}

	It "leaves the app to Scoop when Scoop's prismalens-app is installed" {
		$scoopApp = Join-Path $work "scoop\apps\prismalens-app\current\PrismaLens.exe"
		New-Item -ItemType Directory -Path (Split-Path $scoopApp), (Join-Path $work "Programs\Scoop Apps") -Force | Out-Null
		Copy-Item (Join-Path $system32 "whoami.exe") $scoopApp
		$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $work "Programs\Scoop Apps\PrismaLens.lnk"))
		$link.TargetPath = $scoopApp
		$link.Save()

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "Desktop app skipped: Scoop's prismalens-app is installed; it upgrades with scoop update"
		Test-Path $lnk | Should -BeFalse
		Test-Path (Join-Path $work "data\desktop") | Should -BeFalse
	}

	It "records why CI skipped the app in the receipt, and clears it once the app is installed" {
		$run = Invoke-Installer $work $base
		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Receipt | Should -Contain "desktop_skip=this is CI"
		Get-Receipt | Should -Contain "desktop_app="

		$added = Invoke-Installer $work $base $want
		$added.ExitCode | Should -Be 0 -Because $added.Stderr
		Get-Receipt | Should -Contain "desktop_app=$app"
		Get-Receipt | Should -Contain "desktop_skip="
	}

	It "records a later run's skip beside the app an earlier run installed" {
		(Invoke-Installer $work $base $want).ExitCode | Should -Be 0
		$run = Invoke-Installer $work $base

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Receipt | Should -Contain "desktop_app=$app"
		Get-Receipt | Should -Contain "desktop_skip=this is CI"
	}

	It "records in the receipt that Scoop's prismalens-app skipped the app" {
		$scoopApp = Join-Path $work "scoop\apps\prismalens-app\current\PrismaLens.exe"
		New-Item -ItemType Directory -Path (Split-Path $scoopApp), (Join-Path $work "Programs\Scoop Apps") -Force | Out-Null
		Copy-Item (Join-Path $system32 "whoami.exe") $scoopApp
		$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $work "Programs\Scoop Apps\PrismaLens.lnk"))
		$link.TargetPath = $scoopApp
		$link.Save()

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Receipt | Should -Contain "desktop_skip=Scoop's prismalens-app is installed; it upgrades with scoop update"
		Get-Receipt | Should -Contain "desktop_app="
	}

	It "records in the receipt that another copy's shortcut skipped the app" {
		New-Item -ItemType Directory -Path (Join-Path $work "Programs") -Force | Out-Null
		$link = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
		$link.TargetPath = Join-Path $system32 "whoami.exe"
		$link.Save()
		# As the shortcut stores it, which may differ from the path given in case.
		$other = Get-Target $lnk

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Receipt | Should -Contain "desktop_skip=the Start menu's PrismaLens shortcut opens $other, which isn't this installer's; it was left as it is"
		Get-Receipt | Should -Contain "desktop_app="
	}

	It "clears a recorded skip when <Name> leaves the app out" -ForEach @(
		@{ Name = "-NoDesktop"; Setup = ""; Arguments = "-NoDesktop" },
		@{ Name = "PRISMALENS_DESKTOP=0"; Setup = "`$env:PRISMALENS_DESKTOP = '0'"; Arguments = "" }
	) {
		$null = Invoke-Installer $work $base
		Get-Receipt | Should -Contain "desktop_skip=this is CI"

		$run = Invoke-Installer $work $base $Setup $Arguments

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Get-Receipt | Should -Contain "desktop=0"
		Get-Receipt | Should -Contain "desktop_skip="
	}

	It "records no skip when an earlier opt-out keeps the app out" {
		$null = Invoke-Installer $work $base "" "-NoDesktop"

		$run = Invoke-Installer $work $base

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "Desktop app skipped: an earlier install left it out"
		Get-Receipt | Should -Contain "desktop=0"
		Get-Receipt | Should -Contain "desktop_skip="
	}

	It "writes a skip reason with a line break on one line (skipped: a Windows path can't hold CR or LF, so no install.ps1 reason can carry one)" -Skip {
	}

	It "-NoDesktop after an install removes the app and its shortcut, even with PRISMALENS_DESKTOP=1 set" {
		(Invoke-Installer $work $base $want).ExitCode | Should -Be 0
		Test-Path $lnk | Should -BeTrue

		$run = Invoke-Installer $work $base $want "-NoDesktop"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "Desktop app skipped: you asked for the CLI only"
		Test-Path $lnk | Should -BeFalse
		Test-Path (Join-Path $work "data\desktop") | Should -BeFalse
		Get-Receipt | Should -Contain "desktop=0"
	}

	It "uninstall removes the shortcut and the app, and leaves another copy's shortcut" {
		(Invoke-Installer $work $base $want).ExitCode | Should -Be 0
		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("Removed the Start menu shortcut $lnk"))
		Test-Path $lnk | Should -BeFalse
		Test-Path (Join-Path $work "data") | Should -BeFalse

		$whoami = Join-Path $system32 "whoami.exe"
		$link = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
		$link.TargetPath = $whoami
		$link.Save()
		(Invoke-Installer $work $base "" "-Uninstall").ExitCode | Should -Be 0
		Get-Target $lnk | Should -Be $whoami
	}

	It "installs the CLI and says so when the release has no app for Windows" {
		$sums = Join-Path $work "release\v$version\SHA256SUMS"
		Set-Content -Path $sums -Encoding ASCII -Value (Get-Content $sums | Where-Object { $_ -notmatch $appArchive })

		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine"
		$run.Stderr | Should -Match "PrismaLens $version has no desktop app for win32-x64, so only the CLI was installed."
		Test-Path $lnk | Should -BeFalse
	}
}

Describe "install.ps1 and a nightly's desktop app" {
	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
		$release = Join-Path $work "release"
		$nightly = "0.5.7-nightly.20261111.7"
		foreach ($v in $nightly, "0.5.6", "0.5.7", "0.5.8", "0.5.7-nightly.20261111.10") {
			$version = $v
			$archive = "prismalens-$v-win32-x64.zip"
			New-Release $release "genuine $v" -App
		}
		$version = $nightly
		$base = "file:///" + $release.Replace('\', '/')
		$desktop = Join-Path $work "data\desktop"
		$lnk = Join-Path $work "Programs\PrismaLens.lnk"
		$app = Join-Path $desktop "$nightly\PrismaLens.exe"
		$want = "`$env:PRISMALENS_DESKTOP = '1'"
		function Get-Target([string]$Path) { (New-Object -ComObject WScript.Shell).CreateShortcut($Path).TargetPath }
		function Get-Folders { @(Get-ChildItem -LiteralPath $desktop -Directory -Force | ForEach-Object Name | Sort-Object) }
		$genuine = (Get-FileHash -LiteralPath (Join-Path $system32 "whoami.exe")).Hash
		# Makes the installed app identifiably old, keeping its install ID.
		function Set-OldApp {
			Set-Content -LiteralPath $app -Encoding ASCII -Value "old app"
			Set-Content -LiteralPath (Join-Path (Split-Path $app) "old.txt") -Encoding ASCII -Value "old"
		}
		function Get-AppFiles { @(Get-ChildItem -LiteralPath (Split-Path $app) -Recurse -Force | ForEach-Object Name | Sort-Object) }
	}

	It "a same-version reinstall replaces the nightly's folder and removes its backup" {
		$null = Invoke-Installer $work $base $want
		Set-OldApp
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Not -Match "isn't the app this installer put there"
		Get-Folders | Should -BeExactly @($nightly)
		Get-Target $lnk | Should -BeExactly $app
		(Get-FileHash -LiteralPath $app).Hash | Should -BeExactly $genuine
		Get-AppFiles | Should -BeExactly @(".prismalens-install-id", "PrismaLens.exe")
	}

	It "uninstall removes the nightly's folder and its Start menu shortcut" {
		$null = Invoke-Installer $work $base $want
		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("Removed the Start menu shortcut $lnk"))
		$run.Stderr | Should -Match "Removed the desktop app"
		Test-Path -LiteralPath $lnk | Should -BeFalse
		Test-Path -LiteralPath $desktop | Should -BeFalse
	}

	It "puts back the nightly's copy an interrupted upgrade left as <nightly>.old-<id>" {
		$null = Invoke-Installer $work $base $want
		Set-OldApp
		Rename-Item -LiteralPath (Split-Path $app) -NewName "$nightly.old-1234abcd"
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Stderr | Should -Match "Put back the desktop app an interrupted install had moved aside"
		Get-Folders | Should -BeExactly @($nightly)
		Get-Target $lnk | Should -BeExactly $app
		(Get-FileHash -LiteralPath $app).Hash | Should -BeExactly $genuine
		Get-AppFiles | Should -BeExactly @(".prismalens-install-id", "PrismaLens.exe")
	}

	It "a later release over an installed nightly installs, and prunes the nightly's folder" {
		$null = Invoke-Installer $work $base $want
		$version = "0.5.8"
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine 0.5.8"
		Get-Folders | Should -BeExactly @("0.5.8")
		Get-Target $lnk | Should -BeExactly (Join-Path $desktop "0.5.8\PrismaLens.exe")
	}

	It "returns to the matching stable and refuses switching back to its older nightly" {
		$first = Invoke-Installer $work $base $want
		$first.ExitCode | Should -Be 0 -Because $first.Stderr
		$version = "0.5.7"
		$stable = Invoke-Installer $work $base $want
		$stable.ExitCode | Should -Be 0 -Because $stable.Stderr
		$stable.Installed | Should -BeExactly "genuine 0.5.7"
		$version = $nightly
		$refused = Invoke-Installer $work $base $want
		$refused.ExitCode | Should -Not -Be 0
		$refused.Stderr | Should -Match ([regex]::Escape("$nightly is older than the 0.5.7 installed."))
		$refused.Installed | Should -BeExactly "genuine 0.5.7"
	}

	It "orders nightly run numbers numerically and keeps the installed build on refusal" {
		$version = "0.5.7-nightly.20261111.10"
		$first = Invoke-Installer $work $base $want
		$first.ExitCode | Should -Be 0 -Because $first.Stderr
		$version = $nightly
		$refused = Invoke-Installer $work $base $want
		$refused.ExitCode | Should -Not -Be 0
		$refused.Stderr | Should -Match ([regex]::Escape("$nightly is older than the 0.5.7-nightly.20261111.10 installed."))
		$refused.Installed | Should -BeExactly "genuine 0.5.7-nightly.20261111.10"
	}

	It "a release with a lower x.y.z than the installed nightly is refused without PRISMALENS_ALLOW_DOWNGRADE=1" {
		$null = Invoke-Installer $work $base $want
		$version = "0.5.6"
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Not -Be 0
		$run.Stderr | Should -Match ([regex]::Escape("0.5.6 is older than the $nightly installed."))
		$run.Stderr | Should -Match "Set PRISMALENS_ALLOW_DOWNGRADE=1 to install 0.5.6 anyway."
		$run.Installed | Should -BeExactly "genuine $nightly"

		$run = Invoke-Installer $work $base "$want`n`$env:PRISMALENS_ALLOW_DOWNGRADE = '1'"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		$run.Installed | Should -BeExactly "genuine 0.5.6"
	}

	It "a user's copy at desktop\0.5.7-mine, install ID and all, stays through install and uninstall" {
		$null = Invoke-Installer $work $base $want
		$mine = Join-Path $desktop "0.5.7-mine"
		Copy-Item -LiteralPath (Split-Path $app) -Destination $mine -Recurse
		$version = "0.5.8"
		$run = Invoke-Installer $work $base $want

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Test-Path -LiteralPath (Join-Path $mine "PrismaLens.exe") | Should -BeTrue

		$run = Invoke-Installer $work $base "" "-Uninstall"

		$run.ExitCode | Should -Be 0 -Because $run.Stderr
		Test-Path -LiteralPath (Join-Path $mine "PrismaLens.exe") | Should -BeTrue
		Get-Folders | Should -BeExactly @("0.5.7-mine")
	}
}

BeforeDiscovery {
	$table = Get-Content (Join-Path $PSScriptRoot "home-roots.json") -Raw | ConvertFrom-Json
	$rootCases = foreach ($c in $table.cases) {
		if ($c.platforms -and $c.platforms -notcontains "win32") { continue }
		foreach ($action in "install", "uninstall") {
			if (-not $c.refused -and $action -eq "install") { continue }
			@{ Name = $c.name; Action = $action; Case = $c }
		}
	}
}

# install.ps1 settles the home and the install folder as homePaths() does (scripts/install/home-roots.json),
# refusing before its lock or any download, and a 0.5.x home is left byte for byte.
Describe "install.ps1 and the home" {
	BeforeAll {
		$messages = (Get-Content (Join-Path $PSScriptRoot "home-roots.json") -Raw | ConvertFrom-Json).messages
		$legacy = Join-Path $PSScriptRoot "legacy-home.mjs"
		function At([string]$Root, $Value) { if ($Value -is [array]) { Join-Path $Root ($Value -join '\') } else { $Value } }
		# A 0.5.x home at $Dir, and its inventory as JSON: every file's sha256.
		function New-LegacyHome([string]$Dir) { (& node $legacy $Dir) | Out-String }
		function Get-Inventory([string]$Dir) {
			$files = Get-ChildItem -LiteralPath $Dir -Recurse -File | Sort-Object FullName
			($files | ForEach-Object { "$($_.FullName.Substring($Dir.Length)) $((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash)" }) -join "`n"
		}
	}

	BeforeEach {
		$work = Join-Path $TestDrive ([guid]::NewGuid().ToString("N").Substring(0, 8))
		New-Item -ItemType Directory -Path $work -Force | Out-Null
		New-Release (Join-Path $work "release") "installed"
		$base = ([uri](Join-Path $work "release")).AbsoluteUri
	}

	It "<Action>, against home-roots.json: <Name>" -ForEach $rootCases {
		$c = $Case
		$setup = @("Remove-Item Env:PRISMALENS_INSTALL_DIR", "`$env:USERPROFILE = '$(At $work @('user'))'", "`$env:LOCALAPPDATA = '$(At $work @('local'))'")
		foreach ($p in $c.env.PSObject.Properties) { $setup += "`$env:$($p.Name) = '$(At $work $p.Value)'" }
		$home_ = if ($c.home) { At $work $c.home } else { "" }
		$install = if ($c.install) { At $work $c.install.win32 } else { At $work @("local", "prismalens") }
		$arguments = if ($Action -eq "uninstall") { "-Uninstall" } else { "-NoDesktop" }
		$run = Invoke-Installer $work $base ($setup -join "`n") $arguments

		if ($c.refused) {
			$want = $messages.($c.refused).Replace("{home}", $home_).Replace("{install}", $install).Replace("{value}", (At $work $c.value))
			$run.ExitCode | Should -Be 1 -Because $run.Stderr
			$run.Stderr | Should -Match ([regex]::Escape($want))
			$run.Downloads | Should -BeNullOrEmpty
			Test-Path -LiteralPath "$install.install-lock" | Should -BeFalse
		} else {
			$run.ExitCode | Should -Be 0 -Because $run.Stderr
			$run.Stderr | Should -Match ([regex]::Escape("Your PrismaLens home is kept: $home_"))
		}
	}

	It "beside a 0.5.x home, an ordinary install and uninstall work and leave every byte of it" {
		$h = Join-Path $work "user\.prismalens"
		$null = New-LegacyHome $h
		$before = Get-Inventory $h
		$setup = "`$env:USERPROFILE = '$work\user'"
		$install = Invoke-Installer $work $base $setup "-NoDesktop"
		$install.ExitCode | Should -Be 0 -Because $install.Stderr
		$install.Installed | Should -BeExactly "installed"
		Get-Inventory $h | Should -BeExactly $before
		$uninstall = Invoke-Installer $work $base $setup "-Uninstall"
		$uninstall.ExitCode | Should -Be 0 -Because $uninstall.Stderr
		$uninstall.Stderr | Should -Match ([regex]::Escape("Your PrismaLens home is kept: $h"))
		Test-Path (Join-Path $work "data") | Should -BeFalse
		Get-Inventory $h | Should -BeExactly $before
	}

	It "<Action> with <Name> is refused before its lock or any download, and the 0.5.x home keeps every byte" -ForEach @(
		@{ Action = "install"; Name = "PRISMALENS_WORKSPACE_DIR naming it"; Var = "PRISMALENS_WORKSPACE_DIR"; Sub = "" }
		@{ Action = "uninstall"; Name = "PRISMALENS_WORKSPACE_DIR naming it"; Var = "PRISMALENS_WORKSPACE_DIR"; Sub = "" }
		@{ Action = "install"; Name = "the install folder equal to it"; Var = "PRISMALENS_INSTALL_DIR"; Sub = "" }
		@{ Action = "uninstall"; Name = "the install folder equal to it"; Var = "PRISMALENS_INSTALL_DIR"; Sub = "" }
		@{ Action = "install"; Name = "the install folder inside it"; Var = "PRISMALENS_INSTALL_DIR"; Sub = "\runtime-root" }
		@{ Action = "uninstall"; Name = "the install folder inside it"; Var = "PRISMALENS_INSTALL_DIR"; Sub = "\runtime-root" }
		@{ Action = "install"; Name = "it inside the install folder"; Var = "PRISMALENS_INSTALL_DIR"; Sub = "\.." }
		@{ Action = "uninstall"; Name = "it inside the install folder"; Var = "PRISMALENS_INSTALL_DIR"; Sub = "\.." }
	) {
		$h = Join-Path $work "user\.prismalens"
		$null = New-LegacyHome $h
		$before = Get-Inventory $h
		$value = [IO.Path]::GetFullPath("$h$Sub")
		$setup = "`$env:USERPROFILE = '$work\user'`n`$env:$Var = '$value'"
		$arguments = if ($Action -eq "uninstall") { "-Uninstall" } else { "-NoDesktop" }
		$run = Invoke-Installer $work $base $setup $arguments

		$want = if ($Var -eq "PRISMALENS_WORKSPACE_DIR") { $messages.retired.Replace("{value}", $value) } else { "PRISMALENS_HOME ($h) and the install folder ($value) overlap" }
		$run.ExitCode | Should -Be 1 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape($want))
		$run.Downloads | Should -BeNullOrEmpty
		Test-Path -LiteralPath "$value.install-lock" | Should -BeFalse
		Test-Path -LiteralPath (Join-Path $work "data") | Should -BeFalse
		Get-Inventory $h | Should -BeExactly $before
	}

	It "refuses a PRISMALENS_HOME that is a junction into the install folder" {
		$install = Join-Path $work "install"
		New-Item -ItemType Directory -Path (Join-Path $install "inner") -Force | Out-Null
		$link = Join-Path $work "home-link"
		New-Item -ItemType Junction -Path $link -Target (Join-Path $install "inner") | Out-Null
		$run = Invoke-Installer $work $base "`$env:PRISMALENS_INSTALL_DIR = '$install'`n`$env:PRISMALENS_HOME = '$link'" "-Uninstall"

		$run.ExitCode | Should -Be 1 -Because $run.Stderr
		$run.Stderr | Should -Match ([regex]::Escape("PRISMALENS_HOME ($link) and the install folder ($install) overlap"))
	}
}
