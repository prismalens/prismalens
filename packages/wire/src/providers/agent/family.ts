// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	defineProvider,
	type ProviderDef,
	type ProviderSpec,
	type SignInEnv,
	type SignInMethod,
} from "../descriptor.ts";

export {
	type SignInEnv,
	type SignInMethod,
	TERMS_RUNS,
	type Terms,
	type TermsRuns,
	type TermsSource,
} from "../descriptor.ts";

/** agent-host's permission levels; config's derivation fails to type-check if they part. */
export type AccessLevel = "supervised" | "auto-edits" | "auto" | "full-access";

/** What the last readiness check offered, as much of it as a row line reads. */
export type CheckedModes = {
	modes: readonly { id: string; name: string }[] | null;
} | null;

/** A package registry an install hint names: npm, or uv's PyPI with the first package the CLI. */
export type InstallChannel =
	{ npm: string } | { uv: readonly [string, ...string[]] };

/** The command an install hint gives for `channel`. */
export function installCommand(channel: InstallChannel): string {
	if ("npm" in channel) return `npm i -g ${channel.npm}`;
	const [cli, ...extras] = channel.uv;
	return [
		"uv tool install -U",
		cli,
		...extras.map((p) => `--with "${p}"`),
	].join(" ");
}

/** A mode by the agent's own name in the last check, else `fallback`. */
export function modeNamed(
	checked: CheckedModes,
	id: string,
	fallback: string,
): string {
	return checked?.modes?.find((m) => m.id === id)?.name ?? fallback;
}

export function offers(checked: CheckedModes, id: string): boolean {
	return !!checked?.modes?.some((m) => m.id === id);
}

/** The row line under each permission level: what this agent runs, by its own mode name when the check listed one. */
export type Lines = Record<AccessLevel, (checked: CheckedModes) => string>;

/** Lines for an agent whose levels PrismaLens alone enforces, by answering its asks; `about` says why. */
export function hostLines(about: string): Lines {
	return {
		supervised: () =>
			`${about}; PrismaLens asks you whenever the agent asks, except for reads and searches.`,
		"auto-edits": () =>
			`${about}; PrismaLens approves the reads and file changes it asks about and asks you about the rest.`,
		auto: () =>
			`${about}; PrismaLens's rules review what it asks and leave the rest to you.`,
		"full-access": () => `${about}; PrismaLens approves whatever it asks.`,
	};
}

export const noModeLines = (label: string): Lines =>
	hostLines(`${label} has no modes`);

export interface CatalogueSource {
	providers: readonly string[];
	/** Its model ids carry the provider as `provider/model`. */
	prefixed?: boolean;
	/** Its free models pay for themselves with your prompts. */
	freeIsTraining?: boolean;
}

/**
 * A config path: `~` the OS user profile, `{$VAR|fallback}` the env var or the fallback,
 * `<repo>` the project root, `<ancestors>` each folder from the project root up to `~` (#1180 §3.1).
 */
export type LayoutPath = {
	path: string;
	scope: "global" | "repo";
	/** The agent whose file this is, when another agent reads it (OpenCode reading Claude's). */
	via?: string;
	/** Read only when this path, resolved in the same folder, does not exist. */
	onlyIfMissing?: string;
};

/** A key inside a config file; dot-separated, `<repo>` one segment for the project root. */
export type LayoutKey = LayoutPath & {
	format: "json" | "jsonc" | "toml";
	key: string;
};

/** Where an agent's own instructions, skills, MCP servers, hooks and plugins live on disk. */
export interface ConfigLayout {
	instructions: readonly LayoutPath[];
	/** Folders; each child holding SKILL.md is one skill. */
	skills: readonly LayoutPath[];
	mcp: readonly LayoutKey[];
	hooks: readonly LayoutKey[];
	/** A `dir` entry is a folder whose each child folder is one plugin (Gemini extensions). */
	plugins: readonly (LayoutKey | (LayoutPath & { format: "dir" }))[];
	trust?: { path: string; gate: "host" | "agent" };
}

/** What PrismaLens alone says and pins about an agent (#916); its launch facts are agent-host's row. */
export interface AgentFacts {
	managed?: {
		deferInstall?: boolean;
		adapter?: "claude-agent-acp" | "codex-acp";
		channel:
			| { kind: "npm"; package: string; distTag: "latest" }
			| { kind: "acp-registry"; id: string };
		entry: string;
		versionFormat?: "calendar";
		windowsNodeScript?: string;
		pathDirs?: string[];
		decompress?: "br";
		/** Versions PrismaLens can't run at all: no compatibility manifest and no person's choice lifts it. */
		unsupported?: { range: string; note: string };
		env?: Record<string, string>;
	};
	/** One line the readiness check shows when the binary is missing; it names `channel`'s command. */
	install: string;
	installWindows?: string;
	installUrl?: string;
	/** Where `install` gets the agent's CLI from; the nightly probe installs from here (#1013). */
	channel?: InstallChannel;
	/** The vendor's next major, on its own package; the nightly probes its latest too (#1013). */
	nextChannel?: InstallChannel;
	/** The probed facts the next major answers differently from the row's own; the probe holds its latest to these (#1173). */
	nextFacts?: Partial<
		Record<
			"loadSession" | "images" | "embeddedContext" | "directories",
			boolean
		>
	>;
	/** How a person connects this agent to PrismaLens as an outside app; `{name}` and `{url}` are filled in. */
	outsideApp?: { add: string; signIn: string; addSignsIn?: boolean };
	/** One line the picker and the readiness check show: how to sign this agent in. */
	loginHint: string;
	/** Arguments to its own CLI that sign it in, staged in the terminal (#1171); absent, none. */
	signInArgs?: readonly string[];
	/** Arguments to its own CLI that sign it out, staged like Sign in (#1180); absent, none. */
	signOutArgs?: readonly string[];
	/** Arguments to its own CLI that sign in as another account (#1180); absent, none. */
	switchAccountArgs?: readonly string[];
	/** Arguments to its own updater, which updates whatever install runs (#1180); absent, the install channel decides. */
	updateArgs?: readonly string[];
	/** Its own updater when no npm or Homebrew install is found; a found channel updates through itself (#1180). */
	updateFallbackArgs?: readonly string[];
	/** Its Homebrew names, so an install under `Caskroom/<cask>` or `Cellar/<formula>` updates through brew (#1180). */
	brew?: { cask?: string; formula?: string };
	/** The agent's documented update route, shown as text when no channel is known (#1180). */
	updateLine?: string;
	/** Its adapter reports usage-limit windows on a run (#1171). */
	reportsLimits?: true;
	/** How PrismaLens reads its plan limits before any run, through its own CLI (#1180); absent, only runs report them. */
	limitsBeforeRun?: "codex-app-server" | "claude-sdk";
	/** The ACP config option it lists only while the current model has a Fast mode (#1180). */
	fastModeOption?: string;
	/** Its on/off option above every effort level, shown as the level Ultra, and the level it runs with. */
	ultraOption?: { id: string; effort: string };
	/** The model PrismaLens asks for when the operator set none: the id the compatibility run passed on (#337 run e). */
	defaultModel?: string;
	/** With nothing picked, the first listed model whose id ends so, over the agent's own default. */
	preferModelSuffix?: string;
	tested?: { version: string; date: string; companion?: string };
	/** Its entries in the bundled ACP registry, so Add agent never lists it twice (#911). */
	acpRegistryIds?: readonly string[];
	/** PrismaLens's tools come as a core plus `pl_tools_search`, on only where the scripted-model matrix measured it (#848). */
	harnessToolSearch?: true;
	/** The model calls MCP tools as tools.<server>.<name> in its prompt. */
	dottedMcpToolNames?: true;
	/** Minutes the agent's prompt cache lives idle; null when no source states it (#1024). */
	cacheTtlMinutes: number | null;
	/** Percent of the window where the agent compacts by itself; null when no source states it (#1101). */
	autoCompactPercent: number | null;
	/** The agent compacts an idle session itself, so PrismaLens never does (#1024). */
	compactsWhenIdle: boolean;
	/** The command that compacts the session, without its slash; null when it has none. */
	compactCommand: string | null;
	/** Its compact command takes focus instructions after the name (#1024). */
	compactTakesFocus: boolean;
	/** A larger context window taken as a suffix on the model id; absent, the agent offers one window. */
	modelWindow?: { alias: string; base: string; large: string };
	/**
	 * A multi-provider agent whose CLI lists the providers it holds a login for; `keyless` providers run
	 * with none. `from`: the arguments a later major takes to answer without the person's running service.
	 */
	providerAuth?: {
		args: readonly string[];
		from?: { major: number; args: readonly string[] };
		keyless: readonly string[];
	};
	/** With no model over ACP, the agent runs a model it chooses itself, so there is no list to wait for. */
	picksOwnModel?: true;
	/** The user sets its command and arguments in Settings; no binary is looked up. */
	commandSetByUser?: true;
	/** Its row gained `loginEnvKeys` after release, so a stop saved before holds no login folder. */
	loginEnvKeysAddedLater?: true;
	legacy?: { successor: string; scheduleNotice: string };
	/** Where its own config lives, so What loads reads it from disk (#1180 §3.1); absent, not readable. */
	configLayout?: ConfigLayout;
	/**
	 * How PrismaLens hears what the agent loads (#1180 §3.1): claude-agent-acp's raw SDK init on a
	 * run, or Codex's app-server before any run; absent, disk only.
	 */
	loadoutReport?: "claude-sdk-init" | "codex-app-server";
	/** Why it has no single permission level, where it has modes but they are not levels. */
	noLevelReason?: string;
	/** What its own settings still decide, behind the "?" of its Permissions row (#673 w21). */
	ownSettingsNote?: string;
	/** Where a level does more than its line says, shown on the row; null, nothing to say. */
	levelNote?: (checked: CheckedModes) => string | null;
	/** One line on how a level becomes its permission rules (#673 w21). */
	permissionRulesNote?: string;
	/** The provider that makes and bills its models, by its models.dev id (`providerFacts`). */
	vendor?: string;
	/** Env vars that send its model calls through another provider; with none set, `vendor` serves them (#1180). */
	routingEnvKeys?: readonly string[];
	/** Where its fallback model list comes from in the models.dev snapshot (`catalogue-sources.json`). */
	catalogue?: CatalogueSource;
	/** What its adapter forwards over ACP besides tokens (pattern sheet §7); absent, unknown. */
	usageReports?: readonly ("cache" | "cost" | "limits")[];
	/** Its adapter says how full the context is (ACP `usage_update`); absent, unknown. */
	reportsContext?: boolean;
	lines: Lines;
}

export interface AgentSpec extends ProviderSpec<"agent"> {
	/** The agent-host launch row this agent runs, by id; the API joins it, so the descriptor imports nothing built. */
	readonly launch: string;
	readonly facts: AgentFacts;
}

export type AgentDef = ProviderDef<"agent"> &
	Pick<AgentSpec, "launch" | "facts">;

/** One agent. Export it from `agent/<id>/<id>.provider.ts`. */
export const defineAgent = (spec: AgentSpec): AgentDef =>
	defineProvider(spec) as AgentDef;

export const isAgent = (p: ProviderDef): p is AgentDef =>
	p.family === "agent" && typeof (p as AgentDef).launch === "string";

/** An agent's `pin.json`: the CLI CI installs, the adapter it moves with, and what a compatibility run passed on. */
export interface AgentPin {
	/** `channel` is `npm` or `pypi`; JSON imports widen it, so `channelOf` checks it. `bin` answers `--version`. */
	cli: { package: string; version: string; channel: string; bin: string };
	/** Mirrors `agent-adapters/package.json`, which pnpm installs from; a script test holds the two equal. */
	adapter?: { package: string; version: string };
	/** Packages a Python CLI installs beside it. */
	with?: readonly string[];
	constraints?: readonly string[];
	/** Packages the CLI installs at its own version into a config folder holding plugins, before it answers ACP. */
	pluginDeps?: readonly string[];
	why?: string;
	minimumReleaseAgeDays?: number;
	tested?: { version: string; date: string; companion?: string };
	/** 1: its qualification leg gates a PR; 2: a red leg is reported and does not. */
	tier: number;
}

/** The channel the install hint names, from the pin: users install what CI pins (#1013). */
export function channelOf(pin: AgentPin): InstallChannel {
	if (pin.cli.channel === "npm") return { npm: pin.cli.package };
	if (pin.cli.channel === "pypi")
		return { uv: [pin.cli.package, ...(pin.with ?? [])] };
	throw new Error(
		`${pin.cli.package}: channel ${pin.cli.channel} is not npm or pypi`,
	);
}

/**
 * Alibaba's Coding Plan key, in whichever agent's env carries it: the plan's own terms bar
 * non-interactive use in any tool, so it is its own sign-in path ahead of the agent's key.
 */
export function codingPlan(
	keys: readonly (string | Omit<SignInEnv, "prefix">)[],
	baseUrl?: string,
): SignInMethod {
	return {
		id: "coding-plan",
		label: "Alibaba Coding Plan key (sk-sp-)",
		steps: ["credentials"],
		env: [
			...keys.map((k) => ({
				...(typeof k === "string" ? { name: k } : k),
				prefix: "sk-sp-",
			})),
			...(baseUrl
				? [
						{
							name: baseUrl,
							prefix: "https://coding-intl.dashscope.aliyuncs.com",
						},
					]
				: []),
		],
		terms: {
			runs: "interactive-only",
			source: {
				url: "https://www.alibabacloud.com/help/en/model-studio/coding-plan",
				clause:
					"Using API calls for automated scripts, custom application backends, or any non-interactive batch call scenarios is prohibited.",
				readOn: "2026-12-15",
			},
		},
	};
}

/** The pin's `tested`, spread into the facts only when a compatibility run recorded one. */
export const testedOf = (pin: AgentPin): Pick<AgentFacts, "tested"> =>
	pin.tested ? { tested: pin.tested } : {};
