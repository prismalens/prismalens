// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	programOnPath,
	windowsProgram,
} from "@prismalens/agent-host/path-lookup";
import * as clock from "../../host/clock.js";
import { renameSync, rmSync } from "../../host/config/held-files.js";
import { isProcessAlive, signalProcess } from "./process-signals.js";
import { listWindowsProcesses } from "./windows-process-snapshot.js";

/**
 * A run's harness pid on disk, so the next boot can prove the agent from before
 * a stop is gone before it starts another on the same session (#981 OBJ-010).
 */
export interface Receipt {
	pid: number;
	startedAt: number;
	/** The root's own creation time as the OS reported it, once a snapshot saw it. */
	rootCreated?: number;
	/** The tree as last seen while the run worked (Windows), so an orphaned grandchild is still known. */
	tree?: { pid: number; created: number }[];
	/** POSIX: where the group was started, so a later boot or another machine never kills by a reused pid. */
	host?: string;
	boot?: string;
	/** POSIX: the group leader's start stamp, from the same reader that checks it. */
	leaderStart?: number;
}

type Stamp = Pick<Receipt, "host" | "boot" | "leaderStart">;

export interface OsProcess {
	pid: number;
	parent: number;
	/** Creation time, epoch ms. */
	created: number;
}

export interface ProcessHost {
	platform: NodeJS.Platform;
	/** Windows processes with readable start times. */
	list(): OsProcess[] | Promise<OsProcess[]>;
	/** POSIX: is any process in group `pgid` alive. */
	groupAlive(pgid: number): boolean;
	kill(pid: number, group: boolean): void | Promise<void>;
	sleep(ms: number): Promise<void>;
	/** POSIX: this machine and its current boot; `boot` is null when unreadable. */
	identity(): { host: string; boot: string | null };
	/** POSIX: the start stamp of the process holding `pid`, or null when none does. */
	startOf(pid: number): number | null;
}

const FILE = "harness.pid";
/** How far before the receipt a dead root's children may have been born. */
const SAME_PROCESS_MS = 10_000;
/** Process creation times and Date.now() disagree by clock rounding only. */
const ROUNDING_MS = 1_000;
/** A recorded member's creation time read twice differs by rounding only. */
const SAME_MEMBER_MS = 2_000;
export const SNAPSHOT_MS = 30_000;

export function writeReceipt(
	runDir: string,
	pid: number,
	now = clock.now(),
	seen?: Pick<Receipt, "rootCreated" | "tree"> & Stamp,
) {
	writeFileSync(
		join(runDir, FILE),
		JSON.stringify({ pid, startedAt: now, ...(seen ?? {}) }),
	);
}

export function clearReceipt(runDir: string): void {
	rmSync(join(runDir, FILE), { force: true });
	rmSync(join(runDir, MACHINE), { force: true });
}

const MACHINE = "harness.boot";

/** This machine and which start of it is running; `boot` is null when it can't be read, `upSince` is by its clock. */
export interface Machine {
	host: string;
	boot: string | null;
	upSince: number;
}

let machine: (() => Machine) | null = null;
/** Swapped in tests, where no machine restarts. */
export function setMachine(next: (() => Machine) | null): void {
	machine = next;
}

/**
 * Each system names or counts its own starts. Nothing documents that Windows keeps its count through
 * hibernation, which an agent survives, but its uptime does count hibernated time (Win32 "Windows Time").
 */
export function thisMachine(): Machine {
	if (machine) return machine();
	const read = (command: string, args: string[]) => {
		const out = spawnSync(command, args, {
			windowsHide: true,
			encoding: "utf8",
			timeout: SYNC_PROBE_TIMEOUT_MS,
		});
		return out.status === 0 ? out.stdout.trim() : "";
	};
	let boot = "";
	if (process.platform === "linux") boot = bootId() ?? "";
	else if (process.platform === "darwin")
		boot = read("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]);
	else if (process.platform === "win32")
		boot =
			/BootId\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(
				read(windowsProgram("System32", "reg.exe"), [
					"query",
					BOOT_COUNT_KEY,
					"/v",
					"BootId",
				]),
			)?.[1] ?? "";
	return {
		host: hostname(),
		boot: boot || null,
		upSince: clock.now() - uptime() * 1_000,
	};
}

const BOOT_COUNT_KEY =
	"HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters";

/** Written once as the agent starts, beside the receipt, which is rewritten all through the turn and so is what a power cut damages. */
export function markMachine(runDir: string): void {
	const path = join(runDir, MACHINE);
	writeFileSync(
		`${path}.tmp`,
		JSON.stringify({ ...thisMachine(), at: clock.now() }),
		{ flush: true },
	);
	renameSync(`${path}.tmp`, path);
}

/** The receipt of an agent that just started. The last turn's goes first: its mark beside this pid would prove a restart that never was. */
export function startReceipt(runDir: string, pid: number, seen?: Stamp): void {
	clearReceipt(runDir);
	writeReceipt(runDir, pid, clock.now(), seen);
	try {
		markMachine(runDir);
	} catch {
		// Without a mark a lost receipt leaves a doubt, never a wrong answer.
	}
}

/**
 * Whether this machine has started again since the run's agent did: no process outlives that. It takes
 * a new start and an uptime that began after the mark, so a changed clock or a wake leaves a doubt: false.
 */
export function machineRestarted(runDir: string): boolean {
	try {
		const then = JSON.parse(
			readFileSync(join(runDir, MACHINE), "utf8"),
		) as Partial<Machine & { at: number }>;
		const now = thisMachine();
		return (
			then.host === now.host &&
			typeof then.boot === "string" &&
			now.boot !== null &&
			then.boot !== now.boot &&
			typeof then.at === "number" &&
			now.upSince > then.at
		);
	} catch {
		return false;
	}
}

export function readReceipt(runDir: string): Receipt | null {
	const r = receiptAt(runDir);
	return typeof r === "string" ? null : r;
}

/** The run's receipt, or why there is none: a missing file and a corrupt one are logged apart (#1334 WINRR1). */
export function receiptAt(runDir: string): Receipt | "missing" | "unreadable" {
	const path = join(runDir, FILE);
	if (!existsSync(path)) return "missing";
	try {
		const r = JSON.parse(readFileSync(path, "utf8")) as Partial<Receipt>;
		if (typeof r.pid !== "number" || typeof r.startedAt !== "number")
			return "unreadable";
		const tree = Array.isArray(r.tree)
			? r.tree.filter(
					(m) => typeof m?.pid === "number" && typeof m?.created === "number",
				)
			: undefined;
		return {
			pid: r.pid,
			startedAt: r.startedAt,
			...(typeof r.rootCreated === "number"
				? { rootCreated: r.rootCreated }
				: {}),
			...(tree ? { tree } : {}),
			...(typeof r.host === "string" ? { host: r.host } : {}),
			...(typeof r.boot === "string" ? { boot: r.boot } : {}),
			...(typeof r.leaderStart === "number"
				? { leaderStart: r.leaderStart }
				: {}),
		};
	} catch {
		return "unreadable";
	}
}

const LEFT = "harness.left";

/** What of a run's tree outlived its agent, as the run ended: each member with its start stamp. */
export interface Leftovers {
	root: Receipt;
	/** Windows: CIM creation ms; POSIX: the start stamp `startOf` reads. */
	members: { pid: number; created: number }[];
}

/** Each run dir's leftovers record still in progress, so records land in order and Settle waits for one. */
const recording = new Map<string, Promise<void>>();

/**
 * Records what of the receipt's tree is still running as the run ends, so Settle can end
 * exactly those processes later, never by name (#1101 settle.cleanup). The receipt is read
 * before this returns; the listing may finish later, and `endLeftovers` waits for it.
 */
export function recordLeftovers(
	runDir: string,
	host: ProcessHost & { members?: (pgid: number) => number[] } = osHost(),
): Promise<void> {
	const receipt = readReceipt(runDir);
	const prior = recording.get(runDir);
	const done: Promise<void> = (prior ?? Promise.resolve())
		.catch(() => {})
		.then(() => writeLeftovers(runDir, receipt, host))
		.finally(() => {
			if (recording.get(runDir) === done) recording.delete(runDir);
		});
	recording.set(runDir, done);
	return done;
}

async function writeLeftovers(
	runDir: string,
	receipt: Receipt | null,
	host: ProcessHost & { members?: (pgid: number) => number[] },
): Promise<void> {
	if (!receipt) return;
	let members: Leftovers["members"] = [];
	if (host.platform === "win32")
		members = treeOf(receipt, await host.list()).map(({ pid, created }) => ({
			pid,
			created,
		}));
	else if (host.groupAlive(receipt.pid) && posixOwner(receipt, host) !== "gone")
		members = (host.members ?? groupMembers)(receipt.pid).flatMap((pid) => {
			const created = host.startOf(pid);
			return created === null ? [] : [{ pid, created }];
		});
	const path = join(runDir, LEFT);
	if (!members.length) rmSync(path, { force: true });
	else
		writeFileSync(
			path,
			JSON.stringify({ root: receipt, members } satisfies Leftovers),
		);
}

/**
 * Ends what `recordLeftovers` found, each process only while it is still the one recorded
 * (same pid and start stamp, and on Windows its own children too). Returns how many it ended.
 */
export async function endLeftovers(
	runDir: string,
	host: ProcessHost = osHost(),
): Promise<number> {
	await recording.get(runDir)?.catch(() => {});
	const path = join(runDir, LEFT);
	if (!existsSync(path)) return 0;
	let left: Leftovers;
	try {
		left = JSON.parse(readFileSync(path, "utf8")) as Leftovers;
	} catch {
		rmSync(path, { force: true });
		return 0;
	}
	let ended = 0;
	if (host.platform === "win32") {
		const live = treeOf(
			{ ...left.root, tree: left.members },
			await host.list(),
		);
		for (const p of live) {
			await host.kill(p.pid, false);
			ended++;
		}
	} else if (posixOwner(left.root, host) !== "gone")
		for (const m of left.members)
			if (host.startOf(m.pid) === m.created)
				try {
					signalProcess(m.pid, "SIGKILL");
					ended++;
				} catch {
					// Already gone.
				}
	rmSync(path, { force: true });
	return ended;
}

/** POSIX: the pids in process group `pgid`. */
function groupMembers(pgid: number): number[] {
	const out = spawnSync(
		programOnPath("ps") ?? "/bin/ps",
		["-A", "-o", "pid=,pgid="],
		{
			windowsHide: true,
			encoding: "utf8",
			timeout: SYNC_PROBE_TIMEOUT_MS,
		},
	);
	if (out.error || out.status !== 0) return [];
	return out.stdout
		.split(/\r?\n/)
		.map((l) => l.trim().split(/\s+/).map(Number))
		.filter(([pid, group]) => group === pgid && Number.isFinite(pid))
		.map(([pid]) => pid as number);
}

/** What a POSIX receipt records so a later check can tell the harness's group from a stranger's. */
export function stampOf(pid: number, host: ProcessHost = osHost()): Stamp {
	if (host.platform === "win32") return {};
	try {
		const { host: name, boot } = host.identity();
		const leaderStart = host.startOf(pid);
		return {
			host: name,
			...(boot !== null ? { boot } : {}),
			...(leaderStart !== null ? { leaderStart } : {}),
		};
	} catch {
		return {};
	}
}

/**
 * Whether a live POSIX group `receipt.pid` is the harness's: "gone" when this host has
 * rebooted since, "unproven" when nothing ties it to the receipt. A leaderless group is
 * unproven: its id may have been reused by a stranger's group whose leader then exited.
 */
function posixOwner(
	receipt: Receipt,
	host: ProcessHost,
): "ours" | "gone" | "unproven" {
	const now = host.identity();
	if (receipt.host === undefined || receipt.host !== now.host)
		return "unproven";
	if (receipt.boot === undefined || now.boot === null) return "unproven";
	if (receipt.boot !== now.boot) return "gone";
	const leader = host.startOf(receipt.pid);
	return leader !== null && leader === receipt.leaderStart
		? "ours"
		: "unproven";
}

/**
 * The processes of the tree the receipt started. A child keeps its parent's pid after
 * the parent exits, so the walk starts from the root and from every member the last
 * snapshot saw. A pid now held by a younger process only claims children born before it.
 */
export function treeOf(
	receipt: Receipt,
	all: readonly OsProcess[],
): OsProcess[] {
	const out = new Map<number, OsProcess>();
	const frontier: { pid: number; from: number; until: number }[] = [];
	const seed = (pid: number, created: number, slack: number) => {
		const holder = all.find((p) => p.pid === pid);
		const ours = !!holder && Math.abs(holder.created - created) <= slack;
		if (ours && holder) out.set(pid, holder);
		frontier.push({
			pid,
			from: created - slack,
			until: holder && !ours ? holder.created : Number.POSITIVE_INFINITY,
		});
	};
	// No two live processes share a pid: one holding the root's pid that was born before
	// the receipt was written is the root, however late the receipt (#981 OBJ-010).
	const holder = all.find((p) => p.pid === receipt.pid);
	const rootOurs =
		!!holder &&
		(receipt.rootCreated !== undefined
			? Math.abs(holder.created - receipt.rootCreated) <= SAME_MEMBER_MS
			: holder.created <= receipt.startedAt + ROUNDING_MS);
	if (rootOurs && holder) out.set(receipt.pid, holder);
	frontier.push({
		pid: receipt.pid,
		from:
			receipt.rootCreated ??
			(rootOurs && holder
				? holder.created
				: receipt.startedAt - SAME_PROCESS_MS),
		until: holder && !rootOurs ? holder.created : Number.POSITIVE_INFINITY,
	});
	for (const m of receipt.tree ?? []) seed(m.pid, m.created, SAME_MEMBER_MS);
	const walked = new Set<number>();
	while (frontier.length) {
		const parent = frontier.pop() as (typeof frontier)[number];
		if (walked.has(parent.pid)) continue;
		walked.add(parent.pid);
		for (const p of all) {
			if (p.parent !== parent.pid) continue;
			if (p.created < parent.from || p.created >= parent.until) continue;
			if (out.has(p.pid)) continue;
			out.set(p.pid, p);
			frontier.push({
				pid: p.pid,
				from: p.created,
				until: Number.POSITIVE_INFINITY,
			});
		}
	}
	return [...out.values()];
}

/** Why a previous agent is not proven gone; `previousGone` logs which (#1334 WINRR1). */
export type NotGone =
	| "no-receipt"
	| "unreadable-receipt"
	| "listing-failed"
	| "aborted"
	| "survivors"
	| "unproven-owner";
export type Containment = { gone: true } | { gone: false; why: NotGone };

const GONE: Containment = { gone: true };

/**
 * Gone when nothing of the receipt's tree is left running; kills what is, then checks
 * again. Once `signal` aborts it kills nothing more and answers `aborted`.
 */
export async function containPrevious(
	receipt: Receipt | null,
	host: ProcessHost = osHost(),
	signal?: AbortSignal,
): Promise<Containment> {
	if (!receipt) return GONE;
	if (host.platform !== "win32" && host.groupAlive(receipt.pid)) {
		const owner = posixOwner(receipt, host);
		if (owner === "gone") return GONE;
		if (owner === "unproven") return { gone: false, why: "unproven-owner" };
	}
	const alive = async () =>
		host.platform === "win32"
			? treeOf(receipt, await host.list())
			: host.groupAlive(receipt.pid)
				? [{ pid: receipt.pid, parent: 0, created: receipt.startedAt }]
				: [];
	// A listing that fails (Windows' times out on a loaded machine) proves nothing, so it is tried again (#937).
	const look = () => alive().catch(() => null);
	const verdict = (left: OsProcess[] | null): Containment =>
		left === null
			? { gone: false, why: "listing-failed" }
			: left.length === 0
				? GONE
				: { gone: false, why: "survivors" };
	// Windows' listing alone can take seconds on a loaded runner, so it gets more tries than a POSIX group check.
	const attempts = host.platform === "win32" ? 8 : 3;
	for (let attempt = 0; attempt < attempts; attempt++) {
		const left = await look();
		if (left?.length === 0) return GONE;
		for (const p of left ?? []) {
			if (signal?.aborted) return { gone: false, why: "aborted" };
			await host.kill(p.pid, host.platform !== "win32");
		}
		await host.sleep(500);
	}
	return verdict(await look());
}

/**
 * Re-records the run's tree into its receipt while the run works, so a boot after a
 * crash still knows a tool whose parent had already exited. Windows only: POSIX
 * reaps by process group. Returns the stop function.
 */
export function watchReceipt(
	runDir: string,
	list: () => Promise<OsProcess[]> = listWindowsProcessesAsync,
	everyMs = SNAPSHOT_MS,
): () => void {
	if (process.platform !== "win32" && list === listWindowsProcessesAsync)
		return () => {};
	let busy = false;
	let stopped = false;
	const record = () => {
		if (busy) return;
		busy = true;
		void snapshotReceipt(runDir, list, () => !stopped).finally(() => {
			busy = false;
		});
	};
	record();
	const timer = clock.setInterval(record, everyMs);
	timer.unref();
	return () => {
		stopped = true;
		clock.clearInterval(timer);
	};
}

export async function snapshotReceipt(
	runDir: string,
	list: () => Promise<OsProcess[]>,
	live: () => boolean = () => true,
): Promise<void> {
	try {
		const receipt = readReceipt(runDir);
		if (!receipt) return;
		const found = treeOf(receipt, await list());
		const root = found.find((p) => p.pid === receipt.pid);
		const tree = found
			.filter((p) => p.pid !== receipt.pid)
			.map(({ pid, created }) => ({ pid, created }));
		// Only the receipt it read, still watched: a later turn's receipt is never overwritten (#981 OBJ-021).
		const now = readReceipt(runDir);
		if (
			!live() ||
			now?.pid !== receipt.pid ||
			now.startedAt !== receipt.startedAt
		)
			return;
		const { host, boot, leaderStart } = receipt;
		writeReceipt(runDir, receipt.pid, receipt.startedAt, {
			...(host !== undefined ? { host } : {}),
			...(boot !== undefined ? { boot } : {}),
			...(leaderStart !== undefined ? { leaderStart } : {}),
			...(root
				? { rootCreated: root.created }
				: receipt.rootCreated !== undefined
					? { rootCreated: receipt.rootCreated }
					: {}),
			tree,
		});
	} catch {
		// A missed snapshot leaves the last one; the next tick tries again.
	}
}

const SYNC_PROBE_TIMEOUT_MS = 3_000;

export function osHost(): ProcessHost {
	return {
		platform: process.platform,
		list: listWindowsProcessesAsync,
		groupAlive: (pgid) => {
			return isProcessAlive(-pgid);
		},
		kill: (pid, group) => {
			try {
				if (group) signalProcess(-pid, "SIGKILL");
				else
					return promisify(execFile)(
						windowsProgram("System32", "taskkill.exe"),
						["/PID", String(pid), "/F"],
						{
							windowsHide: true,
							timeout: 10_000,
						},
					).then(
						() => {},
						() => {},
					);
			} catch {
				// Already gone.
			}
		},
		sleep: clock.sleep,
		identity: () => ({ host: hostname(), boot: bootId() }),
		startOf: process.platform === "linux" ? linuxStartOf : psStartOf,
	};
}

/** Field 22 of /proc/<pid>/stat, clock ticks since boot; the command (field 2) may hold spaces and parens. */
export function procStartTime(stat: string): number | null {
	const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
	const ticks = Number(rest[19]);
	return stat.includes(")") && Number.isFinite(ticks) ? ticks : null;
}

function linuxStartOf(pid: number): number | null {
	let stat: string;
	try {
		stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw e;
	}
	const ticks = procStartTime(stat);
	if (ticks === null) throw new Error(`unreadable /proc/${pid}/stat`);
	return ticks;
}

function psStartOf(pid: number): number | null {
	// Bounded well under the lease transaction's limit: containment runs inside it.
	const out = spawnSync(
		programOnPath("ps") ?? "/bin/ps",
		["-o", "lstart=", "-p", String(pid)],
		{
			windowsHide: true,
			encoding: "utf8",
			timeout: SYNC_PROBE_TIMEOUT_MS,
		},
	);
	if (out.error) throw out.error;
	const text = out.stdout.trim();
	if (!text && out.status === 1) return null;
	const at = Date.parse(text);
	if (!Number.isFinite(at)) throw new Error(`ps gave no start for ${pid}`);
	return at;
}

function bootId(): string | null {
	try {
		if (process.platform === "linux")
			return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
		const out = spawnSync("/usr/sbin/sysctl", ["-n", "kern.boottime"], {
			windowsHide: true,
			encoding: "utf8",
			timeout: SYNC_PROBE_TIMEOUT_MS,
		});
		return out.status === 0 && out.stdout.trim() ? out.stdout.trim() : null;
	} catch {
		return null;
	}
}

/**
 * `list`, shared: concurrent callers share one call, and one that asks while a call runs
 * shares the next, so it never sees processes from before it asked.
 */
export function coalescedList(
	list: () => Promise<OsProcess[]>,
): () => Promise<OsProcess[]> {
	let running: Promise<OsProcess[]> | null = null;
	let queued: Promise<OsProcess[]> | null = null;
	const start = () => {
		const p = list().finally(() => {
			if (running === p) running = null;
		});
		running = p;
		return p;
	};
	return () => {
		if (!running) return queued ?? start();
		queued ??= running
			.catch(() => {})
			.then(() => {
				queued = null;
				return start();
			});
		return queued;
	};
}

/** One Windows process snapshot at a time for every caller in this process. */
const listWindowsProcessesAsync = coalescedList(listWindowsProcesses);
