// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A service upgrade as a trial (#766): snapshot the database while the service
 * is stopped, start the new version, and keep it only once `/api/instance`
 * answers with this workspace's id and the new version. Otherwise restore the
 * snapshot and go back to the previous version. Files outside SQLite are not
 * rolled back. The new version commits before it starts anything (`commitUpdate`);
 * from then on nothing is restored or switched back.
 */

import {
	closeSync,
	copyFileSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { renameSync, rmSync } from "../host/config/held-files.js";
import {
	acquireWorkspaceLock,
	readWorkspaceLock,
	STAGED_RESTORE_FILE,
	UPDATE_PATHS,
	WorkspaceLockedError,
	withoutLogFields,
} from "../host/config/index.js";
import { instanceUrl } from "./instance-check.js";

export const DB_FILES = [
	"prismalens.db",
	"prismalens.db-wal",
	"prismalens.db-shm",
] as const;
/** The database files sit in `H/data`; the snapshot keeps them flat. */
const DB_DIR = "data";
export const SNAPSHOT_DIR = UPDATE_PATHS.trial;
const TRIAL_FILE = "trial.json";
const RESTORE_MARKER = "RESTORE";
export const OUTCOME_FILE = UPDATE_PATHS.outcome;

export interface Trial {
	from: string;
	to: string;
	channel: string;
	startedAt: string;
	/** Through npm's launcher: the runtime and launcher the trial started from (#717). */
	runtime?: TrialRuntime;
}

export interface TrialRuntime {
	channel: "stable" | "nightly";
	version: string;
	launcher: string;
}

export interface Outcome {
	from: string;
	to: string;
	/** `superseded` is only an answer, never written: a later update has the home, so nothing was done. */
	result: "committed" | "rolled-back" | "restored-only" | "superseded";
	/** False when no snapshot was put back: the trial couldn't be stopped yet, or had already been closed. */
	restored?: boolean;
	/** On `committed`: why the version wasn't answering when it was judged. */
	reason?: string;
	at: string;
	/** On the new version's own commit: the `startedAt` of the update it commits. */
	startedAt?: string;
}

/** An update whose new version has not committed: a `pl upgrade` trial, or an Install and restart. */
export type PendingUpdate = Pick<Trial, "from" | "to" | "startedAt">;

/** Runs `work` with this home's lock, taken for it unless this process already has it. */
function underLock<T>(workspace: string, work: () => T): T {
	const held = readWorkspaceLock(workspace)?.pid === process.pid;
	const release = held
		? null
		: acquireWorkspaceLock(workspace, { port: 0, starting: true });
	try {
		return work();
	} finally {
		release?.();
	}
}

function fsyncPath(path: string): void {
	if (process.platform === "win32") {
		if (statSync(path).isDirectory()) return;
		const fd = openSync(path, "r+");
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return;
	}
	const fd = openSync(path, "r");
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Same-directory replace with file and directory fsync. */
function durableWrite(
	dir: string,
	name: string,
	data: string,
	mode = 0o644,
): void {
	const tmp = join(dir, `${name}.tmp`);
	writeFileSync(tmp, data, { mode });
	fsyncPath(tmp);
	renameSync(tmp, join(dir, name));
	fsyncPath(dir);
}

function durableCopy(src: string, dir: string, name: string): void {
	const tmp = join(dir, `${name}.tmp`);
	copyFileSync(src, tmp);
	fsyncPath(tmp);
	renameSync(tmp, join(dir, name));
}

function readJson<T>(file: string): T | null {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch {
		return null;
	}
}

/** The unsettled trial; null once its new version has committed, whatever is left of the snapshot. */
export function readTrial(workspace: string): Trial | null {
	const trial = readJson<Trial>(join(workspace, SNAPSHOT_DIR, TRIAL_FILE));
	return trial && !updateCommitted(workspace, trial.startedAt) ? trial : null;
}

/** An Install and restart that its handoff has not judged yet. */
function readHandoff(workspace: string): PendingUpdate | null {
	const cfg = readJson<{ from: string; to: string; startedAt: number }>(
		join(workspace, UPDATE_PATHS.handoff),
	);
	if (!cfg || !Number.isFinite(cfg.startedAt)) return null;
	const judged = readJson<{ to?: string; startedAt?: number }>(
		join(workspace, UPDATE_PATHS.result),
	);
	// The result may be an earlier update's, written late. An older version's names no update.
	if (
		judged?.to &&
		(judged.startedAt === undefined
			? judged.to === cfg.to
			: judged.startedAt === cfg.startedAt)
	)
		return null;
	const startedAt = String(cfg.startedAt);
	return updateCommitted(workspace, startedAt)
		? null
		: { from: cfg.from, to: cfg.to, startedAt };
}

/** The unsettled update that `version` starts under; null when it is an ordinary start. */
export function pendingUpdate(
	workspace: string,
	version: string,
): PendingUpdate | null {
	const trial = readTrial(workspace);
	const handoff = readHandoff(workspace);
	return handoff?.to === version ? handoff : trial;
}

/** Whether the new version of the update begun at `startedAt` committed to this home. */
export function updateCommitted(workspace: string, startedAt: string): boolean {
	const outcome = readOutcome(workspace);
	return outcome?.result === "committed" && outcome.startedAt === startedAt;
}

/**
 * The version that an update begun after `since` left this home on, or is trying now; null when there
 * is none. `startedAt` names the update that asks: its own commit is no later update.
 */
export function laterUpdate(
	workspace: string,
	startedAt: string,
	since = startedAt,
): string | null {
	const now = readTrial(workspace);
	if (now && now.startedAt > since) return now.to;
	const handoff = readHandoff(workspace);
	if (handoff && new Date(Number(handoff.startedAt)).toISOString() > since)
		return handoff.to;
	const last = readOutcome(workspace);
	if (now || !last || last.startedAt === startedAt || last.at <= since)
		return null;
	return last.result === "committed" ? last.to : last.from;
}

/**
 * `version` goes on from here: its writes make the snapshot out of date. The outcome's rename is the
 * commit; the snapshot then moves away whole, so an older `pl upgrade` can't restore it either.
 * The version the update came from commits nothing, and closes the trial. True when it committed.
 */
export function commitUpdate(workspace: string, version: string): boolean {
	const update = pendingUpdate(workspace, version);
	const commits = update !== null && update.from !== version;
	if (commits)
		writeOutcome(workspace, {
			from: update.from,
			to: version,
			result: "committed",
			startedAt: update.startedAt,
			at: new Date().toISOString(),
		});
	retireSnapshot(join(workspace, SNAPSHOT_DIR));
	return commits;
}

/**
 * Throws when the folder can't move: an older `pl upgrade` that is still running restores from it
 * without reading its record, so nothing may start while it is there. The next start tries again.
 */
function retireSnapshot(dir: string): void {
	const gone = `${basename(dir)}.done`;
	if (existsSync(dir)) {
		renameSync(dir, `${dir}.done-${Date.now()}`);
		fsyncPath(dirname(dir));
	}
	try {
		for (const name of readdirSync(dirname(dir)))
			if (name.startsWith(gone))
				rmSync(join(dirname(dir), name), { recursive: true, force: true });
	} catch {
		// Nothing reads what is left, and the next start clears it.
	}
}

/** What a person reads when a version that committed isn't answering; `command` starts it again. */
export function keptText(
	version: string,
	reason: string,
	command: string,
): string {
	return `${version} is installed and your data is kept, but it isn't answering: ${reason}. Once that is fixed, run: ${command}`;
}

/** Keeps why a version that committed isn't answering, for `pl service status`. */
export function recordKept(
	workspace: string,
	update: PendingUpdate,
	reason: string,
): Outcome {
	const last = readOutcome(workspace);
	const outcome: Outcome = {
		from: update.from,
		// The version that committed, which may be a later one than the update was for.
		to: last?.startedAt === update.startedAt ? last.to : update.to,
		result: "committed",
		startedAt: update.startedAt,
		restored: false,
		reason,
		at: new Date().toISOString(),
	};
	writeOutcome(workspace, outcome);
	return outcome;
}

/** `version` answers now, so the reason it didn't is over. */
export function clearKept(workspace: string, version: string): void {
	const outcome = readOutcome(workspace);
	if (outcome?.result !== "committed" || outcome.to !== version) return;
	if (!outcome.reason) return;
	const { reason: _, restored: __, ...running } = outcome;
	writeOutcome(workspace, running);
}

/**
 * Copies the database aside, once per upgrade: a snapshot left by an unfinished
 * trial is kept, since retaking it could capture that trial's migrations.
 * Throws `WorkspaceLockedError` while another process has the home.
 */
export function takeSnapshot(workspace: string, trial: Trial): Trial {
	return underLock(workspace, () => snapshot(workspace, trial));
}

function snapshot(workspace: string, trial: Trial): Trial {
	const existing = readTrial(workspace);
	if (existing) return existing;
	const dir = join(workspace, SNAPSHOT_DIR);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	// A staged restore replaces the database on the next start, so it is the one to come back to.
	const staged = join(workspace, STAGED_RESTORE_FILE);
	if (existsSync(staged)) durableCopy(staged, dir, DB_FILES[0]);
	else
		for (const name of DB_FILES) {
			const src = join(workspace, DB_DIR, name);
			if (existsSync(src)) durableCopy(src, dir, name);
		}
	// trial.json last: its presence means the snapshot is whole.
	durableWrite(dir, TRIAL_FILE, JSON.stringify(trial));
	return trial;
}

/** Puts the snapshot back. The marker makes a restore cut short finish on the next `pl up` or `pl upgrade`. */
export function restoreSnapshot(workspace: string): void {
	const dir = join(workspace, SNAPSHOT_DIR);
	durableWrite(dir, RESTORE_MARKER, "");
	const dbDir = join(workspace, DB_DIR);
	mkdirSync(dbDir, { recursive: true });
	for (const name of DB_FILES) {
		const saved = join(dir, name);
		if (existsSync(saved)) durableCopy(saved, dbDir, name);
		else rmSync(join(dbDir, name), { force: true });
	}
	fsyncPath(dbDir);
}

export function restorePending(workspace: string): boolean {
	return existsSync(join(workspace, SNAPSHOT_DIR, RESTORE_MARKER));
}

/** Finishes an interrupted restore; true when there was one. Runs before anything opens the database. */
export function completePendingRestore(workspace: string): boolean {
	if (!restorePending(workspace)) return false;
	return underLock(workspace, () => {
		// The process that had the lock may have finished it.
		if (!restorePending(workspace)) return false;
		restoreSnapshot(workspace);
		const trial = readTrial(workspace);
		finish(workspace, {
			from: trial?.from ?? "unknown",
			to: trial?.to ?? "unknown",
			result: "restored-only",
			restored: true,
			reason: "an interrupted rollback's database restore was completed",
			at: new Date().toISOString(),
		});
		return true;
	});
}

/**
 * Records the outcome, then drops the snapshot. Its two entry points go first: a restore from a
 * half-deleted snapshot would delete the database files it no longer finds.
 */
export function finish(workspace: string, outcome: Outcome): void {
	writeOutcome(workspace, outcome);
	const dir = join(workspace, SNAPSHOT_DIR);
	dropRecord(dir);
	try {
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	} catch {
		// Nothing reads what is left, and the next snapshot clears it.
	}
}

function dropRecord(dir: string): void {
	// In this order: a marker left alone only repeats the restore, before anything opens the database.
	rmSync(join(dir, TRIAL_FILE), { force: true });
	rmSync(join(dir, RESTORE_MARKER), { force: true });
	// A crash that brought them back would restore over what is written from here on.
	if (existsSync(dir)) fsyncPath(dir);
}

function writeOutcome(workspace: string, outcome: Outcome): void {
	const file = join(workspace, OUTCOME_FILE);
	mkdirSync(dirname(file), { recursive: true });
	durableWrite(dirname(file), basename(file), JSON.stringify(outcome));
}

export function readOutcome(workspace: string): Outcome | null {
	return readJson<Outcome>(join(workspace, OUTCOME_FILE));
}

export interface InstanceInfo {
	instanceId?: string;
	version?: string;
}

export async function fetchInstance(
	base: string,
	fetchImpl: typeof fetch = fetch,
): Promise<InstanceInfo | string> {
	try {
		const res = await fetchImpl(instanceUrl(base), {
			redirect: "manual",
			signal: AbortSignal.timeout(3_000),
		});
		if (!res.ok) return `HTTP ${res.status}`;
		return (await res.json()) as InstanceInfo;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}

/** How much of the log's end is read for its last lines: rollback never waits on a large log (#776 review). */
const LOG_TAIL_BYTES = 64 * 1024;

/** The last `maxLines` non-empty lines of `logPath` past byte `from`, read from at most its last 64 KiB. */
export function readLastLogLines(
	logPath: string,
	maxLines = 20,
	from = 0,
): string[] {
	let fd: number | undefined;
	try {
		if (!existsSync(logPath)) return [];
		const size = statSync(logPath).size;
		// A log shorter than `from` was started over.
		const length = Math.min(size - (from > size ? 0 : from), LOG_TAIL_BYTES);
		const buffer = Buffer.alloc(length);
		fd = openSync(logPath, "r");
		readSync(fd, buffer, 0, length, size - length);
		const lines = buffer.toString("utf8").split("\n");
		// A cut first line is partial, so it is dropped.
		if (length === LOG_TAIL_BYTES && length < size) lines.shift();
		return lines.filter((line) => line.length > 0).slice(-maxLines);
	} catch {
		return [];
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

const ERROR_WORD = /\b(error|fatal|exception|failed|cannot)\b/i;
const ERROR_CODE = /\bE[A-Z]{3,}\b/;

/**
 * Pairing links and tokens a trial prints to its console; the reason is stored and shown later (#673).
 * A bare token is 43 base64url chars: generateToken() in apps/runtime/src/host/auth.
 */
export function redactSecrets(line: string): string {
	return line
		.replace(/(\/pair)#[^\s"'<>]+/g, "$1#[redacted]")
		.replace(/(token["']?\s*[=:]\s*["']?)[^\s"'&,}]+/gi, "$1[redacted]")
		.replace(/(?<![\w-])[\w-]{43}(?![\w-])/g, "[redacted]");
}

/**
 * The one line that says why a trial died: the last error-looking line of its
 * console, else the last line, with secrets redacted, and without a log record's level and
 * fields. `errorsOnly` gives null instead of that last line.
 */
export function failureLine(
	lines: string[],
	errorsOnly = false,
): string | null {
	const texts = lines
		.map((raw) => {
			const line = stripVTControlCharacters(raw).trim();
			try {
				const parsed: unknown = JSON.parse(line);
				if (parsed && typeof parsed === "object" && "msg" in parsed) {
					const { msg, level } = parsed as { msg: unknown; level?: unknown };
					const text = String(msg);
					return typeof level === "number" && level >= 50
						? `error: ${text}`
						: text;
				}
			} catch {}
			return line;
		})
		.filter((line) => line.length > 0);
	const pick =
		[...texts]
			.reverse()
			.find((line) => ERROR_WORD.test(line) || ERROR_CODE.test(line)) ??
		(errorsOnly ? undefined : texts.at(-1));
	if (pick === undefined) return null;
	return redactSecrets(withoutLogFields(pick.replace(/^\[error\]\s+/i, "")));
}

export interface AwaitTrialInput {
	base: string;
	instanceId: string;
	version: string;
	deadlineMs: number;
	fetchImpl?: typeof fetch;
	intervalMs?: number;
	logPath?: string;
	serviceProbe?: () => boolean | Promise<boolean>;
}

/** Polls until the service is this workspace's instance on `version`; the last miss when the deadline passes. */
export async function awaitTrial(
	input: AwaitTrialInput,
): Promise<{ ok: true } | { ok: false; reason: string }> {
	const end = Date.now() + input.deadlineMs;
	let reason = "no answer";
	for (;;) {
		if (input.serviceProbe && (await input.serviceProbe())) {
			const line = input.logPath
				? failureLine(readLastLogLines(input.logPath, 20))
				: null;
			return {
				ok: false,
				reason: `${input.version} exited during the trial${line ? `: ${line}` : ""}${input.logPath ? ` (full log: ${input.logPath})` : ""}`,
			};
		}
		const info = await fetchInstance(input.base, input.fetchImpl);
		if (typeof info === "string") reason = `${input.base} ${info}`;
		else if (info.instanceId !== input.instanceId)
			reason = `${input.base} is a different instance`;
		else if (info.version !== input.version)
			reason = `${input.base} answers as ${info.version ?? "an unknown version"}`;
		else return { ok: true };
		// Judged after the last wait too: it may have become ready during it.
		if (Date.now() >= end) break;
		await new Promise((r) => setTimeout(r, input.intervalMs ?? 1_000));
	}
	return {
		ok: false,
		reason: `no healthy ${input.version} in time: ${reason}`,
	};
}

export interface TrialDeps {
	workspace: string;
	trial: Trial;
	/** Waits for the trial; ok or why not. */
	check: () => Promise<{ ok: true } | { ok: false; reason: string }>;
	/** Stops the trial; true only once nothing holds the database. */
	stop: () => Promise<boolean> | boolean;
	/** Starts the service, which runs `version`; true once that version answers. */
	start: (version: string) => Promise<boolean> | boolean;
	/** Reinstates the previous runtime; a reason when this channel can't. */
	switchBack: () => string | null;
}

/**
 * Judges a started trial: commit, or stop it, restore, switch back and start the
 * previous version. A channel that can't switch back leaves the service stopped.
 * A version that committed is kept even when it doesn't answer, and so is a later update's.
 */
export async function settleTrial(deps: TrialDeps): Promise<Outcome> {
	const { workspace, trial } = deps;
	const verdict = await deps.check();
	const at = () => new Date().toISOString();
	const superseded = (): Outcome => ({
		...pick(trial),
		result: "superseded",
		at: at(),
	});
	const successor = () => laterUpdate(workspace, trial.startedAt);
	if (successor() !== null) return superseded();
	if (verdict.ok) {
		const outcome: Outcome = {
			...pick(trial),
			result: "committed",
			// So another `pl upgrade` judging the same update sees that it committed.
			startedAt: trial.startedAt,
			at: at(),
		};
		finish(workspace, outcome);
		return outcome;
	}
	const committed = () => updateCommitted(workspace, trial.startedAt);
	const kept = () => recordKept(workspace, trial, verdict.reason);
	if (committed()) return kept();
	const unstopped = (): Outcome => {
		if (committed()) return kept();
		if (successor() !== null) return superseded();
		// Restoring under a live SQLite writer corrupts it; keep the snapshot for a retry.
		const outcome: Outcome = {
			...pick(trial),
			result: "restored-only",
			restored: false,
			reason: `${verdict.reason}; ${trial.to} couldn't be stopped, so nothing is restored yet and pl upgrade retries`,
			at: at(),
		};
		writeOutcome(workspace, outcome);
		return outcome;
	};
	if (!(await deps.stop())) return unstopped();
	let restored = true;
	const stopped = (why: string): Outcome => ({
		...pick(trial),
		result: "restored-only",
		restored,
		reason: `${verdict.reason}; ${why}, so the service is stopped`,
		at: at(),
	});
	try {
		restored = underLock(workspace, () => {
			// No trial left: the version it came from has gone on, and its database is the newest.
			if (readTrial(workspace)?.startedAt !== trial.startedAt) return false;
			restoreSnapshot(workspace);
			// Under the same lock, and before any start: another `pl up` repeats a restore it finds marked.
			finish(
				workspace,
				stopped(`switching back to ${trial.from} was cut short`),
			);
			return true;
		});
	} catch (error) {
		if (error instanceof WorkspaceLockedError) return unstopped();
		throw error;
	}
	// It took the home while the trial was being stopped, so that stop was for its version.
	const later = restored ? null : successor();
	if (later !== null) {
		await deps.start(later);
		return superseded();
	}
	if (!restored && committed()) {
		// It may be a later version than the trial was for.
		const to = readOutcome(workspace)?.to ?? trial.to;
		if (!(await deps.start(to))) return kept();
		return { from: trial.from, to, result: "committed", at: at() };
	}
	const blocked = deps.switchBack();
	const down = stopped(blocked ?? `${trial.from} didn't start again`);
	writeOutcome(workspace, down);
	if (blocked !== null || !(await deps.start(trial.from))) return down;
	const outcome: Outcome = {
		...pick(trial),
		result: "rolled-back",
		restored,
		reason: verdict.reason,
		at: at(),
	};
	writeOutcome(workspace, outcome);
	return outcome;
}

function pick(trial: Trial) {
	return { from: trial.from, to: trial.to };
}

/** Repoints the installer's `pl`/`prismalens` wrappers and receipt at a kept runtime. */
export function switchInstallerRuntime(input: {
	dataDir: string;
	binDir: string;
	version: string;
	platform?: NodeJS.Platform;
}): string | null {
	const runtime = join(input.dataDir, "runtime", input.version);
	const windows = (input.platform ?? process.platform) === "win32";
	if (!existsSync(join(runtime, "bin", windows ? "pl.cmd" : "pl"))) {
		return `the installer no longer keeps ${input.version}`;
	}
	for (const name of ["pl", "prismalens"]) {
		const file = windows ? `${name}.cmd` : name;
		const path = join(input.binDir, file);
		if (!existsSync(path)) continue;
		const body = readFileSync(path, "utf8");
		// install.ps1 writes `"<...>runtime\<version>\bin\pl.cmd" %*`, sometimes relative to %~dp0.
		const next = windows
			? body.replace(
					/runtime\\[^\\"]+\\bin\\(pl|prismalens)\.cmd"/,
					(_, bin) => `runtime\\${input.version}\\bin\\${bin}.cmd"`,
				)
			: body.replace(
					/^exec ".*\/bin\/(pl|prismalens)"/m,
					`exec "${join(runtime, "bin", name)}"`,
				);
		durableWrite(input.binDir, file, next, 0o755);
	}
	const receipt = join(input.dataDir, "receipt");
	if (existsSync(receipt)) {
		durableWrite(
			input.dataDir,
			"receipt",
			readFileSync(receipt, "utf8").replace(
				/^version=.*$/m,
				`version=${input.version}`,
			),
		);
	}
	return null;
}
