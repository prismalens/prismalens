// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	accessSync,
	constants as fsConstants,
	readdirSync,
	statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { shippedAdapter, shippedVersion } from "@prismalens/agent-adapters";
import { searchDirs } from "@prismalens/agent-host/path-lookup";

export {
	findOnPath,
	notOnPath,
	pathOf,
	programOnPath,
	windowsProgram,
} from "@prismalens/agent-host/path-lookup";

import type { LaunchCopy } from "@prismalens/wire/config/providers/agent-status";
import {
	type ComponentId,
	HARNESS_AUTO_ORDER,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessDescriptor,
	type HarnessId,
	type HarnessSelectionFailure,
	harnessEnvModel,
} from "@prismalens/wire/config/providers/harness";
import { isWindowsMountPath, isWsl } from "@prismalens/wire/config/wsl";

// Re-exported so the union stays importable from the module that produces it,
// even though it is now declared beside the registry.
export type { HarnessSelectionFailure };
export { shippedAdapter, shippedVersion };

export function isOnPath(
	bin: string,
	pathEnv = process.env.PATH ?? "",
): boolean {
	return resolveOnPath(bin, pathEnv) !== null;
}

export interface PathScanOptions {
	/** Read for WSL detection; process.env when absent. */
	env?: NodeJS.ProcessEnv;
	/** Whether a candidate is executable; an X_OK access check when absent. */
	isExecutable?: (path: string) => boolean;
}

function executable(path: string): boolean {
	try {
		accessSync(path, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

// Any case: a case-insensitive volume finds `CLAUDE` as `claude`; the access check still decides.
const nameKey = (name: string) => name.toLowerCase();
const listings = new Map<string, { mtimeMs: number; names: Set<string> }>();
const NOTHING: ReadonlySet<string> = new Set();
/** Coarser than any filesystem's mtime resolution (FAT keeps 2 s). */
const SETTLED_MS = 3_000;

/**
 * A PATH folder's file names, read again only when the folder changes. Probing every name and
 * extension one by one blocked the server's event loop for about a second per agent list.
 */
function namesIn(dir: string): ReadonlySet<string> | null {
	try {
		const { mtimeMs } = statSync(dir);
		const seen = listings.get(dir);
		if (seen?.mtimeMs === mtimeMs) return seen.names;
		const names = new Set(readdirSync(dir).map(nameKey));
		// A folder changed within the last few seconds may change again inside the same mtime tick.
		if (Date.now() - mtimeMs > SETTLED_MS)
			listings.set(dir, { mtimeMs, names });
		return names;
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		// A folder PATH names that is not there holds nothing; one we can't list is probed name by name.
		return code === "ENOENT" || code === "ENOTDIR" ? NOTHING : null;
	}
}

function scanPath(
	bin: string,
	pathEnv: string,
	options: PathScanOptions,
): { resolved: string | null; windowsOnly: string | null } {
	const exts =
		process.platform === "win32"
			? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
			: [""];
	const wsl = isWsl(options.env ?? process.env);
	const isExecutable = options.isExecutable ?? executable;
	let windowsOnly: string | null = null;
	for (const dir of searchDirs(pathEnv)) {
		const listed = options.isExecutable ? null : namesIn(dir);
		for (const ext of exts) {
			const candidate = join(dir, bin + ext);
			if (listed && !listed.has(nameKey(bin + ext))) continue;
			if (!isExecutable(candidate)) continue;
			// A Windows shim on WSL's PATH starts but never answers ACP (#673 w8).
			if (wsl && isWindowsMountPath(candidate)) {
				windowsOnly ??= candidate;
				continue;
			}
			return { resolved: candidate, windowsOnly: null };
		}
	}
	return { resolved: null, windowsOnly };
}

/** The first executable `bin` on PATH, or null; Settings shows it, so a bare sudo or service PATH shows. */
export function resolveOnPath(
	bin: string,
	pathEnv = process.env.PATH ?? "",
	options: PathScanOptions = {},
): string | null {
	return scanPath(bin, pathEnv, options).resolved;
}

/** Under WSL, the Windows install of `bin` that `resolveOnPath` skipped, when nothing else resolved. */
export function windowsInstallOnPath(
	bin: string,
	pathEnv = process.env.PATH ?? "",
	options: PathScanOptions = {},
): string | null {
	return scanPath(bin, pathEnv, options).windowsOnly;
}

export type { LaunchCopy };

export type LaunchCopies = Partial<Record<ComponentId, LaunchCopy | null>>;
export type AgentSource = "managed" | "own";

export interface HarnessLaunch {
	pathDirs?: string[];
	source: AgentSource;
	version: string | null;
	adapter: { source: AgentSource | "bundled"; version: string | null } | null;
	companionPath?: string;
	fellBack?: "managed-missing";
	command: string;
	/** Goes before the row's `acpArgs`. */
	args: string[];
	/** The person's own, for the agent's program; an adapter's row says how they get past it. */
	userArgs?: string[];
	env: Record<string, string>;
	shipped: boolean;
}

/** A regular file this process may execute; on WSL, never a Windows install (#673 w8). */
export function isExecutableFile(
	path: string,
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	try {
		if (!statSync(path).isFile()) return false;
	} catch {
		return false;
	}
	if (isWsl(env) && isWindowsMountPath(path)) return false;
	return process.platform === "win32" || executable(path);
}

export interface LaunchProbe {
	copies?: LaunchCopies;
	source?: AgentSource;
	ownAdapter?: boolean;
	isOnPath?: (bin: string) => boolean;
	/** The shipped adapter's script; none when `isOnPath` is injected, as for `windowsInstall`. */
	shippedAdapter?: (pkg: string) => string | null;
	/** Settings → Agent → Binary path: the agent's own program; for `local`, its command (#907). */
	binaryPath?: string;
	/** `local` only: the arguments its command takes. */
	launchArgs?: string[];
	/** Settings → Agent → Launch arguments, for every other agent. */
	userArgs?: string[];
	/** Whether `binaryPath` can run; `isExecutableFile` when absent. */
	isExecutable?: (path: string) => boolean;
}

/** PrismaLens's own copy, only once the person chose it; null when that copy is damaged. */
export function selectedCopy(
	row: Pick<HarnessDescriptor, "managed">,
	probe: LaunchProbe,
) {
	return row.managed && probe.source === "managed"
		? probe.copies?.[row.managed.cli]
		: undefined;
}

export function harnessLaunch(
	row: Pick<
		HarnessDescriptor,
		"binary" | "companionBinary" | "adapterPackage" | "managed"
	>,
	probe: LaunchProbe = {},
): HarnessLaunch | null {
	const copy = selectedCopy(row, probe);
	const binary = copy?.entry ?? probe.binaryPath;
	const onPath = probe.isOnPath ?? isOnPath;
	if (!copy && binary && !(probe.isExecutable ?? isExecutableFile)(binary))
		return null;
	const env: Record<string, string> = copy ? { ...row.managed?.env } : {};
	const launch: HarnessLaunch = {
		...(copy?.pathDirs.length ? { pathDirs: copy.pathDirs } : {}),
		command: binary ?? row.binary,
		args: copy?.args ?? probe.launchArgs ?? [],
		env,
		shipped: false,
		source: copy ? "managed" : "own",
		version: copy?.version ?? null,
		adapter: null,
		...(probe.userArgs?.length ? { userArgs: probe.userArgs } : {}),
	};
	if (!copy && probe.source === "managed") launch.fellBack = "managed-missing";
	if (!row.adapterPackage || !row.companionBinary)
		return binary || (row.binary && onPath(row.binary)) ? launch : null;

	const companion =
		binary ?? (probe.isOnPath ? null : resolveOnPath(row.companionBinary));
	if (companion) launch.companionPath = companion;
	if (probe.ownAdapter) {
		const own = probe.isOnPath
			? onPath(row.binary) && row.binary
			: resolveOnPath(row.binary);
		if (!own) return null;
		launch.command = probe.isOnPath ? own : resolve(own);
		launch.adapter = { source: "own", version: null };
		return launch;
	}
	if (!companion && !probe.isOnPath?.(row.companionBinary)) return null;
	const adapter = row.managed?.adapter && probe.copies?.[row.managed.adapter];
	const bundled =
		probe.shippedAdapter ?? (probe.isOnPath ? () => null : shippedAdapter);
	const script = adapter?.entry ?? bundled(row.adapterPackage);
	if (!script) return null;
	launch.command = process.execPath;
	launch.args = [script];
	launch.shipped = true;
	launch.adapter = adapter
		? { source: "managed", version: adapter.version }
		: {
				source: "bundled",
				version: probe.shippedAdapter
					? null
					: shippedVersion(row.adapterPackage),
			};
	if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
	return launch;
}

/** The `local` agent's command and arguments, from Settings (#907). */
export interface LocalAgent {
	command: string;
	args: string[];
}

/** Who pinned the harness: the env var, or the persisted Settings → Agent choice. */
export type PinSource = "env" | "settings";

export type HarnessSelection =
	| {
			runnable: true;
			harness: HarnessId;
			auto: boolean;
			pinnedBy?: PinSource;
	  }
	| {
			runnable: false;
			failure: HarnessSelectionFailure;
			reason: string;
			harness?: HarnessId;
			pinnedBy?: PinSource;
	  };

export interface HarnessSelectionInput {
	unavailable?: Partial<Record<HarnessId, string>>;
	copies?: LaunchCopies;
	agentSource?: Partial<Record<HarnessId, AgentSource>>;
	ownAdapter?: Partial<Record<HarnessId, boolean>>;
	/** The pinned harness id: PRISMALENS_HARNESS, or the persisted setting. */
	envHarness?: string;
	/** Which of the two pinned it; the refusal names that one (#337 run e, G15). */
	pinSource?: PinSource;
	isOnPath?: (bin: string) => boolean;
	shippedAdapter?: (pkg: string) => string | null;
	/** The Windows install WSL skipped; `windowsInstallOnPath`, or none when `isOnPath` is injected. */
	windowsInstall?: (bin: string) => string | null;
	/** The host env a run inherits its model from; process.env when absent. */
	env?: Record<string, string | undefined>;
	/** Settings → Agent → Binary path, per agent (#907). */
	binaryPaths?: Partial<Record<HarnessId, string>>;
	/** Settings → Agent → Launch arguments, per agent. */
	launchArgs?: Partial<Record<HarnessId, string[]>>;
	/** The `local` agent's command, when one is set up. */
	localAgent?: LocalAgent | null;
	/** Auto skips an agent this answers false for: its remembered check failed (#907). */
	isRunnable?: (id: HarnessId) => boolean;
	/** Auto takes the first agent this answers true for, else the first runnable one. */
	isSignedIn?: (id: HarnessId) => boolean;
	/** A person-started Auto run: ranks by this before `isSignedIn`, in `AUTO_READINESS_ORDER` (#1239). */
	readiness?: (id: HarnessId) => AutoReadiness;
	/** Whether a binary path can run; `isExecutableFile` when absent. */
	isExecutable?: (path: string) => boolean;
	/** One agent's env for `envModel`, with its Settings rows; `env` when absent. */
	envFor?: (id: HarnessId) => Record<string, string | undefined>;
}

/** How far a person-started Auto run trusts an agent to start; a failed check is not runnable at all. */
export type AutoReadiness =
	"ready" | "login-unread" | "unchecked" | "signed-out" | "account-stopped";

/** Best first; registry order breaks ties. The last two are last resorts that start with a warning (#1222). */
export const AUTO_READINESS_ORDER: readonly AutoReadiness[] = [
	"ready",
	"login-unread",
	"unchecked",
	"signed-out",
	"account-stopped",
];

function pinLabel(source: PinSource, id: string): string {
	return source === "settings"
		? `Harness pinned to "${id}" under Settings → Agent`
		: `PRISMALENS_HARNESS="${id}"`;
}

export interface HarnessStatus {
	id: HarnessId;
	label: string;
	binary: string;
	installed: boolean;
	/** The version a compatibility run passed on; null when none has run. */
	tested: { version: string; date: string; companion?: string } | null;
	install: string;
	/** The model prismalens asks for when the operator set none; null means the harness's own default. */
	defaultModel: string | null;
	/** How the Model setting reaches this harness; `unsupported` means it is ignored. */
	modelVia: "acp" | "unsupported";
	/** One line the picker and the Settings check show: how to sign this harness in. */
	loginHint: string;
	/** The model the host env names for this harness (e.g. ANTHROPIC_MODEL); a run with no model set uses it. */
	envModel: { key: string; model: string } | null;
	/** Under WSL, a Windows install on PATH that cannot run here; null otherwise. */
	windowsOnlyPath: string | null;
	/** The program a binary path names: the agent's own CLI, not its adapter; empty for `local`. */
	cliBinary: string;
	/** The agent's config-folder env var and what unset means; null when it has none. */
	configDir: { envKey: string; shownDefault: string } | null;
	/** Provider key names the agent reads from its env. */
	providerKeys: string[];
}

/** The launch probe for one agent, with its binary path or local command (#907). */
export function launchProbeOf(
	input: HarnessSelectionInput,
	id: HarnessId,
): LaunchProbe {
	const local = id === "local" ? input.localAgent : null;
	const binaryPath = local ? local.command : input.binaryPaths?.[id];
	return {
		...(input.copies ? { copies: input.copies } : {}),
		...(input.agentSource?.[id] ? { source: input.agentSource[id] } : {}),
		...(input.ownAdapter?.[id] ? { ownAdapter: true } : {}),
		...(input.isOnPath ? { isOnPath: input.isOnPath } : {}),
		...(input.shippedAdapter ? { shippedAdapter: input.shippedAdapter } : {}),
		...(input.isExecutable ? { isExecutable: input.isExecutable } : {}),
		...(binaryPath ? { binaryPath } : {}),
		...(local ? { launchArgs: local.args } : {}),
		...(input.launchArgs?.[id] ? { userArgs: input.launchArgs[id] } : {}),
	};
}

export function installHint(row: HarnessDescriptor): string {
	return process.platform === "win32"
		? (row.installWindows ?? row.install)
		: row.install;
}

export function listHarnessStatus(
	input: HarnessSelectionInput = {},
): HarnessStatus[] {
	const windowsInstall =
		input.windowsInstall ??
		(input.isOnPath ? () => null : (bin: string) => windowsInstallOnPath(bin));
	return HARNESS_IDS.map((id) => {
		const d = HARNESS_REGISTRY[id];
		const installed =
			!input.unavailable?.[id] && !!harnessLaunch(d, launchProbeOf(input, id));
		return {
			id,
			label: d.label,
			binary: d.binary,
			installed,
			windowsOnlyPath:
				installed || !d.binary
					? null
					: (windowsInstall(d.binary) ??
						(d.companionBinary ? windowsInstall(d.companionBinary) : null)),
			cliBinary: d.companionBinary ?? d.binary,
			configDir: d.configDir ?? null,
			providerKeys: [...(d.providerKeys ?? [])],
			tested: d.tested ?? null,
			install: installHint(d),
			defaultModel: d.defaultModel ?? null,
			modelVia: d.modelVia,
			loginHint: d.loginHint,
			envModel: harnessEnvModel(
				id,
				input.envFor?.(id) ?? input.env ?? process.env,
			),
		};
	});
}

/** Every auto-order row's install line, for the no-agent selection reason. */
function installHints(): string {
	// The local agent has nothing to install; Settings → Agent sets it up.
	return HARNESS_AUTO_ORDER.filter(
		(id) => id !== "local" && !HARNESS_REGISTRY[id].legacy,
	)
		.map(
			(id) =>
				`${HARNESS_REGISTRY[id].label}: ${installHint(HARNESS_REGISTRY[id])}`,
		)
		.join("; ");
}

export function resolveHarnessSelection(
	input: HarnessSelectionInput = {},
): HarnessSelection {
	const present = (id: HarnessId) =>
		!input.unavailable?.[id] &&
		!!harnessLaunch(HARNESS_REGISTRY[id], launchProbeOf(input, id));
	const pin = input.envHarness?.trim();
	if (pin) {
		const source = input.pinSource ?? "env";
		if (!HARNESS_IDS.includes(pin as HarnessId)) {
			return {
				runnable: false,
				failure: "invalid-env-harness",
				reason: `${pinLabel(source, pin)} is not a known harness (${HARNESS_IDS.join(", ")})`,
				pinnedBy: source,
			};
		}
		const id = pin as HarnessId;
		const d = HARNESS_REGISTRY[id];
		if (!present(id)) {
			return {
				runnable: false,
				failure: "pinned-harness-missing",
				reason:
					input.unavailable?.[id] ??
					`${pinLabel(source, id)} but ${d.label} is not installed. Install: ${installHint(d)}`,
				harness: id,
				pinnedBy: source,
			};
		}
		return {
			runnable: true,
			harness: id,
			auto: false,
			pinnedBy: source,
		};
	}
	const runnable = input.isRunnable ?? (() => true);
	const candidates = HARNESS_AUTO_ORDER.filter(
		(id) => present(id) && runnable(id),
	);
	const known = input.isSignedIn ?? (() => true);
	const rank = input.readiness;
	const pick = rank
		? AUTO_READINESS_ORDER.flatMap((r) =>
				candidates.filter((id) => rank(id) === r),
			)[0]
		: (candidates.find(known) ?? candidates[0]);
	if (pick) return { runnable: true, harness: pick, auto: true };
	return {
		runnable: false,
		failure: "no-harness",
		reason: `No coding agent on this machine. Install one: ${installHints()}.`,
	};
}
