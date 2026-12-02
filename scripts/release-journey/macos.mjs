#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release journey on macOS (Apple silicon): the `.dmg` or the `install.sh` command.
// The steps are journey.mjs; how to run it: docs/contributing/release-journey.md.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	DEBUG_PORT,
	downloadAsset,
	LONG_MS,
	ok,
	runJourney,
	sampleSockets,
} from "./journey.mjs";
import {
	backendPid,
	cleanupScript,
	installedReceipt,
	killUnder,
	refuseExisting,
	runInstaller,
	serve,
	stopServer,
	uninstallScript,
} from "./unix.mjs";

const SYSTEM_APP = "/Applications/PrismaLens.app";
const USER_APP = join(homedir(), "Applications", "PrismaLens.app");
const appOf = (ctx) => (ctx.flags.install === "dmg" ? SYSTEM_APP : USER_APP);
/** What `open` must be told: an app it launches does not inherit this shell's environment. */
const PASSED = [
	"PRISMALENS_WORKSPACE_DIR",
	"PRISMALENS_TELEMETRY",
	"PRISMALENS_UPDATE_CHECK",
	"CODEX_HOME",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"ANTHROPIC_API_KEY",
];
let installed = false;
let gatekeeper = "";
/** The disk image's mount point while it is attached. */
let mounted = "";

function detach(ctx, ...flags) {
	const r = ctx.run("hdiutil", ["detach", ...flags, mounted]);
	if (r.code === 0) mounted = "";
	return r;
}

async function installDmg(ctx) {
	const name = `PrismaLens-${ctx.version}-mac-arm64-unsigned.dmg`;
	const dmg = await downloadAsset(ctx.version, name, ctx.dirs.downloads);
	const mount = join(ctx.root, "mnt");
	mkdirSync(mount);
	ok(
		ctx.run("hdiutil", [
			"attach",
			"-readonly",
			"-nobrowse",
			"-mountpoint",
			mount,
			dmg,
		]),
		"hdiutil attach",
	);
	mounted = mount;
	let detached;
	try {
		if (!existsSync(join(mount, "Applications")))
			throw new Error("the disk image has no Applications link to drag onto");
		installed = true;
		ok(
			ctx.run("ditto", [join(mount, "PrismaLens.app"), SYSTEM_APP], {
				timeout: LONG_MS,
			}),
			"copy the app to Applications",
		);
	} finally {
		detached = detach(ctx);
	}
	// A mounted image fails the run, which also keeps the run's folder from being deleted.
	ok(detached, "hdiutil detach");
	// What Gatekeeper would say to a browser's copy; its prompt itself needs a person.
	const verdict = ctx.run("spctl", [
		"--assess",
		"--type",
		"execute",
		"-vv",
		SYSTEM_APP,
	]);
	ctx.save("gatekeeper.txt", verdict.out);
	gatekeeper = verdict.code === 0 ? "accepted" : "rejected";
	return `${name} matches SHA256SUMS; its app copied to /Applications; spctl: ${gatekeeper}`;
}

function installScript(ctx) {
	installed = true;
	const r = runInstaller(ctx);
	ctx.save("install.txt", r.out);
	ok(r, "install.sh");
	const receipt = installedReceipt(ctx);
	if (receipt.desktop !== "1" || !existsSync(USER_APP))
		throw new Error(
			`the installer added no desktop app: desktop=${receipt.desktop} ${receipt.desktop_skip}`,
		);
	return `\`curl -fsSL https://prismalens.io/install.sh | sh\`: receipt version=${receipt.version} target=${receipt.target}, app in ~/Applications`;
}

await runJourney({
	os: "macOS",
	id: "darwin",
	installs: ["dmg", "script"],

	preflight() {
		if (process.arch !== "arm64")
			throw new Error("the desktop app ships for Apple silicon only");
		refuseExisting([SYSTEM_APP, USER_APP]);
	},

	install: (ctx) =>
		ctx.flags.install === "dmg" ? installDmg(ctx) : installScript(ctx),

	// `open`, as Finder and Launchpad launch it, with the one flag that lets the journey drive the window.
	launch(ctx) {
		const env = PASSED.filter((k) => ctx.env[k]).flatMap((k) => [
			"--env",
			`${k}=${ctx.env[k]}`,
		]);
		const r = ctx.run("open", [
			...env,
			appOf(ctx),
			"--args",
			`--remote-debugging-port=${DEBUG_PORT}`,
		]);
		// `open`'s own error can repeat its arguments, so only the exit code is shown.
		if (r.code !== 0) throw new Error(`open exited ${r.code}`);
	},

	quit: (ctx) => killUnder(ctx, `${appOf(ctx)}/Contents/`),
	serve,
	stopServer,

	/** Samples the backend's sockets with lsof while the import runs. */
	watchNetwork(ctx) {
		// lsof exits non-zero when it fails, and the backend's listener always gives it a line.
		const script = `sample() { out=$(lsof -nP -a -p ${backendPid(ctx)} -i) || return 1; printf '%s\\n' "$out"; echo sample; }; sample || exit 1; echo watching; while :; do sample; sleep 0.05; done`;
		return sampleSockets(ctx, {
			file: "bash",
			args: ["-c", script],
			observes:
				"the backend's sockets that name a remote end, sampled with lsof (a connection shorter than the gap between samples is missed, as is a datagram sent without connect)",
			spawnWith: { detached: true },
			kill: stopServer,
		});
	},

	async uninstall(ctx) {
		if (ctx.flags.install === "dmg") {
			rmSync(SYSTEM_APP, { recursive: true });
			return "the app deleted from /Applications, as About says to";
		}
		uninstallScript(ctx, [USER_APP]);
		return "`install.sh --uninstall` removed the runtime, pl and the app";
	},

	// A failed run still leaves the machine without the app it put there.
	async cleanup(ctx) {
		if (mounted) ok(detach(ctx, "-force"), "hdiutil detach -force");
		if (!installed) return;
		await killUnder(ctx, `${appOf(ctx)}/Contents/`);
		if (ctx.flags.install === "dmg")
			rmSync(SYSTEM_APP, { recursive: true, force: true });
		else cleanupScript(ctx, [USER_APP]);
	},

	notes: (ctx) => [
		`Manual on macOS: the Gatekeeper prompt and Open Anyway${gatekeeper ? ` (spctl says ${gatekeeper})` : ""}, which a browser download of the ${ctx.flags.install === "dmg" ? "dmg" : "app"} meets and curl does not; dragging in Finder; the menu bar item and its Quit; the window's red close button.`,
	],
});
