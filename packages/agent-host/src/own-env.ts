// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Variables PrismaLens sets for itself. Set each with `setOwnEnv`, and give a
 * child run for the person `personEnv()`, so it gets what they started with.
 */

type Env = Record<string, string | undefined>;

/** Carried in the env to outlive our own restarts; the prefix keeps it from agents. */
const RECORD = "PRISMALENS_ENV_BEFORE";

type Own = Record<string, { before: string | null; set: string }>;

function read(env: Env): Own {
	try {
		return JSON.parse(env[RECORD] ?? "{}") as Own;
	} catch {
		return {};
	}
}

/** The key `env` holds `name` under: Windows names ignore case, a copied env does not. */
function keyOf(env: Env, name: string): string {
	if (process.platform !== "win32" || name in env) return name;
	const up = name.toUpperCase();
	return Object.keys(env).find((k) => k.toUpperCase() === up) ?? name;
}

export function setOwnEnv(
	name: string,
	value: string,
	env: Env = process.env,
): void {
	const own = read(env);
	const key = keyOf(env, name);
	const held = env[key] ?? null;
	const last = own[name];
	// Still our own value, as after a restart: what the person had is already recorded.
	const before = last && last.set === held ? last.before : held;
	env[key] = value;
	env[RECORD] = JSON.stringify({ ...own, [name]: { before, set: value } });
}

/** `env` as the person had it: each variable we set, back to their value or gone. */
export function personEnv(env: Readonly<Env> = process.env): NodeJS.ProcessEnv {
	const out: Env = { ...env };
	for (const [name, { before, set }] of Object.entries(read(out))) {
		const key = keyOf(out, name);
		// Changed since we set it: it is no longer ours to undo.
		if (out[key] !== set) continue;
		if (before === null) delete out[key];
		else out[key] = before;
	}
	delete out[RECORD];
	return out as NodeJS.ProcessEnv;
}
