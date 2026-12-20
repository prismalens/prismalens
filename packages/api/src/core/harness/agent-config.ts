// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The agent's own config files that decide which models it offers and where it sends them. */
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";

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

/** The agent's settings-file `env` block (Claude Code's settings.json) wins over its spawn env. */
async function endpointOf(
	id: HarnessId,
	envKey: string,
	configDir: string | undefined,
	env: Env,
): Promise<string | undefined> {
	const [path] = modelConfigPaths(id, configDir, env);
	const fromSettings = path?.endsWith(".json")
		? await readFile(path, "utf8")
				.then((text) => {
					const parsed: unknown = JSON.parse(text);
					const value = (parsed as { env?: Record<string, unknown> } | null)
						?.env?.[envKey];
					return typeof value === "string" ? value : undefined;
				})
				.catch(() => undefined)
		: undefined;
	return (fromSettings ?? env[envKey])?.trim() || undefined;
}

/** One sentence when the agent's effective endpoint is not its vendor's, else null. */
export async function endpointNote(
	id: HarnessId,
	configDir: string | undefined,
	env: Env,
): Promise<string | null> {
	const row = HARNESS_REGISTRY[id];
	const endpoint = row.modelEndpoint;
	if (!endpoint) return null;
	const url = await endpointOf(id, endpoint.envKey, configDir, env).catch(
		() => undefined,
	);
	if (!url) return null;
	let host: string;
	try {
		host = new URL(url).hostname;
	} catch {
		host = url;
	}
	const suffix = endpoint.vendorHost.toLowerCase();
	host = host.toLowerCase();
	if (host === suffix || host.endsWith(`.${suffix}`)) return null;
	return `${row.label}’s ${endpoint.envKey} points at another endpoint than ${endpoint.vendor}’s, so these bundled models may not be served there.`;
}
