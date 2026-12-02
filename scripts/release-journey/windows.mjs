#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The new-developer journey on Windows against the newest stable release, as a person lives it:
// install, open from the launcher, add a project, run a signed-in agent, check its worktree, reopen,
// uninstall. Steps, preconditions and what it cannot reach: docs/contributing/release-journey.md.
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
	checkoutProblem,
	finishedTurns,
	parseReceipt,
	parseWorktrees,
	refOf,
	renderReport,
	tabsOf,
} from "./lib.mjs";

const TOOLS = ["agent-desktop@1.4.0", "agent-browser@0.45.0"];
const DESKTOP_PORT = 6473;
const { values: flags } = parseArgs({
	options: {
		version: { type: "string" },
		model: { type: "string", default: "Haiku 5.5" },
		agent: { type: "string", default: "Claude Code" },
		"cli-only": { type: "boolean", default: false },
		out: { type: "string" },
		keep: { type: "boolean", default: false },
		// Rehearsal only: a local install.ps1 and a staged release base, in place of the published ones.
		installer: { type: "string" },
		"base-url": { type: "string" },
	},
});

const root = mkdtempSync(join(tmpdir(), "pl-journey-"));
const out = flags.out ?? mkdtempSync(join(tmpdir(), "pl-journey-evidence-"));
mkdirSync(out, { recursive: true });
const dirs = Object.fromEntries(
	["localappdata", "appdata", "workspace", "start", "tools", "repo"].map(
		(name) => [name, join(root, name)],
	),
);
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
// The whole run lives under one temp root: the installer, the app's user data and the workspace.
// USERPROFILE stays the person's own, so the agent's sign-in is the real one.
const env = {
	...process.env,
	LOCALAPPDATA: dirs.localappdata,
	APPDATA: dirs.appdata,
	PRISMALENS_WORKSPACE_DIR: dirs.workspace,
	PRISMALENS_SHORTCUT_DIR: dirs.start,
	PRISMALENS_NO_MODIFY_PATH: "1",
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_UPDATE_CHECK: "off",
	NO_COLOR: "1",
};
delete env.CI;
delete env.PRISMALENS_VERSION;
if (flags["base-url"]) env.PRISMALENS_RELEASE_BASE_URL = flags["base-url"];
else delete env.PRISMALENS_RELEASE_BASE_URL;
const bin = join(dirs.localappdata, "prismalens", "bin");
const pl = join(bin, "pl.cmd");
const lnk = join(dirs.start, "PrismaLens.lnk");
const nonce = `journey-${Date.now().toString(36)}`;
const PROOF = "PROOF.txt";
const steps = [];
const notes = [];
const state = { version: "", thread: "", url: "" };

/** @param {string} file @param {string[]} args @param {import("node:child_process").SpawnSyncOptions} [opts] */
function run(file, args, opts = {}) {
	const r = spawnSync(file, args, {
		env,
		encoding: "utf8",
		windowsHide: true,
		...opts,
	});
	return {
		code: r.status ?? 1,
		out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(),
	};
}
const q = (arg) => `"${String(arg).replaceAll('"', '\\"')}"`;
const sh = (cmd, args) =>
	run(`${q(cmd)} ${args.map(q).join(" ")}`, [], { shell: true });
const ps = (script) =>
	run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
const git = (cwd, ...args) => {
	const r = run("git", ["-C", cwd, ...args]);
	if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
	return r.out;
};
const tool = (name) => join(dirs.tools, "node_modules", ".bin", `${name}.cmd`);
const desk = (...args) => {
	const r = sh(tool("agent-desktop"), args);
	try {
		return { ...r, json: JSON.parse(r.out) };
	} catch {
		return { ...r, json: null };
	}
};
const AB = ["--session", "release-journey"];
const ab = (...args) => sh(tool("agent-browser"), [...AB, ...args]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, ms, probe) {
	const end = Date.now() + ms;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > end)
			throw new Error(`timed out after ${ms / 1000}s: ${what}`);
		await sleep(2000);
	}
}

async function step(name, fn, { skip = "" } = {}) {
	const t0 = Date.now();
	if (skip) {
		steps.push({ name, status: "skip", ms: 0, detail: skip });
		console.log(`SKIP ${name}: ${skip}`);
		return;
	}
	try {
		const detail = (await fn()) ?? "";
		steps.push({ name, status: "pass", ms: Date.now() - t0, detail });
		console.log(`PASS ${name}`);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		steps.push({ name, status: "fail", ms: Date.now() - t0, detail });
		console.log(`FAIL ${name}: ${detail}`);
		throw error;
	}
}

function ok(result, what) {
	if (result.code !== 0)
		throw new Error(`${what} exited ${result.code}: ${result.out.slice(-600)}`);
	return result.out;
}

async function health(port) {
	try {
		return (await fetch(`http://127.0.0.1:${port}/health`)).status === 200;
	} catch {
		return false;
	}
}

function appWindow() {
	const r = desk("list-windows");
	return r.json?.data?.find((w) => w.app_name === "PrismaLens.exe") ?? null;
}

/** The window's accessibility tree once it holds `needle`; the splash gives way to the app window first. */
function appSnapshot(needle) {
	return until(`"${needle}" in the PrismaLens window`, 90000, () => {
		desk("list-windows");
		const out = desk("snapshot", "--app", "PrismaLens", "-i").out;
		return out.includes(needle) ? out : "";
	});
}

/** The original checkout and the worktrees git knows of, read the way a person would. */
function checkout() {
	return {
		head: git(dirs.repo, "rev-parse", "HEAD"),
		status: git(dirs.repo, "status", "--porcelain"),
		hasFile: existsSync(join(dirs.repo, PROOF)),
		worktrees: parseWorktrees(
			git(dirs.repo, "worktree", "list", "--porcelain"),
		),
	};
}

/** `$PID` is excluded: this script's own command line holds the sandbox root, so the filter would match it. */
function stopAll() {
	ok(
		ps(
			`Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*${root.replaceAll("'", "''")}*' -or $_.ExecutablePath -like '*${dirs.localappdata.replaceAll("'", "''")}*') } | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }`,
		),
		"stop the sandbox's processes",
	);
}

async function startCli() {
	ok(
		ps(
			`Start-Process -FilePath '${pl}' -ArgumentList 'up','--port','${DESKTOP_PORT}','--no-open' -WindowStyle Hidden`,
		),
		"Start-Process on pl up",
	);
	await until("pl up", 120000, () => health(DESKTOP_PORT));
}

/** The tray's Quit sits behind a physical click that UI Automation only makes headed; the app is ended by its process tree. */
function quitApp() {
	stopAll();
}
const isUp = () =>
	run("tasklist", ["/FI", "IMAGENAME eq PrismaLens.exe", "/NH"]).out.includes(
		"PrismaLens.exe",
	);
async function openFromLauncher() {
	ok(ps(`Start-Process -FilePath '${lnk}'`), "Start-Process on the shortcut");
	const w = await until("the PrismaLens window", 120000, () => appWindow());
	await until("the backend", 120000, () => health(DESKTOP_PORT));
	return w.title;
}

async function pairBrowser() {
	const link = ok(sh(pl, ["pair", "--operator"]), "pl pair").match(
		/https?:\/\/\S+\/pair#\S+/,
	)?.[0];
	if (!link) throw new Error("pl pair printed no link");
	ok(ab("open", link), "agent-browser open");
	await until("the signed-in app", 60000, () =>
		ab("snapshot", "-i").out.includes("What should we work on?"),
	);
	return `paired on ${new URL(link).origin}`;
}

async function snapshotRef(role, name) {
	let last = "";
	try {
		return await until(`${role} "${name}"`, 60000, () => {
			last = ab("snapshot", "-i").out;
			return refOf(last, role, name);
		});
	} catch (error) {
		throw new Error(
			`${error.message}; the last snapshot ended: ${last.slice(-700)}`,
			{ cause: error },
		);
	}
}

async function click(role, name) {
	ok(ab("click", await snapshotRef(role, name)), `click ${name}`);
}

async function sendPrompt(box, prompt) {
	ok(ab("fill", await snapshotRef("combobox", box), prompt), "fill the prompt");
	await click("button", "Send");
}

async function waitTurns(count) {
	await until(
		`${count} finished agent turn(s)`,
		300000,
		() => finishedTurns(ab("snapshot", "-i").out) >= count,
	);
}

async function main() {
	const startedAt = new Date().toISOString();
	console.log(`Journey root: ${root}\nEvidence: ${out}`);
	try {
		await step(
			"Preflight: an interactive Windows desktop with the tools",
			async () => {
				if (process.platform !== "win32")
					throw new Error("this journey runs on Windows");
				ok(
					run("npm", ["install", "--prefix", q(dirs.tools), ...TOOLS], {
						shell: true,
					}),
					"npm install of the automation tools",
				);
				ok(sh(tool("agent-browser"), ["install"]), "agent-browser install");
				const status = desk("status");
				if (status.json?.data?.permissions?.accessibility?.state !== "granted")
					throw new Error(
						`UI Automation is not granted here: ${status.out.slice(0, 300)}`,
					);
				if (await health(DESKTOP_PORT))
					throw new Error(
						`port ${DESKTOP_PORT} is in use; quit the running PrismaLens first`,
					);
				const gh = await fetch(
					"https://api.github.com/repos/prismalens/prismalens/releases/latest",
				);
				const latest = (await gh.json()).tag_name?.replace(/^v/, "");
				if (!latest) throw new Error("releases/latest names no tag");
				state.version = flags.version?.replace(/^v/, "") ?? latest;
				return `releases/latest is ${latest}; this run installs ${state.version}`;
			},
		);

		await step("Install with the advertised command", () => {
			const base = flags.installer
				? `Get-Content -Raw -LiteralPath '${flags.installer}' | iex`
				: "irm https://prismalens.io/install.ps1 | iex";
			const r = ps(
				flags.version
					? `$env:PRISMALENS_VERSION='${state.version}'; ${base}`
					: base,
			);
			writeFileSync(join(out, "install.txt"), r.out);
			ok(r, "install.ps1");
			const receipt = parseReceipt(
				readFileSync(join(dirs.localappdata, "prismalens", "receipt"), "utf8"),
			);
			if (receipt.version !== state.version)
				throw new Error(
					`receipt says ${receipt.version}, expected ${state.version}`,
				);
			if (!existsSync(pl)) throw new Error(`${pl} is missing`);
			return `receipt version=${receipt.version} desktop=${receipt.desktop ?? "(none)"} target=${receipt.target}`;
		});

		await step("pl doctor passes", () => {
			const r = sh(pl, ["doctor"]);
			writeFileSync(join(out, "doctor.txt"), r.out);
			ok(r, "pl doctor");
			return "exit 0; doctor does not check coding agents (the app's Settings â†’ Agents does)";
		});

		await step("Disposable git project", () => {
			git(dirs.repo, "init", "-q", "-b", "main");
			git(dirs.repo, "config", "user.email", "journey@example.invalid");
			git(dirs.repo, "config", "user.name", "journey");
			writeFileSync(join(dirs.repo, "hello.txt"), "hello\n");
			git(dirs.repo, "add", ".");
			git(dirs.repo, "commit", "-qm", "seed");
			return git(dirs.repo, "rev-parse", "--short", "HEAD");
		});
		const before = checkout();

		if (flags["cli-only"]) {
			notes.push(
				"`--cli-only`: the desktop launcher steps were skipped; the app ran as `pl up`.",
			);
			await step("Start the app as pl up", async () => {
				await startCli();
				return `pl up answers on ${DESKTOP_PORT}`;
			});
		}
		await step(
			"Open from the Start menu shortcut",
			async () => {
				const title = await openFromLauncher();
				writeFileSync(
					join(out, "launcher-window.json"),
					JSON.stringify(appWindow(), null, 2),
				);
				desk(
					"screenshot",
					"--app",
					"PrismaLens",
					join(out, "launcher-window.png"),
				);
				return `window "${title}", backend healthy on ${DESKTOP_PORT}`;
			},
			{ skip: flags["cli-only"] ? "--cli-only" : "" },
		);

		await step(
			"The window shows the app (UI Automation)",
			async () => {
				await appSnapshot('"name":"Ask anything"');
				return "home heading found in the window's accessibility tree";
			},
			{ skip: flags["cli-only"] ? "--cli-only" : "" },
		);

		await step("Sign the browser in", pairBrowser);

		await step("Add the project manually", async () => {
			ok(
				ab("open", `http://127.0.0.1:${DESKTOP_PORT}/projects`),
				"open projects",
			);
			await click("button", "Add project");
			ok(
				ab(
					"fill",
					await snapshotRef("textbox", /^Folder( or git URL| path)$/),
					dirs.repo,
				),
				"fill the folder",
			);
			await until("the Add button", 30000, () =>
				refOf(ab("snapshot", "-i").out, "button", "Add"),
			);
			await click("button", "Add");
			const url = await until("the project page", 60000, () => {
				const u = ab("get", "url").out;
				return /\/projects\/[0-9a-f-]{36}/.test(u) ? u : "";
			});
			return url;
		});

		await step(
			"Start a thread with a signed-in agent and have it make a known edit",
			async () => {
				await click("button", /^Model: /);
				await snapshotRef("combobox", "Model");
				const tabs = tabsOf(ab("snapshot", "-i").out);
				if (tabs.length > 0) {
					const tab = tabs.find(
						(t) => t.name === flags.agent && t.name !== "Starred",
					);
					if (!tab)
						throw new Error(
							`--agent ${flags.agent} matches no tab of the picker: ${tabs.map((t) => t.name).join(", ")}`,
						);
					if (!tab.selected)
						ok(ab("click", tab.ref), `click the ${flags.agent} tab`);
					await until(`the ${flags.agent} tab selected`, 20000, () =>
						tabsOf(ab("snapshot", "-i").out).some(
							(t) => t.name === flags.agent && t.selected,
						),
					);
				}
				ok(
					ab("fill", await snapshotRef("combobox", "Model"), flags.model),
					"search the model",
				);
				await click(
					"option",
					new RegExp(
						`^(?:Claude )?${flags.model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `,
					),
				);
				await click("button", /^Permission: /);
				await click("option", "Auto-accept edits");
				await sendPrompt(
					"Ask or describe a change",
					`Create a file named ${PROOF} in the repository root containing exactly the single line: ${nonce}. Do not change any other file. Reply done when finished.`,
				);
				state.url = await until("the thread page", 60000, () => {
					const u = ab("get", "url").out;
					return /\/threads\/[0-9a-f-]{36}/.test(u) ? u : "";
				});
				state.thread = state.url.match(/threads\/([0-9a-f-]{36})/)[1];
				await waitTurns(1);
				const page = ab("snapshot").out;
				writeFileSync(join(out, "thread-page.txt"), page);
				const ran = page.match(/button "Model: [^"]* · via ([^"]+)"/)?.[1];
				if (ran !== flags.agent)
					throw new Error(
						`the thread ran on ${ran ? `"${ran}"` : "an agent the page does not name"}, not "${flags.agent}"`,
					);
				return `${state.url} (agent ${ran})`;
			},
		);

		await step("The diff appears in the thread", async () => {
			await click("button", /^Changes /);
			const snap = await until("the diff", 60000, () => {
				const s = ab("snapshot").out;
				return s.includes(`Changes to ${PROOF}`) && s.includes(nonce) ? s : "";
			});
			ab("screenshot", join(out, "thread-diff.png"));
			writeFileSync(join(out, "thread-diff.txt"), snap);
			return `"Changes to ${PROOF}" shows ${nonce}`;
		});

		let worktree = "";
		await step(
			"The edit is in the thread's worktree and the checkout is untouched",
			() => {
				const after = checkout();
				const problem = checkoutProblem(before, after, PROOF);
				if (problem) throw new Error(problem);
				worktree =
					after.worktrees.find((w) =>
						w.path.replaceAll("\\", "/").includes(state.thread),
					)?.path ?? "";
				if (!worktree)
					throw new Error(
						`no worktree names thread ${state.thread}: ${JSON.stringify(after.worktrees)}`,
					);
				const text = readFileSync(join(worktree, PROOF), "utf8").trim();
				if (text !== nonce)
					throw new Error(
						`${PROOF} holds ${JSON.stringify(text)}, expected ${nonce}`,
					);
				writeFileSync(
					join(out, "worktrees.txt"),
					git(dirs.repo, "worktree", "list", "--porcelain"),
				);
				return `worktree ${worktree}; original HEAD ${after.head.slice(0, 7)} clean, no ${PROOF}`;
			},
		);

		await step(
			"Close the window: the app stays in the tray, then end it",
			async () => {
				const snap = await appSnapshot('"name":"Close"');
				const close = snap.match(/"name":"Close","ref_id":"([^"]+)"/)?.[1];
				if (!close) throw new Error("no Close button in the window's tree");
				desk("click", close);
				await until("the window to close", 20000, () => !appWindow());
				if (!isUp() || !(await health(DESKTOP_PORT)))
					throw new Error(
						"closing the window stopped the app; it should stay in the tray",
					);
				quitApp();
				if (await health(DESKTOP_PORT))
					throw new Error("the backend still answers after the app ended");
				return "window closed with the app and backend running; ending it stopped both";
			},
			{ skip: flags["cli-only"] ? "--cli-only" : "" },
		);

		if (flags["cli-only"]) {
			await step("Restart the app as pl up", async () => {
				stopAll();
				await until(
					"the old backend to stop",
					30000,
					async () => !(await health(DESKTOP_PORT)),
				);
				await startCli();
				return `pl up answers again on ${DESKTOP_PORT}`;
			});
		} else {
			await step("Reopen from the shortcut", async () => {
				const title = await openFromLauncher();
				await appSnapshot(`/threads/${state.thread}`);
				return `window "${title}" lists the thread`;
			});
		}

		await step(
			"A follow-up after reopen runs in the same worktree",
			async () => {
				await pairBrowser();
				ok(ab("open", state.url), "open the thread");
				await sendPrompt(
					"Reply",
					`Append a second line to ${PROOF}: ${nonce}-2. Keep the first line. Reply done.`,
				);
				await waitTurns(2);
				const after = checkout();
				const problem = checkoutProblem(before, after, PROOF);
				if (problem) throw new Error(problem);
				const lines = readFileSync(join(worktree, PROOF), "utf8")
					.trim()
					.split(/\r?\n/);
				if (lines.join("|") !== `${nonce}|${nonce}-2`)
					throw new Error(`${PROOF} holds ${JSON.stringify(lines)}`);
				return `${worktree} now holds both lines; still ${after.worktrees.length} worktrees`;
			},
		);

		await step("Quit and uninstall with the advertised command", async () => {
			ab("close");
			if (flags["cli-only"]) stopAll();
			else quitApp();
			const source = flags.installer
				? `Get-Content -Raw -LiteralPath '${flags.installer}'`
				: "irm https://prismalens.io/install.ps1";
			const r = ps(`& ([scriptblock]::Create((${source}))) -Uninstall`);
			writeFileSync(join(out, "uninstall.txt"), r.out);
			ok(r, "install.ps1 -Uninstall");
			for (const gone of [
				join(dirs.localappdata, "prismalens", "runtime"),
				join(dirs.localappdata, "prismalens", "desktop"),
				pl,
				lnk,
			])
				if (existsSync(gone)) throw new Error(`${gone} survived the uninstall`);
			if (!existsSync(join(dirs.workspace, "prismalens.db")))
				throw new Error("the workspace did not survive the uninstall");
			return "runtime, desktop app, pl wrappers and shortcut removed; workspace kept";
		});
	} catch {
		process.exitCode = 1;
	} finally {
		try {
			ab("close");
		} catch {}
		stopAll();
		notes.push(
			"The tray's Quit is not scripted (UI Automation reaches it only with physical input); a person checks it. Not covered here: macOS and Linux (their installer, launcher and tray); a Start menu search by name; SmartScreen on a browser-downloaded installer.",
		);
		const report = renderReport({
			version: state.version || "(unresolved)",
			startedAt,
			steps,
			notes,
		});
		writeFileSync(join(out, "report.md"), report);
		console.log(`\n${report}`);
		if (!flags.keep && process.exitCode !== 1)
			rmSync(root, { recursive: true, force: true });
	}
}

await main();
