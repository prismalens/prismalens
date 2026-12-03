#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release journey on Linux (x64): the `.deb` or the `install.sh` command.
// The steps are journey.mjs; how to run it: docs/contributing/release-journey.md.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	DEBUG_PORT,
	downloadAsset,
	LONG_MS,
	ok,
	runJourney,
	sleep,
} from "./journey.mjs";
import {
	apparmorFix,
	desktopExec,
	processEnded,
	straceOffHost,
} from "./lib.mjs";
import {
	backendPid,
	cleanupScript,
	dataRoot,
	installedReceipt,
	killUnder,
	refuseExisting,
	runInstaller,
	serve,
	stopServer,
	uninstallScript,
} from "./unix.mjs";

const DEB_DIR = "/opt/PrismaLens";
const DEB_ENTRY = "/usr/share/applications/prismalens.desktop";
const USER_ENTRY = join(
	homedir(),
	".local",
	"share",
	"applications",
	"prismalens.desktop",
);
const USER_APP = join(dataRoot, "desktop", "app");
const deb = (ctx) => ctx.flags.install === "deb";
const appDir = (ctx) => (deb(ctx) ? DEB_DIR : USER_APP);
const entryOf = (ctx) => (deb(ctx) ? DEB_ENTRY : USER_ENTRY);
let installed = false;

/** `timeout` runs as root too: this user cannot end a root command that hangs. */
const sudo = (ctx, ...args) =>
	ctx.run("sudo", ["timeout", "-k", "10", "540", ...args], {
		timeout: LONG_MS,
	});

function debInstalled(ctx) {
	// biome-ignore lint/suspicious/noTemplateCurlyInString: a dpkg-query format field
	const r = ctx.run("dpkg-query", ["-W", "-f=${Status}", "prismalens-app"]);
	// Exit 1 is dpkg's "no such package"; anything else says nothing about it.
	if (r.code !== 0 && r.code !== 1)
		throw new Error(`dpkg-query exited ${r.code}: ${r.out}`);
	return r.out.includes("install ok installed");
}

async function installDeb(ctx) {
	const name = `prismalens-app_${ctx.version}_amd64-unsigned.deb`;
	const file = await downloadAsset(ctx.version, name, ctx.dirs.downloads);
	installed = true;
	const r = sudo(ctx, "apt-get", "install", "-y", file);
	ctx.save("install.txt", r.out);
	ok(r, "apt-get install");
	if (!existsSync(join(DEB_DIR, "prismalens")) || !existsSync(DEB_ENTRY))
		throw new Error(`the package left no app in ${DEB_DIR} or no menu entry`);
	return `${name} matches SHA256SUMS; \`sudo apt-get install\` put the app in ${DEB_DIR} with its menu entry`;
}

function installScript(ctx) {
	installed = true;
	let r = runInstaller(ctx);
	let log = r.out;
	ok(r, "install.sh");
	// Ubuntu's AppArmor restriction: the installer skips the app and prints the one root command.
	const fix = apparmorFix(r.out);
	if (fix) {
		ok(
			ctx.run("bash", ["-c", fix], { timeout: LONG_MS }),
			"the printed AppArmor command",
		);
		r = runInstaller(ctx);
		log += `\n\n$ ${fix}\n\n${r.out}`;
		ok(r, "install.sh again");
	}
	ctx.save("install.txt", log);
	const receipt = installedReceipt(ctx);
	if (receipt.desktop !== "1" || !existsSync(USER_ENTRY))
		throw new Error(
			`the installer added no desktop app: desktop=${receipt.desktop} ${receipt.desktop_skip}`,
		);
	return `\`curl -fsSL https://prismalens.io/install.sh | sh\`${fix ? ", then the AppArmor command it printed and the installer again" : ""}: receipt version=${receipt.version} target=${receipt.target}`;
}

await runJourney({
	os: "Linux",
	id: "linux",
	installs: ["deb", "script"],

	preflight(ctx) {
		if (process.arch !== "x64")
			throw new Error("the desktop app ships for x64 only");
		if (!ctx.env.DISPLAY && !ctx.env.WAYLAND_DISPLAY)
			throw new Error("no display; on a headless machine run under xvfb-run");
		// Ubuntu's AppArmor refuses the downloaded test browser its sandbox; the app keeps its own.
		ctx.env.AGENT_BROWSER_ARGS = "--no-sandbox";
		if (debInstalled(ctx))
			throw new Error(
				"prismalens-app is installed; the journey needs it absent",
			);
		refuseExisting([USER_ENTRY, USER_APP]);
		if (ctx.run("bash", ["-c", "command -v strace"]).code !== 0)
			ok(sudo(ctx, "apt-get", "install", "-y", "strace"), "install strace");
	},

	install: (ctx) => (deb(ctx) ? installDeb(ctx) : installScript(ctx)),

	// The menu entry's own Exec line, with the one flag that lets the journey drive the window.
	launch(ctx) {
		const [program, ...args] = desktopExec(readFileSync(entryOf(ctx), "utf8"));
		if (!program) throw new Error(`${entryOf(ctx)} has no Exec line`);
		const fd = openSync(join(ctx.root, "app-stdio.log"), "a");
		spawn(program, [...args, `--remote-debugging-port=${DEBUG_PORT}`], {
			env: ctx.env,
			stdio: ["ignore", fd, fd],
			detached: true,
		}).unref();
		closeSync(fd);
	},

	quit: (ctx) => killUnder(ctx, `${appDir(ctx)}/`),
	serve,
	stopServer,

	/** Traces every connection the backend makes while the import runs. */
	async watchNetwork(ctx) {
		const file = join(ctx.out, "import-strace.txt");
		const pid = backendPid(ctx);
		const child = spawn(
			"sudo",
			[
				"timeout",
				"600",
				"strace",
				"-f",
				"-qq",
				"-e",
				"trace=connect,sendto,sendmsg,sendmmsg,execve",
				"-o",
				file,
				"-p",
				pid,
			],
			{ stdio: "ignore" },
		);
		const exited = new Promise((r) => child.once("exit", r));
		const traced = () =>
			!/^TracerPid:\s*0$/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
		for (let i = 0; i < 60 && !traced(); i++) await sleep(500);
		if (!traced()) throw new Error("strace did not attach to the backend");
		return {
			// Every call from here on is traced, so there is no window to start.
			mark() {},
			observes:
				"the backend's connect and send calls, TCP and UDP, traced with strace (programs it starts are not counted)",
			async stop() {
				// A tracer that is already gone did not see the whole import.
				const ended = processEnded(child);
				const pattern = `^strace .*-p ${pid}$`;
				const kill = sudo(ctx, "pkill", "-INT", "-f", pattern);
				const stopped = await Promise.race([
					exited.then(() => true),
					sleep(15_000).then(() => false),
				]);
				if (!stopped) {
					sudo(ctx, "pkill", "-KILL", "-f", pattern);
					throw new Error(`strace did not stop: pkill exited ${kill.code}`);
				}
				if (ended) throw new Error("strace ended before the import did");
				ok(sudo(ctx, "chmod", "644", file), "read the trace");
				const trace = readFileSync(file, "utf8");
				// Adding a project runs git, so a trace without one program start saw nothing.
				if (!trace.includes("execve("))
					throw new Error("the backend's trace is empty");
				return { before: [], offHost: straceOffHost(trace) };
			},
		};
	},

	uninstall(ctx) {
		if (deb(ctx)) {
			const r = sudo(ctx, "apt-get", "remove", "-y", "prismalens-app");
			ctx.save("uninstall.txt", r.out);
			ok(r, "apt-get remove");
			for (const path of [join(DEB_DIR, "prismalens"), DEB_ENTRY])
				if (existsSync(path)) throw new Error(`${path} survived the removal`);
			return "`sudo apt-get remove prismalens-app` removed the app and its menu entry";
		}
		uninstallScript(ctx, [USER_APP, USER_ENTRY]);
		return "`install.sh --uninstall` removed the runtime, pl, the app and its menu entry";
	},

	// A failed run still leaves the machine without what it installed.
	async cleanup(ctx) {
		if (!installed) return;
		await killUnder(ctx, `${appDir(ctx)}/`);
		const log = join(ctx.root, "app-stdio.log");
		if (existsSync(log)) ctx.save("app-stdio.log", readFileSync(log, "utf8"));
		if (!deb(ctx)) cleanupScript(ctx, [USER_APP, USER_ENTRY]);
		else if (debInstalled(ctx))
			sudo(ctx, "apt-get", "remove", "-y", "prismalens-app");
	},

	notes: () => [
		"Manual on Linux: the tray item and its Quit, finding the app in a desktop's menu, the window's own close button, Wayland, and a desktop other than a bare X server (xvfb on a runner).",
	],
});
