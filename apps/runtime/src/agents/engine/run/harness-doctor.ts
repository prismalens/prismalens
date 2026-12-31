// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The readiness check (#630, Unit D on #337): agent-host's `probeAgent` (#916) with the
 * run's own launch plan, and the words Settings shows. `initialize` + `session/new`, then one
 * model switch when the check names a model: no prompt turn, no model call. A pass means "answers ACP", never "ready": opencode needs
 * no provider for `session/new`, and claude-agent-acp checks credentials at turn start.
 */
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
	AGENT_REGISTRY,
	AgentHostError,
	type Isolation,
	isolateLaunch,
	killProcessTree,
	type LaunchPolicy,
	type ModelProbe,
	type ProbeAccount,
	type ProbeInput,
	type ProbeResult,
	probeAgent,
	spawnProgram,
	versionOf,
} from "@prismalens/agent-host";
import {
	HARNESS_REGISTRY,
	type HarnessDescriptor,
	type HarnessId,
	NO_MODE_KEY,
} from "@prismalens/wire/config/harness";
import type { HarnessLaunch } from "../../../host/config/harness-selection.js";
import { rmSync } from "../../../host/config/held-files.js";
import { homeTree } from "../../../host/config/index.js";
import * as clock from "../clock.js";
import {
	type AcpOfferedEffort,
	type AcpOfferedMode,
	type AcpOfferedModel,
	type AcpOfferedOption,
	offeredEffort,
	offeredModels,
	offeredModes,
	offeredOptions,
	selectedModel,
	ULTRA,
} from "../runner/acp-client.js";
import { foundMcpNames } from "./agent-config.js";
import { prepareRunEnv } from "./run-thread.js";
import { checkSandbox, type SandboxChecks } from "./sandbox-check.js";

export { versionOf };

const RUN_DIR_PREFIX = "pl-doctor-";
/** A run folder is named with the epoch ms it was made at, so its age is read off the clock that made it. */
const STAMPED_RUN_DIR = /^pl-doctor-(\d{13})-/;
const STALE_RUN_DIR_MS = 24 * 60 * 60 * 1000;
/** claude-agent-acp pushes its sign-in after `initialize` from a CLI probe it never waits on. */
const AUTH_STATUS_WAIT_MS = 3_000;

export type HarnessProbeOutcome =
	"answers-acp" | "sign-in-needed" | "no-answer" | "failed-to-start";

/** The options an agent lists while one model is selected. */
export interface AcpModelOptions {
	options: AcpOfferedOption[];
	/** The model ids that select each context window; absent unless the agent offers both for this model. */
	contextWindows?: { model: string; name: string }[];
}

/** What came of a check's `model`; a refusal leaves the agent's own outcome as it was. */
export interface HarnessModelCheck {
	model: string;
	outcome: ModelProbe["outcome"];
	detail?: string;
	/** Why the agent may still be on another model than its own; absent when it was put back. */
	notRestored?: string;
}

export interface HarnessProbeResult {
	id: HarnessId;
	outcome: HarnessProbeOutcome;
	/** The outcome's fixed words, plus the auth method names or the harness's stderr tail when there are any. One line. */
	detail: string;
	hard: false;
	/** The version the agent reported in `initialize`; null when it reported none. */
	version?: string | null;
	adapterPath?: string;
	/** `<companion> --version` for a row whose adapter drives a separate CLI (#818). */
	companionVersion?: string | null;
	/** The models the harness itself offered on `session/new`: empty when it listed none, absent when it did not answer. */
	models?: AcpOfferedModel[];
	/** Why `models` may not be what the agent's endpoint serves. */
	modelsNote?: string;
	/** What it reported as its current model, its effort option and whether it takes images (R4.2, R4.3). */
	servedModel?: string | null;
	/** The served model, when the agent's own config options list a Fast mode for it (#1180). */
	fastModel?: string;
	effort?: AcpOfferedEffort | null;
	/** The agent's own permission modes and effort levels, by its names (#673 w21); null when it offered none. */
	modes?: AcpOfferedMode[] | null;
	efforts?: { id: string; name: string; default: boolean }[] | null;
	images?: boolean;
	/** By model id: the served model's options, and the asked model's when the agent took it. */
	modelOptions?: Record<string, AcpModelOptions>;
	/** Present when the check named a model and the agent opened a session. */
	modelCheck?: HarnessModelCheck;
	/** ACP `mcpCapabilities.http` (#1180 §3.3). */
	mcpHttp?: boolean;
	/** Per offered mode (or `agent-default`): does the agent's own sandbox hold it on this machine (#673 w51). */
	sandbox?: SandboxChecks;
	/** The agent pushed its sign-in: true when it says signed out; absent when it pushed none (#831). */
	signedOut?: boolean;
	/** The account the agent reported as signed in (#1171). */
	account?: ProbeAccount | null;
	/** Its sign-in methods, by name, when it asked for one. */
	signInMethods?: string[];
	/** The providers the agent holds a login for; null when its CLI's list could not be read; absent when it has none to check. */
	providers?: string[] | null;
}

const LIST_FRAME =
	/^(no authenticated integrations$|credentials\b|\d+ credentials?$|environment\b|\d+ environment variables?$)/i;

/**
 * The provider names in an agent CLI's list, or null when the output is not a list it knows.
 * A line is `name  type` in padded columns, or, between a list's `Credentials` and `N credentials`
 * frame, `name type` after a bullet: the type is one token.
 */
export function parseProviderList(out: string): string[] | null {
	const lines = out
		.split(/\r?\n/)
		.map((raw) =>
			stripVTControlCharacters(raw)
				.replace(/^[^\p{L}\p{N}]+/u, "")
				.trim(),
		)
		.filter(Boolean);
	const framed = lines.some((l) => LIST_FRAME.test(l));
	const names: string[] = [];
	for (const line of lines) {
		if (LIST_FRAME.test(line)) continue;
		const cols = line.split(/\s{2,}/);
		const name =
			cols.length >= 2
				? cols[0]
				: framed && line.includes(" ")
					? line.slice(0, line.lastIndexOf(" ")).trim()
					: "";
		if (name) names.push(name);
	}
	return names.length > 0 || framed ? names : null;
}

const PROVIDER_LIST_BUDGET_MS = 8_000;
/** In characters; a real list is a few lines. */
const PROVIDER_LIST_MAX = 1024 * 1024;

/** The list's arguments for the version that answered; null when only its version could say which are safe. */
function providerListArgs(
	gate: NonNullable<HarnessDescriptor["providerAuth"]>,
	version: string | null | undefined,
): readonly string[] | null {
	if (!gate.from) return gate.args;
	const major = /^v?(\d+)\.\d+\.\d+/.exec(version ?? "")?.[1];
	if (!major) return null;
	return Number(major) >= gate.from.major ? gate.from.args : gate.args;
}

/** Asks the agent's CLI which providers it holds a login for; null when it cannot say. */
export async function listProviders(
	command: string,
	args: readonly string[] | null,
	env: Record<string, string>,
): Promise<string[] | null> {
	if (!args) return null;
	const stdout = await new Promise<string | null>((resolve) => {
		let child: ReturnType<typeof spawnProgram>;
		try {
			child = spawnProgram(command, args, {
				// What the agent's own .cmd starts by name comes from PATH only.
				env: { ...env, NoDefaultCurrentDirectoryInExePath: "1" },
				stdio: ["ignore", "pipe", "ignore"],
				detached: process.platform !== "win32",
			});
		} catch {
			return resolve(null);
		}
		let out = "";
		const timer = clock.setTimeout(() => {
			killProcessTree(child, "SIGKILL");
			resolve(null);
		}, PROVIDER_LIST_BUDGET_MS);
		const settle = (answer: string | null) => {
			clock.clearTimeout(timer);
			resolve(answer);
		};
		child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
			out += chunk;
			if (out.length <= PROVIDER_LIST_MAX) return;
			child.stdout?.destroy();
			killProcessTree(child, "SIGKILL");
			settle(null);
		});
		child.once("error", () => settle(null));
		child.once("close", (code) => settle(code === 0 ? out : null));
	});
	return stdout === null ? null : parseProviderList(stdout);
}

/** What one model offers: its effort levels, Ultra included, and whether Fast is on (null: no Fast). */
export function modelFactsOf(
	options: readonly AcpOfferedOption[],
	row: Pick<HarnessDescriptor, "fastModeOption" | "ultraOption">,
): {
	efforts: NonNullable<HarnessProbeResult["efforts"]> | null;
	fast: boolean | null;
} {
	const effort = options.find(
		(o) => o.category === "thought_level" && o.type === "select",
	);
	const own =
		effort?.type === "select"
			? effort.choices.map(({ id, name }) => ({
					id,
					name,
					default: id === effort.value,
				}))
			: null;
	const ultra = row.ultraOption;
	const has = (id: string) => !!own?.some((l) => l.id === id);
	const isOn = (o: AcpOfferedOption) => o.value === true || o.value === "on";
	const flag = ultra && options.find((o) => o.id === ultra.id);
	const adds = !!ultra && !!flag && has(ultra.effort) && !has(ULTRA);
	const inUltra = !!flag && isOn(flag);
	const fast = options.find((o) => o.id === row.fastModeOption);
	return {
		efforts:
			own && adds
				? [
						...own.map((l) => (inUltra ? { ...l, default: false } : l)),
						{ id: ULTRA, name: "Ultra", default: inUltra },
					]
				: own,
		fast: fast ? isOn(fast) : null,
	};
}

/**
 * The two ids that pick a model's context window, when the agent lists both. The registry row's
 * `modelWindow` says only how the larger one is spelled, never that this model has one.
 */
export function contextWindowsOf(
	model: string,
	models: readonly { id: string }[],
	window: HarnessDescriptor["modelWindow"],
): AcpModelOptions["contextWindows"] {
	if (!window) return undefined;
	const base = model.endsWith(window.alias)
		? model.slice(0, -window.alias.length)
		: model;
	const large = `${base}${window.alias}`;
	const listed = (id: string) => models.some((m) => m.id === id);
	return listed(base) && listed(large)
		? [
				{ model: base, name: window.base },
				{ model: large, name: window.large },
			]
		: undefined;
}

function oneLine(message: string): string {
	return message.replace(/\s*\r?\n\s*/g, " ").trim();
}

/** The check's line for an agent that answered, naming the adapter PrismaLens ships when it ran through it (#831 w6-3). */
export function answeredDetail(
	harness: string,
	agent: { name?: string | null; version?: string | null },
	shipped: boolean,
): string {
	const via = shipped ? " through the adapter PrismaLens ships" : "";
	const who = agent.version
		? `, ${agent.name ?? harness} ${agent.version}`
		: "";
	return `answers ACP${via}${who}`;
}

/** A probe that did not answer, in the check's words: sign-in, no answer, or failed to start. */
export function classify(
	probed: Pick<ProbeResult, "outcome" | "detail" | "authMethods">,
): Pick<HarnessProbeResult, "outcome" | "detail" | "signInMethods"> {
	const message = oneLine(probed.detail ?? "");
	const isCodexAuth = /CODEX_API_KEY or OPENAI_API_KEY is not set/i.test(
		message,
	);
	if (probed.outcome === "sign-in-needed" || isCodexAuth) {
		const named = probed.authMethods.map((m) => m.name || m.id);
		const methods =
			named.length > 0 ? named : isCodexAuth ? ["API Key", "ChatGPT"] : [];
		return {
			outcome: "sign-in-needed",
			detail: methods.length
				? `sign in needed (${methods.join(", ")})`
				: "sign in needed",
			...(methods.length ? { signInMethods: methods } : {}),
		};
	}
	if (probed.outcome === "no-answer")
		return { outcome: "no-answer", detail: message || "no answer" };
	const tail = message.replace(/^failed to start [^:]*:\s*/, "");
	return {
		outcome: "failed-to-start",
		detail: tail ? `failed to start: ${tail}` : "failed to start",
	};
}

export function removeRunDir(dir: string): void {
	try {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 200,
		});
	} catch {
		// Still locked by a grandchild; the next start's sweep takes it.
	}
}

/**
 * Removes run folders a crashed or Windows-locked check left in `root` over a day ago (#1013). Another
 * process's live folder shares `root`, so the age comes from the stamp in the name, never from the file
 * system's mtime: a clock running ahead of the file system would read that live folder as old.
 */
export function sweepStaleRunDirs(
	root = homeTree.tmp(),
	now = Date.now(),
): void {
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return;
	}
	for (const name of names) {
		if (!name.startsWith(RUN_DIR_PREFIX)) continue;
		const dir = join(root, name);
		try {
			const stamp = STAMPED_RUN_DIR.exec(name)?.[1];
			const madeAt = stamp ? Number(stamp) : statSync(dir).mtimeMs;
			if (now - madeAt > STALE_RUN_DIR_MS) removeRunDir(dir);
		} catch {
			// Gone already.
		}
	}
}

let swept = false;

/** A check that must run isolated and cannot: no process was started (#1180 R1). */
export class CheckNotIsolatedError extends Error {
	constructor(
		readonly harness: HarnessId,
		reason: string,
	) {
		super(reason);
		this.name = "CheckNotIsolatedError";
	}
}

/** The row's check isolation; absent, a background pass never launches it (#1180 R1). */
export function checkIsolationOf(harness: HarnessId): Isolation | null {
	return AGENT_REGISTRY[harness]?.probeIsolation ?? null;
}

export interface CheckIsolationOptions {
	/** A background pass or Check all: throw `CheckNotIsolatedError` rather than launch un-isolated. */
	requireIsolation?: boolean;
	/** MCP server names found in the agent's config files; each is turned off by name. */
	mcp?: readonly string[];
	/** Swap the row's isolation; null launches as a run would. */
	probeIsolation?: Isolation | null;
}

/**
 * `prepared` with the row's check isolation applied and its files written; un-isolated when the
 * row has none or it cannot hold, unless isolation is required.
 */
export async function isolateCheck<
	P extends {
		env: Record<string, string>;
		args: string[];
		sessionMeta?: Record<string, unknown>;
	},
>(
	harness: HarnessId,
	prepared: P,
	o: CheckIsolationOptions & {
		runDir: string;
		versionOf: () => Promise<string | null>;
	},
): Promise<P & { isolated: boolean; sessionMeta?: Record<string, unknown> }> {
	const use =
		o.probeIsolation !== undefined
			? o.probeIsolation
			: checkIsolationOf(harness);
	if (!use) {
		if (o.requireIsolation)
			throw new CheckNotIsolatedError(harness, "no safe check");
		return { ...prepared, isolated: false };
	}
	const version = use.versioned ? await o.versionOf() : null;
	try {
		const out = isolateLaunch(
			{ ...prepared, files: {} as Record<string, string> },
			[{ use, mcp: o.mcp ?? foundMcpNames(harness, prepared.env, null) }],
			{ runDir: o.runDir, version },
		);
		const { files, ...plan } = out;
		for (const [path, content] of Object.entries(files))
			writeFileSync(path, content, { mode: 0o600 });
		return { ...(plan as unknown as P), isolated: true };
	} catch (err) {
		if (
			!(err instanceof AgentHostError) ||
			err.code !== "isolation-unavailable"
		)
			throw err;
		if (o.requireIsolation)
			throw new CheckNotIsolatedError(harness, err.message);
		return { ...prepared, isolated: false };
	}
}

/**
 * `initialize` -> `session/new` -> the asked model, no prompt turn, closed immediately. Callers
 * loop harness ids and `await` each in turn — never `Promise.all` — so two
 * probes never race for the same process group or confuse a hang in one
 * harness for a hang in another.
 */
export async function probeHarness(
	harness: HarnessId,
	opts: {
		descriptor?: Pick<
			HarnessDescriptor,
			| "binary"
			| "acpArgs"
			| "acpEnv"
			| "configFiles"
			| "sessionMeta"
			| "companionBinary"
			| "adapterPackage"
			| "providerAuth"
			| "fastModeOption"
			| "ultraOption"
			| "modelWindow"
			| "servedModels"
		>;
		budgets?: ProbeInput["budgets"];
		sandbox?: typeof checkSandbox;
		authWaitMs?: number;
		nonInteractive?: boolean;
		/** The agent's stored values from Settings (#907). */
		env?: Record<string, string>;
		/** An isolated instance's home; the host's credentials never reach it (#1398). */
		instanceHome?: string;
		/** The floor a run on this agent would get (#817). */
		policy?: LaunchPolicy;
		binaryPath?: string;
		launch?: HarnessLaunch;
		launchArgs?: string[];
		/** Also read the options this model offers; the rest of the result still describes the agent's own model. */
		model?: string;
		/** Test-only: fills the check's scratch folder right after it is made. */
		seedWorkspace?: (cwd: string) => void;
	} & CheckIsolationOptions = {},
): Promise<HarnessProbeResult> {
	const descriptor = opts.descriptor ?? HARNESS_REGISTRY[harness];
	if (opts.requireIsolation) {
		const use =
			opts.probeIsolation !== undefined
				? opts.probeIsolation
				: checkIsolationOf(harness);
		if (!use) throw new CheckNotIsolatedError(harness, "no safe check");
	}
	if (!swept) {
		swept = true;
		sweepStaleRunDirs();
	}
	const runDir = mkdtempSync(
		join(homeTree.tmp(), `${RUN_DIR_PREFIX}${Date.now()}-`),
	);
	const cwd = join(runDir, "workspace");
	mkdirSync(cwd, { recursive: true });
	opts.seedWorkspace?.(cwd);

	try {
		const prepared = prepareRunEnv({
			harness,
			requireAdapter: true,
			...(opts.descriptor ? { descriptor: opts.descriptor } : {}),
			cwd,
			runDir,
			env: opts.env ?? {},
			...(opts.instanceHome ? { instanceHome: opts.instanceHome } : {}),
			...(opts.policy ? { policy: opts.policy } : {}),
			...(opts.binaryPath ? { binaryPath: opts.binaryPath } : {}),
			...(opts.launch ? { launch: opts.launch } : {}),
			...(opts.launchArgs ? { launchArgs: opts.launchArgs } : {}),
		});
		const { runEnv, launch } = prepared;
		const rowMeta = descriptor.sessionMeta?.();
		const {
			env,
			args,
			sessionMeta: meta,
		} = await isolateCheck(
			harness,
			{
				env: prepared.env,
				args: prepared.args,
				...(rowMeta ? { sessionMeta: rowMeta } : {}),
			},
			{
				...opts,
				runDir,
				versionOf: () =>
					versionOf(
						runEnv.companionPath ?? launch.command,
						undefined,
						prepared.env,
					),
			},
		);
		// Only a CLI the adapter is pointed at; a PATH codex-acp runs its own codex.
		// Read on every outcome, so a signed-out row still names its version (w8-8).
		const companion = () =>
			runEnv.companionPath &&
			Object.values(descriptor.acpEnv(runEnv)).includes(runEnv.companionPath)
				? versionOf(runEnv.companionPath, undefined, env)
				: Promise.resolve(null);
		const probed = await probeAgent({
			agent: harness,
			...(opts.nonInteractive ? { nonInteractive: true } : {}),
			...(opts.model ? { model: opts.model } : {}),
			command: launch.command,
			args,
			cwd,
			env,
			...(meta ? { sessionMeta: meta } : {}),
			...(opts.budgets ? { budgets: opts.budgets } : {}),
			authStatusWaitMs: opts.authWaitMs ?? AUTH_STATUS_WAIT_MS,
		});
		if (probed.outcome !== "answers-acp" || !probed.raw.session) {
			const companionVersion = await companion();
			return {
				id: harness,
				...classify(probed),
				...(prepared.adapterPath ? { adapterPath: prepared.adapterPath } : {}),
				hard: false,
				// `initialize` may have answered before `session/new` asked for a sign-in.
				...(probed.agentInfo?.version
					? { version: probed.agentInfo.version }
					: {}),
				...(companionVersion ? { companionVersion } : {}),
			};
		}
		const options = probed.raw.session.configOptions;
		const fastModel = fastModelOf(options, descriptor);
		const listed = offeredModels(options);
		// The probe also reads the legacy `models` list, for an agent with no model option.
		const legacy = listed.length ? null : probed.models;
		const servedModel = selectedModel(options) ?? legacy?.current ?? null;
		const served = await descriptor
			.servedModels?.(legacy?.available ?? listed, {
				env,
				current: servedModel,
				readConfig: (file) => {
					const dir = HARNESS_REGISTRY[harness].configDir;
					if (!dir) return Promise.resolve(null);
					const root =
						env[dir.envKey] ||
						join(homedir(), dir.shownDefault.replace(/^~[/\\]?/, ""));
					return readFile(join(root, file), "utf8").catch(() => null);
				},
			})
			.catch(() => null);
		const models = served?.models ?? legacy?.available ?? listed;
		const switched = probed.model;
		const modelOptions: Record<string, AcpModelOptions> = {};
		const readOptions = (
			model: string,
			configOptions: unknown,
			models: readonly { id: string }[],
		) => {
			const contextWindows = contextWindowsOf(
				model,
				models,
				descriptor.modelWindow,
			);
			modelOptions[model] = {
				options: offeredOptions(configOptions),
				...(contextWindows ? { contextWindows } : {}),
			};
		};
		if (servedModel) readOptions(servedModel, options, models);
		if (switched?.outcome === "read")
			readOptions(
				switched.model,
				switched.configOptions,
				offeredModels(switched.configOptions),
			);
		const effort = offeredEffort(options);
		const modes = offeredModes(probed.raw.session).modes;
		const agent = {
			name: probed.agentInfo?.name ?? null,
			version: probed.agentInfo?.version ?? null,
		};
		// An `unknown` auth/status says nothing either way, as no push does (#1171).
		const signedOut =
			probed.authStatus !== null
				? probed.authStatus === "none"
				: probed.authState === "unauthenticated"
					? true
					: probed.authState === "authenticated"
						? false
						: null;
		const answered: HarnessProbeResult = {
			id: harness,
			outcome: "answers-acp",
			detail: answeredDetail(harness, agent, launch.shipped),
			hard: false,
			version: agent.version,
			...(prepared.adapterPath ? { adapterPath: prepared.adapterPath } : {}),
			companionVersion: await companion(),
			models,
			...(served?.note ? { modelsNote: served.note } : {}),
			servedModel,
			...(Object.keys(modelOptions).length ? { modelOptions } : {}),
			...(switched
				? {
						modelCheck: {
							model: switched.model,
							outcome: switched.outcome,
							...(switched.outcome === "read"
								? {}
								: { detail: switched.detail }),
							...(switched.notRestored === undefined
								? {}
								: { notRestored: switched.notRestored }),
						},
					}
				: {}),
			...(fastModel ? { fastModel } : {}),
			effort,
			modes: modes.length ? modes : null,
			efforts: modelFactsOf(offeredOptions(options), descriptor).efforts,
			images:
				probed.raw.initialize?.agentCapabilities?.promptCapabilities?.image ===
				true,
			mcpHttp:
				probed.raw.initialize?.agentCapabilities?.mcpCapabilities?.http ===
				true,
			...(signedOut !== null ? { signedOut } : {}),
			...(signedOut
				? { signInMethods: probed.authMethods.map((m) => m.name || m.id) }
				: {}),
			...(probed.account ? { account: probed.account } : {}),
		};
		const gate = descriptor.providerAuth;
		if (gate)
			answered.providers = await listProviders(
				runEnv.companionPath ?? launch.command,
				providerListArgs(gate, agent.version),
				env,
			);
		if (opts.nonInteractive) return answered;
		const modeIds = answered.modes?.map((m) => m.id) ?? [NO_MODE_KEY];
		// A failed sandbox check must not lose an agent that answered ACP.
		const sandbox = await (opts.sandbox ?? checkSandbox)(harness, modeIds, {
			env,
			companionPath: runEnv.companionPath,
		}).catch((err: unknown): SandboxChecks => {
			const reason = `Sandbox check failed: ${err instanceof Error ? err.message : String(err)}`;
			return Object.fromEntries(
				modeIds.map((id) => [id, { state: "unknown", reason }]),
			);
		});
		return { ...answered, sandbox };
	} finally {
		removeRunDir(runDir);
	}
}

/** The current model when the session lists the option the agent's row names as its Fast mode (#1180). */
export function fastModelOf(
	options: unknown,
	row: { fastModeOption?: string },
): string | undefined {
	if (!row.fastModeOption || !Array.isArray(options)) return undefined;
	const listed = options.some(
		(o: { id?: unknown } | null) => o?.id === row.fastModeOption,
	);
	return listed ? (selectedModel(options) ?? undefined) : undefined;
}
