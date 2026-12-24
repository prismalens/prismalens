// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One word per state of a tool server, one sentence per reason it is in it, and per refused call. */
import type {
	SharedMcpServerView,
	ToolServerCan,
	ToolServerExtras,
	ToolServerProblem,
	ToolServerRefusal,
	ToolServerState,
} from "@prismalens/contracts";
import type { Word } from "./source-words";

const STATE: Record<ToolServerState, Word | null> = {
	checking: { text: "Checking", tone: "neutral" },
	ready: { text: "Ready", tone: "ok" },
	"signed-in": { text: "Signed in", tone: "ok" },
	"key-saved": { text: "Key saved", tone: "ok" },
	"needs-sign-in": { text: "Needs your sign-in", tone: "warn" },
	"signing-in": { text: "Signing in", tone: "neutral" },
	"sign-in-ended": { text: "Sign-in ended", tone: "warn" },
	"needs-key": { text: "Needs a key", tone: "warn" },
	"key-refused": { text: "Key refused", tone: "warn" },
	unreachable: { text: "Can't be reached", tone: "danger" },
	unusable: { text: "Can't be used", tone: "danger" },
	// Nothing has asked it yet, so there is nothing to say.
	"not-checked": null,
};

const PROBLEM: Record<ToolServerProblem, string> = {
	"no-answer": "It didn't answer.",
	"name-not-found": "This computer can't find that address.",
	certificate: "Its certificate couldn't be verified.",
	proxy: "It couldn't be reached through your network's proxy.",
	"service-error": "The service can't answer right now.",
	"not-mcp": "This address isn't an MCP server.",
	"old-transport":
		"It uses an older connection type that PrismaLens doesn't support.",
	"unsafe-sign-in": "Its sign-in isn't secure, so it's blocked.",
	"refused-by-person": "The sign-in wasn't allowed.",
	"refused-by-service": "The service refused the sign-in.",
	"link-expired": "The sign-in link expired.",
	"took-too-long": "The sign-in took too long.",
	"network-not-allowed": "You didn't allow it to reach your network.",
	"no-self-registration": "It needs a key or a client ID.",
	"client-refused": "The service didn't accept the client ID or secret.",
	"sign-in-refused": "The service doesn't accept this sign-in.",
	"command-not-found": "This command isn't on this computer.",
	"command-failed": "The command stopped with an error.",
	"file-changed": "Its file changed since you added it.",
};

const REFUSAL: Record<ToolServerRefusal, string> = {
	changed: "It changed meanwhile. Look again, then retry.",
	"name-taken": "You already have a server with this name.",
	"question-answered": "This was already answered.",
	"not-owner": "Only the owner of this PrismaLens can do this.",
	"not-this-computer": "This works only on the computer running PrismaLens.",
	"not-https":
		"This works only over HTTPS or on the computer running PrismaLens.",
	"bad-address": "This address isn't complete.",
	"address-has-sign-in": "Remove the user name and password from the address.",
	"own-address": "This is PrismaLens's own address.",
	"bad-key": "That key can't be used here.",
	"bad-command": "This command can't be read.",
	"command-not-found": "This command isn't on this computer.",
	"relative-path": "Use the full path of the file.",
	"too-many": "Tools holds at most 32 servers.",
	unreadable: "This version can't read your saved tools.",
};

export const stateWord = (live: ToolServerExtras): Word | null =>
	STATE[live.state];

/** Why it is in its state; null where the form under it already says so. */
export const problemLine = ({ problem, state }: ToolServerExtras) =>
	!problem || (problem === "no-self-registration" && state === "needs-key")
		? null
		: PROBLEM[problem];

/** A failed call in the page's words, when the server gave a reason. */
export function refusalOf(error: Error | null): Error | null {
	const reason = (error as { data?: { reason?: string } } | null)?.data?.reason;
	return reason && reason in REFUSAL
		? new Error(REFUSAL[reason as ToolServerRefusal])
		: error;
}

/** Why this device can't sign in or enter a key; null when it can. */
export function cantLine(can: ToolServerCan | undefined): string | null {
	if (!can || (can.signIn && can.enterKey)) return null;
	return can.because === "not-owner"
		? REFUSAL["not-owner"]
		: `Sign in on ${can.computer}.`;
}

/** The button that signs in, by what the person did before; null where signing in settles nothing. */
export function signInLabel(live: ToolServerExtras): string | null {
	if (live.state === "sign-in-ended" || live.problem === "sign-in-refused")
		return "Sign in again";
	if (!live.ways.includes("sign-in")) return null;
	return live.state === "needs-sign-in" || live.state === "not-checked"
		? "Sign in"
		: null;
}

/** The names a copied server or a command already has for its values; none for one typed as an address. */
export const valueFields = (server: SharedMcpServerView): readonly string[] =>
	server.transport === "stdio" || server.fromAgent ? server.valueNames : [];
