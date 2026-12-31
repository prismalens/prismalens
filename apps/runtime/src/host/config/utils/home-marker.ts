// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * `<home>/home.json`: the layout's format marker and the backend's identity and port
 * (fslayout1 §2.4, plan-v5 §2.6 amendment a). It is the first thing written into a home,
 * and a home without it is inspected read-only before anything else touches it.
 */

import { randomUUID } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path, { join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renameSync, rmSync } from "../held-files.js";
import { HomeRefusedError } from "./home-errors.js";
import { LEGACY_LOCK_FILE, readLockFileState } from "./workspace-lock.js";

export const HOME_FILE = "home.json";
export const HOME_FORMAT = 1;
export const DEFAULT_PORT = 6473;

export interface HomeMarker {
	format: number;
	instanceId: string;
	port: number;
	createdBy: string;
	createdAt: string;
}

/** Top-level names only a 0.5.x workspace has: its database, identity, lock and secret files. */
export const LEGACY_ENTRIES: readonly string[] = [
	"prismalens.db",
	"instance.json",
	"prismalens.lock",
	"PRISMALENS_ENCRYPTION_KEY_FILE",
	"PRISMALENS_AUTH_SECRET_FILE",
	"PRISMALENS_VAPID_KEYS_FILE",
];

const STAGING = /^home\.json\.(\d+)\.tmp$/;

let creator = "unknown";
/** The version a new marker records as `createdBy`; each entry point sets its own. */
export function setHomeCreator(version: string): void {
	creator = version;
}

let checkoutMemo: string | null | undefined;
/** The PrismaLens repository this module runs from, or null when it runs from a packed build. */
export function sourceCheckout(from?: string): string | null {
	if (from === undefined && checkoutMemo !== undefined) return checkoutMemo;
	let dir = from ?? path.dirname(fileURLToPath(import.meta.url));
	let found: string | null = null;
	for (;;) {
		if (
			existsSync(path.join(dir, "pnpm-workspace.yaml")) &&
			existsSync(path.join(dir, "packages", "wire", "package.json"))
		) {
			found = dir;
			break;
		}
		const up = path.dirname(dir);
		if (up === dir) break;
		dir = up;
	}
	if (from === undefined) checkoutMemo = found;
	return found;
}

/** Whether an app built into this checkout runs: the checkout's own code loads only from the runtime's src or dist. */
export function packagedIn(
	checkout: string,
	from = path.dirname(fileURLToPath(import.meta.url)),
): boolean {
	const [apps, app, tree] = path.relative(checkout, from).split(path.sep);
	return !(
		apps === "apps" &&
		app === "runtime" &&
		(tree === "src" || tree === "dist")
	);
}

const SOURCE_MARK = "+source";
/**
 * What the API and db:init recorded from source before the mark. The source CLI recorded its release
 * version, as an installed one does, so its older homes need PRISMALENS_OPEN_INSTALLED_HOME.
 */
const UNMARKED_SOURCE: readonly string[] = ["0.0.1", "unknown"];

/** Whether code running from a source checkout made this home, not an installed app. */
export function madeFromSource({
	createdBy,
}: Pick<HomeMarker, "createdBy">): boolean {
	return createdBy.endsWith(SOURCE_MARK) || UNMARKED_SOURCE.includes(createdBy);
}

export const OPEN_INSTALLED_VAR = "PRISMALENS_OPEN_INSTALLED_HOME";

export function installedHomeMessage(home: string, createdBy: string): string {
	return `${home} was made by an installed PrismaLens (${createdBy}), and this runs from a source checkout, whose migrations and dev data don't belong in it. Nothing was changed. Unset PRISMALENS_HOME to use this checkout's own home, or set it to another folder. To open this one anyway, set ${OPEN_INSTALLED_VAR} to ${home}`;
}

export function legacyHomeMessage(home: string): string {
	return `${home} holds a PrismaLens 0.5 workspace, which 0.6.0 doesn't open. Nothing was changed. To start fresh, move it aside with "pl reset --set-aside" (renames it to ${home}-0.5-<yyyymmdd>), or set PRISMALENS_HOME to another folder. To keep using it, install PrismaLens 0.5 again.`;
}

export function newerHomeMessage(home: string, format: number): string {
	return `This PrismaLens home at ${home} was made by a newer version (format ${format}); open it with that version or set PRISMALENS_HOME to another folder. Nothing was changed.`;
}

export function foreignHomeMessage(home: string): string {
	return `${home} isn't empty and isn't a PrismaLens home; choose a new or empty folder. Nothing was changed.`;
}

export function fileHomeMessage(home: string): string {
	return `${home} is a file, not a folder; choose a folder with --home or PRISMALENS_HOME. Nothing was changed.`;
}

export function damagedHomeMessage(
	home: string,
	why: string,
	p: typeof path.posix = path,
): string {
	return `${p.join(home, HOME_FILE)} ${why}; set PRISMALENS_HOME to another folder, or restore the file. Nothing was changed.`;
}

export type HomeState =
	| { kind: "fresh" }
	| { kind: "open"; marker: HomeMarker }
	| { kind: "refused"; error: HomeRefusedError };

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPort(value: unknown): value is number {
	return (
		Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535
	);
}

/** Reads a `home.json` text as {@link inspectHome} does: open, or refused as newer or damaged. */
export function parseMarker(
	home: string,
	raw: string,
	p: typeof path.posix = path,
): HomeState {
	let parsed: Partial<HomeMarker> | null;
	try {
		parsed = JSON.parse(raw) as Partial<HomeMarker> | null;
	} catch {
		return refused("damaged", home, damagedHomeMessage(home, "is not JSON", p));
	}
	const format = parsed?.format;
	if (Number.isInteger(format) && Number(format) > HOME_FORMAT)
		return refused("newer", home, newerHomeMessage(home, Number(format)));
	if (
		format !== HOME_FORMAT ||
		typeof parsed?.instanceId !== "string" ||
		!UUID_RE.test(parsed.instanceId) ||
		!isPort(parsed.port) ||
		typeof parsed.createdBy !== "string" ||
		typeof parsed.createdAt !== "string"
	)
		return refused(
			"damaged",
			home,
			damagedHomeMessage(
				home,
				`must hold {"format": ${HOME_FORMAT}, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}`,
				p,
			),
		);
	return {
		kind: "open",
		marker: {
			format: HOME_FORMAT,
			instanceId: parsed.instanceId,
			port: parsed.port,
			createdBy: parsed.createdBy,
			createdAt: parsed.createdAt,
		},
	};
}

function refused(
	kind: HomeRefusedError["kind"],
	home: string,
	message: string,
): HomeState {
	return { kind: "refused", error: new HomeRefusedError(kind, home, message) };
}

/** What `home` holds, read without writing anything. */
export function inspectHome(home: string): HomeState {
	let entries: string[];
	try {
		if (!statSync(home).isDirectory())
			return refused("foreign", home, fileHomeMessage(home));
		entries = readdirSync(home);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT")
			return { kind: "fresh" };
		return refused(
			"damaged",
			home,
			`${home} cannot be read: ${(e as Error).message}. Nothing was changed.`,
		);
	}
	if (entries.includes(HOME_FILE)) {
		try {
			return parseMarker(home, readFileSync(join(home, HOME_FILE), "utf8"));
		} catch (e) {
			return refused(
				"damaged",
				home,
				damagedHomeMessage(
					home,
					`cannot be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`,
				),
			);
		}
	}
	// A creator killed before its link leaves only its staging file: still a fresh home.
	if (entries.every((name) => STAGING.test(name))) return { kind: "fresh" };
	if (entries.some((name) => LEGACY_ENTRIES.includes(name)))
		return refused("legacy", home, legacyHomeMessage(home));
	return refused("foreign", home, foreignHomeMessage(home));
}

/** The marker of an open home; throws the refusal otherwise, and null when the home is fresh. */
export function readHomeMarker(home: string): HomeMarker | null {
	const state = inspectHome(home);
	if (state.kind === "refused") throw state.error;
	return state.kind === "open" ? state.marker : null;
}

function alive(pid: number): boolean {
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Open `home`, creating it (0700) and its marker first when it is fresh. A home this version
 * doesn't open throws {@link HomeRefusedError} before anything is written. Two racing creators
 * agree on one id and port: the marker is linked into place, and link never replaces.
 */
export function openHome(home: string, runsFrom?: string): HomeMarker {
	const checkout = sourceCheckout(runsFrom);
	const fromSource = checkout !== null && !packagedIn(checkout, runsFrom);
	for (let attempt = 0; attempt < 3; attempt++) {
		const state = inspectHome(home);
		if (state.kind === "open") return state.marker;
		if (state.kind === "refused") throw state.error;
		mkdirSync(home, { recursive: true, mode: 0o700 });
		try {
			chmodSync(home, 0o700);
		} catch {}
		for (const name of readdirSync(home)) {
			const pid = STAGING.exec(name)?.[1];
			if (pid && !alive(Number(pid))) rmSync(join(home, name), { force: true });
		}
		const marker: HomeMarker = {
			format: HOME_FORMAT,
			instanceId: randomUUID(),
			port: DEFAULT_PORT,
			createdBy: fromSource ? `${creator}${SOURCE_MARK}` : creator,
			createdAt: new Date().toISOString(),
		};
		const path = join(home, HOME_FILE);
		const temp = `${path}.${process.pid}.tmp`;
		writeFileSync(temp, `${JSON.stringify(marker, null, "\t")}\n`, {
			mode: 0o600,
		});
		try {
			linkSync(temp, path);
			return marker;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		} finally {
			rmSync(temp, { force: true });
		}
	}
	const state = inspectHome(home);
	if (state.kind === "open") return state.marker;
	if (state.kind === "refused") throw state.error;
	throw new Error(`${join(home, HOME_FILE)} could not be created`);
}

/**
 * The port to serve on: an explicit `PRISMALENS_PORT` (set by `--port` too) wins for this run
 * without being saved; otherwise the home's own port.
 */
export function resolvePort(env: NodeJS.ProcessEnv, home: string): number {
	const explicit = Number(env.PRISMALENS_PORT);
	if (env.PRISMALENS_PORT && isPort(explicit)) return explicit;
	return openHome(home).port;
}

/** `<home>-0.5-<yyyymmdd>`, the name `pl reset --set-aside` gives a 0.5 workspace. */
export function setAsideName(home: string, now: Date = new Date()): string {
	const day = now.toISOString().slice(0, 10).replaceAll("-", "");
	return `${home.replace(/[\\/]+$/, "")}-0.5-${day}`;
}

/**
 * Rename a refused 0.5 workspace to {@link setAsideName}, and nothing more. Refused: the user's
 * home folder or a drive root, a 0.5 lock whose holder is alive or can't be told, and an
 * existing destination (never merged).
 */
export function setAsideHome(
	home: string,
	now: Date = new Date(),
	user: string = homedir(),
): string {
	const abs = resolve(home);
	if (abs === parse(abs).root || abs === resolve(user))
		throw new Error(
			`${abs} is your home folder or a drive root, so PrismaLens won't move it; move its 0.5 files out yourself, or set PRISMALENS_HOME to another folder. Nothing was changed.`,
		);
	const lockPath = join(abs, LEGACY_LOCK_FILE);
	const lock = readLockFileState(lockPath);
	if (lock.kind === "held")
		throw new Error(
			`PrismaLens 0.5 is running on ${abs} (pid ${lock.owner.pid}); quit PrismaLens 0.5 first. Nothing was changed.`,
		);
	if (lock.kind === "undecidable" || lock.kind === "unreadable")
		throw new Error(
			`${lockPath} can't be read, so it's unknown whether PrismaLens 0.5 is running on ${abs}; quit PrismaLens 0.5, delete that file, and try again. Nothing was changed.`,
		);
	const state = inspectHome(home);
	if (state.kind !== "refused" || state.error.kind !== "legacy")
		throw new Error(
			`${home} doesn't hold a PrismaLens 0.5 workspace; --set-aside only moves one of those. Nothing was changed.`,
		);
	const to = setAsideName(home, now);
	try {
		statSync(to);
		throw new Error(
			`${to} already exists; move or rename it first. Nothing was changed.`,
		);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	renameSync(home, to);
	return to;
}
