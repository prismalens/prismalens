// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What Settings → Agents says about an agent beside its check (#1171): its sign-in line and version. */
import semver from "semver";
import { quote } from "shell-quote";
import { installCommand } from "../../providers/agents.js";
import type { HarnessDescriptor } from "./harness.js";

/** An installed copy of a component, as the host found it. */
export interface LaunchCopy {
	version: string;
	entry: string;
	pathDirs: string[];
	args: string[];
}

type CommandRow = Pick<
	HarnessDescriptor,
	"binary" | "companionBinary" | "configDir" | "instanceCredentials" | "managed"
>;
type SignInRow = CommandRow & Pick<HarnessDescriptor, "signInArgs">;

/** Where the agent's own CLI runs from and which config folder it reads, as Settings sets them. */
export interface CommandOpts {
	copy?: LaunchCopy;
	binaryPath?: string;
	configDir?: string;
	platform: string;
	/** An isolated instance's home (#1398): its config folder, with the host's credentials unset. */
	instanceHome?: string;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: a newline or control character would end the staged line early (#1171).
const CONTROL = /[\u0000-\u001f\u007f]/;
// about_Quoting_Rules: smart quotation marks close a single-quoted string too, so each is doubled (#1171).
const PS_QUOTES = /['‘’‚‛]/g;
const PS_BARE = /^[A-Za-z0-9_./:-]+$/;

const psQuote = (value: string) => `'${value.replace(PS_QUOTES, "$&$&")}'`;
const psArg = (value: string) => (PS_BARE.test(value) ? value : psQuote(value));

/**
 * The agent's own CLI with `args` as one shell line, run in the user's terminal; null
 * when a value would not survive quoting. Never names a stored env value.
 */
export function agentCommand(
	row: CommandRow,
	args: readonly string[],
	opts: CommandOpts,
): string | null {
	const path = opts.copy?.entry ?? opts.binaryPath;
	if (opts.platform === "win32" && row.managed?.windowsNodeScript && opts.copy)
		args = [...opts.copy.args.slice(0, 1), ...args];
	const program = path ?? row.companionBinary ?? row.binary;
	if (!program) return null;
	const instance = opts.instanceHome ? row.instanceCredentials : undefined;
	const home = instance ? opts.instanceHome : undefined;
	const configDir = row.configDir ? (home ?? opts.configDir ?? null) : null;
	const set: [string, string][] = [
		...Object.entries((opts.copy && row.managed?.env) ?? {}),
		...(configDir && row.configDir
			? [[row.configDir.envKey, configDir] as [string, string]]
			: []),
		...Object.entries(instance?.dirs ?? {}).map(
			([key, rel]): [string, string] => [
				key,
				`${home}${opts.platform === "win32" ? "\\" : "/"}${rel}`,
			],
		),
	];
	const unset = instance?.unset ?? [];
	const dirs = opts.copy?.pathDirs ?? [];
	const values = [program, ...args, ...dirs, ...set.map(([, v]) => v)];
	if (values.some((v) => CONTROL.test(v))) return null;
	if (opts.platform === "win32") {
		const clear = unset.length
			? `Remove-Item ${unset.map((k) => `Env:${k}`).join(", ")} -ErrorAction Ignore; `
			: "";
		const prefix = set.map(([k, v]) => `$env:${k}=${psQuote(v)}; `).join("");
		const helpers = dirs.length
			? `$env:PATH=${psQuote(`${dirs.join(";")};`)} + $env:PATH; `
			: "";
		const head = path ? `& ${psQuote(program)}` : psArg(program);
		return `${clear}${prefix}${helpers}${[head, ...args.map(psArg)].join(" ")}`;
	}
	// POSIX names are case-sensitive, so every exported spelling of an unset name is cleared.
	const clear = unset.length
		? `for v in $(env | cut -d= -f1 | grep -ixE '${unset.join("|")}'); do unset "$v"; done; `
		: "";
	const prefix = set.map(([k, v]) => `${k}=${quote([v])} `).join("");
	const helpers = dirs.length
		? `PATH=${dirs.map((dir) => quote([dir])).join(":")}:"$PATH" `
		: "";
	return `${clear}${prefix}${helpers}${quote([program, ...args])}`;
}

/** The agent's own login as one shell line; null when it has none. */
export function signInCommand(
	row: SignInRow,
	opts: CommandOpts,
): string | null {
	return row.signInArgs ? agentCommand(row, row.signInArgs, opts) : null;
}

type InstanceRow = Pick<HarnessDescriptor, "instanceCredentials">;

/** An isolated instance's card line: what it keeps, then the host names that still reach it (#1398). */
export function instanceNote(
	row: InstanceRow,
	hostEnv: Readonly<Record<string, string | undefined>>,
	reaches: (name: string) => boolean = () => true,
): string | null {
	const cred = row.instanceCredentials;
	if (!cred?.note) return null;
	const unset = new Set(cred.unset.map((k) => k.toUpperCase()));
	const reaching = cred.reaching;
	const names = reaching
		? [
				...new Set(
					Object.keys(hostEnv)
						.filter((k) => hostEnv[k] && reaching.test(k) && reaches(k))
						.map((k) => k.toUpperCase())
						.filter((k) => !unset.has(k)),
				),
			].sort()
		: [];
	return names.length
		? `${cred.note}, and these keys from your environment still reach it: ${names.join(", ")}.`
		: `${cred.note}.`;
}

/** Why an isolated instance cannot run on `version`; null when it can, or the version is unknown. */
export function instanceVersionRefusal(
	row: InstanceRow,
	version: string | null | undefined,
): string | null {
	const versions = row.instanceCredentials?.versions;
	const v = version ? semver.coerce(version)?.version : undefined;
	if (!versions || !v || semver.satisfies(v, versions.range)) return null;
	return versions.refusal.replace("<v>", v);
}

/** How the agent's CLI was installed, read from where its binary lies; null when no known channel holds it. */
export type FoundChannel =
	"npm" | { cask: string } | { formula: string } | null;

/** Where the binary was found on PATH (or set), and the file that path resolves to. */
export interface FoundBinary {
	path: string;
	realPath: string;
}

const norm = (p: string, platform: string) => {
	const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
	return platform === "win32" ? s.toLowerCase() : s;
};
const under = (dir: string, p: string, platform: string) =>
	norm(p, platform).startsWith(`${norm(dir, platform)}/`);
const dirOf = (p: string, platform: string) =>
	norm(p, platform).replace(/\/[^/]*$/, "");

/**
 * Homebrew when the binary resolves under `Caskroom/<cask>` or `Cellar/<formula>`, asked
 * first since npm may share its prefix; else npm when it sits in npm's global bin folder
 * (`{prefix}` on Windows, `{prefix}/bin` elsewhere) or resolves into its global modules.
 */
export function installChannelOf(
	bin: FoundBinary,
	where: { npmPrefix: string | null; brewPrefix: string | null },
	brew: { cask?: string; formula?: string } | undefined,
	platform: string,
): FoundChannel {
	const { npmPrefix, brewPrefix } = where;
	if (
		brewPrefix &&
		brew?.cask &&
		under(`${brewPrefix}/Caskroom/${brew.cask}`, bin.realPath, platform)
	)
		return { cask: brew.cask };
	if (
		brewPrefix &&
		brew?.formula &&
		under(`${brewPrefix}/Cellar/${brew.formula}`, bin.realPath, platform)
	)
		return { formula: brew.formula };
	if (npmPrefix) {
		const win = platform === "win32";
		const binDir = win ? npmPrefix : `${npmPrefix}/bin`;
		const modules = win
			? `${npmPrefix}/node_modules`
			: `${npmPrefix}/lib/node_modules`;
		if (
			dirOf(bin.path, platform) === norm(binDir, platform) ||
			dirOf(bin.realPath, platform) === norm(binDir, platform) ||
			under(modules, bin.realPath, platform)
		)
			return "npm";
	}
	return null;
}

type UpdateRow = CommandRow &
	Pick<
		HarnessDescriptor,
		"updateArgs" | "updateFallbackArgs" | "updateLine" | "channel"
	>;

/** Shown when nothing says how this install updates. */
export const UPDATE_FALLBACK_LINE = "Update it the way you installed it";

/**
 * How to update the agent: its own updater, else the channel its binary came from,
 * else its own fallback updater, else its documented route as text. A line is never a command for another install.
 */
export function updateRoute(
	row: UpdateRow,
	found: FoundChannel,
	opts: CommandOpts,
): { command: string } | { line: string } {
	const own = row.updateArgs ? agentCommand(row, row.updateArgs, opts) : null;
	if (own) return { command: own };
	if (found === "npm" && row.channel && "npm" in row.channel)
		return { command: installCommand({ npm: `${row.channel.npm}@latest` }) };
	if (found && typeof found === "object")
		return {
			command:
				"cask" in found
					? `brew upgrade --cask ${found.cask}`
					: `brew upgrade ${found.formula}`,
		};
	const fallback = row.updateFallbackArgs
		? agentCommand(row, row.updateFallbackArgs, opts)
		: null;
	if (fallback) return { command: fallback };
	return { line: row.updateLine ?? UPDATE_FALLBACK_LINE };
}

/** The version it ran against the one PrismaLens was tested with; null when either is unknown. */
export function versionVsTested(
	ran: string | null | undefined,
	tested: string | null | undefined,
): "older" | "same" | "newer" | null {
	const a = ran ? semver.coerce(ran, { includePrerelease: true }) : null;
	const b = tested ? semver.coerce(tested, { includePrerelease: true }) : null;
	if (!a || !b) return null;
	const c = semver.compare(a, b);
	return c < 0 ? "older" : c > 0 ? "newer" : "same";
}
