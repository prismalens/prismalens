// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	alive,
	controller,
	until,
} from "../../../scripts/lib/desktop-control.mjs";
import { resolveWindowsPowerShell } from "../../runtime/src/host/config/utils/windows-powershell.ts";
import { launchBaseline, processMemory } from "./launch-baseline.mjs";

const TRAY_SUFFIX = join("resources", "app.asar", "assets", "tray.png");
const APP_ID = "io.prismalens.desktop";

/** Makes a smoke launch send one native notification once `notification-go` exists. */
export const NOTIFICATION_ENV = { PRISMALENS_DESKTOP_SMOKE_BALLOON: "1" };

const ICON_PNG = fileURLToPath(new URL("../build/icon.png", import.meta.url));
// Mean channel difference (0-255) allowed for the .ico and HICON rescaling of the project icon.
const ICON_TOLERANCE = 12;
const ICON_DISTANCE = `
Add-Type -AssemblyName System.Drawing
function Get-IconDistance($a, $b) {
	$small = foreach ($image in $a, $b) {
		$s = New-Object Drawing.Bitmap 32, 32
		$g = [Drawing.Graphics]::FromImage($s)
		$g.Clear([Drawing.Color]::Gray)
		$g.InterpolationMode = 'HighQualityBicubic'
		$g.DrawImage($image, 0, 0, 32, 32)
		$g.Dispose()
		$s
	}
	$sum = 0
	foreach ($y in 0..31) { foreach ($x in 0..31) {
		$p = $small[0].GetPixel($x, $y); $q = $small[1].GetPixel($x, $y)
		$sum += [Math]::Abs($p.R - $q.R) + [Math]::Abs($p.G - $q.G) + [Math]::Abs($p.B - $q.B)
	} }
	$sum / 3072
}
`;
// The taskbar draws the window's big icon, else its class icon.
const WINDOW_ICON = `
Add-Type -Namespace PL -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result); [DllImport("user32.dll", EntryPoint = "GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr(IntPtr h, int index);'
$png = [Drawing.Image]::FromFile($env:PL_PNG)
$exe = Get-IconDistance ([Drawing.Icon]::ExtractAssociatedIcon($env:PL_EXE).ToBitmap()) $png
$main = $null
for ($i = 0; $i -lt 20 -and -not $main; $i++) {
	$main = Get-Process | Where-Object { $_.Path -eq $env:PL_EXE -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
	if (-not $main) { Start-Sleep -Milliseconds 500 }
}
$window = $null
if ($main) {
	$icon = [IntPtr]::Zero
	[void][PL.User32]::SendMessageTimeout($main.MainWindowHandle, 0x7F, [IntPtr]1, [IntPtr]::Zero, 2, 2000, [ref]$icon)
	if ($icon -eq [IntPtr]::Zero) { $icon = [PL.User32]::GetClassLongPtr($main.MainWindowHandle, -14) }
	if ($icon -ne [IntPtr]::Zero) { $window = Get-IconDistance ([Drawing.Icon]::FromHandle($icon).ToBitmap()) $png }
}
@{ exe = $exe; window = $window } | ConvertTo-Json -Compress
`;

function windowsProbe() {
	const ps = (script, env) =>
		execFileSync(
			resolveWindowsPowerShell(),
			["-NoProfile", "-NonInteractive", "-Command", script],
			{ encoding: "utf8", windowsHide: true, env: { ...process.env, ...env } },
		).trim();
	return {
		programs: () => ps("[Environment]::GetFolderPath('Programs')"),
		shortcut: (path) =>
			JSON.parse(
				ps(
					"$p = $env:PL_LNK; $t = (New-Object -ComObject WScript.Shell).CreateShortcut($p).TargetPath; $f = (New-Object -ComObject Shell.Application).Namespace((Split-Path $p)); $a = $f.ParseName((Split-Path $p -Leaf)).ExtendedProperty('System.AppUserModel.ID'); @{ target = $t; aumid = $a } | ConvertTo-Json -Compress",
					{ PL_LNK: path },
				),
			),
		localServers: () =>
			JSON.parse(
				ps(
					"$r = 'HKCU:\\Software\\Classes\\CLSID'; $o = @(); if (Test-Path $r) { $o = @(Get-ChildItem $r | ForEach-Object { $s = Join-Path $_.PSPath 'LocalServer32'; if (Test-Path -LiteralPath $s) { @{ key = $_.PSChildName; command = [string](Get-Item -LiteralPath $s).GetValue('') } } }) }; ConvertTo-Json -Compress -InputObject $o",
				),
			),
		icons: (exe) =>
			JSON.parse(
				ps(ICON_DISTANCE + WINDOW_ICON, { PL_EXE: exe, PL_PNG: ICON_PNG }),
			),
	};
}

const canonical = (path) =>
	(existsSync(path) ? realpathSync.native(path) : path).toLowerCase();

// Names and content hashes only: other apps' entries are compared, never printed.
function tree(root) {
	const entries = new Map();
	for (const entry of readdirSync(root, {
		recursive: true,
		withFileTypes: true,
	})) {
		const path = join(entry.parentPath, entry.name);
		entries.set(
			relative(root, path).replaceAll("\\", "/"),
			entry.isDirectory()
				? "folder"
				: createHash("sha256").update(readFileSync(path)).digest("hex"),
		);
	}
	return entries;
}

const changes = (from, to) =>
	[...new Set([...from.keys(), ...to.keys()])]
		.filter((name) => from.get(name) !== to.get(name))
		.map((name) => ({
			name,
			how: !from.has(name) ? "added" : !to.has(name) ? "removed" : "rewritten",
		}));

const listed = (list) =>
	list.map(({ name, how }) => `${how} ${name}`).join(", ") || "none";

/**
 * Proves a native notification writes nothing to the Start menu and registers no COM server (#1487).
 * Create it before the launch, `await send()` after it, `verify()` once the app has quit.
 * `launcher` is this install's shortcut; `setup` names what startup may write before the app is ready.
 */
export function notificationProof({
	check,
	workspace,
	exePath,
	launcher,
	setup = [],
	probe = windowsProbe(),
	readyMs = 150_000,
	shownMs = 30_000,
}) {
	const marker = (name) => join(workspace, `notification-${name}`);
	for (const name of ["ready", "go", "shown"])
		rmSync(marker(name), { force: true });
	const programs = probe.programs();
	const baseline = { files: tree(programs), servers: probe.localServers() };
	let ready;
	const checkShortcut = (stage) => {
		const present = existsSync(launcher);
		check(present, `${stage}: the launcher is at ${launcher}`);
		if (!present) return;
		const { target, aumid } = probe.shortcut(launcher);
		check(
			!!target && canonical(target) === canonical(exePath),
			`${stage}: ${launcher} opens ${exePath} (${target})`,
		);
		check(
			aumid === APP_ID,
			`${stage}: its AppUserModelID is ${APP_ID} (${aumid})`,
		);
	};
	const appeared = async (read, ms) => {
		try {
			return await until(read, "the notification marker", ms);
		} catch {
			return false;
		}
	};
	const shown = () =>
		existsSync(marker("shown")) ? readFileSync(marker("shown"), "utf8") : null;

	return {
		async send() {
			const isReady = await appeared(
				() => existsSync(marker("ready")),
				readyMs,
			);
			check(isReady, "the app wrote notification-ready");
			if (!isReady) return;
			ready = tree(programs);
			const early = changes(baseline.files, ready).filter(
				({ name }) => !setup.includes(name),
			);
			check(
				early.length === 0,
				`startup changed no other Start menu entry (${listed(early)})`,
			);
			checkShortcut("before the notification");
			const far = probe.icons(canonical(exePath));
			for (const [name, key] of [
				["installed exe", "exe"],
				["main window's taskbar", "window"],
			])
				check(
					far[key] !== null && far[key] <= ICON_TOLERANCE,
					`the ${name} icon matches build/icon.png (difference ${far[key]}, at most ${ICON_TOLERANCE})`,
				);
			writeFileSync(marker("go"), "");
			// Asserted last in verify(): a check that exits must not hide what was written.
			await appeared(() => shown() === "balloon-show", shownMs);
		},
		verify() {
			const during = changes(ready ?? baseline.files, tree(programs));
			check(
				during.length === 0,
				`the notification wrote nothing to ${programs} (${listed(during)})`,
			);
			checkShortcut("after the notification");
			const exe = canonical(exePath);
			const own = (servers) =>
				servers
					.filter(({ command }) => {
						const match = /^\s*"([^"]+)"|^\s*(.+?\.exe)/i.exec(command ?? "");
						const path = match?.[1] ?? match?.[2];
						return !!path && canonical(path) === exe;
					})
					.map(({ key }) => key);
			const had = new Set(own(baseline.servers));
			const added = own(probe.localServers()).filter((key) => !had.has(key));
			check(
				added.length === 0,
				`no new COM LocalServer32 points at ${exePath} (${added.join(", ") || "none"})`,
			);
			check(
				shown() === "balloon-show",
				`notification-shown is balloon-show (${JSON.stringify(shown())})`,
			);
		},
	};
}

/**
 * Verifies the Windows tray-smoke.json evidence written by Electron before the smoke PNG.
 * Resolves 8.3 short names on the installed executable directory without touching asar inner paths.
 */
export function checkTraySmoke({ check, workspace, exePath }) {
	const trayFile = join(workspace, "tray-smoke.json");
	const exists = existsSync(trayFile);
	check(exists, `tray-smoke.json exists at ${trayFile}`);
	if (!exists) return;

	const raw = readFileSync(trayFile, "utf8");
	console.log(`tray-smoke.json: ${raw.trim()}`);

	let data;
	try {
		data = JSON.parse(raw);
	} catch (err) {
		check(false, `tray-smoke.json is valid JSON (${err.message})`);
		return;
	}
	const isObj =
		data !== null && typeof data === "object" && !Array.isArray(data);
	check(isObj, "tray-smoke.json is a JSON object");
	if (!isObj) return;

	check(data.ready === true, `tray ready is true (${data.ready})`);
	check(data.created === true, `tray created is true (${data.created})`);
	check(data.empty === false, `tray empty is false (${data.empty})`);
	check(
		data.size?.width === 16 && data.size?.height === 16,
		`tray size is 16x16 (${data.size?.width}x${data.size?.height})`,
	);
	check(
		data.assets?.["tray.png"] === true && data.assets?.["tray@2x.png"] === true,
		`tray assets tray.png & tray@2x.png are true (${JSON.stringify(data.assets)})`,
	);

	const boundsOk =
		data.bounds !== null &&
		typeof data.bounds === "object" &&
		!Array.isArray(data.bounds) &&
		["x", "y", "width", "height"].every(
			(k) =>
				typeof data.bounds[k] === "number" && Number.isFinite(data.bounds[k]),
		);
	check(
		boundsOk,
		`tray bounds has numeric x,y,width,height (${JSON.stringify(data.bounds)})`,
	);

	const expectedDir = realpathSync.native(
		dirname(realpathSync.native(exePath)),
	);
	const expectedPath = join(expectedDir, TRAY_SUFFIX);
	let pathMatches = false;
	if (
		typeof data.path === "string" &&
		data.path.toLowerCase().endsWith(`\\${TRAY_SUFFIX.toLowerCase()}`)
	) {
		const prefix = data.path.slice(
			0,
			data.path.length - TRAY_SUFFIX.length - 1,
		);
		if (existsSync(prefix)) {
			pathMatches =
				realpathSync.native(prefix).toLowerCase() === expectedDir.toLowerCase();
		}
	}
	check(pathMatches, `tray path matches ${expectedPath} (got ${data.path})`);
}

function restored(actual, saved) {
	assert.equal(actual.x, saved.x);
	assert.equal(actual.y, saved.y);
	// Windows frame rounding at fractional scale: one rounding of the first saved size.
	const tolerance = process.platform === "win32" ? 3 : 0;
	for (const key of ["width", "height"]) {
		assert.ok(
			Math.abs(actual[key] - saved[key]) <= tolerance,
			`${key}: saved ${saved[key]}, restored ${actual[key]}`,
		);
	}
}

export async function smokeLifecycle(executable, workspace) {
	const dir = mkdtempSync(join(tmpdir(), "pl-lifecycle-"));
	const control = controller(dir);
	const lock = join(workspace, "run", "prismalens.lock");
	const profile = join(workspace, "desktop");
	const file = join(profile, "window-state.json");
	const stored = () => JSON.parse(readFileSync(file, "utf8"));
	const launch = () =>
		spawn(executable, [], {
			env: {
				...process.env,
				PRISMALENS_HOME: workspace,
				PRISMALENS_TELEMETRY: "off",
				PRISMALENS_UPDATE_CHECK: "off",
				ELECTRON_RUN_AS_NODE: undefined,
				PRISMALENS_DESKTOP_SMOKE_CONTROL: dir,
			},
			stdio: "inherit",
		});
	const state = () => control.call({ op: "window-state" });
	const poll = (pid, what) =>
		control.event(
			(event) =>
				event.pid === pid && event.kind === "tick" && event.status === 200,
			what,
			35_000,
			control.events().length,
		);
	const visible = () =>
		until(
			async () => {
				const current = await state();
				return current.visible && current.windows === 1 && current;
			},
			"one visible main window",
			30_000,
		);
	const start = async () => {
		const child = launch();
		await control.event(
			(event) => event.pid === child.pid && event.kind === "ready",
			"desktop ready",
			120_000,
		);
		const current = await visible();
		assert.equal(realpathSync(current.profile), realpathSync(profile));
		assert.ok(current.tray && current.backend && alive(current.backend));
		assert.ok(existsSync(lock));
		return { child, ...current };
	};
	const quit = async ({ child, backend }) => {
		control.send({ op: "quit" });
		await until(
			() => child.exitCode !== null && !alive(backend) && !existsSync(lock),
			"Quit to stop the shell and backend and release the lock",
			45_000,
		);
		assert.equal(child.exitCode, 0);
	};
	try {
		const startedAt = Date.now();
		const first = await start();
		const pid = first.child.pid;
		const login = control
			.events()
			.find((event) => event.pid === pid && event.kind === "login-item");
		assert.equal(login?.available, process.platform !== "linux");
		console.log("Start at login available:", login.available);
		await control.event(
			(event) =>
				event.pid === pid && event.kind === "tick" && event.status === 200,
			"first database-backed tray response",
			35_000,
		);
		const idleStart = performance.now();
		await wait(60_001);
		const idleMs = Math.round(performance.now() - idleStart);
		const memory = processMemory(pid);
		const boot = JSON.parse(
			readFileSync(join(dir, `boot-${first.backend}.json`), "utf8"),
		);
		await control.call({ op: "open-settings" });
		await until(
			async () => {
				const url = await control.call({ op: "url" });
				return (
					url &&
					new URL(url).pathname.startsWith("/settings") &&
					/Appearance/.test(await control.call({ op: "text" }))
				);
			},
			"Settings to render",
			30_000,
		);
		await control.call({ op: "resize-window" });
		const resized = await visible();
		assert.notDeepEqual(resized.bounds, first.bounds);
		await control.call({ op: "close-window" });
		await until(
			async () => (await state()).windows === 0,
			"Close to remove the window",
			15_000,
		);
		const closed = await state();
		const persistedBounds = () => {
			const { x, y, width, height } = stored();
			return { x, y, width, height };
		};
		const persisted = persistedBounds();
		assert.deepEqual(persisted, resized.bounds);
		assert.equal(closed.backend, first.backend);
		assert.equal(closed.tray, true);
		await poll(first.child.pid, "tray poll after Close");
		const duplicate = launch();
		await until(() => duplicate.exitCode !== null, "duplicate to exit", 30_000);
		assert.equal(duplicate.exitCode, 0);
		const reopened = await visible();
		assert.equal(first.child.exitCode, null);
		assert.equal(reopened.backend, first.backend);
		restored(reopened.bounds, resized.bounds);
		console.log(
			`Close kept tray and backend ${first.backend}; duplicate reopened one window in ${first.child.pid}`,
		);
		await poll(first.child.pid, "tray poll after duplicate launch");
		const quitStart = performance.now();
		await quit(first);
		const baseline = launchBaseline({
			pid,
			backend: first.backend,
			startedAt,
			events: control.events(),
			boot,
			memory,
			idleMs,
			shutdownMs: performance.now() - quitStart,
		});
		console.log("Packaged launch baseline", baseline);
		if (process.env.GITHUB_STEP_SUMMARY)
			appendFileSync(
				process.env.GITHUB_STEP_SUMMARY,
				`### Packaged launch baseline (fresh workspace, RSS and ${baseline.privateMetric} in bytes)\n\n    ${JSON.stringify(baseline)}\n\n`,
			);
		const saved = stored();
		if (process.platform === "win32")
			assert.deepEqual(persistedBounds(), persisted);
		const next = await start();
		assert.deepEqual(next.bounds, reopened.bounds);
		await poll(next.child.pid, "tray poll after restart");
		await quit(next);
		writeFileSync(file, JSON.stringify({ ...saved, x: 100_000, y: 100_000 }));
		const recovered = await start();
		await poll(recovered.child.pid, "tray poll after recovery");
		await quit(recovered);
		const display = stored().displayBounds;
		const overlaps = (start, size) =>
			Math.min(
				recovered.bounds[start] + recovered.bounds[size],
				display[start] + display[size],
			) > Math.max(recovered.bounds[start], display[start]);
		assert.ok(
			overlaps("x", "width") && overlaps("y", "height"),
			`recovered ${JSON.stringify(recovered.bounds)} misses display ${JSON.stringify(display)}`,
		);
		console.log(
			"Settings, profile, Quit and restored bounds verified",
			next.bounds,
		);
	} catch (error) {
		control.send({ op: "quit" });
		throw error;
	}
}
