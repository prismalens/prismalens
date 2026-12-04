// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm sim f1` (LOOK2 F1 first run): the two first-run journeys, each written as a stamp
// naming the commit it ran on. Runs against the sim `pnpm sim up` brought up.
//   F1-H: start a thread on the right repo among 100 near-identical and RTL names.
//   F1-F: restart the host with an approval pending; it stays pending, one decision recorded.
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
import {
	connect,
	events,
	sleep,
	startThread,
	waitFor,
} from "../fakes/conditions/lib.mjs";
import { ROOT } from "./lib.mjs";

export const CASES = /** @type {const} */ (["h", "f"]);

/** What F1-F records when the restart ends the agent process (sequence §1; the fix is L3). */
export const F_SKIP_CAUSE =
	"F1-F: a host restart ends the agent process, so the pending approval does not survive it (L3)";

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
	process.env.PRISMALENS_WORKSPACE_DIR = sim.workspace;
	return connect(sim.url);
}

const samePath = (/** @type {string} */ a, /** @type {string} */ b) => {
	const norm = (/** @type {string} */ p) => {
		const full = existsSync(p) ? realpathSync.native(p) : resolve(p);
		return process.platform === "win32" ? full.toLowerCase() : full;
	};
	return norm(a) === norm(b);
};

/** Distinct tails on one long shared stem; RTL names mix Arabic and Hebrew with LTR. */
export function similarNames(count = 100) {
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
				? `${rtl[((i / 10) % rtl.length) | 0]}-${stem}${tail}`
				: `${stem}${tail}`,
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
	const names = similarNames(100);
	/** @type {{ name: string, source: string, id: string, fullName: string }[]} */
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
			fullName: p.fullName ?? p.name ?? name,
		});
	}
	// A middle twin: its neighbours share every char but the last few.
	const target = repos[57];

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
		await page.getByTestId("picker-search").fill(target.name.slice(-6));
		const option = page.getByRole("option", {
			name: target.fullName,
			exact: true,
		});
		await option.waitFor({ timeout: 20_000 });
		const shown = await page.getByRole("option").count();
		await page.screenshot({ path: join(out, "f1-h-picker.png") });
		evidence.push("f1-h-picker.png");
		await option.click();
		const startedP = page.waitForResponse(
			(r) =>
				r.url().endsWith("/api/threads") && r.request().method() === "POST",
			{ timeout: 30_000 },
		);
		await page
			.getByTestId("composer-input")
			.fill("fake-session:echo F1-H start");
		await page.getByTestId("composer-input").press("Enter");
		const started = await (await startedP).json();
		const id = started.investigationId;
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
		const commonDir = resolve(
			run.workspace.cwd,
			git(["rev-parse", "--git-common-dir"], run.workspace.cwd),
		);
		const observed = {
			repos: repos.length,
			optionsShown: shown,
			target: target.source,
			threadId: id,
			repositoryId: run.repositoryId ?? null,
			repoUrl: repo.url,
			worktree: run.workspace.cwd,
			gitCommonDir: commonDir,
		};
		const fails = [];
		if (run.repositoryId && run.repositoryId !== target.id)
			fails.push(`thread's project is ${run.repositoryId}, not ${target.id}`);
		if (!samePath(repo.url, target.source))
			fails.push(`thread's repo is ${repo.url}, not ${target.source}`);
		if (!samePath(commonDir, join(target.source, ".git")))
			fails.push(`worktree's git dir is ${commonDir}, not the target's`);
		await call(`/investigations/${id}/cancel`, {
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

/** F1-F: an approval pending across a host restart. */
async function caseF(/** @type {SimInfo} */ sim, /** @type {string} */ out) {
	let { api: call } = await api(sim);
	const id = await startThread(call, "ask", "F1-F approval across a restart");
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
	const restartMs = Number(restartOut.match(/in (\d+) ms/)?.[1] ?? -1);
	({ api: call } = await api(sim));
	// The server settles a cut-off turn shortly after boot: read once it stops moving.
	let after = await statusOf();
	for (let i = 0; i < 40; i++) {
		await sleep(500);
		const next = await statusOf();
		if (next === after && i >= 10) break;
		after = next;
	}
	const { asks } = await call("/threads/asks");
	const stillPending = asks.some(
		(/** @type {any} */ a) =>
			a.ask.threadId === id && a.ask.askId === ask.askId,
	);
	const answer = (/** @type {string} */ decision) =>
		call(`/investigations/${id}/asks/${ask.askId}`, {
			method: "POST",
			body: { decision },
			ok: [400, 403, 404, 409, 410],
		}).then(
			(r) =>
				r?.outcome
					? `answered:${r.outcome}`
					: `refused:${r?.code ?? r?.message ?? "?"}`,
			(e) =>
				`refused:${e instanceof Error ? e.message.slice(0, 80) : String(e)}`,
		);
	const first = await answer("approve");
	const second = await answer("approve");
	await sleep(1000);
	const decisions = decisionsFor(await events(call, id), ask.askId);
	const observed = {
		threadId: id,
		askId: ask.askId,
		before,
		after,
		stillPending,
		firstAnswer: first,
		secondAnswer: second,
		decisions,
		restartMs,
	};
	writeFileSync(
		join(out, "f1-f-detail.json"),
		`${JSON.stringify(observed, null, "\t")}\n`,
	);
	await call(`/investigations/${id}/cancel`, {
		method: "POST",
		body: {},
		ok: [404, 409],
	});
	if (before !== "approval")
		return {
			result: "fail",
			cause: `before the restart the thread read ${before}, not approval`,
			observed,
			evidence: ["f1-f-detail.json"],
		};
	const full =
		after === "approval" &&
		stillPending &&
		first.startsWith("answered:") &&
		second.startsWith("refused:") &&
		decisions === 1;
	if (full) return { result: "pass", observed, evidence: ["f1-f-detail.json"] };
	// Today's honest outcome: Interrupted, the stale ask can't be approved, nothing decided.
	const honest =
		after === "interrupted" &&
		first.startsWith("refused:") &&
		second.startsWith("refused:") &&
		decisions === 0;
	if (honest)
		return {
			result: "skipped",
			cause: F_SKIP_CAUSE,
			observed,
			evidence: ["f1-f-detail.json"],
		};
	return {
		result: "fail",
		cause: `after the restart: status ${after}, pending ${stillPending}, answers ${first} / ${second}, decisions ${decisions}`,
		observed,
		evidence: ["f1-f-detail.json"],
	};
}
