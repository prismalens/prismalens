// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACP_REFUSAL,
	type HarnessStatus,
	type ThreadRow,
} from "@prismalens/contracts";
import { agentFacts } from "./agent-facts";
import { firstClause } from "./short-text";
import { type StopCause, type StopSource, stopCause } from "./stop-causes";

export interface FailureWords {
	/** What happened, in the operator's words. */
	what: string;
	/** What to do about it, when there is something to say. */
	next?: string;
	/** PrismaLens said it, not the agent, so it is never quoted as the agent's words. */
	ours?: boolean;
	/** Said plainly, the agent's raw words only as detail (#673 w5-39). */
	plain?: boolean;
	/** It names the file to change, so a strip shows all of it, never one cut line. */
	whole?: boolean;
	/** The agent's own sign-in fixes it; a card offers its command. */
	signIn?: boolean;
	/** The stop it is, when it is one: its registry entry names who raised it. */
	cause?: StopCause;
}

/** Who raised a failure: its stop's source, else PrismaLens for its own words, else the agent. */
export function failureSource(words: FailureWords): StopSource {
	if (words.cause) return stopCause(words.cause).source;
	return words.ours ? "prismalens" : "agent";
}

export function threadFailureLine({ error, harness }: ThreadRow): string {
	if (!error?.trim()) return "Run failed";
	if (ACP_REFUSAL.test(error))
		return `${agentFacts(harness)?.label ?? "Agent"} version is incompatible`;
	return failureWords(error).what.replace(/\.$/, "");
}

export function failedCheckLabel(checked: HarnessStatus["checked"]) {
	return checked?.outcome === "failed-to-start" &&
		ACP_REFUSAL.test(checked.detail)
		? "Incompatible"
		: "Not responding";
}

export function protocolRefusal(
	agent: Pick<HarnessStatus, "id" | "label" | "tested">,
	error: string | null | undefined,
	version: string | null | undefined,
	adapterPath?: string,
) {
	const match = error && ACP_REFUSAL.exec(error);
	if (!match) return null;
	const [, raw, received, expected] = match;
	const name = agent.label;
	const suffix = version ? ` ${version}` : "";
	const adapter = agentFacts(agent.id)?.adapterPackage;
	const location = adapterPath
		? ` at ${adapterPath}${version ? ` (${version})` : ""}`
		: suffix;
	const speaker = adapter
		? `${name}'s ACP adapter${location}`
		: `${name}${suffix}`;
	const source = received
		? `${speaker} uses ${adapter ? "" : "ACP "}protocol ${received}`
		: `${adapterPath ? speaker : name} returned no valid ACP protocol version`;
	const what = `${source}; this PrismaLens supports ${expected}.`;
	let next = "Update PrismaLens.";
	if (adapter && adapterPath) {
		next = "Update or remove that adapter to use the one PrismaLens ships.";
	} else if (received && !adapter) {
		if (Number(received) < Number(expected)) next = `Update ${name}.`;
		else if (agent.tested?.version)
			next = `Update PrismaLens, or install the ${name} version it was tested with (${agent.tested.version}).`;
	}
	return { raw, what, text: `${what} ${next}`, action: "Agent settings" };
}

const REFUSED_MODEL = /would not switch to (\S+?);|cannot take (\S+)$/;

/** PrismaLens held a permission level the agent could not: its start check, or a call that ran unasked. */
const LIFTED =
	/^.+?: your own (.+?) settings let tools run without asking \((".*?" in .+)\), so (.+?) can't hold\. Change that rule, (.+)$/;
const UNCONFIRMED =
	/^.+?: (PrismaLens couldn't confirm that .+? asks before it acts, so nothing was started) \(.*\)\. (Try again\.)$/s;
const RAN_UNASKED =
	/^(.+ ran ".*" without asking, though this thread is at .+?\.) (PrismaLens stopped the run; .+)$/s;

const KNOWN: {
	test: RegExp;
	words:
		| FailureWords
		| ((
				agent: string,
				hint: string | undefined,
				error: string,
		  ) => FailureWords);
}[] = [
	// First: the rule, path or command they quote may hold any word the tests below look for.
	{
		test: LIFTED,
		words: (_agent, _hint, error) => {
			const [, name, rule, level, or] = LIFTED.exec(error) ?? [];
			return {
				what: `Your own ${name} settings let tools run without asking, so ${level} can't hold.`,
				next: `Change ${rule}, ${or}`,
				ours: true,
				whole: true,
			};
		},
	},
	{
		test: UNCONFIRMED,
		words: (_agent, _hint, error) => {
			const [, what, next] = UNCONFIRMED.exec(error) ?? [];
			return { what: `${what}.`, next, ours: true };
		},
	},
	{
		test: RAN_UNASKED,
		words: (_agent, _hint, error) => {
			const [, what = "", next] = RAN_UNASKED.exec(error) ?? [];
			return { what, next, ours: true };
		},
	},
	// The run's own refusal of a chosen model (#1171): its offered list may name anything.
	{
		test: REFUSED_MODEL,
		words: (agent, _hint, error) => {
			const m = REFUSED_MODEL.exec(error);
			return {
				what: `${cap(agent)} does not take the model ${m?.[1] ?? m?.[2]}.`,
				next: "Pick another model.",
				plain: true,
			};
		},
	},
	// API account stops first (#1101): a rejected key is never "sign in", a 401 included.
	{
		test: /credit balance is too low|out of credit|billing_error|credit_balance_exhausted|insufficient_quota|check your plan and billing|\b402\b/i,
		words: (agent) => ({
			what: `${cap(agent)} is out of credit on its API account.`,
			next: "Add credit on the provider's billing page, then try again.",
			plain: true,
			cause: "out_of_credit",
		}),
	},
	{
		test: /spend(ing)? (cap|limit)|spend_limit_exceeded|specified (workspace )?api usage limit/i,
		words: {
			what: "Your organization's spend cap was reached.",
			next: "Raise the cap on the provider's limits page, or switch to another agent.",
			plain: true,
			cause: "spend_cap",
		},
	},
	{
		test: /invalid x-api-key|incorrect api key|invalid api key|api key not valid|api_key_invalid|authentication_error|reported as leaked|\b401\b/i,
		words: (agent) => ({
			what: `${cap(agent)}'s API key was rejected.`,
			next: "Update the key in the agent's settings, then try again.",
			plain: true,
			cause: "key_rejected",
		}),
	},
	{
		test: /\b529\b|overloaded/i,
		words: {
			what: "The model provider was busy.",
			next: "Nothing is wrong with your setup. Try again in a minute, or pick another model.",
			plain: true,
			cause: "overloaded",
		},
	},
	{
		test: /\b429\b|rate.?limit/i,
		words: {
			what: "The model provider limited the request rate.",
			next: "Try again in a minute, or pick another model.",
			plain: true,
			cause: "rate_limited",
		},
	},
	{
		test: /failed to authenticate|oauth|session (has )?expired|token (has )?expired|log ?in again/i,
		words: (agent) => ({
			what: `${cap(agent)}'s sign-in has expired.`,
			next: `Sign in to ${agent} again, then start a new run.`,
			plain: true,
			signIn: true,
		}),
	},
	{
		test: /not logged in|auth(entication)?[ _]required|unauthori[sz]ed|\b403\b|sign(ed)? in|\/login/i,
		words: (agent, hint) => notSignedIn(agent, hint),
	},
	{
		test: /timed? ?out/i,
		words: {
			what: "The agent took too long to answer.",
			next: "Try again; a smaller brief can help.",
		},
	},
	{
		// PrismaLens's own stop before the agent ran (HostStopError, #1101 git.worktree-disk).
		test: /^No disk space left to (check out|open)/i,
		words: {
			what: "There was no disk space left for the thread's worktree, so the agent never started.",
			next: "Free some space, then send the message again.",
			ours: true,
			cause: "disk_full",
		},
	},
	{
		// PrismaLens could not reopen the thread's session; its reason follows the colon.
		test: /^this run cannot be continued\b/i,
		words: (_agent, _hint, error) => {
			const why = error
				.replace(/^this run cannot be continued:?\s*/i, "")
				.replace(/\.$/, "");
			return {
				what: why
					? `PrismaLens couldn't pick this thread up again: ${why}.`
					: "PrismaLens couldn't pick this thread up again.",
				next: "Fork it from its last answer to carry on in a new thread.",
				ours: true,
			};
		},
	},
	{
		test: /exceeded its wall.?clock|wall.?clock (limit|exceeded)/i,
		words: {
			what: "The run hit its time limit.",
			next: "Continue it, or start a new run with a smaller brief.",
			ours: true,
		},
	},
	{
		test: /did not validate|could not parse|invalid report/i,
		words: {
			what: "The agent's report could not be read.",
			next: "Try again, or pick another model.",
			ours: true,
		},
	},
	{
		test: /produced no evidence/i,
		words: {
			what: "The agent finished without running a single check, so there is no report.",
			next: "Try again, or pick another model.",
			ours: true,
		},
	},
];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A signed-out agent, the same words in the agent picker and a failed run (#831 v5-39, w7-3). */
export function notSignedIn(agent: string, hint?: string): FailureWords {
	// The agent's own sign-in command, e.g. `codex login`, when its settings name one.
	const command = signInCommand(hint);
	return {
		what: `${cap(agent)} is not signed in to its model provider.`,
		next: command
			? `Run ${command} in a terminal, then retry.`
			: "Sign in with its own CLI, then retry.",
		plain: true,
		signIn: true,
	};
}

/**
 * What to do about an agent that is not signed in: its own login command when one is
 * known, then `then`, the button that rechecks it on the surface it shows on.
 */
export function signInNext(
	agent: { signIn?: { command: string } | null; loginHint?: string },
	then = "retry",
): string {
	const command = agent.signIn?.command ?? signInCommand(agent.loginHint);
	return command
		? `Run ${command} in a terminal, then ${then}.`
		: `Sign in with its own CLI, then ${then}.`;
}

/** The agent's sign-in command from its settings hint, e.g. `opencode auth login`; never an env key. */
export function signInCommand(hint: string | undefined): string | null {
	const spans = (hint ?? "").split("`").filter((_, i) => i % 2 === 1);
	return spans.find((c) => !/^[A-Z][A-Z0-9_]*$/.test(c)) ?? null;
}

/** `what` and `next` as one line, for a surface with room for one. */
export function failureLine(words: FailureWords): string {
	return words.next ? `${words.what} ${words.next}` : words.what;
}

const NO_REASON: FailureWords = {
	what: "The agent's session ended without giving a reason.",
	next: "Retry runs it again from here.",
};

/** A failed investigation's error as a sentence an operator can act on (#743). */
export function failureWords(
	error: string | null | undefined,
	agent = "the agent",
	hint?: string,
): FailureWords {
	// Say what is known and what to do, never an empty "no error" (#1101 cat 23).
	if (!error) return NO_REASON;
	for (const k of KNOWN)
		if (k.test.test(error))
			return typeof k.words === "function"
				? k.words(agent, hint, error)
				: k.words;
	const said = jsonMessage(error);
	// A JSON body with no message, or a cut one, is never shown raw (#1101 cat 1).
	if (!said && /^\s*[[{]/.test(error)) return { what: "Run failed." };
	const clause = firstClause(
		(said ?? error).replace(/^(?:internal error|api error|error)\s*:\s*/i, ""),
	);
	if (!/[a-zÀ-￿]/i.test(clause)) return { what: "Run failed." };
	return { what: /[.!?]$/.test(clause) ? clause : `${clause}.` };
}

const MESSAGE_KEYS = ["message", "error", "detail", "reason", "title"];

/** A JSON error body's own words: the first string under message, error, detail, reason or title. */
export function jsonMessage(error: string): string | null {
	const at = error.search(/[[{]/);
	if (at < 0) return null;
	let data: unknown;
	try {
		data = JSON.parse(error.slice(at));
	} catch {
		return null;
	}
	const find = (v: unknown, depth: number): string | null => {
		if (depth > 5 || v === null || v === undefined) return null;
		if (typeof v === "string") return v.trim() || null;
		if (Array.isArray(v)) {
			for (const x of v) {
				const m = find(x, depth + 1);
				if (m) return m;
			}
			return null;
		}
		if (typeof v !== "object") return null;
		const o = v as Record<string, unknown>;
		for (const k of MESSAGE_KEYS) {
			const m = find(o[k], depth + 1);
			if (m) return m;
		}
		return null;
	};
	return find(data, 0);
}
