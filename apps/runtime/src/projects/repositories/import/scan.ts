// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The project-import scan (#1239): every agent's history reader in its own worker, the
 * drive list, then each named folder classified, walked and read for git, all inside 5 s.
 * It opens no socket; its only child is Windows' `powershell.exe` volume list.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { loadHistoryRoots } from "@prismalens/agent-host/history";
import type {
	AgentId,
	HistoryResult,
	HistoryRow,
} from "@prismalens/agent-host/registry";
import { historyRows } from "@prismalens/agent-host/registry";
import type {
	ImportAgentLine,
	ImportCandidate,
	ProjectImportScan,
} from "@prismalens/wire";
import { WORKTREE_PREFIX } from "../../../agents/harness/run-worktree.js";
import * as clock from "../../../host/clock.js";
import { resolveWindowsPowerShell } from "../../../host/config/index.js";
import {
	type LocalContext,
	parseMountinfo,
	parseVolumes,
	VOLUME_COMMAND,
} from "./classify.js";
import { gated, OpGate, TIMED_OUT } from "./gate.js";
import type { PlatformPath } from "./probe.js";
import {
	type Dropped,
	gitFacts,
	nodeProbeIo,
	ProbeDrop,
	type ProbeEnv,
	type ProbeIo,
	walkLocal,
} from "./probe.js";
import type { ReaderInput, ReaderMessage } from "./reader-worker.js";

export const SCAN_DEADLINE_MS = 5_000;
/** The readers' share of the deadline; the rest probes the folders they found. */
export const READER_SHARE = 0.6;
export const VOLUME_TIMEOUT_MS = 3_000;
export const LIST_MAX = 200;
export const PRECHECK_MAX = 10;
export const PRECHECK_DAYS = 30;

export class ScanBusy extends Error {
	constructor() {
		super("BUSY");
	}
}

export interface ScanAgent {
	id: string;
	name: string;
}

/** A running reader: its answer, and a way to stop it; `exited` settles once its thread is gone. */
export interface ReaderRun {
	result: Promise<HistoryResult>;
	stop: () => void;
	exited: Promise<unknown>;
}

export interface ScanDeps {
	platform: NodeJS.Platform;
	env: Record<string, string | undefined>;
	home: string;
	tmpdir: string;
	dataDir: string;
	agents: readonly ScanAgent[];
	/** Folders PrismaLens makes run workspaces under; a `pl-<run>` folder there is a run, not a project. */
	runRoots: () => string[];
	/** `budgetMs`: after it the reader answers with what it found, so a big history still lists its newest. */
	startReader: (agent: ScanAgent, gate: OpGate, budgetMs: number) => ReaderRun;
	/** Windows: the volume list's stdout, or null when the call failed or timed out. */
	listVolumes: () => Promise<string | null>;
	/** Linux: `/proc/self/mountinfo`, or null. */
	readMountinfo: () => Promise<string | null>;
	io: ProbeIo;
	now: () => number;
	deadlineMs?: number;
}

export interface ScanOutcome extends ProjectImportScan {
	/** Each candidate's normalised remote and path, for the caller's Already added check. */
	candidates: ImportCandidate[];
}

/** One scan at a time, and none while the last one's reads are still on the disk. */
export class ProjectScanner {
	private pending = 0;
	private running = false;
	/** The last scan's drive list, which a commit right after reuses: the Windows call takes seconds. */
	lastContext: { ctx: LocalContext; at: number } | null = null;

	constructor(private readonly deps: ScanDeps) {}

	/** Whether a scan would answer BUSY now. */
	busy(): boolean {
		return this.running || this.pending > 0;
	}

	private track = (settled: Promise<unknown>) => {
		this.pending++;
		void settled.finally(() => {
			this.pending--;
		});
	};

	async scan(
		isAdded: (c: { path: string; remote: string | null }) => boolean,
	): Promise<ScanOutcome> {
		if (this.busy()) throw new ScanBusy();
		this.running = true;
		try {
			return await this.run(isAdded);
		} finally {
			this.running = false;
		}
	}

	private async run(
		isAdded: (c: { path: string; remote: string | null }) => boolean,
	): Promise<ScanOutcome> {
		const d = this.deps;
		const started = clock.now();
		const deadline = started + (d.deadlineMs ?? SCAN_DEADLINE_MS);
		const gate = new OpGate();
		const P = d.platform === "win32" ? path.win32 : path.posix;
		const ctxReady = localContext(d, gate, this.track, deadline);
		const budget = Math.round(
			(d.deadlineMs ?? SCAN_DEADLINE_MS) * READER_SHARE,
		);
		const runs = d.agents.map((agent) => {
			const run = d.startReader(agent, gate, budget);
			this.track(run.exited);
			return { agent, run };
		});

		const results = new Map<string, HistoryResult>();
		const cutShort = new Set<string>();
		const raw = new Map<string, { agent: string; row: HistoryRow }[]>();
		const queue: string[] = [];
		const excluded = await exclusions(d, P);
		const settledCandidates = new Set<string>();
		let excludedRaw = 0;
		const newest = (p: string) =>
			Math.max(...(raw.get(p) ?? []).map((r) => r.row.lastUsed ?? -1));
		const readersDone = Promise.all(
			runs.map(({ agent, run }) =>
				run.result.then(
					(result) => {
						results.set(agent.id, result);
						for (const row of result.rows) {
							const list = raw.get(row.path);
							if (list) list.push({ agent: agent.id, row });
							else {
								raw.set(row.path, [{ agent: agent.id, row }]);
								// Temp, home and the agents' own roots go by their text, before any read.
								if (excluded.has(row.path)) {
									excludedRaw++;
									settledCandidates.add(row.path);
								} else queue.push(row.path);
							}
						}
						// Newest first, so a cut at the deadline drops the oldest.
						queue.sort((a, b) => newest(b) - newest(a));
						wake();
					},
					() => {
						results.set(agent.id, {
							status: { state: "unreadable", reason: "error" },
							rows: [],
						});
					},
				),
			),
		);
		const waiters: (() => void)[] = [];
		const wake = () => {
			for (const w of waiters.splice(0)) w();
		};
		let allRead = false;
		void readersDone.then(() => {
			allRead = true;
			wake();
		});

		const ctx = await ctxReady;
		this.lastContext = { ctx, at: clock.now() };
		const env: ProbeEnv = {
			ctx,
			gate,
			io: d.io,
			track: this.track,
			deadline,
			excluded: excluded.has,
			pathApi: P,
			memo: new Map(),
		};
		const found = new Map<
			string,
			{ remote: string | null; plain: boolean; from: string[] }
		>();
		const dropped: Record<Dropped, number> = {
			"other-drive": 0,
			timeout: 0,
			gone: 0,
			excluded: 0,
		};
		void excludedRaw;

		const worker = async () => {
			for (;;) {
				const next = queue.shift();
				if (next === undefined) {
					if (allRead || clock.now() >= deadline) return;
					await new Promise<void>((r) => {
						waiters.push(r);
						clock.setTimeout(r, Math.max(0, deadline - clock.now()));
					});
					continue;
				}
				try {
					const walked = await walkLocal(env, next, "dir");
					if (excluded.has(walked)) throw new ProbeDrop("excluded");
					const facts = await gitFacts(env, walked);
					if (
						facts.linkedWorktree ||
						excluded.has(facts.path) ||
						(facts.plain && excluded.inWorktreeStorage(facts.path))
					)
						throw new ProbeDrop("excluded");
					const had = found.get(facts.path);
					if (had) had.from.push(next);
					else
						found.set(facts.path, {
							remote: facts.remote,
							plain: facts.plain,
							from: [next],
						});
				} catch (err) {
					dropped[err instanceof ProbeDrop ? err.why : "gone"]++;
				}
				settledCandidates.add(next);
			}
		};
		// Two at a time: the gate caps file operations at 2 anyway.
		const workers = Promise.all([worker(), worker()]);
		await Promise.race([
			Promise.all([readersDone, workers]),
			new Promise((r) =>
				clock.setTimeout(r, Math.max(0, deadline - clock.now())),
			),
		]);

		for (const { agent, run } of runs)
			if (!results.has(agent.id)) {
				cutShort.add(agent.id);
				run.stop();
			}
		const late = [...raw.keys()].filter((k) => !settledCandidates.has(k));

		const candidates = merge(found, raw, P, isAdded, d.now(), (p) =>
			tildePath(p, d.home, P, d.platform),
		);
		const kept = candidates.slice(0, LIST_MAX);
		const agents: ImportAgentLine[] = d.agents.map((a) =>
			agentLine(a, results.get(a.id), cutShort.has(a.id), kept),
		);
		return {
			candidates: kept,
			agents,
			dropped: {
				otherDrives: dropped["other-drive"],
				notInTime: dropped.timeout + late.length,
				overLimit: Math.max(0, candidates.length - LIST_MAX),
			},
		};
	}
}

function agentLine(
	a: ScanAgent,
	result: HistoryResult | undefined,
	cut: boolean,
	kept: readonly ImportCandidate[],
): ImportAgentLine {
	const found = kept.filter((c) =>
		c.agents.some((x) => x.agent === a.id),
	).length;
	if (cut || !result)
		return {
			agent: a.id,
			name: a.name,
			state: "partial",
			reason: "deadline",
			found,
			cutShort: true,
		};
	const s = result.status;
	const state = s.state === "found" && found === 0 ? "none" : s.state;
	return {
		agent: a.id,
		name: a.name,
		state,
		...("reason" in s ? { reason: s.reason } : {}),
		found,
		cutShort: false,
	};
}

/** Rows per candidate: each agent with its own last use, the row's last use their max; newest first. */
function merge(
	found: Map<string, { remote: string | null; plain: boolean; from: string[] }>,
	raw: Map<string, { agent: string; row: HistoryRow }[]>,
	P: PlatformPath,
	isAdded: (c: { path: string; remote: string | null }) => boolean,
	now: number,
	shown: (p: string) => string,
): ImportCandidate[] {
	const list: ImportCandidate[] = [];
	for (const [p, f] of found) {
		const per = new Map<
			string,
			{ lastUsed: number | null; sessions: number }
		>();
		for (const src of new Set(f.from))
			for (const { agent, row } of raw.get(src) ?? []) {
				const had = per.get(agent);
				if (!had)
					per.set(agent, { lastUsed: row.lastUsed, sessions: row.sessions });
				else {
					had.sessions += row.sessions;
					if (
						row.lastUsed !== null &&
						(had.lastUsed === null || row.lastUsed > had.lastUsed)
					)
						had.lastUsed = row.lastUsed;
				}
			}
		const agents = [...per.entries()]
			.map(([agent, v]) => ({ agent, ...v }))
			.sort((a, b) => (b.lastUsed ?? -1) - (a.lastUsed ?? -1));
		const lastUsed = agents.reduce<number | null>(
			(m, a) =>
				a.lastUsed !== null && (m === null || a.lastUsed > m) ? a.lastUsed : m,
			null,
		);
		list.push({
			path: p,
			shownPath: shown(p),
			name: P.basename(p) || p,
			remote: f.remote,
			plain: f.plain,
			lastUsed,
			agents,
			checked: false,
			alreadyAdded: isAdded({ path: p, remote: f.remote }),
		});
	}
	list.sort((a, b) => (b.lastUsed ?? -1) - (a.lastUsed ?? -1));
	const since = now - PRECHECK_DAYS * 86_400_000;
	let checked = 0;
	for (const c of list) {
		if (checked >= PRECHECK_MAX) break;
		if (!c.alreadyAdded && c.lastUsed !== null && c.lastUsed >= since) {
			c.checked = true;
			checked++;
		}
	}
	return list;
}

/** `p` with the home folder written as `~` (case folded on Windows and macOS). */
export function tildePath(
	p: string,
	home: string,
	P: PlatformPath,
	platform: NodeJS.Platform,
): string {
	const fold = (s: string) =>
		platform === "win32" || platform === "darwin" ? s.toLowerCase() : s;
	const h = home.replace(/[\\/]+$/, "");
	if (fold(p) === fold(h)) return "~";
	return fold(p).startsWith(fold(h + P.sep)) ? `~${p.slice(h.length)}` : p;
}

/** Folders never offered, compared as the disk names them (case folded on Windows and macOS). */
export async function exclusions(d: ScanDeps, P: PlatformPath) {
	const fold = (p: string) =>
		d.platform === "win32" || d.platform === "darwin" ? p.toLowerCase() : p;
	const strip = (p: string) => P.resolve(p).replace(/[\\/]+$/, "") || P.sep;
	const exact = new Set([strip(d.home)].map(fold));
	const under = [d.tmpdir, d.dataDir, ...(await agentRoots(d, P))].map((p) =>
		fold(strip(p)),
	);
	// A run's own folder only, as configured and as the disk resolves it: a root may hold the user's repos too.
	const runRoots = d.runRoots();
	const resolvedRuns = await Promise.all(
		runRoots.map((r) => d.io.realpath(r).catch(() => r)),
	);
	const runs = [...new Set([...runRoots, ...resolvedRuns])].map((p) =>
		fold(strip(p)),
	);
	// `pl-<run id>`, a UUID: a repo the user named `pl-utils` there stays offered.
	const runFolder = new RegExp(
		`^${WORKTREE_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
		"i",
	);
	return {
		// Removed worktrees can leave dependency folders behind. Only suppress suggestions.
		inWorktreeStorage: (p: string) =>
			fold(P.dirname(p))
				.split(P.sep)
				.some((part) => part === "worktrees" || part === ".worktrees"),
		has: (p: string) => {
			const f = fold(strip(p));
			const resolved = P.resolve(p);
			if (exact.has(f) || P.dirname(resolved) === resolved) return true;
			if (under.some((u) => f === u || f.startsWith(`${u}${P.sep}`)))
				return true;
			return runs.some(
				(r) =>
					f.startsWith(`${r}${P.sep}`) &&
					runFolder.test(f.slice(r.length + 1).split(P.sep)[0] ?? ""),
			);
		},
	};
}

/** The agents' own data folders, as each reader names them: sessions started there are the agent's, not a project. */
async function agentRoots(d: ScanDeps, P: PlatformPath): Promise<string[]> {
	const deps = { env: d.env, home: d.home, platform: d.platform, join: P.join };
	const lists = await Promise.all(
		historyRows().map((r) =>
			loadHistoryRoots(r.id).then((roots) => roots(deps)),
		),
	);
	return lists.flat();
}

/**
 * The last volume list that parsed in this process. The list can still miss its budget under load;
 * drives seldom change, so that answer beats falling back to `%SystemDrive%`.
 */
let lastFixedDrives: Set<string> | null = null;

export async function localContext(
	d: ScanDeps,
	gate: OpGate,
	track: (p: Promise<unknown>) => void,
	deadline: number,
): Promise<LocalContext> {
	const base = {
		platform: d.platform,
		home: d.home,
		systemDrive: (d.env.SystemDrive ?? "C:").slice(0, 1),
		fixedDrives: null,
		mounts: null,
	};
	if (d.platform === "win32") {
		// Its own 3 s timeout is the child's; this one holds even if a list never settles.
		const out = await Promise.race([
			d.listVolumes(),
			new Promise<null>((r) =>
				clock.setTimeout(() => r(null), Math.max(0, deadline - clock.now())),
			),
		]);
		const fresh = out === null ? null : parseVolumes(out);
		if (fresh) lastFixedDrives = fresh;
		return { ...base, fixedDrives: fresh ?? lastFixedDrives };
	}
	if (d.platform === "linux") {
		const text = await gated(
			gate,
			Math.max(0, deadline - clock.now()),
			d.readMountinfo,
			track,
		);
		return {
			...base,
			mounts: text === TIMED_OUT || text === null ? null : parseMountinfo(text),
		};
	}
	return base;
}

/** The real reader: a worker thread per agent, stopped at the deadline. */
export function workerReader(
	input: Omit<ReaderInput, "agent" | "gate" | "budgetMs">,
) {
	return (agent: ScanAgent, gate: OpGate, budgetMs: number): ReaderRun => {
		const worker = new Worker(workerUrl(), {
			workerData: {
				...input,
				agent: agent.id as AgentId,
				gate: gate.buffer,
				budgetMs,
			} satisfies ReaderInput,
			...workerExecArgv(),
		});
		const exited = new Promise<void>((resolve) =>
			worker.once("exit", () => resolve()),
		);
		const result = new Promise<HistoryResult>((resolve, reject) => {
			worker.once("message", (m: ReaderMessage) => {
				resolve(m.result);
				void worker.terminate();
			});
			worker.once("error", reject);
			worker.once("exit", () => reject(new Error("exited")));
		});
		result.catch(() => {});
		return { result, exited, stop: () => void worker.terminate() };
	};
}

/** Compiled, the worker is the sibling `.js`; from source (tests, tsx) it is the `.ts`, loaded through tsx. */
function workerUrl(): URL {
	const fromSource = import.meta.url.endsWith(".ts");
	return new URL(
		`./reader-worker.${fromSource ? "ts" : "js"}`,
		import.meta.url,
	);
}

function workerExecArgv(): { execArgv?: string[] } {
	return import.meta.url.endsWith(".ts")
		? { execArgv: ["--import", "tsx"] }
		: {};
}

/** Windows' volume list: one child, 3 s, stdout only. */
export function listVolumes(): Promise<string | null> {
	return new Promise((resolve) => {
		execFile(
			resolveWindowsPowerShell(),
			["-NoProfile", "-NonInteractive", "-Command", VOLUME_COMMAND],
			{ timeout: VOLUME_TIMEOUT_MS, windowsHide: true },
			(err, stdout) => resolve(err ? null : String(stdout)),
		);
	});
}

export const readMountinfo = (): Promise<string | null> =>
	readFile("/proc/self/mountinfo", "utf8").catch(() => null);

export { nodeProbeIo };
