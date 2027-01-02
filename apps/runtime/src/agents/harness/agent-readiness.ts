// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { type BigIntStats, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { probeVersion } from "@prismalens/agent-host";
import {
	type AgentCompat,
	bundledAgentCompat,
	ratePair,
} from "@prismalens/wire/config/agent-compat";
import {
	type AccountStop,
	accountStopFor,
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
	harnessAuthPath,
	isSafeGatewayUrl,
	providerSignIn,
} from "@prismalens/wire/config/harness";
import {
	ACP_REFUSAL,
	type AgentReadiness,
	type HarnessStatus,
} from "@prismalens/wire/schemas";
import {
	type HarnessLaunch,
	harnessLaunch,
	isExecutableFile,
	type LaunchCopies,
	launchProbeOf,
	resolveOnPath,
	selectedCopy,
} from "../../host/config/harness-selection.js";
import { prismalensLaunchPolicy } from "../engine/index.js";
import type { ResolvedInstance } from "./agent-instance.service.js";
import type { HarnessSettings as RuntimeSettings } from "./harness.service.js";

type HarnessSettings = Pick<
	RuntimeSettings,
	| "binaryPaths"
	| "launchArgs"
	| "configDirs"
	| "localAgent"
	| "strictEnv"
	| "agentSource"
	| "ownAdapter"
> & { copies?: LaunchCopies };

export type StoredRows = Partial<Record<HarnessId, Record<string, string>>>;

/** Settings as `inst` runs under them: its own program and launch arguments, never the external login's arguments. */
export function settingsFor<S extends HarnessSettings>(
	inst: ResolvedInstance,
	settings: S,
): S {
	if (!inst.id) return settings;
	const { [inst.harness]: _, ...launchArgs } = settings.launchArgs ?? {};
	return {
		...settings,
		launchArgs: {
			...launchArgs,
			...(inst.launchArgs ? { [inst.harness]: inst.launchArgs } : {}),
		},
		...(inst.command
			? {
					binaryPaths: {
						...settings.binaryPaths,
						[inst.harness]: inst.command,
					},
					agentSource: { ...settings.agentSource, [inst.harness]: "own" },
				}
			: {}),
	};
}

export function checkInputs(
	inst: ResolvedInstance,
	shared: HarnessSettings,
	rows: Record<string, string>,
) {
	const id = inst.harness;
	const settings = settingsFor(inst, shared);
	const row = HARNESS_REGISTRY[id];
	const configDir = row.configDir
		? (inst.home ?? settings.configDirs?.[id])
		: undefined;
	const gateway =
		rows.ANTHROPIC_BASE_URL ??
		(row.providerKeys.includes("ANTHROPIC_BASE_URL")
			? process.env.ANTHROPIC_BASE_URL
			: undefined);
	if (gateway && !isSafeGatewayUrl(gateway))
		throw new Error(
			`ANTHROPIC_BASE_URL must be https unless it points at this machine: ${gateway}`,
		);
	const probe = launchProbeOf(settings, id);
	const launch = harnessLaunch(row, probe);
	const binaryPath = selectedCopy(row, probe)?.entry ?? probe.binaryPath;
	return {
		...(binaryPath ? { binaryPath } : {}),
		...(probe.launchArgs ? { launchArgs: probe.launchArgs } : {}),
		...(launch ? { launch } : {}),
		...(inst.id && inst.home
			? { agentInstance: inst.id, instanceHome: inst.home }
			: {}),
		env: {
			...(configDir && row.configDir
				? { [row.configDir.envKey]: configDir }
				: {}),
			...rows,
		},
		policy: prismalensLaunchPolicy({ strict: settings.strictEnv === true }),
	};
}

const stamp = (file: BigIntStats) =>
	[file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].map(String);

/**
 * Tells one program file from another: the same until the file is replaced or rewritten; null when it is no file.
 * Electron makes up the inode and times of a file inside an archive on each read, so there
 * the archive on disk stands in for them.
 */
function programFileIdentity(path: string | null): string[] | null {
	if (!path) return null;
	try {
		const own = resolve(path);
		const file = statSync(path, { bigint: true });
		if (!file.isFile()) return null;
		const archive = archiveOf(own);
		return archive
			? [own, String(file.size), ...stamp(archive)]
			: [own, ...stamp(file)];
	} catch {
		return null;
	}
}

/** The archive file `path` lies in; null for a path in ordinary folders, any named `.asar` included. */
function archiveOf(path: string): BigIntStats | null {
	const electron = process as NodeJS.Process & { noAsar?: boolean };
	const before = electron.noAsar;
	// With archive support on, Electron shows the archive itself as a folder.
	electron.noAsar = true;
	try {
		for (const { index } of path.matchAll(/(?<=\.asar)[\\/]/gi)) {
			const file = statSync(path.slice(0, index), { bigint: true });
			if (file.isFile()) return file;
		}
		return null;
	} finally {
		electron.noAsar = before;
	}
}

let aliasProbe: { key: string; result: Promise<boolean> } | undefined;

// Both CLIs answer ACP, but the unified installer can put Grok behind cursor-agent.
export async function replacementNotice(
	id: HarnessId,
	settings: HarnessSettings,
) {
	const row = HARNESS_REGISTRY[id];
	const successorId = HARNESS_IDS.find(
		(name) => name === row.legacy?.successor,
	);
	if (!successorId || selectedCopy(row, launchProbeOf(settings, id))) return;
	const successor = HARNESS_REGISTRY[successorId];
	const binary = agentPair(id, settings).binary;
	if (!binary || !successor.binary) return;
	const key = JSON.stringify([id, binary]);
	if (aliasProbe?.key !== key) {
		const result = probeVersion(binary[0], 2500, {
			PATH: process.env.PATH,
			SystemRoot: process.env.SystemRoot,
			PATHEXT: process.env.PATHEXT,
			ComSpec: process.env.ComSpec,
			HOME: process.env.HOME,
			USERPROFILE: process.env.USERPROFILE,
		}).then((v) => {
			if ("failure" in v) {
				if (aliasProbe?.key === key) aliasProbe = undefined;
				return false;
			}
			return v.product?.toLowerCase() === successor.binary;
		});
		aliasProbe = { key, result };
	}
	if (await aliasProbe.result)
		return `${row.binary} now runs ${successor.label}. Choose ${successor.label} and sign in there to use it.`;
}

export function agentPair(id: HarnessId, settings: HarnessSettings) {
	const row = HARNESS_REGISTRY[id];
	const probe = launchProbeOf(settings, id);
	const launch = harnessLaunch(row, probe);
	const name = row.companionBinary ?? row.binary;
	const copy = selectedCopy(row, probe);
	const path = copy?.entry ?? probe.binaryPath;
	const binary = programFileIdentity(
		path
			? isExecutableFile(path)
				? path
				: null
			: name
				? resolveOnPath(name)
				: null,
	);
	const adapter =
		row.adapterPackage && launch
			? programFileIdentity(
					launch.shipped ? (launch.args[0] ?? null) : launch.command,
				)
			: null;
	const missing = !binary
		? (path ?? name)
		: !launch || (row.adapterPackage && !adapter)
			? row.binary
			: null;
	const managedMissing = !binary && !copy && probe.source === "managed";
	return {
		binary,
		adapter,
		missing,
		...(managedMissing && { managedMissing }),
	};
}

/** What decides which account a login bills, apart from the program that runs it. */
function loginInputs(
	inst: ResolvedInstance,
	settings: HarnessSettings,
	stored: StoredRows,
) {
	const id = inst.harness;
	const row = HARNESS_REGISTRY[id];
	const env = Object.entries((inst.id ? inst.env : stored[id]) ?? {}).sort(
		([left], [right]) => left.localeCompare(right),
	);
	const loginDirs = inst.id
		? null
		: row.loginEnvKeys?.map((name) => {
				if (env.some(([key]) => key.toUpperCase() === name)) return null;
				const override =
					row.configDir?.envKey === name
						? settings.configDirs?.[id]
						: undefined;
				return [name, override ?? process.env[name] ?? null];
			});
	return {
		hostRoute: inst.id ? null : harnessAuthPath(id, process.env)?.id,
		configDir: inst.home ?? settings.configDirs?.[id] ?? null,
		// A stop saved before the row named a login folder holds none, so none set hashes as none.
		loginDirs:
			row.loginEnvKeysAddedLater && !loginDirs?.some((dir) => dir?.[1])
				? undefined
				: loginDirs,
		strict: settings.strictEnv === true,
		env,
	};
}

/** A login's account as a hash: a kept account stop holds while this matches, whatever program runs it. */
export function accountKey(
	inst: ResolvedInstance,
	settings: HarnessSettings,
	stored: StoredRows,
): string {
	const local = inst.harness === "local" ? settings.localAgent : null;
	return createHash("sha256")
		.update(JSON.stringify({ ...loginInputs(inst, settings, stored), local }))
		.digest("hex");
}

export function checkRuntimeKey(
	inst: ResolvedInstance,
	shared: HarnessSettings,
	stored: StoredRows,
	pair = agentPair(inst.harness, settingsFor(inst, shared)),
) {
	const id = inst.harness;
	const settings = settingsFor(inst, shared);
	const row = HARNESS_REGISTRY[id];
	const { copies, ...probe } = launchProbeOf(settings, id);
	const { hostRoute, ...login } = loginInputs(inst, settings, stored);
	return createHash("sha256")
		.update(
			JSON.stringify({
				pair,
				instance: inst.key,
				hostRoute,
				launch: probe,
				cli: selectedCopy(row, { ...probe, copies }),
				adapter:
					row.managed?.adapter && !probe.ownAdapter
						? copies?.[row.managed.adapter]
						: undefined,
				...login,
			}),
		)
		.digest("hex");
}

export function launchVerdict(
	id: HarnessId,
	launch: HarnessLaunch | undefined,
	checked: HarnessStatus["checked"],
	compat: AgentCompat = bundledAgentCompat,
): Pick<AgentReadiness, "binary" | "adapter" | "fellBack" | "rating"> {
	const row = HARNESS_REGISTRY[id];
	if (!launch || !row.managed) return {};
	const adapter = launch.adapter && {
		source: launch.adapter.source,
		path: launch.adapter.source === "own" ? launch.command : launch.args[0],
		version: launch.adapter.version ?? checked?.version ?? null,
	};
	const version =
		launch.version ??
		(adapter ? checked?.companionVersion : checked?.version) ??
		null;
	const path =
		launch.companionPath ??
		(isAbsolute(launch.command)
			? launch.command
			: (resolveOnPath(launch.command) ?? launch.command));
	return {
		binary: { source: launch.source, path, version },
		adapter,
		...(launch.fellBack ? { fellBack: launch.fellBack } : {}),
		rating: ratePair(
			compat,
			{
				[row.managed.cli]: version,
				...(row.managed.adapter
					? { [row.managed.adapter]: adapter?.version ?? null }
					: {}),
			},
			process.platform,
		),
	};
}

export function agentReadiness(input: {
	managedMissing?: boolean;
	launch?: HarnessLaunch;
	compat?: AgentCompat;
	id: HarnessId;
	isolated: boolean;
	env: NodeJS.ProcessEnv;
	missing: string | null;
	off: boolean;
	checked: HarnessStatus["checked"];
	model: string | null;
	versionRefusal?: string | null;
	stops?: readonly AccountStop[];
}): AgentReadiness {
	const { id, checked, model, missing } = input;
	const method = harnessAuthPath(id, input.env);
	const shared =
		!!method &&
		!method.env &&
		!(input.isolated && HARNESS_REGISTRY[id].instanceHome);
	const login = providerSignIn(id, checked, model);
	const details = launchVerdict(id, input.launch, checked, input.compat);
	function verdict(state: AgentReadiness["state"]): AgentReadiness {
		return {
			state,
			ready: state === "ready",
			shared,
			missing,
			...details,
			...(input.managedMissing && { fellBack: "managed-missing" as const }),
		};
	}
	if (input.off) return verdict("off");
	if (missing !== null) return verdict("missing");
	if (input.versionRefusal || details.rating?.fixed)
		return verdict("incompatible");
	if (!checked) return verdict("unchecked");
	if (checked.outcome === "failed-to-start" && ACP_REFUSAL.test(checked.detail))
		return verdict("incompatible");
	if (checked.outcome === "sign-in-needed") return verdict("sign-in-needed");
	if (checked.outcome !== "answers-acp") return verdict("failed");
	if (login === "signed-out") return verdict("sign-in-needed");
	if (accountStopFor(id, input.stops, model)) return verdict("account-stopped");
	if (login === "unchecked") return verdict("login-unread");
	return verdict(
		details.rating?.rating === "broken" ? "incompatible" : "ready",
	);
}
