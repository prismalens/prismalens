#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// One simulated PrismaLens for every consumer (#1101): Playwright, CI, walks, lanes. `up`
// boots the app on free ports with the fake agents, puts it into each condition the profile
// selects (the registry's `stage`), starts the triggers and writes a sheet; `down` kills
// only what `up` recorded. Profiles and conditions are registry data, never flags here.
//   pnpm sim up [--profile bare|ci|all|<condition>] [--only a,b] [--ref <branch|sha>] [--mode packed|built|dev] [--rebuild] [--measure]
//   pnpm sim down
//   pnpm sim pair                 (a fresh one-time sign-in link, direct and through the slow link)
//   pnpm sim restart              (restarts the app's server mid-run, as host.restart does)
//   pnpm sim judge-evidence       (scripts/sim/judge-evidence.mjs)
//   pnpm sim bar-checks           (scripts/sim/bar-checks.mjs: #1101's checked and static bar items)
//   pnpm sim recall make|score    (scripts/sim/recall.mjs: the judges' planted-defect test)
//   pnpm sim real-agent           (scripts/sim/real-agent.mjs: one small task with an installed agent)
//   pnpm sim report [--base <dir|sha>] [--compare <old> <new>]   (scripts/sim/report.mjs)
//   pnpm sim f1 [--case h|f|all]  (scripts/sim/f1.mjs: the F1 first-run journeys, stamped)
//   pnpm sim import | replay      (scripts/sim/replay.mjs: recorded threads played live, docs/contributing/replay.md)
//   pnpm sim baseline             (scripts/sim/baseline.mjs: up, report, judge-evidence, f1, down)
import { execFileSync, execSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cpuLoad } from "../../packages/@prismalens/registry/src/ui/stamp.ts";
import { buildForSim } from "../build-cache.mjs";
import { freePort, pairClient } from "../fakes/conditions/lib.mjs";
import { installFakeAgent } from "../fakes/fake-acp-agent.mjs";
import {
	liveLinks,
	readyTail,
	renderSheet,
	runLine,
	runNode,
	simDevEnv,
} from "./lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SIM = resolve(process.env.PRISMALENS_SIM_DIR ?? join(ROOT, ".sim"));
const STATE = join(SIM, "state.json");
/** The server `restart` started last; `up` may still be writing STATE, so it lives apart. */
const RESPAWNED = join(SIM, "respawned.json");
const PRELOAD = pathToFileURL(
	join(ROOT, "scripts/fakes/conditions/api-preload.mjs"),
).href;

/** @param {string} name */
const opt = (name) => {
	const i = process.argv.indexOf(name);
	return i > -1 ? process.argv[i + 1] : undefined;
};
const flag = (/** @type {string} */ name) => process.argv.includes(name);
const sleep = (/** @type {number} */ ms) =>
	new Promise((r) => setTimeout(r, ms));
const log = (/** @type {string} */ m) => console.log(`[sim] ${m}`);

/**
 * @typedef {{ id: string, simulator: { id: string, api?: string }, stage?: { run: string, live: string, order?: "first" | "last" }, probe?: { run: string }, trigger?: { run: string, on: "schedule" | "button", atS?: number | "mid" }, walks: string[] }} SimCondition
 */

/** The registry's CLI, as JSON. */
const registry = (/** @type {string[]} */ args) =>
	JSON.parse(
		execFileSync(
			process.execPath,
			[
				"packages/@prismalens/registry/src/cli.ts",
				"--config",
				"packages/frontend/registry.config.json",
				...args,
			],
			{ windowsHide: true, cwd: ROOT, encoding: "utf8" },
		),
	);

/** The seeds a profile adds after its stages (the 5,000-item thread), from the registry. @returns {{ id: string, run: string, live: string }[]} */
const profileSeeds = (/** @type {string} */ profile) =>
	registry(["profile", profile, "--seeds", "--json"]);

/** The command a person runs to mint another sign-in link for this sim. */
const pairCommand = () =>
	`${process.env.PRISMALENS_SIM_DIR ? `PRISMALENS_SIM_DIR=${SIM} ` : ""}pnpm sim pair`;

/** A one-time sign-in link on `host`, minted for the server's workspace. */
function pairLink(
	/** @type {Record<string, string | undefined>} */ env,
	/** @type {string} */ host,
) {
	try {
		const out = execSync(
			"pnpm --silent --filter prismalens dev pair --operator",
			{ windowsHide: true, cwd: ROOT, env, encoding: "utf8" },
		);
		const token = out.match(/\/pair#([^\s#]+)/)?.[1];
		return token ? `${host}/pair#${token}` : null;
	} catch {
		return null;
	}
}

/** Opts each agent whose adapter is one of the `installed` fakes into the copy on PATH. */
async function useFakeAdapters(
	/** @type {string} */ url,
	/** @type {Record<string, string | undefined>} */ env,
	/** @type {string[]} */ installed,
) {
	// Built output, so imported only once a sim needs it.
	const { HARNESS_REGISTRY } = await import(
		"../../packages/@prismalens/config/dist/harness.js"
	);
	const ownAdapter = Object.fromEntries(
		Object.values(HARNESS_REGISTRY)
			.filter((h) => h.adapterPackage && installed.includes(h.binary))
			.map((h) => [h.id, true]),
	);
	const { api } = await pairClient(url, env);
	await api("/settings/harness", { method: "PATCH", body: { ownAdapter } });
}

/** The selected conditions, read from the registry. @returns {SimCondition[]} */
function selected(/** @type {string} */ profile, /** @type {string[]} */ only) {
	// --only names conditions by id whatever the profile, so `--profile bare --only x` stages x.
	if (only.length)
		return only.map((id) => {
			const [c] = /** @type {SimCondition[]} */ (
				registry(["profile", id, "--json"])
			);
			if (c?.id !== id)
				throw new Error(
					`--only names ${id}, which is not a condition: pnpm registry ls condition`,
				);
			return c;
		});
	return /** @type {SimCondition[]} */ (
		registry(["profile", profile, "--json"])
	);
}

/** Kills a process and everything it started. */
function killTree(/** @type {number} */ pid) {
	try {
		if (process.platform === "win32")
			execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
				windowsHide: true,
				stdio: "ignore",
			});
		else process.kill(-pid, "SIGKILL");
		return true;
	} catch {
		try {
			process.kill(pid, "SIGKILL");
			return true;
		} catch {
			return false;
		}
	}
}

/** Polls until `url` answers 2xx; gives up at once if the process `pid` has exited. */
async function ready(/** @type {string} */ url, timeoutMs, pid = 0) {
	const until = Date.now() + timeoutMs;
	while (Date.now() < until) {
		if (pid && !alive(pid))
			throw new Error(`the app exited before ${url} answered; see .sim/logs`);
		const ok = await fetch(url)
			.then((r) => r.ok)
			.catch(() => false);
		if (ok) return;
		await sleep(1000);
	}
	throw new Error(`${url} did not answer within ${timeoutMs / 1000} s`);
}

function alive(/** @type {number} */ pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Writes the state file; `up` points it at its own state once it has one. */
let persist = () => {};

/**
 * @typedef {{ cmd: string, args: string[], cwd: string, env: Record<string, string | undefined> }} Respawn
 * @typedef {{ pid: number, what: string, respawn?: Respawn }} Proc
 */

/** Only what `up` changed in the environment, so a state file never copies the caller's whole env. */
const envDelta = (/** @type {Record<string, string | undefined>} */ env) =>
	Object.fromEntries(
		// The app's own settings always: a restart must land on this sim's port and workspace (#1133).
		Object.entries(env).filter(
			([k, v]) => k.startsWith("PRISMALENS_") || process.env[k] !== v,
		),
	);

/** A detached child with its output in `<sim>/logs/<name>.log`; its pid is recorded. */
function background(
	/** @type {string} */ name,
	/** @type {string} */ cmd,
	/** @type {string[]} */ args,
	/** @type {Record<string, string | undefined>} */ env,
	/** @type {Proc[]} */ pids,
	cwd = ROOT,
	/** The server `pnpm sim restart` starts again. */
	restartable = false,
) {
	mkdirSync(join(SIM, "logs"), { recursive: true });
	const fd = openSync(join(SIM, "logs", `${name}.log`), "a");
	const child = spawn(cmd, args, {
		cwd,
		env,
		detached: true,
		stdio: ["ignore", fd, fd],
		windowsHide: true,
	});
	child.unref();
	if (!child.pid) throw new Error(`could not start ${name}`);
	pids.push({
		pid: child.pid,
		what: name,
		...(restartable ? { respawn: { cmd, args, cwd, env: envDelta(env) } } : {}),
	});
	// Recorded at once, so a `down` during a long boot still finds it.
	persist();
	return child.pid;
}

/**
 * Children the caller (Playwright) owns through this process: they end with it, also on a
 * force-kill, which on Windows runs no exit handler.
 */
/** Ends `kids` with this process, however it ends; returns how to add a child started later. */
function ownChildren(/** @type {number[]} */ kids) {
	const stop = () => {
		for (const pid of kids) killTree(pid);
	};
	process.on("exit", stop);
	// A force-kill (Windows) runs no exit handler, so a watchdog outlives this process
	// and ends the servers once it is gone.
	const watchdog = (/** @type {number[]} */ pids) =>
		spawn(
			process.execPath,
			[
				"-e",
				`const [sim,...kids]=process.argv.slice(1).map(Number);const t=setInterval(()=>{try{process.kill(sim,0)}catch{clearInterval(t);for(const k of kids)try{require("node:child_process").execFileSync(process.platform==="win32"?"taskkill":"kill",process.platform==="win32"?["/PID",String(k),"/T","/F"]:["-9",String(-k)],{stdio:"ignore"})}catch{}}},1000)`,
				String(process.pid),
				...pids.map(String),
			],
			{ detached: true, stdio: "ignore", windowsHide: true },
		).unref();
	watchdog(kids);
	for (const sig of ["SIGINT", "SIGTERM"])
		process.on(sig, () => {
			stop();
			process.exit(143);
		});
	return (/** @type {number} */ pid) => {
		kids.push(pid);
		watchdog([pid]);
	};
}

/**
 * A foreground sim restarts its API when a test writes `<sim>/restart-request`, and answers
 * in `<sim>/restart-done` with the old and new pids (`e2e/journeys/restart-reopen.spec.ts`).
 */
function watchRestartRequest(
	/** @type {() => Promise<{ oldPid?: number; newPid?: number }>} */ restartApi,
) {
	const request = join(SIM, "restart-request");
	const done = join(SIM, "restart-done");
	mkdirSync(SIM, { recursive: true });
	rmSync(request, { force: true });
	let busy = false;
	setInterval(() => {
		if (busy || !existsSync(request)) return;
		busy = true;
		rmSync(request, { force: true });
		rmSync(done, { force: true });
		// Written whole, then renamed: the test reads it as soon as it exists.
		const answer = (/** @type {unknown} */ body) => {
			writeFileSync(`${done}.tmp`, JSON.stringify(body));
			renameSync(`${done}.tmp`, done);
		};
		restartApi()
			.then(answer)
			.catch((e) => answer({ error: String(e) }))
			.finally(() => {
				busy = false;
			});
	}, 200).unref();
}

/**
 * Boots the shipped artifact through scripts/pl-up-e2e.mjs, on one port. A caller that set
 * PL_UP_PORT and PL_UP_PREFIX (Playwright's pl-up project) keeps them.
 */
async function bootPacked(env, pids, foreground) {
	const port = env.PL_UP_PORT ?? String(await freePort());
	const prefix = env.PL_UP_PREFIX ?? join(SIM, "prefix");
	if (!env.PL_UP_PREFIX) {
		rmSync(prefix, { recursive: true, force: true });
		mkdirSync(prefix, { recursive: true });
	}
	const full = { ...env, PL_UP_PORT: port, PL_UP_PREFIX: prefix };
	// The app reuses the packed tarball (so a restart installs the same one); --rebuild packs anew.
	if (flag("--rebuild") && env.PRISMALENS_TARBALL)
		throw new Error(
			"--rebuild packs anew, but PRISMALENS_TARBALL names an exact tarball: drop one of them.",
		);
	if (flag("--rebuild"))
		rmSync(join(ROOT, "packages/cli/dist-pack"), {
			recursive: true,
			force: true,
		});
	const script = join(ROOT, "scripts/pl-up-e2e.mjs");
	let app;
	if (foreground) {
		const c = spawn(process.execPath, [script], {
			windowsHide: true,
			cwd: ROOT,
			env: full,
			stdio: ["ignore", "inherit", "inherit"],
		});
		c.on("exit", (code) => process.exit(code ?? 1));
		app = c.pid ?? 0;
		ownChildren([app]);
	} else
		app = background(
			"app",
			process.execPath,
			[script],
			// A restart installs the tarball it already packed.
			{ ...full, PL_UP_REUSE_TARBALL: "1" },
			pids,
			ROOT,
			true,
		);
	const url = `http://127.0.0.1:${port}`;
	log(`packing and booting pl up on ${url}`);
	await ready(`${url}/health`, 900_000, app);
	return { url, workspace: join(prefix, "workspace"), health: `${url}/health` };
}

/**
 * Production mode from this checkout: a `vite build` the API serves on its one port, as
 * `pl up` serves it, so no dev server re-optimizes mid-run. The build is skipped when its
 * sources are unchanged (build-cache.mjs); --rebuild forces it, PRISMALENS_SIM_PREBUILT=1 skips it.
 */
async function bootBuilt(env, pids, foreground) {
	const dist = join(ROOT, "packages/frontend/dist/client");
	if (env.PRISMALENS_SIM_PREBUILT !== "1")
		buildForSim({ force: flag("--rebuild"), quiet: foreground, log });
	if (!existsSync(join(dist, "index.html")))
		throw new Error(`no built frontend at ${dist}; run vite build first`);
	const api = env.PRISMALENS_PORT ?? String(await freePort());
	const url = `http://localhost:${api}`;
	return bootDev(
		{
			...env,
			PRISMALENS_PORT: api,
			PRISMALENS_FRONTEND_URL: url,
			PRISMALENS_STATIC_DIR: dist,
		},
		pids,
		foreground,
		true,
	);
}

/** Starts the API and Vite from this checkout, as the dev loop runs them; `apiOnly` serves a build instead. */
async function bootDev(env, pids, foreground, apiOnly = false) {
	const api = env.PRISMALENS_PORT ?? String(await freePort());
	const ui = env.PRISMALENS_FRONTEND_PORT ?? String(await freePort());
	const url = env.PRISMALENS_FRONTEND_URL ?? `http://localhost:${ui}`;
	const full = simDevEnv(env, SIM, { api, ui, url });
	const workspace = full.PRISMALENS_HOME;
	mkdirSync(workspace, { recursive: true });
	const lines = [
		["api", process.execPath, ["dist/src/main.js"], join(ROOT, "packages/api")],
		// Vite straight from node: through pnpm and a PATH shim, a tree kill missed it.
		[
			"ui",
			process.execPath,
			["node_modules/vite/bin/vite.js", "dev", "--strictPort"],
			join(ROOT, "packages/frontend"),
		],
	].filter(([name]) => !apiOnly || name === "api");
	if (foreground) {
		// Playwright owns these: they share its process group and print to its pipe. Ready is
		// each server's own line, never a URL probe, which can hang under WSL2 (playwright.config.ts).
		const want = { api: /API running on/, ui: /Local:/ };
		/** @type {Set<string>} */
		const seen = new Set();
		const tail = { api: "", ui: "" };
		/** @type {() => void} */
		let allSeen = () => {};
		const both = new Promise((r) => {
			allSeen = () => r(undefined);
		});
		/** @type {Set<import("node:child_process").ChildProcess>} */
		const restarting = new Set();
		const run = (/** @type {(typeof lines)[number]} */ line) => {
			const [name, cmd, args, cwd] = line;
			const key = /** @type {"api" | "ui"} */ (name);
			const c = spawn(
				/** @type {string} */ (cmd),
				/** @type {string[]} */ (args),
				{
					windowsHide: true,
					cwd: /** @type {string} */ (cwd),
					env: full,
					stdio: ["ignore", "pipe", "pipe"],
				},
			);
			tail[key] = "";
			c.stdout?.on("data", (d) => {
				process.stdout.write(d);
				// Colour codes split "Local:"; a ready line may also straddle two chunks.
				const r = readyTail(tail[key], String(d), want[key]);
				tail[key] = r.tail;
				if (r.ready) {
					seen.add(key);
					c.emit("ready");
				}
				if (seen.size === lines.length) allSeen();
			});
			c.stderr?.on("data", (d) => process.stderr.write(d));
			c.on("exit", (code) => {
				if (restarting.delete(c)) return;
				log(`${name} exited with ${code}`);
				process.exit(code ?? 1);
			});
			return c;
		};
		const children = lines.map(run);
		const own = ownChildren(children.flatMap((c) => (c.pid ? [c.pid] : [])));
		const apiAt = lines.findIndex(([name]) => name === "api");
		// A journey restarts the API as a crash does (#1334 L3-06): the agent tree it started is left behind.
		watchRestartRequest(async () => {
			const old = children[apiAt];
			restarting.add(old);
			const exited = new Promise((r) => old.once("exit", r));
			old.kill("SIGKILL");
			await exited;
			const fresh = run(lines[apiAt]);
			children[apiAt] = fresh;
			if (fresh.pid) own(fresh.pid);
			await new Promise((r) => fresh.once("ready", r));
			return { oldPid: old.pid, newPid: fresh.pid };
		});
		await both;
		return {
			url,
			workspace,
			env: full,
			health: `http://127.0.0.1:${api}/health`,
		};
	} else
		for (const [name, cmd, args, cwd] of lines)
			background(
				/** @type {string} */ (name),
				/** @type {string} */ (cmd),
				/** @type {string[]} */ (args),
				full,
				pids,
				/** @type {string} */ (cwd),
				name === "api",
			);
	await ready(`http://127.0.0.1:${api}/health`, 120_000);
	await ready(url, 120_000);
	return {
		url,
		workspace,
		env: full,
		health: `http://127.0.0.1:${api}/health`,
	};
}

/** Builds `ref` in a fresh worktree and runs `up` there; this checkout only points at it. */
function upInWorktree(/** @type {string} */ ref) {
	const dir = join(
		ROOT,
		".claude",
		"worktrees",
		`sim-${ref.replace(/[^\w.-]/g, "-")}`,
	);
	// A commit is checked out as itself; a branch at its newest pushed head.
	const sha = /^[0-9a-f]{7,40}$/.test(ref);
	const at = sha ? ref : `origin/${ref}`;
	if (!sha)
		execFileSync("git", ["fetch", "-q", "origin", ref], {
			windowsHide: true,
			cwd: ROOT,
			stdio: "inherit",
		});
	if (existsSync(dir))
		execFileSync("git", ["-C", dir, "checkout", "-q", "--detach", at], {
			windowsHide: true,
			stdio: "inherit",
		});
	else
		execFileSync("git", ["worktree", "add", "-q", "--detach", dir, at], {
			windowsHide: true,
			cwd: ROOT,
			stdio: "inherit",
		});
	log(`installing ${ref} in ${dir}`);
	execSync("pnpm install --frozen-lockfile", {
		windowsHide: true,
		cwd: dir,
		stdio: "inherit",
	});
	const args = process.argv
		.slice(2)
		.filter((a, i, all) => a !== "--ref" && all[i - 1] !== "--ref");
	mkdirSync(SIM, { recursive: true });
	writeFileSync(STATE, JSON.stringify({ delegate: dir }, null, "\t"));
	execFileSync(process.execPath, [join(dir, "scripts/sim/sim.mjs"), ...args], {
		windowsHide: true,
		cwd: dir,
		stdio: "inherit",
	});
}

async function up() {
	const ref = opt("--ref");
	if (ref) return upInWorktree(ref);
	// In the foreground the caller (Playwright) owns the stack, its PATH and its fakes.
	const foreground = flag("--foreground");
	if (!foreground && existsSync(STATE)) {
		log("a previous sim is recorded; taking it down first");
		down();
	}
	// Sampled before anything starts, so a report can tell an idle machine from a busy one.
	const loadPct = await cpuLoad(1000);
	const started = Date.now();
	const profile = opt("--profile") ?? "bare";
	const only = (opt("--only") ?? "").split(",").filter(Boolean);
	const mode = opt("--mode") ?? "packed";
	const conditions = selected(profile, only);
	if (!foreground) rmSync(SIM, { recursive: true, force: true });
	mkdirSync(join(SIM, "logs"), { recursive: true });

	const fakebin = join(SIM, "fakebin");
	const fakes = join(SIM, "fakes-state");
	mkdirSync(fakebin, { recursive: true });
	// --real-agents: the agents installed on this machine answer, not the fakes (pnpm sim real-agent).
	const fakeAgents = !foreground && !flag("--real-agents");
	const installed = fakeAgents
		? installFakeAgent(fakebin, { mcp: true, stateDir: fakes }).map((p) =>
				basename(p),
			)
		: [];
	// The caller's PRISMALENS_CONDITIONS add preload-only fakes no condition names, e.g. fake-code-host.
	const api = [
		...new Set([
			...conditions.flatMap((c) => (c.simulator.api ? [c.simulator.api] : [])),
			...(process.env.PRISMALENS_CONDITIONS ?? "").split(",").filter(Boolean),
		]),
	];
	const run =
		process.env.PRISMALENS_RUN_ID ??
		`sim-${new Date().toISOString().replace(/[:.]/g, "-")}`;
	/** @type {Record<string, string | undefined>} */
	const env = {
		...process.env,
		PATH: fakeAgents
			? `${fakebin}${delimiter}${process.env.PATH ?? ""}`
			: process.env.PATH,
		PRISMALENS_TELEMETRY: process.env.PRISMALENS_TELEMETRY ?? "off",
		PRISMALENS_RUN_ID: run,
		PRISMALENS_SIM_LOAD: String(loadPct),
		PRISMALENS_SIM_MODE: mode,
		PRISMALENS_SIM_PROFILE: profile,
		PRISMALENS_SIM_CONDITIONS: conditions.map((c) => c.id).join(","),
		// One folder per run: score-check reads the run id from the folder's name.
		PRISMALENS_STAMP_DIR: join(SIM, "stamps", run),
		PRISMALENS_SIM_DIR: SIM,
		PRISMALENS_FAKES_STATE: fakes,
		PRISMALENS_CONDITIONS_STATE: join(SIM, "conditions"),
		PRISMALENS_SLOW_LINK_PORT: String(await freePort()),
		PRISMALENS_TOXIPROXY_PORT: String(await freePort()),
		...(api.length
			? {
					PRISMALENS_CONDITIONS: api.join(","),
					NODE_OPTIONS:
						`${process.env.NODE_OPTIONS ?? ""} --import ${PRELOAD}`.trim(),
				}
			: {}),
	};
	/** @type {Proc[]} */
	const pids = [];
	const state = {
		root: ROOT,
		profile,
		only,
		mode,
		run,
		loadPct,
		pids,
		started: new Date(started).toISOString(),
	};
	const save = (/** @type {Record<string, unknown>} */ more = {}) => {
		if (!foreground)
			writeFileSync(STATE, JSON.stringify({ ...state, ...more }, null, "\t"));
	};
	save();
	persist = () => save();
	const booted =
		mode === "dev"
			? await bootDev(env, pids, foreground)
			: mode === "built"
				? await bootBuilt(env, pids, foreground)
				: { ...(await bootPacked(env, pids, foreground)), env: undefined };
	save();
	/** @type {Record<string, string | undefined>} */
	const stageEnv = {
		...(booted.env ?? env),
		PRISMALENS_HOME: booted.workspace,
		// Stages are clients, never the server: the preload stays out of them.
		NODE_OPTIONS: process.env.NODE_OPTIONS,
	};
	const url = booted.url;
	save({ url, health: booted.health, workspace: booted.workspace });
	// A run takes an adapter on PATH only when opted in; before any stage starts one.
	if (fakeAgents) await useFakeAdapters(url, stageEnv, installed);
	log(`app ready on ${url}; staging ${conditions.length} condition(s)`);

	const rows = [];
	// A restart goes first, so it cuts off no other condition's run; being away goes last,
	// so no stage's browser visit ends the absence before a person arrives.
	const rank = (/** @type {SimCondition} */ c) =>
		c.stage?.order === "first" ? 0 : c.stage?.order === "last" ? 2 : 1;
	const ordered = [...conditions].sort((a, b) => rank(a) - rank(b));
	for (const c of ordered) {
		if (!c.stage) {
			rows.push({
				id: c.id,
				ok: false,
				ms: 0,
				links: [],
				live: "no stage",
				trigger: c.trigger,
			});
			continue;
		}
		const line = c.stage.run.replaceAll("{url}", url);
		log(`stage ${c.id}`);
		const r = runLine(line, stageEnv, join(SIM, "logs", `stage-${c.id}.log`));
		rows.push({
			id: c.id,
			ok: r.ok,
			ms: r.ms,
			links: liveLinks(r.out, url),
			live: c.stage.live,
			trigger: c.trigger,
			walks: c.walks,
		});
	}
	// The slow link's own state names its port and its server's pid.
	const linkState = join(SIM, "conditions", "slow-link");
	const slow = existsSync(join(linkState, "state.json"))
		? JSON.parse(readFileSync(join(linkState, "state.json"), "utf8"))
		: null;
	if (existsSync(join(linkState, "server.pid")))
		pids.push({
			pid: Number(readFileSync(join(linkState, "server.pid"), "utf8")),
			what: "toxiproxy",
		});
	const slowUrl = slow ? `http://${slow.host}:${slow.port}` : null;
	for (const r of rows)
		r.live = r.live.replaceAll(
			"{slowUrl}",
			slowUrl ?? "no slow link in this profile",
		);
	// --no-seeds: a caller that makes its own fixtures (the basic-journeys Windows leg) skips them.
	const seeds = flag("--no-seeds") ? [] : profileSeeds(profile);
	for (const seed of seeds) {
		log(`seed ${seed.id}`);
		const r = runLine(
			seed.run.replaceAll("{url}", url),
			stageEnv,
			join(SIM, "logs", `seed-${seed.id}.log`),
		);
		rows.push({
			id: `seed: ${seed.id}`,
			ok: r.ok,
			ms: r.ms,
			links: liveLinks(r.out, url),
			live: seed.live,
			walks: [],
		});
	}
	if (flag("--measure")) {
		const thread = rows.flatMap((r) => r.links)[0]?.split("/threads/")[1];
		for (const c of conditions) {
			if (!c.probe) continue;
			const line = c.probe.run
				.replaceAll("{url}", url)
				.replaceAll("{slowUrl}", slowUrl ?? url)
				.replaceAll("{thread}", thread ?? "");
			log(`probe ${c.id}`);
			const r = runLine(
				line,
				stageEnv,
				join(SIM, "logs", `probe-${c.id}.log`),
				// A census probe (net.slow-link) measures for most of an hour.
				3_600_000,
			);
			if (!r.ok) log(`probe ${c.id} failed; see .sim/logs/probe-${c.id}.log`);
		}
	}

	const pair = foreground ? null : pairLink(stageEnv, slowUrl ?? url);
	const controlPort = await freePort();
	const sheet = {
		profile,
		run,
		url,
		slowUrl,
		pair,
		control: `http://127.0.0.1:${controlPort}`,
		stamps: join(SIM, "stamps", run),
		pairCommand: pairCommand(),
		rows,
		upMs: 0,
	};
	writeFileSync(join(SIM, "sheet.json"), JSON.stringify(sheet, null, "\t"));
	if (!foreground)
		background(
			"control",
			process.execPath,
			[join(ROOT, "scripts/sim/control.mjs"), join(SIM, "sheet.json")],
			{
				...stageEnv,
				SIM_CONTROL_PORT: String(controlPort),
				PRISMALENS_SIM_DIR: SIM,
			},
			pids,
		);
	sheet.upMs = Date.now() - started;
	writeFileSync(join(SIM, "sheet.json"), JSON.stringify(sheet, null, "\t"));
	save({
		url,
		slowUrl,
		control: sheet.control,
		health: booted.health,
		workspace: booted.workspace,
	});
	const md = renderSheet(sheet);
	writeFileSync(join(SIM, "sheet.md"), md);
	console.log(md);
	log(
		`sheet: ${join(SIM, "sheet.md")}; up took ${Math.round(sheet.upMs / 1000)} s`,
	);
	// The line Playwright waits for.
	if (foreground) console.log(`sim: ready ${url}`);
}

/** `pnpm sim pair`: one fresh link per judge, each opening on the slow link. */
function pair() {
	if (!existsSync(STATE))
		throw new Error("no sim is up; run pnpm sim up first");
	const state = JSON.parse(readFileSync(STATE, "utf8"));
	if (state.delegate)
		return void execFileSync(
			process.execPath,
			[join(state.delegate, "scripts/sim/sim.mjs"), "pair"],
			{ windowsHide: true, cwd: state.delegate, stdio: "inherit" },
		);
	const env = { ...process.env, PRISMALENS_HOME: state.workspace };
	const slow = state.slowUrl ? pairLink(env, state.slowUrl) : null;
	const direct = pairLink(env, state.url);
	if (!slow && !direct) throw new Error("the pair command printed no link");
	if (slow) console.log(`Through the slow link (judges): ${slow}`);
	if (direct) console.log(`Direct: ${direct}`);
	console.log("Each link works once, for 15 minutes.");
}

/**
 * `pnpm sim restart`: stops the app's server and starts it again on the same ports and
 * workspace, as a host restart mid-run does; prints how long it was down.
 */
async function restart() {
	if (!existsSync(STATE))
		throw new Error("no sim is up; run pnpm sim up first");
	const state = JSON.parse(readFileSync(STATE, "utf8"));
	/** @type {Proc | undefined} */
	const proc = existsSync(RESPAWNED)
		? JSON.parse(readFileSync(RESPAWNED, "utf8"))
		: (state.pids ?? []).find((/** @type {Proc} */ p) => p.respawn);
	if (!proc?.respawn || !state.health)
		throw new Error(
			"this sim recorded no server to restart (a foreground run?)",
		);
	const started = Date.now();
	killTree(proc.pid);
	for (let i = 0; i < 60; i++) {
		const up = await fetch(state.health).then(
			() => true,
			() => false,
		);
		if (!up) break;
		await sleep(500);
	}
	// Always the server `up` recorded: a restart's own record kept only part of its env (#1133).
	const first = (state.pids ?? []).find((/** @type {Proc} */ p) => p.respawn);
	const { cmd, args, cwd, env } = first?.respawn ?? proc.respawn;
	// A sim recorded before #1133 lacks the port and workspace when `up`'s shell set them, and
	// came back on 6473 against another workspace: pin both from the sim's own state.
	const port = new URL(state.health).port;
	const own = {
		...(port ? { PRISMALENS_PORT: port } : {}),
		...(state.workspace ? { PRISMALENS_HOME: state.workspace } : {}),
	};
	/** @type {Proc[]} */
	const fresh = [];
	const pid = background(
		`${proc.what}-restart`,
		cmd,
		args,
		{ ...process.env, ...env, ...own },
		fresh,
		cwd,
		true,
	);
	writeFileSync(
		RESPAWNED,
		JSON.stringify({ ...fresh[0], what: proc.what }, null, "\t"),
	);
	await ready(state.health, 600_000, pid);
	// The lock still names the killed server, so `pl pair` saw no live owner: hand it on (#1133).
	const lockFile = state.workspace
		? join(state.workspace, "run", "prismalens.lock")
		: "";
	if (lockFile && existsSync(lockFile)) {
		const lock = JSON.parse(readFileSync(lockFile, "utf8"));
		const alive = (() => {
			try {
				process.kill(lock.pid, 0);
				return true;
			} catch {
				return false;
			}
		})();
		if (lock.pid !== pid && !alive)
			writeFileSync(lockFile, JSON.stringify({ ...lock, pid }));
	}
	const ms = Date.now() - started;
	console.log(`restarted ${proc.what} (pid ${proc.pid} -> ${pid}) in ${ms} ms`);
	return ms;
}

function down() {
	if (!existsSync(STATE)) {
		log("nothing recorded; nothing to take down");
		return;
	}
	const state = JSON.parse(readFileSync(STATE, "utf8"));
	if (state.delegate) {
		execFileSync(
			process.execPath,
			[join(state.delegate, "scripts/sim/sim.mjs"), "down"],
			{ windowsHide: true, cwd: state.delegate, stdio: "inherit" },
		);
		rmSync(STATE, { force: true });
		return;
	}
	const respawned = existsSync(RESPAWNED)
		? [JSON.parse(readFileSync(RESPAWNED, "utf8"))]
		: [];
	for (const { pid, what } of [...(state.pids ?? []), ...respawned].reverse())
		log(`${killTree(pid) ? "stopped" : "already gone"}: ${what} (${pid})`);
	rmSync(STATE, { force: true });
	rmSync(RESPAWNED, { force: true });
}

const cmd = process.argv[2];
if (cmd === "up")
	up().catch((e) => {
		console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
		process.exitCode = 1;
	});
else if (cmd === "down") down();
else if (cmd === "pair")
	try {
		pair();
	} catch (e) {
		console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
		process.exitCode = 1;
	}
else if (cmd === "restart")
	restart().catch((e) => {
		console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
		process.exitCode = 1;
	});
else if (cmd === "real-agent")
	import("./real-agent.mjs")
		.then((m) => m.main(process.argv.slice(3)))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "recall")
	import("./recall.mjs")
		.then((m) => m.main(process.argv.slice(3)))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "f1" || cmd === "baseline")
	import(cmd === "f1" ? "./f1.mjs" : "./baseline.mjs")
		.then((m) => m.main(process.argv.slice(3)))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "import" || cmd === "replay")
	import("./replay.mjs")
		.then((m) => m.main(cmd, process.argv.slice(3), SIM))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "judge-evidence")
	import("./judge-evidence.mjs")
		.then((m) => m.main(process.argv.slice(3)))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "bar-checks")
	import("./bar-checks.mjs")
		.then((m) => m.main(process.argv.slice(3)))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "report")
	import("./report.mjs")
		.then((m) => m.main(process.argv.slice(3)))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((e) => {
			console.error(`[sim] ${e instanceof Error ? e.message : String(e)}`);
			process.exitCode = 2;
		});
else if (cmd === "sheet" && existsSync(join(SIM, "sheet.md")))
	console.log(readFileSync(join(SIM, "sheet.md"), "utf8"));
else {
	console.log(
		"Usage: pnpm sim up [--profile bare|ci|all|<condition>] [--only a,b] [--ref <branch|sha>] [--mode packed|built|dev] [--rebuild] [--measure] [--foreground] [--real-agents] [--no-seeds]\n       pnpm sim down\n       pnpm sim sheet\n       pnpm sim pair\n       pnpm sim restart\n       pnpm sim judge-evidence [--out <dir>] [--references <dir>] [--themes dark,light] [--no-checks] [--checks-sim <dir>]\n       pnpm sim bar-checks [--out <dir>] [--sim <dir>] [--only 1,7] [--fast] [--report-only]\n       pnpm sim recall make --out <dir> --key <key.json> | score --key <key.json> --answers <result.md>\n       pnpm sim real-agent [--agent claude-code|codex] [--case rewind] [--out <dir>]\n       pnpm sim report [--stamps <dir>] [--out <dir>] [--base <dir|sha>] [--compare <old-sha> <new-sha> [--allow-noisy]]\n       pnpm sim f1 [--case h|f|all] [--out <dir>]\n       pnpm sim import [--source <file>] [--latest n | --threads a,b | --all]\n       pnpm sim replay [<recording>...] [--speed n] [--state <name>] [--copies n] | list | play | pause | step | speed <n> | jump <turn:frame> | check\n       pnpm sim baseline [--out <dir>] [--profile all] [--themes dark,light] [--skip-walk] [--skip-judge] [--skip-f1] [--allow-dirty]",
	);
	process.exitCode = cmd ? 1 : 0;
}
