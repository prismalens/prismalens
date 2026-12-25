// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm sim f1` (LOOK2 F1 first run): the two first-run journeys, each written as a stamp
// naming the commit it ran on. Runs against the sim `pnpm sim up` brought up.
//   F1-H: start a thread on the right repo among 100 near-identical and RTL names.
//   F1-F: crash the host with an approval pending; it closes once as restarted and refuses replies (#1365).
//   pnpm sim f1 [--case h|f|all] [--out <dir>]
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { connect, events, sleep, waitFor } from "../fakes/conditions/lib.mjs";
import { threadPath } from "../lib/thread-paths.mjs";
import { ROOT, simClientEnv } from "./lib.mjs";

export const CASES = /** @type {const} */ (["h", "f"]);

/**
 * @typedef {{ result: "pass" | "fail" | "skipped", cause?: string, observed: Record<string, unknown>, evidence: string[] }} CaseResult
 * @typedef {{ url: string, workspace: string, run?: string }} SimInfo
 * @typedef {(sim: SimInfo, out: string) => Promise<CaseResult>} CaseRunner
 * @typedef {{ simDir: string, sha: () => string, dirty: () => boolean, now: () => Date, cases: Record<string, CaseRunner>, log: (m: string) => void }} Deps
 */

const git = (/** @type {string[]} */ args, cwd = ROOT) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		windowsHide: true,
	}).trim();

/** @type {Deps} */
export const defaultDeps = {
	simDir: resolve(process.env.PRISMALENS_SIM_DIR ?? join(ROOT, ".sim")),
	sha: () => process.env.PRISMALENS_STAMP_COMMIT ?? git(["rev-parse", "HEAD"]),
	dirty: () => git(["status", "--porcelain"]).length > 0,
	now: () => new Date(),
	cases: { h: caseH, f: caseF },
	log: (m) => console.log(`[f1] ${m}`),
};

/** @param {string[]} argv @param {string} name */
const opt = (argv, name) => {
	const i = argv.indexOf(name);
	return i > -1 ? argv[i + 1] : undefined;
};

/** @param {string[]} argv @param {Partial<Deps>} [over] @returns {Promise<number>} */
export async function main(argv, over = {}) {
	const deps = { ...defaultDeps, ...over };
	const which = opt(argv, "--case") ?? "all";
	if (which !== "all" && !CASES.includes(/** @type {any} */ (which))) {
		console.error(
			`[f1] unknown --case ${which}; use one of: ${[...CASES, "all"].join(", ")}`,
		);
		return 2;
	}
	const stateFile = join(deps.simDir, "state.json");
	if (!existsSync(stateFile)) {
		console.error("[f1] no sim is up; run pnpm sim up first");
		return 2;
	}
	const state = JSON.parse(readFileSync(stateFile, "utf8"));
	if (!state.url || !state.workspace) {
		console.error(
			"[f1] the recorded sim has no url or workspace yet; wait for pnpm sim up to finish",
		);
		return 2;
	}
	const out = resolve(
		opt(argv, "--out") ??
			join(deps.simDir, "f1", deps.now().toISOString().replace(/[:.]/g, "-")),
	);
	mkdirSync(out, { recursive: true });
	const sha = deps.sha();
	const dirty = deps.dirty();
	const picked = which === "all" ? [...CASES] : [which];
	let failed = false;
	for (const c of picked) {
		const at = deps.now().toISOString();
		deps.log(`case ${c}`);
		/** @type {CaseResult} */
		let r;
		try {
			r = await deps.cases[c](
				{ url: state.url, workspace: state.workspace, run: state.run },
				out,
			);
		} catch (e) {
			r = {
				result: "fail",
				cause: e instanceof Error ? e.message : String(e),
				observed: {},
				evidence: [],
			};
		}
		const stamp = {
			version: 1,
			case: `F1-${c.toUpperCase()}`,
			sha,
			dirty,
			run: state.run ?? null,
			at,
			result: r.result,
			...(r.cause ? { cause: r.cause } : {}),
			observed: r.observed,
			evidence: r.evidence.map((p) => relative(out, resolve(out, p))),
		};
		writeFileSync(
			join(out, `f1-${c}.json`),
			`${JSON.stringify(stamp, null, "\t")}\n`,
		);
		deps.log(
			`F1-${c.toUpperCase()}: ${r.result}${r.cause ? ` (${r.cause})` : ""}`,
		);
		if (r.result === "fail") failed = true;
	}
	deps.log(`stamps: ${out}`);
	return failed ? 1 : 0;
}

/** The sim's paired API, with the server's workspace the pairing command needs. */
async function api(/** @type {SimInfo} */ sim) {
	Object.assign(process.env, simClientEnv(sim.workspace));
	return connect(sim.url);
}

const samePath = (/** @type {string} */ a, /** @type {string} */ b) => {
	const norm = (/** @type {string} */ p) => {
		const full = existsSync(p) ? realpathSync.native(p) : resolve(p);
		return process.platform === "win32" ? full.toLowerCase() : full;
	};
	return norm(a) === norm(b);
};

/** The F1-H target: an RTL name (every tenth is one) whose twin at index 9 shares its prefix. */
export const TARGET = 59;
/** A slice exactly ten seeded names hold: w050..w059. */
export const SLICE = "reconciliation-w05";

/**
 * Distinct tails on one long shared stem; RTL names mix Arabic and Hebrew with LTR. `tag`
 * prefixes every name, so a rerun on the same sim never adds a second row of the same name.
 */
export function similarNames(count = 100, tag = "") {
	const stem = "checkout-service-payments-gateway-reconciliation-";
	const rtl = [
		"خدمة-الدفع",
		"שירות-תשלומים",
		"مستودع-api",
		"מאגר-web",
		"تسوية-ledger",
	];
	const names = [];
	for (let i = 0; i < count; i++) {
		const tail = `w${String(i).padStart(3, "0")}x${((i * 7919) % 97).toString(36)}`;
		names.push(
			i % 10 === 9
				? `${tag}${rtl[((i / 10) % rtl.length) | 0]}-${stem}${tail}`
				: `${tag}${stem}${tail}`,
		);
	}
	return names;
}

/** F1-H: 100 near-identical and RTL repos; the thread lands in the one picked by name. */
async function caseH(/** @type {SimInfo} */ sim, /** @type {string} */ out) {
	const { api: call, cookie } = await api(sim);
	const root = join(sim.workspace, `f1h-${Date.now()}`);
	const template = join(root, "_template");
	mkdirSync(template, { recursive: true });
	writeFileSync(join(template, "README.md"), "# f1h\n");
	git(["init", "-q", "-b", "main"], template);
	git(
		["-c", "user.name=sim", "-c", "user.email=sim@example.invalid", "add", "."],
		template,
	);
	git(
		[
			"-c",
			"user.name=sim",
			"-c",
			"user.email=sim@example.invalid",
			"commit",
			"-q",
			"-m",
			"init",
		],
		template,
	);
	const names = similarNames(100, `r${Date.now().toString(36).slice(-5)}-`);
	/** @type {{ name: string, source: string, id: string, url: string, fullName: string }[]} */
	const repos = [];
	for (const name of names) {
		const source = join(root, name);
		cpSync(template, source, { recursive: true });
		const p = await call("/repositories/source", {
			method: "POST",
			body: { source },
		});
		repos.push({
			name,
			source,
			id: p.id,
			url: p.url ?? source,
			fullName: p.fullName ?? p.name ?? name,
		});
	}
	const target = repos[TARGET];
	// Every seeded name holding this slice: the target, its RTL twin and eight LTR ones.
	const slice = SLICE;
	const twins = repos.filter((r) => r.fullName.includes(slice));

	const { chromium } = createRequire(
		join(ROOT, "packages/frontend/package.json"),
	)("@playwright/test");
	const browser = await chromium.launch();
	/** @type {string[]} */
	const evidence = [];
	try {
		const ctx = await browser.newContext({
			viewport: { width: 1280, height: 800 },
		});
		const [name, value] = cookie.split(/=(.*)/s);
		await ctx.addCookies([{ name, value, url: sim.url }]);
		const page = await ctx.newPage();
		await page.goto(`${sim.url}/new`);
		const trigger = page.getByRole("button", { name: /^Subject:/ });
		await trigger.waitFor({ timeout: 60_000 });
		await trigger.click();
		// A slice several rows share, so a list still paging in can't pass by luck.
		await page.getByTestId("picker-search").fill(slice);
		// This run's rows holding the slice, each by its project id: all ten must show.
		const showing = async () => {
			let n = 0;
			for (const r of twins)
				n += await page.getByTestId(`subject-project-${r.id}`).count();
			return n;
		};
		const until = Date.now() + 60_000;
		while ((await showing()) !== twins.length && Date.now() < until)
			await sleep(500);
		const shown = await showing();
		if (shown !== twins.length)
			throw new Error(
				`the picker shows ${shown} of the ${twins.length} seeded rows holding "${slice}"`,
			);
		const option = page.getByRole("option", {
			name: target.fullName,
			exact: true,
		});
		const named = await option.count();
		if (named !== 1)
			throw new Error(`${named} rows are named ${target.fullName}, not one`);
		if (
			(await option.getAttribute("data-testid")) !==
			`subject-project-${target.id}`
		)
			throw new Error(
				`the row named ${target.fullName} is not project ${target.id}`,
			);
		await page.screenshot({ path: join(out, "f1-h-picker.png") });
		evidence.push("f1-h-picker.png");
		await option.click();
		await page
			.getByTestId("composer-input")
			.fill("fake-session:echo F1-H start");
		await page.screenshot({ path: join(out, "f1-h-composer.png") });
		evidence.push("f1-h-composer.png");
		await page.getByTestId("composer-input").press("Enter");
		// Sending opens the new thread; its id is the route's.
		await page.waitForURL(/\/threads\/[0-9a-f-]{36}/, { timeout: 60_000 });
		const id = /** @type {string} */ (
			page.url().match(/\/threads\/([0-9a-f-]{36})/)?.[1]
		);
		const run = await waitFor(
			call,
			id,
			(r) => (r.workspace?.repos?.length ?? 0) > 0,
			90_000,
			"a workspace",
		);
		await page.goto(`${sim.url}/threads/${id}`);
		await page.getByTestId("thread-page").waitFor({ timeout: 45_000 });
		await page.screenshot({ path: join(out, "f1-h-thread.png") });
		evidence.push("f1-h-thread.png");
		const repo = run.workspace.repos[0];
		const commonOf = (/** @type {string} */ dir) =>
			resolve(dir, git(["rev-parse", "--git-common-dir"], dir));
		const commonDir = commonOf(run.workspace.cwd);
		const targetCommon = commonOf(target.source);
		const observed = {
			repos: repos.length,
			slice,
			optionsShown: shown,
			target: target.fullName,
			targetUrl: target.url,
			threadId: id,
			repositoryId: run.repositoryId ?? null,
			repoUrl: repo.url,
			worktree: run.workspace.cwd,
			gitCommonDir: commonDir,
			targetGitCommonDir: targetCommon,
		};
		const fails = [];
		if (run.repositoryId && run.repositoryId !== target.id)
			fails.push(`thread's project is ${run.repositoryId}, not ${target.id}`);
		if (!samePath(repo.url, target.url))
			fails.push(`thread's repo is ${repo.url}, not ${target.url}`);
		if (!samePath(commonDir, targetCommon))
			fails.push(`worktree's git dir is ${commonDir}, not the target's`);
		await call(`${threadPath(id)}/cancel`, {
			method: "POST",
			body: {},
			ok: [404, 409],
		});
		return {
			result: fails.length ? "fail" : "pass",
			...(fails.length ? { cause: fails.join("; ") } : {}),
			observed,
			evidence,
		};
	} finally {
		await browser.close();
	}
}

/** Permission answers by outcome for one ask: approved and denied are decisions. */
export function decisionsFor(
	/** @type {any[]} */ evs,
	/** @type {string} */ askId,
) {
	return evs.filter(
		(e) =>
			e.kind === "permission_answer" &&
			e.askId === askId &&
			(e.outcome === "approved" || e.outcome === "denied"),
	).length;
}

/** How each permission_answer closed `askId`, in order. */
export function closesFor(
	/** @type {any[]} */ evs,
	/** @type {string} */ askId,
) {
	return evs
		.filter((e) => e.kind === "permission_answer" && e.askId === askId)
		.map((e) => e.outcome);
}

/** `sim restart`'s line: the old and new server pids and the downtime. */
export function parseRestart(/** @type {string} */ text) {
	const m = text.match(/\(pid (\d+) -> (\d+)\) in (\d+) ms/);
	return m
		? { oldPid: Number(m[1]), newPid: Number(m[2]), ms: Number(m[3]) }
		: null;
}

const alive = (/** @type {number} */ pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

/** An answer's HTTP outcome: `answered:<outcome>` or `refused:<status>`. */
async function answerAsk(
	/** @type {(p: string, i?: any) => Promise<any>} */ call,
	/** @type {string} */ id,
	/** @type {string} */ askId,
) {
	try {
		const r = await call(`${threadPath(id)}/asks/${askId}`, {
			method: "POST",
			body: { decision: "approve" },
		});
		return `answered:${r?.outcome ?? "?"}`;
	} catch (e) {
		const status = String(e instanceof Error ? e.message : e).match(
			/→ (\d{3})/,
		)?.[1];
		return `refused:${status ?? "error"}`;
	}
}

/**
 * F1-F's verdict from what was observed (#1365). Pass: the crash closed the ask once as
 * restarted, it is gone from the open asks, both replies were refused with 409 and nothing
 * was decided. A re-ask after resume and its one effect are L3's row (#1334): F1-F runs
 * with Resume after a restart off. Anything else fails, naming what was seen.
 * @param {{ before: string | null, closes: string[], stillPending: boolean, firstAnswer: string, secondAnswer: string, decisions: number }} o
 * @returns {{ result: "pass" | "fail", cause?: string }}
 */
export function verdictF(o) {
	if (o.before !== "approval")
		return {
			result: "fail",
			cause: `before the restart the thread read ${o.before}, not approval`,
		};
	const wrong = [];
	if (o.closes.length === 0) wrong.push("the ask survived the restart");
	else if (o.closes.join() !== "restarted")
		wrong.push(`the ask closed as ${o.closes.join(", ")}`);
	if (o.stillPending) wrong.push("the ask is still listed as open");
	for (const a of [o.firstAnswer, o.secondAnswer])
		if (a !== "refused:409") wrong.push(`a stale reply was ${a}`);
	if (o.decisions !== 0) wrong.push(`${o.decisions} decision(s) recorded`);
	return wrong.length
		? { result: "fail", cause: wrong.join("; ") }
		: { result: "pass" };
}

/** F1-F: an approval pending across a host crash, with Resume after a restart off. */
async function caseF(/** @type {SimInfo} */ sim, /** @type {string} */ out) {
	let { api: call } = await api(sim);
	// Off, as host.restart sets it: the outcome doesn't depend on whoever ran the sim before.
	const { resumeAfterRestart: policyWas } = await call("/settings/harness");
	await call("/settings/harness", {
		method: "PATCH",
		body: { resumeAfterRestart: false },
	});
	// Supervised: a sim's default level may let the fake agent's write through unasked.
	const { investigationId: id } = await call("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: "fake-session:ask F1-F approval across a restart",
			accessLevel: "supervised",
		},
	});
	try {
		/** @type {any} */
		let ask = null;
		for (let i = 0; i < 120 && !ask; i++) {
			const { asks } = await call("/threads/asks");
			ask =
				asks.find((/** @type {any} */ a) => a.ask.threadId === id)?.ask ?? null;
			if (!ask) await sleep(500);
		}
		if (!ask) throw new Error(`thread ${id} raised no ask within 60 s`);
		const statusOf = async () =>
			(await call("/threads/statuses", { method: "POST", body: { ids: [id] } }))
				.statuses?.[id]?.status ?? null;
		const before = await statusOf();
		const restartOut = execFileSync(
			process.execPath,
			[join(ROOT, "scripts/sim/sim.mjs"), "restart"],
			{ cwd: ROOT, encoding: "utf8", windowsHide: true, env: process.env },
		);
		const restart = parseRestart(restartOut);
		if (!restart)
			throw new Error(`sim restart printed no restart line: ${restartOut}`);
		if (restart.oldPid === restart.newPid || alive(restart.oldPid))
			throw new Error(
				`the old server (pid ${restart.oldPid}) did not stop: ${restartOut}`,
			);
		({ api: call } = await api(sim));
		// The server settles a cut-off turn shortly after boot: read once it stops moving.
		let after = await statusOf();
		for (let i = 0, still = 0; i < 60 && still < 10; i++) {
			await sleep(500);
			const next = await statusOf();
			still = next === after ? still + 1 : 0;
			after = next;
		}
		const { asks } = await call("/threads/asks");
		// A run that ended keeps its ask listed with `ended: true`; only an open one is pending.
		const listed = asks.find(
			(/** @type {any} */ a) =>
				a.ask.threadId === id && a.ask.askId === ask.askId,
		);
		const stillPending = !!listed && !listed.ended;
		const firstAnswer = await answerAsk(call, id, ask.askId);
		const secondAnswer = await answerAsk(call, id, ask.askId);
		await sleep(1000);
		const evs = await events(call, id);
		const decisions = decisionsFor(evs, ask.askId);
		const closes = closesFor(evs, ask.askId);
		const observed = {
			threadId: id,
			askId: ask.askId,
			resumeAfterRestart: false,
			reask: "L3 (#1334): the re-ask and its one effect need a resumed session",
			resumeAfterRestartWas: policyWas ?? null,
			before,
			after,
			closes,
			stillPending,
			listedEnded: listed ? !!listed.ended : null,
			firstAnswer,
			secondAnswer,
			decisions,
			restart,
		};
		writeFileSync(
			join(out, "f1-f-detail.json"),
			`${JSON.stringify(observed, null, "\t")}\n`,
		);
		return { ...verdictF(observed), observed, evidence: ["f1-f-detail.json"] };
	} finally {
		await call(`${threadPath(id)}/cancel`, {
			method: "POST",
			body: {},
			ok: [404, 409],
		}).catch(() => undefined);
		if (policyWas !== undefined && policyWas !== false)
			await call("/settings/harness", {
				method: "PATCH",
				body: { resumeAfterRestart: policyWas },
			}).catch(() => undefined);
	}
}
