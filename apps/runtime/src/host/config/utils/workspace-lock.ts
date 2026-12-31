// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Two processes can each fail the other's running jobs on boot (#605).
 * Reclaim a lock when its owner is gone or its PID was reused. A malformed
 * record has no reliable owner, so it can be reclaimed after 30 seconds.
 *
 * Two races decide the shape of this (review on #662):
 *
 *  - The file must never be observable empty. `open("wx")` then `write` leaves a
 *    window where a second process reads nothing and would call the live lock
 *    stale. So the owner is written to a temp file first and `link`ed into
 *    place, which is atomic and fails when the lock already exists.
 *  - Reclaiming a stale lock is check-then-act. Two processes can both read
 *    "stale" and both unlink and create. Reclamation therefore happens while
 *    holding a second, exclusive `.steal` file, and re-checks inside it. That
 *    sidecar carries the same crash story as the lock it guards — it records
 *    the reclaiming pid, and one whose pid is dead (or which predates the
 *    grace, for a record too old or too broken to read) is taken over.
 *    Without that, a `SIGKILL` inside the microseconds it is held orphaned it
 *    permanently and every later boot refused.
 *
 * The owner record is `{pid, port, host?, startedAt}`. `port` and `host` are
 * here for a launcher rather than for this process: the desktop shell that
 * finds the workspace already held attaches to that backend instead of
 * refusing, at the address it really binds (#763). `host` is optional because
 * a 0.5.0 lock has none.
 *
 * ## Releasing it
 *
 * The lock is released on an ordinary stop as well as a clean exit. `process`
 * does not run `exit` listeners for a signal-terminated process, so an `exit`
 * listener alone left the file behind on every `SIGTERM` and `SIGINT` — which
 * made the stale-reclaim path below the common case rather than the rare one.
 * The API therefore listens for the signal and releases the lock itself, so
 * the release happens **after** the app has finished closing: releasing
 * earlier would let a second `pl up` in while this one is still writing.
 * {@link releaseWorkspaceLock} is idempotent, never throws, and refuses to
 * unlink a lock whose recorded pid is not ours — the same identity check
 * {@link reclaim} makes, so a lock another process has since taken is left
 * alone. A `SIGKILL` still leaves the file, which is what gap 1 covers.
 *
 * ## Pid reuse, and the gap left open
 *
 * 1. **Pid reuse after a crash** is closed by start time (#1356): the owner
 *    records its own `processStart` token, and a live pid whose token differs
 *    did not write the lock, so it reads stale. A record without one (written
 *    before #1356), or a platform that cannot say, keeps the pid-only answer.
 * 2. **`link()` is not atomic everywhere.** Creation relies on `link(2)`
 *    failing with `EEXIST` when the target exists, which holds on every local
 *    POSIX filesystem and on NFS, and is why it is used instead of `open("wx")`.
 *    It does not hold on exFAT (no hard links at all: creation throws `EPERM`
 *    rather than `EEXIST`, so `pl up` fails outright rather than sharing a
 *    workspace), and it is not trustworthy inside a cloud-synced folder
 *    (Dropbox, OneDrive, iCloud Drive), where a second machine's lock arrives
 *    by replication with no ordering guarantee at all. A workspace on
 *    synchronised storage is outside what this protects — **UNVERIFIED** for
 *    the specific behaviour of each sync client.
 */

import {
	closeSync,
	fstatSync,
	linkSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { unlinkSync } from "../held-files.js";
import {
	installOwnerEntry,
	isUpdateOwner,
	type UpdateOwner,
} from "./install-channel.js";
import { ownProcessStart, processStart, sameProcess } from "./process-start.js";
import { restartExitCode } from "./restart-exit.js";

/** The lock's path under the home: `H/run/prismalens.lock` (fslayout1 §2.5). */
export const WORKSPACE_LOCK_FILE = join("run", "prismalens.lock");
/**
 * What a launcher sends over the IPC channel to stop the backend it spawned.
 * Windows has no catchable stop signal (`kill` is TerminateProcess), so this is
 * the only way an owned backend runs its shutdown and releases the lock (#819).
 */
export const LAUNCHER_STOP_MESSAGE = "prismalens:stop";
const STEAL_SUFFIX = ".steal";
/**
 * How long an unreadable lock is left alone. With the link protocol above a
 * lock is written before it exists, so unreadable means corruption or a lock
 * from an older build — neither is urgent, and waiting costs one boot.
 */
export const MALFORMED_GRACE_MS = 30_000;

export interface WorkspaceLockOwner {
	pid: number;
	/** The port the owner intends to serve on, so a launcher can reach it. */
	port: number;
	/** The bind address; absent in a lock written by 0.5.0. */
	host?: string;
	startedAt: string;
	/** This process's {@link processStart} token; absent in a lock written before #1356. */
	processStart?: string;
	installOwner?: UpdateOwner;
	/** It has not committed to serving this home yet, so another launcher waits for it instead of giving up. */
	starting?: true;
}

/** What the lock file says right now. */
export type WorkspaceLockState =
	| { kind: "free" }
	| { kind: "held"; owner: WorkspaceLockOwner }
	| { kind: "stale"; owner: WorkspaceLockOwner }
	/** Present but not parseable as an owner: corrupt, or written by another build. */
	| { kind: "unreadable"; ageMs: number }
	/** Present and readable, but we could not tell — never reclaimed. */
	| { kind: "undecidable"; reason: string };

/**
 * The lock this process currently holds, if any. Module-level rather than
 * closed over, so a shutdown hook can release it without the acquiring call
 * having to thread its closure through the application container.
 */
let heldLockPath: string | null = null;

/** Signal numbers for the conventional 128+n exit code. */
const SIGNAL_NUMBERS: Readonly<Record<string, number>> = {
	SIGHUP: 1,
	SIGINT: 2,
	SIGQUIT: 3,
	SIGTERM: 15,
	SIGBREAK: 21,
};

/** Why the last `reclaim` could not take the sidecar, for the refusal text. */
let lastStealRefusal: StealRefusal | null = null;

/** How long a stop may take before the process ends anyway. */
export const STOP_DEADLINE_MS = 10_000;

/** Removes the listeners armed by {@link armForcedExitOnSecondSignal}. */
let disarmForcedExitFn: (() => void) | null = null;
/** A stop is under way, from a signal or a request; later requests are dropped. */
let stopping = false;
/** Requests emitted as signals, not yet seen by the forced-exit handler. */
let requestedStops = 0;

export class WorkspaceLockedError extends Error {
	constructor(
		readonly lockPath: string,
		readonly detail: string,
		/** The live process that has the lock, when that is why. */
		readonly owner?: WorkspaceLockOwner,
	) {
		super(detail);
		this.name = "WorkspaceLockedError";
	}
}

function ownerBusy(
	lockPath: string,
	owner: WorkspaceLockOwner,
): WorkspaceLockedError {
	const label = isUpdateOwner(owner.installOwner)
		? installOwnerEntry(owner.installOwner).label
		: null;
	const processName = label
		? `Another PrismaLens process from ${label}`
		: "Another PrismaLens process";
	return new WorkspaceLockedError(
		lockPath,
		`${processName} (pid ${owner.pid}, port ${owner.port}, started ${owner.startedAt}) is using this workspace. Stop it first, or use --home for a separate one. Lock: ${lockPath}`,
		owner,
	);
}

/** Alive and not a reused pid: the process now at the pid has the start the owner recorded (#1356). */
function ownerAlive(owner: { pid: number; processStart?: string }): boolean {
	return (
		isAlive(owner.pid) &&
		// Reading another pid's start may spawn ps or PowerShell; skip it when there is nothing to compare.
		(typeof owner.processStart !== "string" ||
			!owner.processStart ||
			sameProcess(
				owner.processStart,
				owner.pid === process.pid ? ownProcessStart() : processStart(owner.pid),
			))
	);
}

/** This process's start token for its own records, cached: it never changes. */
let ownStartToken: string | null | undefined;
function ownStart(): { processStart?: string } {
	if (ownStartToken === undefined) ownStartToken = ownProcessStart();
	return ownStartToken ? { processStart: ownStartToken } : {};
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		// EPERM: the pid exists but belongs to another user, so it is alive.
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Classify the lock file without touching it. */
export function readWorkspaceLockState(
	workspaceDir: string,
): WorkspaceLockState {
	return readLockFileState(join(workspaceDir, WORKSPACE_LOCK_FILE));
}

/** The 0.5 layout's lock, at the top of the workspace: read only to keep `--set-aside` off a live 0.5. */
export const LEGACY_LOCK_FILE = "prismalens.lock";

/** Classify any lock file in this format without touching it. */
export function readLockFileState(lockPath: string): WorkspaceLockState {
	let raw: string;
	let ageMs: number;
	try {
		raw = readFileSync(lockPath, "utf8");
		ageMs = Date.now() - statSync(lockPath).mtimeMs;
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { kind: "free" };
		// EACCES, EIO and friends say nothing about the holder, so nothing is reclaimed.
		return { kind: "undecidable", reason: code ?? "unreadable" };
	}
	try {
		const owner = JSON.parse(raw) as WorkspaceLockOwner;
		if (
			!Number.isInteger(owner.pid) ||
			!Number.isInteger(owner.port) ||
			typeof owner.startedAt !== "string"
		) {
			return { kind: "unreadable", ageMs };
		}
		return ownerAlive(owner)
			? { kind: "held", owner }
			: { kind: "stale", owner };
	} catch {
		return { kind: "unreadable", ageMs };
	}
}

/** The live owner of the workspace lock, or null when unlocked, stale or unreadable. */
export function readWorkspaceLock(
	workspaceDir: string,
): WorkspaceLockOwner | null {
	const state = readWorkspaceLockState(workspaceDir);
	return state.kind === "held" ? state.owner : null;
}

/** A lock file appears with its content already in it: create elsewhere, then link. */
function createLock(lockPath: string, owner: WorkspaceLockOwner): void {
	const tmpPath = `${lockPath}.${process.pid}.tmp`;
	const fd = openSync(tmpPath, "wx", 0o600);
	try {
		writeSync(fd, JSON.stringify(owner));
	} finally {
		closeSync(fd);
	}
	try {
		linkSync(tmpPath, lockPath);
	} finally {
		try {
			unlinkSync(tmpPath);
		} catch {
			// best effort
		}
	}
}

/**
 * {@link createLock}, returning false instead of throwing when another process
 * won the race. `linkSync` throws `EEXIST` then, and a raw `Error` escaping
 * `acquireWorkspaceLock` would crash bootstrap: `main.ts` only converts a
 * {@link WorkspaceLockedError} into its one-line refusal.
 */
function tryCreateLock(lockPath: string, owner: WorkspaceLockOwner): boolean {
	try {
		createLock(lockPath, owner);
		return true;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw e;
	}
}

/**
 * The reclaiming process's own record inside the `.steal` file, so a sidecar
 * orphaned by a crash can be told from one a live process is holding.
 */
interface StealOwner {
	pid: number;
	startedAt: string;
	processStart?: string;
}

/** Why a `.steal` sidecar could not be taken, for the refusal message. */
type StealRefusal = "held" | "orphaned";

/**
 * Take the `.steal` sidecar, or say why not.
 *
 * Acquisition is `open("wx")` and nothing else — a single atomic syscall, the
 * same shape as the lock it guards. It is deliberately **not** reclaimed
 * automatically, and that is a reversal of an earlier attempt in this PR worth
 * recording, because the attempt looked obviously right and was not.
 *
 * Taking over an orphan means `unlink` then `open("wx")`, which is two
 * syscalls with no identity check between them. Two processes that both judge
 * the same sidecar orphaned — precisely the crash case the takeover was added
 * for — can both succeed: the second one's `unlink` removes the *first one's
 * brand-new file* rather than the orphan, and its `open("wx")` then succeeds
 * against the now-empty path. Both believe they hold the sidecar, both enter
 * `reclaim`'s critical section, and the mutual exclusion the file exists to
 * provide is gone. Reading the record back afterwards does not fix it either:
 * the two reads can both land before the other's write.
 *
 * A filesystem compare-and-swap needs `link(2)` onto a name that does not yet
 * exist, so a correct automatic takeover means naming the sidecar after the
 * stale owner it is reclaiming — a redesign, not a patch. Until then the
 * sidecar is never seized, and an orphan is surfaced instead: the refusal
 * names the file and says to remove it. A wedged reclaim that tells the
 * operator exactly which file to delete is strictly better than two processes
 * silently sharing a workspace database.
 */
function takeStealLock(
	stealPath: string,
): { fd: number } | { refusal: StealRefusal } {
	try {
		return { fd: openSync(stealPath, "wx", 0o600) };
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
	}
	// Held by someone. Alive, or orphaned by a crash? Classified only so the
	// refusal can say which; neither answer takes the file.
	try {
		const raw = readFileSync(stealPath, "utf8");
		const ageMs = Date.now() - statSync(stealPath).mtimeMs;
		let holder: StealOwner | null = null;
		try {
			const parsed = JSON.parse(raw) as StealOwner;
			holder =
				Number.isInteger(parsed.pid) && typeof parsed.startedAt === "string"
					? parsed
					: null;
		} catch {
			holder = null;
		}
		const orphaned = holder
			? !ownerAlive(holder)
			: // No readable record: an older build, or a crash between create and
				// write. Age is the only evidence.
				ageMs > MALFORMED_GRACE_MS;
		return { refusal: orphaned ? "orphaned" : "held" };
	} catch {
		// Vanished or unreadable between the two calls; treat it as held and let
		// the caller retry rather than guessing.
		return { refusal: "held" };
	}
}

/** Reclaim a stale or long-unreadable lock, serialized by an exclusive `.steal` file. */
function reclaim(
	workspaceDir: string,
	lockPath: string,
	owner: WorkspaceLockOwner,
): boolean {
	const stealPath = `${lockPath}${STEAL_SUFFIX}`;
	const taken = takeStealLock(stealPath);
	if ("refusal" in taken) {
		lastStealRefusal = taken.refusal;
		return false;
	}
	lastStealRefusal = null;
	const stealFd = taken.fd;
	try {
		// Who is reclaiming, so the next process can tell a crash from a holder.
		writeSync(
			stealFd,
			JSON.stringify({
				pid: process.pid,
				startedAt: new Date().toISOString(),
				...ownStart(),
			} satisfies StealOwner),
		);
		// Re-check inside the steal lock: the holder may have been replaced
		// between the first read and here.
		const state = readWorkspaceLockState(workspaceDir);
		const reclaimable =
			state.kind === "stale" ||
			(state.kind === "unreadable" && state.ageMs > MALFORMED_GRACE_MS);
		if (!reclaimable) return false;
		try {
			unlinkSync(lockPath);
		} catch (e) {
			// Someone else removed it first. Not our reclaim to finish, and an
			// ENOENT escaping here would be a stack trace out of boot — the same
			// class `tryCreateLock` exists to prevent.
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
			return false;
		}
		// A competing process can create it in this window; that is its lock now.
		return tryCreateLock(lockPath, owner);
	} finally {
		closeSync(stealFd);
		try {
			unlinkSync(stealPath);
		} catch {
			// best effort
		}
	}
}

/**
 * Take the lock for this process, or throw {@link WorkspaceLockedError}. Returns
 * the release function; it is also run on process exit.
 */
export function acquireWorkspaceLock(
	workspaceDir: string,
	options: {
		port: number;
		host?: string;
		installOwner?: UpdateOwner;
		starting?: true;
	},
): () => void {
	const lockPath = join(workspaceDir, WORKSPACE_LOCK_FILE);
	mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
	const owner: WorkspaceLockOwner = {
		pid: process.pid,
		// The port this process is about to listen on. The lock is taken before
		// `listen`, so this is an intent: if the bind then fails the process
		// exits and the lock goes with it.
		port: options.port,
		...(options.host ? { host: options.host } : {}),
		...(options.installOwner ? { installOwner: options.installOwner } : {}),
		...(options.starting ? { starting: true } : {}),
		startedAt: new Date().toISOString(),
		...ownStart(),
	};
	// Records the lock as ours and keeps the `exit` listener as the fallback for
	// a normal exit. Signals are handled by the application's shutdown hooks,
	// which call `releaseWorkspaceLock` after the app has closed.
	const take = (): (() => void) => {
		heldLockPath = lockPath;
		process.once("exit", releaseWorkspaceLock);
		return releaseWorkspaceLock;
	};

	try {
		createLock(lockPath, owner);
		return take();
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
	}

	const state = readWorkspaceLockState(workspaceDir);
	if (state.kind === "held") {
		if (state.owner.pid === process.pid) return take();
		throw ownerBusy(lockPath, state.owner);
	}
	if (state.kind === "undecidable") {
		throw new WorkspaceLockedError(
			lockPath,
			`Cannot read the workspace lock (${state.reason}), so it is not taken over. Fix its permissions, or remove ${lockPath} if no PrismaLens process is running.`,
		);
	}
	if (state.kind === "unreadable" && state.ageMs <= MALFORMED_GRACE_MS) {
		throw new WorkspaceLockedError(
			lockPath,
			`A workspace lock was just created and cannot be read yet. Retry in a few seconds, or remove ${lockPath} if no PrismaLens process is running.`,
		);
	}
	if (state.kind === "free") {
		// It went away between the create and the read; one more try, no reclaim.
		// Losing this race is a refusal, never an EEXIST stack trace out of boot.
		if (tryCreateLock(lockPath, owner)) return take();
		const now = readWorkspaceLockState(workspaceDir);
		if (now.kind === "held") throw ownerBusy(lockPath, now.owner);
		throw new WorkspaceLockedError(
			lockPath,
			`Another process took the workspace lock at ${lockPath} while this one was starting. Retry in a few seconds.`,
		);
	}
	if (!reclaim(workspaceDir, lockPath, owner)) {
		const now = readWorkspaceLockState(workspaceDir);
		if (now.kind === "held") throw ownerBusy(lockPath, now.owner);
		throw new WorkspaceLockedError(
			lockPath,
			lastStealRefusal === "orphaned"
				? `A previous reclaim of the workspace lock was interrupted and left ${lockPath}${STEAL_SUFFIX} behind. No process holds it. Remove that file, then start again.`
				: `Another process is reclaiming the workspace lock at ${lockPath}. Retry in a few seconds. If this persists with no PrismaLens running, remove ${lockPath}${STEAL_SUFFIX}.`,
		);
	}
	return take();
}

/** This process now serves the home: a launcher that waited for it is told so, and gives up. */
export function markWorkspaceStarted(): void {
	if (!heldLockPath) return;
	const { starting: _, ...owner } = JSON.parse(
		readFileSync(heldLockPath, "utf8"),
	) as WorkspaceLockOwner;
	// Windows can refuse for good to replace this file while a scan has it open. Written in place at
	// the same length, it is never empty or cut short for a reader.
	const fd = openSync(heldLockPath, "r+");
	try {
		const record = Buffer.alloc(fstatSync(fd).size, " ");
		record.write(JSON.stringify(owner));
		for (let at = 0; at < record.length; )
			at += writeSync(fd, record, at, record.length - at, at);
	} finally {
		closeSync(fd);
	}
}

/**
 * Release the lock this process holds. Idempotent, never throws, and a no-op
 * when the lock was never acquired or has already been released.
 *
 * It re-reads the file and compares the recorded pid with ours before
 * unlinking: between our shutdown starting and this running, the file may have
 * been reclaimed by another process, and deleting *its* lock is the one thing
 * this whole mechanism exists to prevent.
 *
 * @returns whether this call removed the file.
 */
export function releaseWorkspaceLock(): boolean {
	const lockPath = heldLockPath;
	// Cleared first, so a second call is a no-op even if the unlink below throws.
	heldLockPath = null;
	if (!lockPath) return false;
	process.off("exit", releaseWorkspaceLock);
	try {
		const held = JSON.parse(
			readFileSync(lockPath, "utf8"),
		) as WorkspaceLockOwner;
		if (held.pid !== process.pid) return false;
		unlinkSync(lockPath);
		return true;
	} catch {
		// Already gone, unreadable, or not ours.
		return false;
	}
}

/**
 * Force an immediate exit if a second stop signal arrives while the first is
 * still being handled, so a shutdown that hangs cannot trap the user at the
 * terminal. The first signal is left entirely to the application's own
 * shutdown hooks.
 *
 * Registering a listener for a signal the platform does not deliver is
 * harmless — Windows never delivers `SIGTERM`, and `process.on` accepts it
 * regardless — so no platform branching is needed here.
 *
 * The first signal also starts a deadline: a shutdown still running after
 * `deadlineMs` exits anyway, so a service manager's stop never hangs (walk f20).
 * An update's shutdown then exits with its restart code; a second signal never does.
 *
 * @returns a disarm function, also reachable as {@link disarmForcedExit}.
 */
export function armForcedExitOnSecondSignal(
	signals: readonly NodeJS.Signals[],
	deadlineMs = STOP_DEADLINE_MS,
): () => void {
	let received = 0;
	let deadline: NodeJS.Timeout | null = null;
	const handlers = new Map<NodeJS.Signals, () => void>();
	for (const signal of signals) {
		const code = 128 + (SIGNAL_NUMBERS[signal] ?? 15);
		const startDeadline = () => {
			if (deadline) return;
			deadline = setTimeout(
				() => process.exit(restartExitCode() ?? code),
				deadlineMs,
			);
			deadline.unref();
		};
		const handler = () => {
			stopping = true;
			if (requestedStops > 0) {
				requestedStops -= 1;
				startDeadline();
				return;
			}
			received += 1;
			if (received < 2) {
				startDeadline();
				return;
			}
			process.exit(code);
		};
		handlers.set(signal, handler);
		process.on(signal, handler);
	}
	const disarm = () => {
		if (deadline) clearTimeout(deadline);
		for (const [signal, handler] of handlers) {
			process.removeListener(signal, handler);
		}
		handlers.clear();
		disarmForcedExitFn = null;
		stopping = false;
		requestedStops = 0;
	};
	disarmForcedExitFn = disarm;
	return disarm;
}

/**
 * One graceful stop on a request from the process that started this one (npm's launcher, the
 * desktop app; #717, #819). A request while a stop is under way is dropped, and a request is
 * never the second signal that forces an exit, so a stop that reaches this process both as a
 * signal and as a forwarded request shuts it down once. False when it was dropped.
 */
export function requestStop(signal: NodeJS.Signals = "SIGTERM"): boolean {
	if (stopping) return false;
	stopping = true;
	if (disarmForcedExitFn) requestedStops += 1;
	process.emit(signal, signal);
	return true;
}

/**
 * Disarm the forced-exit listeners. Called from the shutdown hook just before
 * the framework re-raises the signal, so the re-raise is not mistaken for a
 * second stop request and the process exits with the conventional code.
 */
export function disarmForcedExit(): void {
	disarmForcedExitFn?.();
}
