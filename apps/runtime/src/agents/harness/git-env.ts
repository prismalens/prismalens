// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The environment of every git child (#673): no prompt, no dialog, no inherited
 * trace or config override, English messages for the failure taxonomy, and the
 * credential config that says who authenticates. Pure: no spawn, no service.
 */
import { basename } from "node:path";
import { gitChildEnv, personEnv } from "@prismalens/agent-host";
import { isWsl } from "../../host/config/index.js";

/** Who authenticates a git call: a saved token, the machine's own git, or nobody. */
export type GitEnvSource = "connection" | "machine" | "none";

/**
 * A git env that may hold a saved token. git can't be spawned with it as it is: `outsideRepository`
 * or `withStandInRepo` makes it an env no repository's config or hooks can meet.
 */
export interface TokenEnv {
	readonly mayHoldToken: true;
}

/** Who signs in to one URL; only `connection` holds a token. */
export type GitSignIn =
	| { source: "connection"; authHeader: string; scope: string }
	| { source: "machine" | "none" };

export interface GitEnvInput {
	source: GitEnvSource;
	/** `Authorization: Basic …`, for `connection` only. */
	authHeader?: string;
	/** `https://host[:port]` the header is scoped to, for `connection` only. */
	scope?: string;
	/** `git config --get core.sshCommand`, read by the caller. */
	coreSshCommand?: string | null;
	parent?: NodeJS.ProcessEnv;
	wsl?: boolean;
}

/** `git rev-parse --local-env-vars` plus GIT_NAMESPACE: a hook exports these and `cwd` does not override them (githooks(5)). */
export const GIT_LOCAL_ENV_VARS = [
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
	"GIT_NAMESPACE",
] as const;

/** The shared filter (agent-host `gitChildEnv`), so every git child drops the same names. */
const stripped = gitChildEnv;

/** `GIT_SSH_COMMAND` with BatchMode for OpenSSH; any other client is left as it is. */
export function sshCommandFor(
	parent: NodeJS.ProcessEnv,
	coreSshCommand?: string | null,
): string | undefined {
	if (parent.GIT_SSH) return parent.GIT_SSH_COMMAND;
	const base =
		parent.GIT_SSH_COMMAND?.trim() || coreSshCommand?.trim() || "ssh";
	const first = base.split(/\s+/)[0] ?? "";
	return basename(first) === "ssh"
		? `${base} -o BatchMode=yes -o ConnectTimeout=15`
		: base;
}

/** The credential config pairs, by source. */
export function gitConfigPairs(
	input: Pick<GitEnvInput, "source" | "authHeader" | "scope">,
): [string, string][] {
	if (input.source === "machine") return [];
	const pairs: [string, string][] = [["credential.helper", ""]];
	if (input.source === "connection" && input.authHeader && input.scope)
		pairs.push(
			["http.extraheader", ""],
			[
				`http.${input.scope.replace(/\/+$/, "")}/.extraheader`,
				input.authHeader,
			],
			// A hook inherits this env, header included, and an agent can write one into a shared mirror.
			["core.hooksPath", "/dev/null"],
		);
	return pairs;
}

export function gitEnv(
	input: GitEnvInput & { source: "machine" | "none" },
): Record<string, string>;
export function gitEnv(input: GitEnvInput): TokenEnv;
export function gitEnv(input: GitEnvInput): Record<string, string> | TokenEnv {
	const parent = input.parent ?? personEnv();
	const env = stripped(parent);
	Object.assign(env, {
		GIT_TERMINAL_PROMPT: "0",
		// Set but empty: git sees an askpass and runs nothing (an IDE terminal's would hang a 401).
		GIT_ASKPASS: "",
		SSH_ASKPASS_REQUIRE: "never",
		GCM_INTERACTIVE: "never",
		GIT_TRACE_REDACT: "1",
		LC_ALL: "C",
	});
	if (input.wsl ?? isWsl(parent))
		env.WSLENV = parent.WSLENV
			? `${parent.WSLENV}:GCM_INTERACTIVE`
			: "GCM_INTERACTIVE";
	// The filtered env, so a name the filter dropped is never restored here (#1020).
	const ssh = sshCommandFor(stripped(parent), input.coreSshCommand);
	if (ssh === undefined) delete env.GIT_SSH_COMMAND;
	else env.GIT_SSH_COMMAND = ssh;
	const pairs = gitConfigPairs(input);
	if (pairs.length) {
		env.GIT_CONFIG_COUNT = String(pairs.length);
		pairs.forEach(([key, value], i) => {
			env[`GIT_CONFIG_KEY_${i}`] = key;
			env[`GIT_CONFIG_VALUE_${i}`] = value;
		});
	}
	return env;
}
