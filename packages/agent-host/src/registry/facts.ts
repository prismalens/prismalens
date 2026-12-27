// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What PrismaLens relies on an agent to do. `probe` facts are asserted from `initialize` on
 * every candidate pin and nightly; `source` facts were read in the agent's source, carry the
 * versions they were read on, and fail the pin-bump PR's check until someone reads them again.
 */

/** How a fact was checked: the zero-token probe, or reading the agent's source. */
export type FactCheck = "probe" | "source";

/** The versions a fact was checked on: the CLI, and the ACP adapter for a row with one. */
export interface FactVersions {
	cli: string;
	adapter: string | null;
}

export type AgentFact<V, C extends FactCheck = FactCheck> = {
	value: V;
	via: C;
	/** For a `source` fact: the file and symbol that were read. */
	where?: string;
} & (C extends "source"
	? { verifiedAt: FactVersions }
	: { verifiedAt?: never });

/** What a stop does to a turn's in-session sub-agents, as far as the agent lets PrismaLens choose. */
export interface SubagentStopFacts {
	stop: boolean;
	finish: boolean;
	/** One line for Settings: what the agent does with its sub-agents on a stop. */
	note: string;
}

export interface AgentFacts {
	/** `session/load` or `session/resume` is offered, so a finished thread can be reopened. */
	loadSession: AgentFact<boolean, "probe">;
	/** The prompt takes image blocks. */
	images: AgentFact<boolean, "probe">;
	/** The prompt takes embedded resources. */
	embeddedContext: AgentFact<boolean, "probe">;
	/** A session can be given folders beyond its cwd. */
	directories: AgentFact<boolean, "probe">;
	/** AIR v1 supplies a typed terminal failure on the prompt result. */
	sessionFailure?: AgentFact<true, "source">;
	terminalOutputDelta?: AgentFact<true, "source">;
	/** The first CLI version that reads its MCP servers over stdin; absent, never asked to. */
	serversOverStdin?: AgentFact<{ since: string }, "source">;
	/** The brief goes in as `_meta.systemPrompt.append`; absent, in the first prompt. */
	systemPromptVia?: AgentFact<"claude-meta", "source">;
	/** The adapter joins every text block once a file goes as a link; absent, it keeps their order. */
	regroupsLinks?: AgentFact<true, "source">;
	/**
	 * A running turn takes a message, from this CLI version on. `keeps`: the tools one leaves
	 * running, a trailing `*` for a prefix. `tells`: how the agent shows it took one, by naming it in
	 * a model request, or only by new words, after a request's usage or under a new message id.
	 * `by`: a second `session/prompt` joins the turn when it offers no `_session/steering`. `kept`: an
	 * unread one stays in the agent's session after a Stop. Absent, a message waits for the turn's end.
	 */
	midTurn?: AgentFact<
		{
			since: string;
			keeps: readonly string[];
			tells: "named" | "went-on" | "new-id";
			by?: "prompt";
			kept?: true;
		},
		"source"
	>;
	/** What a stop does to its sub-agents; absent, unknown. */
	subagentsOnStop?: AgentFact<SubagentStopFacts, "source">;
	/**
	 * How a rewind continues the agent's session (#1193); absent means `replay`. A
	 * `fork-at-message` fact holds only on the adapter version in its `verifiedAt` (R1).
	 */
	rewindVia?: AgentFact<"fork-at-message" | "replay", "source">;
}

/** The rewind path an agent's facts allow on the adapter version `initialize` reported. */
export function rewindViaOf(
	facts: AgentFacts | undefined,
	adapterVersion: string | null | undefined,
): "fork-at-message" | "replay" {
	const f = facts?.rewindVia;
	if (f?.value !== "fork-at-message") return "replay";
	return adapterVersion && adapterVersion === f.verifiedAt.adapter
		? "fork-at-message"
		: "replay";
}

/** As much of an `initialize` answer as the probed facts read. */
export interface InitializeAnswer {
	agentCapabilities?: {
		loadSession?: boolean | null;
		promptCapabilities?: {
			image?: boolean | null;
			embeddedContext?: boolean | null;
		} | null;
		sessionCapabilities?: {
			resume?: unknown;
			additionalDirectories?: unknown;
			fork?: unknown;
		} | null;
	} | null;
}

type Probed = {
	[K in keyof AgentFacts]-?: AgentFacts[K] extends AgentFact<unknown, "probe">
		? K
		: never;
}[keyof AgentFacts];

/** How the probe reads each probed fact; the same reads the engine makes at run time. */
export const PROBED_FACTS: Readonly<
	Record<Probed, (init: InitializeAnswer) => boolean>
> = {
	loadSession: (i) =>
		i.agentCapabilities?.loadSession === true ||
		i.agentCapabilities?.sessionCapabilities?.resume != null,
	images: (i) => i.agentCapabilities?.promptCapabilities?.image === true,
	embeddedContext: (i) =>
		i.agentCapabilities?.promptCapabilities?.embeddedContext === true,
	directories: (i) =>
		i.agentCapabilities?.sessionCapabilities?.additionalDirectories != null,
};

/** Each probed fact the agent's answer contradicts, as `name: row X, agent Y`. */
export function factMismatches(
	facts: AgentFacts | undefined,
	init: InitializeAnswer,
): string[] {
	if (!facts) return [];
	const probed = (Object.keys(PROBED_FACTS) as Probed[]).flatMap((name) => {
		const seen = PROBED_FACTS[name](init);
		return seen === facts[name].value
			? []
			: [`${name}: registry ${facts[name].value}, agent ${seen}`];
	});
	// A source fact the probe can still refute: a fork-at-message agent must offer session/fork (#1193).
	const fork =
		facts.rewindVia?.value === "fork-at-message" &&
		init.agentCapabilities?.sessionCapabilities?.fork == null
			? ["rewindVia: registry fork-at-message, agent offers no session/fork"]
			: [];
	return [...probed, ...fork];
}

/** Each source-read fact not read on `at`, as `name (source, cli X, adapter Y)`; probed facts are asserted live. */
export function staleFacts(
	facts: AgentFacts | undefined,
	at: FactVersions,
): string[] {
	if (!facts) return [];
	return Object.entries(facts).flatMap(([name, f]) => {
		const fact = f as
			| AgentFact<unknown, "source">
			| AgentFact<unknown, "probe">;
		if (!fact.verifiedAt) return [];
		const { cli, adapter } = fact.verifiedAt;
		return cli === at.cli && adapter === at.adapter
			? []
			: [
					`${name} (${fact.via}, checked on cli ${cli}${adapter ? `, adapter ${adapter}` : ""})`,
				];
	});
}
