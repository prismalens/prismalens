#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release journey on Windows: `irm | iex`, the Start menu shortcut, `-Uninstall`.
// The steps are journey.mjs; how to run it: docs/contributing/release-journey.md.
import { spawn } from "node:child_process";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
} from "node:fs";
import { join } from "node:path";
import { APP_PORT, DEBUG_PORT, ok, runJourney, sleep } from "./journey.mjs";
import { lsofOffHost, openedOffHost, parseReceipt } from "./lib.mjs";

// The whole run lives under the journey root: the installer, the app's user data and the shortcut.
// USERPROFILE stays the person's own, so the agent's sign-in is the real one.
const at = (ctx) => {
	const local = join(ctx.root, "localappdata");
	return {
		local,
		pl: join(local, "prismalens", "bin", "pl.cmd"),
		lnk: join(ctx.root, "start", "PrismaLens.lnk"),
	};
};

const ps = (ctx, script) =>
	ctx.run("powershell.exe", [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		script,
	]);
const lit = (text) => `'${text.replaceAll("'", "''")}'`;

/** `$PID` is excluded: this script's own command line holds the journey root, so the filter would match it. */
function stopAll(ctx) {
	ok(
		ps(
			ctx,
			`Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne ${process.pid} -and ($_.CommandLine -like ${lit(`*${ctx.root}*`)} -or $_.ExecutablePath -like ${lit(`*${ctx.root}*`)}) } | ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>$null | Out-Null }; exit 0`,
		),
		"stop the sandbox's processes",
	);
}

await runJourney({
	os: "Windows",
	id: "win32",
	installs: ["script"],

	preflight(ctx) {
		for (const dir of ["localappdata", "appdata", "start"])
			mkdirSync(join(ctx.root, dir), { recursive: true });
		ctx.env.LOCALAPPDATA = at(ctx).local;
		ctx.env.APPDATA = join(ctx.root, "appdata");
		ctx.env.PRISMALENS_SHORTCUT_DIR = join(ctx.root, "start");
	},

	install(ctx) {
		const { installer, version } = ctx.flags;
		const base = installer
			? `Get-Content -Raw -LiteralPath ${lit(installer)} | iex`
			: "irm https://prismalens.io/install.ps1 | iex";
		const r = ps(
			ctx,
			version ? `$env:PRISMALENS_VERSION=${lit(ctx.version)}; ${base}` : base,
		);
		ctx.save("install.txt", r.out);
		ok(r, "install.ps1");
		const { local, pl, lnk } = at(ctx);
		const receipt = parseReceipt(
			readFileSync(join(local, "prismalens", "receipt"), "utf8"),
		);
		if (receipt.version !== ctx.version)
			throw new Error(
				`receipt says ${receipt.version}, expected ${ctx.version}`,
			);
		for (const path of [pl, lnk])
			if (!existsSync(path)) throw new Error(`${path} is missing`);
		ctx.pl = pl;
		return `\`irm https://prismalens.io/install.ps1 | iex\`: receipt version=${receipt.version} desktop=${receipt.desktop} target=${receipt.target}`;
	},

	// The Start menu shortcut, with the one flag that lets the journey drive the window.
	launch(ctx) {
		ok(
			ps(
				ctx,
				`Start-Process -FilePath ${lit(at(ctx).lnk)} -ArgumentList '--remote-debugging-port=${DEBUG_PORT}'`,
			),
			"Start-Process on the shortcut",
		);
	},

	async quit(ctx) {
		stopAll(ctx);
		await sleep(3000);
	},

	serve(bin, args, env) {
		return spawn(`"${bin}" ${args.join(" ")}`, [], {
			env,
			shell: true,
			stdio: "ignore",
			windowsHide: true,
		});
	},

	stopServer(child, ctx) {
		ctx.run("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
	},

	/** Samples the backend's TCP connections while the import runs. */
	async watchNetwork(ctx) {
		const file = join(ctx.out, "import-connections.txt");
		const list =
			"Get-NetTCPConnection -OwningProcess $id -ErrorAction SilentlyContinue | Where-Object { $_.State -ne 'Listen' -and $_.RemotePort -ne 0 } | ForEach-Object { [Console]::Out.WriteLine(\"[$($_.LocalAddress)]:$($_.LocalPort)->[$($_.RemoteAddress)]:$($_.RemotePort)\") }";
		const fd = openSync(file, "w");
		// The file is the child's own stdout, so reading it never meets a write lock.
		const child = spawn(
			"powershell.exe",
			[
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`$id = (Get-NetTCPConnection -State Listen -LocalPort ${APP_PORT})[0].OwningProcess; ${list}; [Console]::Out.WriteLine('watching'); while ($true) { ${list}; Start-Sleep -Milliseconds 50 }`,
			],
			{ env: ctx.env, stdio: ["ignore", fd, "ignore"], windowsHide: true },
		);
		closeSync(fd);
		const read = () => readFileSync(file, "utf8");
		for (let i = 0; i < 60 && !read().includes("watching"); i++)
			await sleep(500);
		if (!read().includes("watching")) {
			child.kill();
			throw new Error("the connection sampler did not start");
		}
		return {
			method: "backend sockets sampled every ~50 ms",
			stop() {
				child.kill();
				const [before, during = ""] = read().split("watching");
				return {
					before: lsofOffHost(before),
					offHost: openedOffHost(before, during),
				};
			},
		};
	},

	uninstall(ctx) {
		const source = ctx.flags.installer
			? `Get-Content -Raw -LiteralPath ${lit(ctx.flags.installer)}`
			: "irm https://prismalens.io/install.ps1";
		const r = ps(ctx, `& ([scriptblock]::Create((${source}))) -Uninstall`);
		ctx.save("uninstall.txt", r.out);
		ok(r, "install.ps1 -Uninstall");
		const { local, pl, lnk } = at(ctx);
		for (const gone of [
			join(local, "prismalens", "runtime"),
			join(local, "prismalens", "desktop"),
			pl,
			lnk,
		])
			if (existsSync(gone)) throw new Error(`${gone} survived the uninstall`);
		return "`-Uninstall` removed the runtime, desktop app, pl wrappers and shortcut";
	},

	cleanup: stopAll,

	notes: () => [
		"Manual on Windows: the tray menu and its Quit, a Start menu search by name, SmartScreen on a browser-downloaded installer, the title bar's Close button (the journey closes the window from its page).",
	],
});
