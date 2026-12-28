// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The agent's own config files that decide which models it offers and where it sends them. */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";

type Env = Record<string, string | undefined>;

const untilde = (path: string) =>
	path.startsWith("~/") || path === "~" ? join(homedir(), path.slice(2)) : path;

function configFolder(id: HarnessId, configDir: string | undefined, env: Env) {
	const row = HARNESS_REGISTRY[id].configDir;
	if (!row) return undefined;
	return untilde(configDir ?? env[row.envKey] ?? row.shownDefault);
}

/** The row's `modelConfigFiles`, resolved against this instance's config folder and env. */
export function modelConfigPaths(
	id: HarnessId,
	configDir: string | undefined,
	env: Env,
): string[] {
	const folder = configFolder(id, configDir, env);
	const xdg = env.XDG_CONFIG_HOME || join(homedir(), ".config");
	return (HARNESS_REGISTRY[id].modelConfigFiles ?? []).flatMap((file) => {
		if (file.startsWith("{configDir}/"))
			return folder ? [join(folder, ...file.slice(12).split("/"))] : [];
		if (file.startsWith("{xdgConfig}/"))
			return [join(xdg, ...file.slice(12).split("/"))];
		return [untilde(file)];
	});
}

/** Size and mtime of each file, missing ones included: changes when any is written, made or removed. */
export async function configStamp(paths: string[]): Promise<string> {
	const parts = await Promise.all(
		paths.map((p) =>
			stat(p).then(
				(s) => `${s.size}:${s.mtimeMs}`,
				() => "-",
			),
		),
	);
	return parts.join("|");
}
