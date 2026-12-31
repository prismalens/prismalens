// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The journey every OS runs, driving the installed app's own window over CDP. What differs per OS
// (install, launcher, end, uninstall) is the platform object: docs/contributing/release-journey.md.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { warmLauncher } from "../lib/launcher-mirror.mjs";
import {
	checkboxesOf,
	checkoutProblem,
	codexRollout,
	finishedTurns,
	journeyFloorProblem,
	lastPassEnd,
	lsofOffHost,
	openedOffHost,
	parseWorktrees,
	processEnded,
	readSamples,
	refOf,
	renderReport,
	sumOf,
	tabsOf,
} from "./lib.mjs";

const AGENT_BROWSER = "agent-browser@0.45.0";
export const APP_PORT = 6473;
export const DEBUG_PORT = 9333;
const NPM_PORT = 6474;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const PROOF = "PROOF.txt";
const win = process.platform === "win32";
/** Every command and request has a deadline, so a hung one fails its step and cleanup still runs. */
const COMMAND_MS = 120_000;
const BROWSER_MS = 90_000;
/** Downloads, installers and package managers. */
export const LONG_MS = 600_000;
const within = (url, ms, opts = {}) =>
	fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A command that could not look: it says nothing about what it was asked to see. */
export class Unobserved extends Error {}

/** The probe's first truthy value; a probe that could not look is asked again. */
export async function until(what, ms, probe) {
	const end = Date.now() + ms;
	for (;;) {
		let unseen = "";
		try {
			const value = await probe();
			if (value) return value;
		} catch (error) {
			if (!(error instanceof Unobserved)) throw error;
			unseen = `; ${error.message}`;
		}
		if (Date.now() > end)
			throw new Error(`timed out after ${ms / 1000}s: ${what}${unseen}`);
		await sleep(1000);
	}
}

export function ok(result, what) {
	if (result.code !== 0)
		throw new Error(
			`${what} exited ${result.code}: ${result.out.slice(-1500)}`,
		);
	return result.out;
}

/** True for a 200, false only when nothing listens, null when the request could not tell. */
export async function health(port = APP_PORT) {
	try {
		const res = await within(`http://127.0.0.1:${port}/health`, 5000);
		return res.status === 200 ? true : null;
	} catch (error) {
		return error.cause?.code === "ECONNREFUSED" ? false : null;
	}
}

/** `file` with `args`, never through a shell unless it is a Windows `.cmd`. */
function exec(env, file, args, opts = {}) {
	const quote = (a) => `"${String(a).replaceAll('"', '\\"')}"`;
	const cmd = win && file.endsWith(".cmd");
	const r = spawnSync(
		// A quoted bare name would make a .cmd read %~dp0 as the current folder.
		cmd
			? `${/[/ ]/.test(file) ? quote(file) : file} ${args.map(quote).join(" ")}`
			: file,
		cmd ? [] : args,
		{
			env,
			shell: cmd,
			encoding: "utf8",
			windowsHide: true,
			maxBuffer: 64 * 1024 * 1024,
			timeout: COMMAND_MS,
			killSignal: "SIGKILL",
			...opts,
		},
	);
	return {
		code: r.status ?? 1,
		stdout: (r.stdout ?? "").trim(),
		out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}`.trim(),
	};
}

/**
 * Runs a socket sampler (its output: `readSamples`) around a step. `mark()` starts the watched
 * window; `stop()` fails on any pass in it that did not work, and on a sampler that stopped.
 */
export async function sampleSockets(
	ctx,
	{ file, args, observes, spawnWith, kill },
) {
	const trace = join(ctx.out, "import-connections.txt");
	const errors = join(ctx.out, "import-sampler-errors.txt");
	// The child's own stdout, so reading the file never meets a write lock.
	const fds = [openSync(trace, "w"), openSync(errors, "w")];
	const child = spawn(file, args, {
		env: ctx.env,
		stdio: ["ignore", ...fds],
		timeout: LONG_MS,
		...spawnWith,
	});
	for (const fd of fds) closeSync(fd);
	const read = () => readFileSync(trace, "utf8");
	const said = () => readFileSync(errors, "utf8").slice(-600);
	// Ready only once a pass has worked.
	const ready = () => /^sample\r?\n/m.test(read());
	for (let i = 0; i < 60 && !ready(); i++) await sleep(500);
	if (!ready()) {
		kill(child);
		throw new Error(`the connection sampler did not start: ${said()}`);
	}
	let from = lastPassEnd(read());
	return {
		observes,
		mark() {
			from = lastPassEnd(read());
		},
		async stop() {
			// Counted now: a pass that ends after the step did not watch it.
			const { samples } = readSamples(read(), from);
			// One more pass must end after the step, or a stalled sampler would go unseen.
			const passes = () => {
				const r = readSamples(read(), from);
				return r.samples + r.failures;
			};
			const seen = passes();
			for (let i = 0; i < 100 && passes() === seen; i++) {
				if (processEnded(child)) break;
				await sleep(100);
			}
			const ended = processEnded(child);
			const stalled = passes() === seen;
			const { before, during, failures } = readSamples(read(), from);
			kill(child);
			const problem = ended
				? "ended early"
				: failures
					? `had ${failures} failed passes in the watched window`
					: stalled
						? "stalled"
						: samples === 0
							? "completed no sample"
							: "";
			if (problem)
				throw new Error(`the connection sampler ${problem}: ${said()}`);
			return {
				before: lsofOffHost(before),
				offHost: openedOffHost(before, during),
				samples,
			};
		},
	};
}

/** The browser tool on one session; `run` is the journey's command runner. */
export function browserDriver(run, tool, session) {
	const ab = (...args) =>
		run(tool, ["--session", session, ...args], { timeout: BROWSER_MS });
	/** The value of a page expression; sent as base64 so no shell reads it. */
	const evaluate = (expression) => {
		const r = ab(
			"eval",
			"-b",
			Buffer.from(
				`(async () => JSON.stringify(await (${expression})))()`,
			).toString("base64"),
		);
		ok(r, "agent-browser eval");
		const line = r.stdout.split(/\r?\n/).findLast((l) => l.startsWith('"'));
		if (!line) throw new Error(`eval answered ${r.stdout.slice(0, 300)}`);
		return JSON.parse(JSON.parse(line));
	};
	/** A command that looks at the page: when it fails, there is nothing to judge. */
	const look = (...args) => {
		const r = ab(...args);
		if (r.code !== 0)
			throw new Unobserved(
				`agent-browser ${args[0]} failed: ${r.out.slice(-300)}`,
			);
		return r.stdout;
	};
	const snap = (...args) => look("snapshot", ...args);
	const ref = async (role, name) => {
		let last = "";
		try {
			return await until(`${role} "${name}"`, 60000, () => {
				last = snap("-i");
				return refOf(last, role, name);
			});
		} catch (error) {
			throw new Error(
				`${error.message}; the last snapshot ended: ${last.slice(-700)}`,
				{ cause: error },
			);
		}
	};
	// Focus and a key press, as a keyboard user does: tap-target overlays refuse a ref click.
	const press = async (role, name, key = "Enter") => {
		const at = await ref(role, name);
		ok(ab("focus", at), `focus ${name}`);
		ok(ab("press", key), `press ${key} on ${name}`);
	};
	const click = async (role, name) => {
		const at = await ref(role, name);
		const r = ab("click", at);
		if (r.code !== 0) await press(role, name);
	};
	// Not `agent-browser open`: the app's page can go without a `load` event for it to see.
	const go = async (to) => {
		await evaluate(`location.assign(${JSON.stringify(to)}) ?? true`);
		await until(`the page ${to}`, 60000, () => url().includes(to));
		await sleep(1000);
	};
	const testid = (id) =>
		until(`[data-testid=${id}]`, 60000, () =>
			evaluate(
				`(() => { const e = document.querySelector('[data-testid=${id}]'); if (!e || e.disabled) return false; e.click(); return true; })()`,
			),
		);
	/** The last line a `get` command printed. */
	const get = (what) => look("get", what).trimEnd().split(/\r?\n/).at(-1) ?? "";
	const url = () => get("url");
	const title = () => get("title");
	return { ab, evaluate, snap, ref, press, click, testid, url, title, go };
}

/** A release asset, checked against the release's own SHA256SUMS. */
export async function downloadAsset(version, name, dir) {
	const base = `https://github.com/prismalens/prismalens/releases/download/v${version}`;
	const get = async (file) => {
		const res = await within(`${base}/${file}`, LONG_MS);
		if (!res.ok) throw new Error(`${base}/${file} answered ${res.status}`);
		return Buffer.from(await res.arrayBuffer());
	};
	const want = sumOf((await get("SHA256SUMS")).toString("utf8"), name);
	if (!want) throw new Error(`SHA256SUMS of v${version} lists no ${name}`);
	const bytes = await get(name);
	const got = createHash("sha256").update(bytes).digest("hex");
	if (got !== want)
		throw new Error(`${name} is ${got}, SHA256SUMS says ${want}`);
	const path = join(dir, name);
	writeFileSync(path, bytes);
	return path;
}

const OPTIONS = {
	version: { type: "string" },
	model: { type: "string", default: "Haiku 5.5" },
	agent: { type: "string", default: "Claude Code" },
	install: { type: "string" },
	out: { type: "string" },
	keep: { type: "boolean", default: false },
	// Rehearsal only: a local installer script and a staged release base, in place of the published ones.
	installer: { type: "string" },
	"base-url": { type: "string" },
};

/** Runs the whole journey on one platform object and exits non-zero at the first failed step. */
export async function runJourney(platform) {
	const { values: flags } = parseArgs({ options: OPTIONS });
	const floor = journeyFloorProblem(flags.version);
	if (floor) {
		console.error(floor);
		process.exit(1);
	}
	flags.install ??= platform.installs[0];
	if (!platform.installs.includes(flags.install))
		throw new Error(`--install takes ${platform.installs.join(" or ")}`);

	// Under the home folder: the project import leaves out anything under the temp folder.
	const root = mkdtempSync(join(homedir(), "pl-journey-"));
	const out = flags.out ?? mkdtempSync(join(tmpdir(), "pl-journey-evidence-"));
	mkdirSync(out, { recursive: true });
	const dirs = Object.fromEntries(
		["workspace", "tools", "repos", "codex", "downloads", "npm"].map((name) => [
			name,
			join(root, name),
		]),
	);
	for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
	const env = {
		...process.env,
		PRISMALENS_HOME: dirs.workspace,
		PRISMALENS_NO_MODIFY_PATH: "1",
		PRISMALENS_TELEMETRY: "off",
		PRISMALENS_UPDATE_CHECK: "off",
		// The seeded history the import reads; the agent's own sign-in stays the person's.
		CODEX_HOME: dirs.codex,
		NO_COLOR: "1",
	};
	delete env.CI;
	// The runner token only reads releases/latest; it never reaches the app or the agent.
	const ghToken = env.GH_TOKEN;
	delete env.GH_TOKEN;
	delete env.GITHUB_TOKEN;
	delete env.PRISMALENS_VERSION;
	delete env.PRISMALENS_UPDATE_CHANNEL;
	if (flags["base-url"]) env.PRISMALENS_RELEASE_BASE_URL = flags["base-url"];
	else delete env.PRISMALENS_RELEASE_BASE_URL;

	const secrets = [env.CLAUDE_CODE_OAUTH_TOKEN, env.ANTHROPIC_API_KEY].filter(
		Boolean,
	);
	const redact = (text) =>
		secrets.reduce((t, s) => t.replaceAll(s, "[redacted]"), String(text));
	const save = (name, text) => writeFileSync(join(out, name), redact(text));

	const ctx = {
		flags,
		root,
		out,
		dirs,
		env,
		save,
		version: "",
		/** `pl` on this install path, or "" when the path ships none. */
		pl: "",
		run: (file, args, opts) => exec(env, file, args, opts),
	};
	const { run } = ctx;
	const git = (cwd, ...args) => {
		const r = run("git", ["-C", cwd, ...args]);
		if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.out}`);
		return r.stdout;
	};
	const tool = join(
		dirs.tools,
		"node_modules",
		".bin",
		win ? "agent-browser.cmd" : "agent-browser",
	);
	const browser = (session) => browserDriver(run, tool, session);
	const app = browser("release-journey");

	/** The app's windows, or null when the debugging port did not answer, which says nothing about them. */
	const targets = async () => {
		try {
			const res = await within(
				`http://127.0.0.1:${DEBUG_PORT}/json/list`,
				5000,
			);
			if (!res.ok) return null;
			return (await res.json()).filter(
				(t) => t.type === "page" && t.url.startsWith(APP_URL),
			);
		} catch {
			return null;
		}
	};

	/** Waits for the app's window and attaches the browser tool to it. */
	async function attach() {
		await until("the backend", 180000, () => health());
		const [page] = await until("the app's window", 120000, async () => {
			const list = await targets();
			return list?.length ? list : null;
		});
		app.ab("close");
		ok(app.ab("connect", String(DEBUG_PORT)), "connect to the window");
		await until("the window's page", 60000, () =>
			app.url().startsWith(APP_URL),
		);
		// The listing can name a window before its page has set a title.
		return until("the window's title", 30000, () => app.title()).catch(
			() => page.title,
		);
	}

	const steps = [];
	const notes = [];
	let canary = null;
	const canaryHits = [];

	async function step(name, fn, { skip = "" } = {}) {
		const t0 = Date.now();
		if (skip) {
			steps.push({ name, status: "skip", ms: 0, detail: skip });
			console.log(`SKIP ${name}: ${skip}`);
			return;
		}
		try {
			const detail = redact((await fn()) ?? "");
			steps.push({ name, status: "pass", ms: Date.now() - t0, detail });
			console.log(`PASS ${name}: ${detail}`);
		} catch (error) {
			const detail = redact(
				error instanceof Error ? error.message : String(error),
			);
			steps.push({ name, status: "fail", ms: Date.now() - t0, detail });
			console.log(`FAIL ${name}: ${detail}`);
			throw error;
		}
	}

	const alpha = join(dirs.repos, "pl-journey-alpha");
	const alphaSide = join(dirs.repos, "pl-journey-alpha-side");
	const beta = join(dirs.repos, "pl-journey-beta");
	const nonce = `journey-${Date.now().toString(36)}`;
	const state = { project: "", thread: "", url: "", worktree: "" };

	/** The original checkout and the worktrees git knows of, read the way a person would. */
	const checkout = () => ({
		head: git(alpha, "rev-parse", "HEAD"),
		status: git(alpha, "status", "--porcelain"),
		hasFile: existsSync(join(alpha, PROOF)),
		worktrees: parseWorktrees(git(alpha, "worktree", "list", "--porcelain")),
	});

	async function seed() {
		canary = createServer((req, res) => {
			canaryHits.push(`${req.method} ${req.url}`);
			res.writeHead(404).end();
		});
		await new Promise((r) => canary.listen(0, "127.0.0.1", r));
		for (const repo of [alpha, beta]) {
			mkdirSync(repo, { recursive: true });
			git(repo, "init", "-q", "-b", "main");
			git(repo, "config", "user.email", "journey@example.invalid");
			git(repo, "config", "user.name", "journey");
			git(repo, "config", "core.autocrlf", "false");
			writeFileSync(join(repo, "hello.txt"), "hello\n");
			git(repo, "add", ".");
			git(repo, "commit", "-qm", "seed");
			// A remote that records any fetch the import would make.
			git(
				repo,
				"remote",
				"add",
				"origin",
				`http://127.0.0.1:${canary.address().port}/${repo === alpha ? "alpha" : "beta"}.git`,
			);
		}
		git(alpha, "worktree", "add", "-q", alphaSide, "-b", "side");
		const sessions = join(dirs.codex, "sessions", "2026", "01", "01");
		mkdirSync(sessions, { recursive: true });
		for (const [i, cwd] of [alpha, alpha, alphaSide, beta].entries())
			writeFileSync(
				join(sessions, `rollout-journey-${i}.jsonl`),
				codexRollout(cwd),
			);
		return "two repos with an origin, one linked worktree, four Codex sessions (two in the first repo)";
	}

	/** The seeded rows of the import list, by folder name. */
	const seededRows = () =>
		checkboxesOf(app.snap("-i")).filter((b) =>
			b.name.startsWith("pl-journey-"),
		);
	const rowsNamed = (rows, name) =>
		rows.filter((r) => r.name.startsWith(`${name} `));

	async function importProjects() {
		// Settings → About → Updates: Never. The agent release lookup ignores PRISMALENS_UPDATE_CHECK.
		const off = await app.evaluate(
			`fetch('/api/settings/update', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-prismalens-device-key': window.prismalensDesktop?.deviceKey?.() ?? '' }, body: JSON.stringify({ checkForUpdates: false }) }).then((r) => r.status)`,
		);
		if (off !== 200)
			throw new Error(`turning the update checks off answered ${off}`);
		const watch = await platform.watchNetwork(ctx);
		let seen;
		let failed;
		let first;
		try {
			await until("the first-run screen", 60000, () =>
				app.url().startsWith(`${APP_URL}/welcome`),
			);
			watch.mark();
			await app.testid("import-look");
			first = await until("the scan's list", 90000, () => {
				const rows = seededRows();
				return rows.length ? rows : null;
			});
			const alphaRows = rowsNamed(first, "pl-journey-alpha");
			const betaRows = rowsNamed(first, "pl-journey-beta");
			if (alphaRows.length !== 1 || betaRows.length !== 1 || first.length !== 2)
				throw new Error(
					`expected one row each for pl-journey-alpha and pl-journey-beta, got ${JSON.stringify(first.map((r) => r.name))}`,
				);
			await app.testid("import-clear");
			await until("a cleared selection", 20000, () => {
				const rows = seededRows();
				return rows.length === first.length && rows.every((b) => !b.checked);
			});
			await app.press("checkbox", /^pl-journey-alpha /, "Space");
			await app.ref("button", "Add 1 project");
			await app.testid("import-add");
			await until("the composer", 90000, async () =>
				(await targets())?.some((t) => t.url.includes("/new?")),
			);
		} catch (error) {
			failed = error;
		}
		try {
			seen = await watch.stop();
		} catch (error) {
			// The step's own failure is the one to report.
			if (!failed) throw error;
		}
		if (failed) throw failed;
		if (seen.offHost.length)
			throw new Error(
				`the backend connected off the machine during scan and add: ${seen.offHost.join(", ")}`,
			);
		// The listener records its own check, so an empty record means the remotes were not asked.
		await within(`http://127.0.0.1:${canary.address().port}/self-check`, 5000);
		if (!canaryHits.includes("GET /self-check"))
			throw new Error(
				"the seeded remote's listener recorded nothing, not even its check",
			);
		const contacted = canaryHits.filter((h) => h !== "GET /self-check");
		if (contacted.length)
			throw new Error(`the seeded remote was contacted: ${contacted}`);
		await attach();
		const composer = await until("the composer's project", 60000, () =>
			app.url().match(/[?&]project=([0-9a-f-]{36})/),
		);
		state.project = composer[1];
		const saved = await app.evaluate(
			`fetch('/api/repositories').then(async (r) => ({ status: r.status, rows: r.ok ? (await r.json()).data : [] }))`,
		);
		if (saved.status !== 200)
			throw new Error(`/api/repositories answered ${saved.status}`);
		const folder = (path) => realpathSync.native(path);
		const [only] = saved.rows;
		if (
			saved.rows.length !== 1 ||
			only.id !== state.project ||
			folder(only.url) !== folder(alpha) ||
			saved.rows.some((r) => folder(r.url) === folder(beta))
		)
			throw new Error(
				`expected only the checked project, as ${state.project} at ${alpha}; saved: ${JSON.stringify(saved.rows.map((r) => [r.id, r.url]))}`,
			);
		const traffic = `no new off-machine connection in ${watch.observes}${seen.samples ? ` (${seen.samples} samples)` : ""}${seen.before.length ? `; already open before the scan: ${seen.before.join(", ")}` : ""}`;
		return `one row per repo (the repeat session and the linked worktree folded in); only the checked one saved. The seeded remotes got no request. Network: ${traffic}`;
	}

	/** Add project → From your agents again: the saved folder is not offered twice. */
	async function importAgain() {
		await app.go(`${APP_URL}/new`);
		await until("the Add project dialog", 60000, async () => {
			// Picker options need real pointer events, which a script's click() does not send.
			app.ab("find", "testid", "composer-subject", "click");
			await sleep(1000);
			app.ab("find", "role", "option", "click", "--name", "Add project");
			await sleep(2000);
			return refOf(app.snap("-i"), "button", /From your agents/);
		});
		await app.click("button", /From your agents/);
		const rows = await until("the second scan", 90000, () => {
			const found = seededRows();
			return found.length ? found : null;
		});
		if (rows.length !== 1 || !rows[0].name.startsWith("pl-journey-beta "))
			throw new Error(
				`expected only pl-journey-beta to be offered, got ${JSON.stringify(rows.map((r) => r.name))}`,
			);
		await app.click("button", /^Already added \(\d+\)/);
		await until("the saved folder under Already added", 20000, () =>
			app.evaluate(
				`document.querySelector('[data-testid=import-already]')?.innerText.includes('pl-journey-alpha') ?? false`,
			),
		);
		ok(app.ab("press", "Escape"), "close the dialog");
		return "the added folder shows under Already added; only the other one is offered";
	}

	async function sendPrompt(box, prompt) {
		ok(
			app.ab("fill", await app.ref("combobox", box), prompt),
			"fill the prompt",
		);
		await app.click("button", "Send");
	}

	const waitTurns = (count) =>
		until(
			`${count} finished agent turn(s)`,
			300000,
			() => finishedTurns(app.snap("-i")) >= count,
		);

	async function agentEdit(before) {
		await app.go(`${APP_URL}/new?project=${state.project}`);
		await app.ref("button", /^Model: /);
		await until("the model list", 60000, async () => {
			app.ab("find", "testid", "agent-picker", "click");
			await sleep(2000);
			return refOf(app.snap("-i"), "combobox", "Model");
		});
		// Agents list as they are found: wait for the chosen one before judging the tabs.
		const named = () =>
			tabsOf(app.snap("-i")).find(
				(t) => t.name === flags.agent && t.name !== "Starred",
			);
		const tab = await until(`the ${flags.agent} tab`, 90000, named).catch(
			(error) => {
				const names = tabsOf(app.snap("-i")).map((t) => t.name);
				throw new Error(
					`--agent ${flags.agent} matches no tab of the picker: ${names.join(", ")}`,
					{ cause: error },
				);
			},
		);
		if (!tab.selected)
			ok(app.ab("click", tab.ref), `click the ${flags.agent} tab`);
		await until(`the ${flags.agent} tab selected`, 20000, () =>
			tabsOf(app.snap("-i")).some((t) => t.name === flags.agent && t.selected),
		);
		ok(
			app.ab("fill", await app.ref("combobox", "Model"), flags.model),
			"search the model",
		);
		await app.click(
			"option",
			new RegExp(
				`^(?:Claude )?${flags.model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`,
			),
		);
		await app.click("button", /^Permission: /);
		await app.click("button", /^Auto-accept edits/);
		ok(app.ab("press", "Escape"), "close the agent panel");
		await sendPrompt(
			/^(Ask anything|Ask or describe a change)$/,
			`Create a file named ${PROOF} in the repository root containing exactly the single line: ${nonce}. Do not change any other file. Reply done when finished.`,
		);
		state.url = await until("the thread page", 90000, () => {
			const u = app.url();
			return /\/threads\/[0-9a-f-]{36}/.test(u) ? u : "";
		});
		state.thread = state.url.match(/threads\/([0-9a-f-]{36})/)[1];
		await waitTurns(1);
		const page = app.snap();
		save("thread-page.txt", page);
		const ran = page.match(/button "Model: [^"]* · via ([^"]+)"/)?.[1];
		if (ran !== flags.agent)
			throw new Error(
				`the thread ran on ${ran ? `"${ran}"` : "an agent the page does not name"}, not "${flags.agent}"`,
			);
		if (checkout().worktrees.length !== before.worktrees.length + 1)
			throw new Error("the thread made no worktree");
		return `thread ${state.thread} (agent ${ran}, model ${flags.model})`;
	}

	/** A hinted row's words are in its aria-description; a value row's are in its text. */
	const readRows = (page) => {
		const rows = page.evaluate(
			`Object.fromEntries([...document.querySelectorAll('[data-testid=setting-about], [data-testid=about-channel]')].map((e) => [e.innerText.split('\\n')[0], e.getAttribute('aria-description') ?? e.innerText.split('\\n').slice(1).join(' ').trim()]))`,
		);
		const install = page.evaluate(
			`document.querySelector('section[data-testid=about-install]')?.innerText ?? ''`,
		);
		rows.Version = install.match(/^Version\s+([^\s,]+)/m)?.[1];
		rows["Installed with"] = install.match(/^Installed with\s*\n(.+)$/m)?.[1];
		return rows.Channel &&
			rows["Release channel"] &&
			rows.Version &&
			rows["Installed with"]
			? rows
			: null;
	};

	/** Stable, Nightly, then Stable through the UI, each read again after a reload. */
	async function switchChannel(page, origin, shot) {
		const read = async (channel) => {
			await page.go(`${origin}/settings?tab=about`);
			return until(`About showing ${channel}`, 60000, () => {
				const rows = readRows(page);
				return rows?.Channel === channel ? rows : null;
			});
		};
		const choose = async (channel) => {
			await page.press("combobox", "Release channel");
			await page.click("option", channel);
			await until(`${channel} saved`, 30000, () => {
				return readRows(page)?.Channel === channel;
			});
		};
		const before = await read("Stable");
		await choose("Nightly");
		const nightly = await read("Nightly");
		page.ab("screenshot", join(out, shot));
		await choose("Stable");
		const after = await read("Stable");
		for (const rows of [nightly, after])
			if (rows.Version !== before.Version)
				throw new Error(
					`switching channel changed the installed version from "${before.Version}" to "${rows.Version}"`,
				);
		return before;
	}

	async function installedAbout() {
		await app.go(`${APP_URL}/settings?tab=about`);
		const rows = await until("About's rows", 60000, () => readRows(app));
		save("about.txt", app.snap());
		app.ab("screenshot", join(out, "about.png"));
		if (rows.Version !== ctx.version)
			throw new Error(
				`About's Version reads "${rows.Version}", not "${ctx.version}"`,
			);
		await switchChannel(app, APP_URL, "about-installed-nightly.png");
		return `version ${ctx.version}, Installed with ${rows["Installed with"]}: About read Stable, then Nightly after a reload, then Stable again; the version did not change`;
	}

	async function npmChannel() {
		const npmEnv = {
			...env,
			PRISMALENS_HOME: join(dirs.npm, "workspace"),
			PRISMALENS_INSTALL_DIR: join(dirs.npm, "launcher"),
		};
		const prefix = join(dirs.npm, "prefix");
		mkdirSync(prefix, { recursive: true });
		const npm = win ? "npm.cmd" : "npm";
		ok(
			exec(
				npmEnv,
				npm,
				["install", "-g", "--prefix", prefix, `prismalens@${ctx.version}`],
				{ timeout: LONG_MS },
			),
			"npm install -g prismalens",
		);
		const bin = win
			? join(prefix, "prismalens.cmd")
			: join(prefix, "bin", "prismalens");
		// The launcher downloads its runtime on this first run.
		await warmLauncher(
			(args) => exec(npmEnv, bin, args, { timeout: LONG_MS }),
			npmEnv.PRISMALENS_INSTALL_DIR,
			ctx.version,
		);
		const server = platform.serve(
			bin,
			["up", "--port", String(NPM_PORT), "--no-open"],
			npmEnv,
		);
		const page = browser("release-journey-npm");
		try {
			await until("the npm copy", 180000, () => health(NPM_PORT));
			const link = ok(
				exec(npmEnv, bin, ["pair", "--operator"]),
				"prismalens pair",
			).match(/https?:\/\/\S+\/pair#\S+/)?.[0];
			if (!link) throw new Error("prismalens pair printed no link");
			ok(page.ab("open", link), "open the pairing link");
			const first = await until("the signed-in app", 60000, () => {
				const snap = page.snap("-i");
				if (snap.includes("What should we work on?")) return "home";
				return snap.includes('button "Skip"') ? "welcome" : "";
			});
			// A fresh workspace opens on the import offer, which holds every other page.
			if (first === "welcome") {
				await page.testid("welcome-skip");
				await until("Home", 60000, () =>
					page.snap("-i").includes("What should we work on?"),
				);
			}
			const before = await switchChannel(
				page,
				`http://127.0.0.1:${NPM_PORT}`,
				"about-nightly.png",
			);
			return `npm install -g (Installed with ${before["Installed with"]}): About read Stable, then Nightly after a reload, then Stable again`;
		} finally {
			page.ab("close");
			platform.stopServer(server, ctx);
		}
	}

	const startedAt = new Date().toISOString();
	console.log(`Journey root: ${root}\nEvidence: ${out}`);
	try {
		await step(`Preflight: ${platform.os} with the tools`, async () => {
			if (process.platform !== platform.id)
				throw new Error(`this journey runs on ${platform.os}`);
			ok(
				run(
					win ? "npm.cmd" : "npm",
					["install", "--prefix", dirs.tools, AGENT_BROWSER],
					{ timeout: LONG_MS },
				),
				"npm install of the browser tool",
			);
			ok(
				run(
					tool,
					["install", ...(process.platform === "linux" ? ["--with-deps"] : [])],
					{ timeout: LONG_MS },
				),
				"agent-browser install",
			);
			for (const port of [APP_PORT, NPM_PORT, DEBUG_PORT])
				if ((await health(port)) !== false)
					throw new Error(
						`port ${port} is in use; quit the running PrismaLens first`,
					);
			await platform.preflight(ctx);
			const pin = flags.version?.replace(/^v/, "");
			if (pin) {
				ctx.version = pin;
				return `this run installs the pinned ${pin}`;
			}
			const gh = await within(
				"https://api.github.com/repos/prismalens/prismalens/releases/latest",
				30_000,
				ghToken ? { headers: { authorization: `Bearer ${ghToken}` } } : {},
			);
			ctx.version = (await gh.json()).tag_name?.replace(/^v/, "") ?? "";
			if (!ctx.version)
				throw new Error(`releases/latest answered ${gh.status} with no tag`);
			return `this run installs releases/latest, ${ctx.version}`;
		});

		await step(`Install by the advertised path (${flags.install})`, () =>
			platform.install(ctx),
		);

		await step(
			"pl doctor passes",
			() => {
				const r = run(ctx.pl, ["doctor"]);
				save("doctor.txt", r.out);
				ok(r, "pl doctor");
				return "exit 0; doctor does not check coding agents (the app's Settings → Agents does)";
			},
			{ skip: ctx.pl ? "" : `the ${flags.install} installs no pl command` },
		);

		await step("Seed a disposable project and agent history", seed);

		await step("Open the app from its launcher", async () => {
			await platform.launch(ctx);
			const title = await attach();
			app.ab("screenshot", join(out, "first-window.png"));
			return `window "${title}", backend healthy on ${APP_PORT}`;
		});

		await step(
			"Import the seeded project: selection, dedupe, off-machine watch",
			importProjects,
		);
		await step(
			"Import again: a saved project is not offered twice",
			importAgain,
		);

		const before = checkout();
		await step("A signed-in agent makes a known edit in a thread", () =>
			agentEdit(before),
		);

		await step("The diff shows in the thread", async () => {
			await app.click("button", /^Changes /);
			// The prompt holds the nonce too, so only the file's own added lines count.
			const added = () =>
				app.evaluate(
					`(() => { const out = []; const walk = (node) => { for (const e of node.querySelectorAll('*')) { if (e.dataset.lineType === 'change-addition') out.push(e.textContent.trim()); if (e.shadowRoot) walk(e.shadowRoot); } }; const pane = document.querySelector('[aria-label="Changes to ${PROOF}"]'); if (pane) walk(pane); return out; })()`,
				);
			await until("the nonce on an added line of the diff", 60000, () => {
				// A narrower window lists the files first and shows a file's diff once picked.
				if (!app.snap().includes(`Changes to ${PROOF}`)) {
					const file = refOf(app.snap("-i"), "treeitem", PROOF);
					if (file) app.ab("click", file);
				}
				return added().includes(nonce);
			});
			app.ab("screenshot", join(out, "thread-diff.png"));
			save("thread-diff.txt", app.snap());
			return `"Changes to ${PROOF}" has ${nonce} on an added line`;
		});

		await step(
			"The edit is in the thread's worktree and the checkout is untouched",
			() => {
				const after = checkout();
				const problem = checkoutProblem(before, after, PROOF);
				if (problem) throw new Error(problem);
				state.worktree =
					after.worktrees.find((w) =>
						w.path.replaceAll("\\", "/").includes(state.thread),
					)?.path ?? "";
				if (!state.worktree)
					throw new Error(
						`no worktree names thread ${state.thread}: ${JSON.stringify(after.worktrees)}`,
					);
				const text = readFileSync(join(state.worktree, PROOF), "utf8").trim();
				if (text !== nonce)
					throw new Error(
						`${PROOF} holds ${JSON.stringify(text)}, expected ${nonce}`,
					);
				save("worktrees.txt", git(alpha, "worktree", "list", "--porcelain"));
				return `worktree ${state.worktree}; original HEAD ${after.head.slice(0, 7)} clean, no ${PROOF}`;
			},
		);

		await step(
			"Close the window: the app keeps running, then end it",
			async () => {
				app.ab("eval", "window.close()");
				await until(
					"the window to close",
					30000,
					async () => (await targets())?.length === 0,
				);
				await sleep(3000);
				if ((await health()) !== true)
					throw new Error("closing the window left no healthy backend");
				app.ab("close");
				await platform.quit(ctx);
				await until(
					"the backend to stop",
					30000,
					async () => (await health()) === false,
				);
				return "window closed with the backend still answering; ending the app stopped it";
			},
		);

		await step("Reopen from the launcher", async () => {
			await platform.launch(ctx);
			const title = await attach();
			await until("the thread listed", 60000, () =>
				app.evaluate(
					`!!document.querySelector('a[href*="/threads/${state.thread}"]')`,
				),
			);
			return `window "${title}" lists the thread`;
		});

		await step(
			"A follow-up after reopen runs in the same worktree",
			async () => {
				// Opened from the list, as a person does.
				await app.evaluate(
					`document.querySelector('a[href*="/threads/${state.thread}"]').click() ?? true`,
				);
				await until("the thread page", 60000, () =>
					app.url().includes(state.thread),
				);
				await until(
					"the first turn",
					60000,
					() => finishedTurns(app.snap("-i")) >= 1,
				);
				await sendPrompt(
					"Reply",
					`Append a second line to ${PROOF}: ${nonce}-2. Keep the first line. Reply done.`,
				);
				await waitTurns(2);
				const after = checkout();
				const problem = checkoutProblem(before, after, PROOF);
				if (problem) throw new Error(problem);
				const lines = readFileSync(join(state.worktree, PROOF), "utf8")
					.trim()
					.split(/\r?\n/);
				if (lines.join("|") !== `${nonce}|${nonce}-2`)
					throw new Error(`${PROOF} holds ${JSON.stringify(lines)}`);
				return `${state.worktree} now holds both lines; still ${after.worktrees.length} worktrees`;
			},
		);

		await step("About shows the version and channel", installedAbout);
		await step("Switch channel, and About shows it", npmChannel);

		await step("Quit and uninstall", async () => {
			app.ab("close");
			await platform.quit(ctx);
			const detail = await platform.uninstall(ctx);
			if (!existsSync(join(dirs.workspace, "data", "prismalens.db")))
				throw new Error("the workspace did not survive the uninstall");
			return `${detail}; workspace kept`;
		});
	} catch (error) {
		process.exitCode = 1;
		// A step prints its own failure; this keeps one thrown outside a step visible.
		if (!steps.some((s) => s.status === "fail")) console.error(error);
		if ((await targets())?.length) {
			app.ab("screenshot", join(out, "failure.png"));
			try {
				save("failure.txt", `${app.url()}\n${app.snap()}`);
			} catch (unseen) {
				console.error(`no failure snapshot: ${unseen.message}`);
			}
		}
		const logs = join(dirs.workspace, "logs");
		if (existsSync(logs))
			for (const name of readdirSync(logs))
				save(`app-${name}`, readFileSync(join(logs, name), "utf8"));
	} finally {
		app.ab("close");
		try {
			await platform.cleanup(ctx);
		} catch (error) {
			console.error(`cleanup: ${error.message}`);
		}
		canary?.close();
		notes.push(...platform.notes(ctx));
		const report = renderReport({
			os: `${platform.os} (${flags.install})`,
			version: ctx.version || "(unresolved)",
			startedAt,
			steps,
			notes,
		});
		save("report.md", report);
		console.log(`\n${report}`);
		if (!flags.keep && process.exitCode !== 1)
			rmSync(root, { recursive: true, force: true, maxRetries: 5 });
	}
	// A helper left running after a failed step must not hold the run open.
	process.exit(process.exitCode ?? 0);
}
