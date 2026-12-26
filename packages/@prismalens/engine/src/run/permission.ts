// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import type { AccessLevel } from "@prismalens/config/harness";
import {
	ASK_TIMEOUT_MS,
	type AskAnswer,
	type AskWhy,
	type PermissionAskOutcome,
} from "@prismalens/contracts/schemas";
/**
 * The agent's own mode decides what it asks; the run's permission level
 * answers it (#673 w21 ruling 2026-10-10). At Ask always every ask waits on
 * the operator's Approve or Deny, and nobody answering denies it.
 */
import * as clock from "../clock.js";
import { type Standing, standingFor } from "./allowance.js";
import {
	fileChangeInside,
	namesCredential,
	type ReviewedAction,
	reviewedByRules,
	type ThreadFolder,
} from "./auto-review.js";

export interface PermissionOption {
	optionId: string;
	name?: string;
	/** allow_once | allow_always | reject_once | reject_always */
	kind?: string;
}

export interface PermissionRequest {
	options: PermissionOption[];
	/** The sub-agent session that asked; absent for the main session (#1025). */
	sessionId?: string;
	toolCall?: {
		title?: string;
		toolCallId?: string;
		kind?: string;
		rawInput?: unknown;
		locations?: { path?: string }[];
		content?: { path?: string }[];
		_meta?: unknown;
	};
}

export type PermissionDecision =
	| {
			allow: true;
			optionId: string;
			outcome: "approved" | "allowed";
			warn?: string;
			/** The standing allowance that answered it. */
			allowanceId?: string;
	  }
	| {
			allow: false;
			optionId?: string;
			why: string;
			outcome: Exclude<PermissionAskOutcome, "approved" | "allowed">;
			/** The person's own words, which the run hands the agent with the refusal. */
			reason?: string;
	  };

/** One ask: `askId` names it in the conversation; `signal` aborts when the turn is cancelled. */
export interface AskContext {
	askId: string;
	signal: AbortSignal;
	/** This ask's window; the policy's own timeout when absent. 0 denies at once, null never lapses. */
	timeoutMs?: number | null;
	/** The run's wall clock cut the window short. */
	clamped?: boolean;
	/** Set by the policy that shows the card: why the run asked instead of answering. */
	why?: AskWhy;
}

/** Kept between an ask's lapse and the launcher's kill, so the denial reaches the agent first. */
export const ASK_KILL_MARGIN_MS = 60_000;

/** How long one ask waits; a null `timeoutMs` waits until it is answered or the turn ends (#1334). */
export interface AskWindow {
	timeoutMs: number | null;
	clamped: boolean;
}

/**
 * An ask's window (#673 w21): the full timeout, unless the run's wall clock
 * ends sooner; then what is left before the kill, less the margin.
 */
export function askWindow(
	askMs: number | null,
	wallClockMs: number | undefined,
	elapsedMs: number,
): AskWindow {
	if (wallClockMs === undefined) return { timeoutMs: askMs, clamped: false };
	const left = wallClockMs - elapsedMs - ASK_KILL_MARGIN_MS;
	return askMs === null || left < askMs
		? { timeoutMs: Math.max(0, left), clamped: true }
		: { timeoutMs: askMs, clamped: false };
}

export type PermissionPolicy = (
	req: PermissionRequest,
	ctx: AskContext,
) => PermissionDecision | Promise<PermissionDecision>;

/** Never turn a one-time answer or cancellation into a standing rule (#1365). */
export function optionOf(
	req: PermissionRequest,
	kind: "allow" | "reject",
): PermissionOption | undefined {
	return req.options.find((o) => o.kind === `${kind}_once`);
}

/**
 * The abort reason when PrismaLens itself is closing, as opposed to the operator's Stop.
 * A run aborted with it writes no end, so boot can tell the cut from a stop (#981).
 */
export const SHUTDOWN_REASON = "prismalens-shutdown";

export function isShutdown(signal: AbortSignal | undefined): boolean {
	return signal?.aborted === true && signal.reason === SHUTDOWN_REASON;
}

/** How an ask the abort closed reads: PrismaLens restarting is not a stop. */
export const abortOutcome = (signal: AbortSignal | undefined) =>
	isShutdown(signal) ? ("restarted" as const) : ("stopped" as const);

export function deny(
	req: PermissionRequest,
	outcome: Exclude<PermissionAskOutcome, "approved" | "allowed">,
	why: string,
): PermissionDecision {
	const reject = optionOf(req, "reject");
	return {
		allow: false,
		why,
		outcome,
		...(reject ? { optionId: reject.optionId } : {}),
	};
}

/** For a session no prompt ever reaches (the readiness check): every ask is refused. */
export const denyAllPolicy: PermissionPolicy = (req) =>
	deny(req, "denied", "no one can answer an ask here");

/** A side question answers from the context it was given: every tool call is refused (#1101 sheet §2). */
export const toolFreePolicy: PermissionPolicy = (req) =>
	deny(req, "denied", "a side question answers without tools");

/** An unattended run: nobody is there, so an ask is refused at once, never approved (#818 w5-29). */
export const unattendedPolicy: PermissionPolicy = (req) =>
	deny(
		req,
		"unattended",
		"nobody is watching this run, so no one could answer",
	);

const READS = new Set(["read", "search"]);

/** The agent's allow option as PrismaLens's own answer; the card when it offered none. */
function allowed(
	req: PermissionRequest,
	ctx: AskContext,
	card: PermissionPolicy,
	allowanceId?: string,
): PermissionDecision | Promise<PermissionDecision> {
	// Once-only first, so an approval never becomes a standing rule in the agent.
	const allow = optionOf(req, "allow");
	if (!allow) {
		ctx.why = "no_allow_option";
		return card(req, ctx);
	}
	return {
		allow: true,
		optionId: allow.optionId,
		outcome: "allowed",
		...(allowanceId ? { allowanceId } : {}),
	};
}

/** An ask a person answered "Always allow" on: its kind and the operation's identity. */
export interface RememberedAsk {
	kind: string | null;
	identity: string;
}

const FILE_KINDS = new Set(["edit", "delete", "move"]);

class Unserializable extends Error {}

/**
 * JSON with keys sorted, so the same input always names the same operation. Arrays keep
 * their elements as they are; a cycle or a value JSON cannot hold throws Unserializable.
 */
function stable(v: unknown, seen = new Set<unknown>()): string {
	if (v === null) return "null";
	switch (typeof v) {
		case "string":
		case "boolean":
			return JSON.stringify(v);
		case "number":
			if (!Number.isFinite(v)) throw new Unserializable();
			return JSON.stringify(v);
		case "object": {
			if (seen.has(v)) throw new Unserializable();
			seen.add(v);
			const out = Array.isArray(v)
				? `[${v.map((x) => stable(x, seen)).join(",")}]`
				: `{${Object.keys(v as object)
						.filter((k) => (v as Record<string, unknown>)[k] !== undefined)
						.sort()
						.map(
							(k) =>
								`${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k], seen)}`,
						)
						.join(",")}}`;
			seen.delete(v);
			return out;
		}
		default:
			throw new Unserializable();
	}
}

/**
 * What an ask would do, as a hash of its whole input as given (an argv stays an array), every
 * location in order, and, for a tool that is not a command or file change, its name; never
 * the title alone. Null when nothing names it or it cannot be serialized (#1020, CP4 OBJ-011).
 */
export function askIdentity(
	tc: PermissionRequest["toolCall"] | undefined,
): string | null {
	if (!tc) return null;
	const kind = tc.kind ?? null;
	const raw =
		tc.rawInput && typeof tc.rawInput === "object"
			? (tc.rawInput as Record<string, unknown>)
			: {};
	const locations = (tc.locations ?? []).map((l) => l.path ?? null);
	if (kind === "execute") {
		const cmd = raw.command;
		const named =
			(typeof cmd === "string" && cmd.trim() !== "") ||
			(Array.isArray(cmd) && cmd.length > 0);
		if (!named) return null;
	} else if (kind && FILE_KINDS.has(kind)) {
		const path = raw.file_path ?? raw.path ?? raw.abs_path;
		if (typeof path !== "string" && !locations.some(Boolean)) return null;
	} else if (Object.keys(raw).length === 0) return null;
	const command = kind === "execute" || (kind !== null && FILE_KINDS.has(kind));
	try {
		return createHash("sha256")
			.update(
				stable({
					kind,
					raw,
					locations,
					...(command ? {} : { tool: tc.title ?? null }),
				}),
			)
			.digest("hex");
	} catch (e) {
		if (e instanceof Unserializable) return null;
		throw e;
	}
}

function isRemembered(
	req: PermissionRequest,
	remembered: readonly RememberedAsk[] | undefined,
): boolean {
	if (!remembered?.length) return false;
	const identity = askIdentity(req.toolCall);
	if (!identity) return false;
	const kind = req.toolCall?.kind ?? null;
	return remembered.some((a) => a.identity === identity && a.kind === kind);
}

/** The run's gateway as the policy sees it: connected, its server name, and PrismaLens's own tool names. */
export interface GatewayAsks {
	connected(): boolean;
	serverName: string;
	tools: readonly string[];
	/** The tools answered without a card: those that only read or write the run's own record (#848). */
	autoAllow?: readonly string[];
}

/**
 * The MCP server and tool an ask names; null unless the agent's own `_meta` marks an MCP call.
 * Titles and rawInput can carry the call's own arguments, so rawInput only narrows (#848).
 */
function namedTool(
	tc: NonNullable<PermissionRequest["toolCall"]>,
): { servers: string[]; tool: string } | null {
	const meta = tc._meta as
		| {
				claudeCode?: { mcpServer?: { name?: unknown } };
				is_mcp_tool_call?: unknown;
		  }
		| undefined;
	const server = meta?.claudeCode?.mcpServer?.name;
	const title = tc.title ?? "";
	const qualified =
		typeof server === "string"
			? /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(title)
			: meta?.is_mcp_tool_call === true
				? /^mcp\.([^.]+)\.(.+)$/.exec(title)
				: null;
	if (!qualified?.[1] || !qualified[2]) return null;
	const servers = [qualified[1]];
	if (typeof server === "string") servers.push(server);
	const raw = tc.rawInput as { server?: unknown } | undefined;
	if (typeof raw?.server === "string") servers.push(raw.server);
	return { servers, tool: qualified[2] };
}

/**
 * True only for a call to one of PrismaLens's own read-only tools on our confirmed
 * server; another server's tool of the same name never matches (#848, OBJ-011).
 */
export function isGatewayToolCall(
	req: PermissionRequest,
	gateway: GatewayAsks | undefined,
): boolean {
	if (!gateway?.connected() || !req.toolCall) return false;
	const named = namedTool(req.toolCall);
	return (
		!!named &&
		named.servers.every((s) => s === gateway.serverName) &&
		(gateway.autoAllow ?? gateway.tools).includes(named.tool)
	);
}

/** Who reviews an ask at Auto: the agent, before it asks, or PrismaLens's rules. */
export type AutoReviewer =
	{ by: "agent" } | { by: "rules"; folder: ThreadFolder };

/** What the level is and who is there, for {@link levelVerdict}. */
export interface LevelState {
	level: AccessLevel;
	/** Null when none can act; Auto then asks. */
	reviewer: AutoReviewer | null;
	/** The run's workspace and chosen folders; without it Auto-accept edits asks. */
	folder?: ThreadFolder;
	unattended?: boolean;
	waitForAsks?: boolean;
}

export type LevelVerdict =
	| { verdict: "allow" }
	| { verdict: "ask"; why: AskWhy }
	| { verdict: "refuse"; why: "unattended" };

const isMcpCall = (a: ReviewedAction & { _meta?: unknown }): boolean => {
	const meta = a._meta as
		| { claudeCode?: { mcpServer?: unknown }; is_mcp_tool_call?: unknown }
		| undefined;
	return (
		!!meta?.claudeCode?.mcpServer ||
		meta?.is_mcp_tool_call === true ||
		/^mcp(__|\.)/.test(a.title ?? "")
	);
};

/**
 * The level's own verdict on an action: reads and searches run unless they name a credential
 * file; with nobody there the rest is refused; Wait for me and Ask always ask; Auto-accept
 * edits allows file changes inside the folder; Auto allows what its reviewer passes; Full access allows.
 */
export function levelVerdict(
	state: LevelState,
	action: ReviewedAction & { _meta?: unknown },
): LevelVerdict {
	const { kind } = action;
	const read = !!kind && READS.has(kind);
	if (read && !namesCredential(action)) return { verdict: "allow" };
	if (state.unattended) return { verdict: "refuse", why: "unattended" };
	if (read) return { verdict: "ask", why: "credential" };
	if (state.waitForAsks) return { verdict: "ask", why: "wait_for_me" };
	switch (state.level) {
		case "full-access":
			return { verdict: "allow" };
		case "auto":
			// What the agent's own reviewer still asks, it left to the person.
			return state.reviewer?.by === "rules" &&
				!isMcpCall(action) &&
				reviewedByRules(action, state.reviewer.folder)
				? { verdict: "allow" }
				: { verdict: "ask", why: "auto_passed_on" };
		case "auto-edits":
			return state.folder && fileChangeInside(action, state.folder)
				? { verdict: "allow" }
				: { verdict: "ask", why: "not_an_edit" };
		case "supervised":
			return { verdict: "ask", why: "level" };
	}
}

/** What stands always allowed, read at each ask so one taken back stops counting at once. */
export interface Allowed {
	cwd: string;
	now(): readonly Standing[];
}

/** The kinds of call an agent never makes below Full access without an ask or the level's leave. */
const ACTS = new Set(["execute", "edit", "delete", "move", "fetch"]);

/**
 * True when a call that ran with no ask is one the level would have asked about: not a read, not
 * what the level lets through, and not an operation a person allowed always.
 */
export function neededAsk(
	state: LevelState,
	call: NonNullable<PermissionRequest["toolCall"]>,
	remembered?: readonly RememberedAsk[],
	standing?: Allowed,
): boolean {
	return (
		ACTS.has(call.kind ?? "") &&
		!(standing && standingFor(call, standing.cwd, standing.now())) &&
		!isRemembered({ options: [], toolCall: call }, remembered) &&
		levelVerdict(state, call).verdict !== "allow"
	);
}

/**
 * How the run answers an ask, in this order (#673 w21 ruling 2026-10-10): a request to
 * switch mode is refused at every level; PrismaLens's own read-only tools on the confirmed
 * gateway run; an operation a person always allowed runs; then {@link levelVerdict}.
 * A sync verdict never shows a card.
 */
export function levelPolicy(
	level: AccessLevel,
	channel: { policy: PermissionPolicy },
	opts: {
		unattended?: boolean;
		/** Wait for me: every ask past reads goes to a person, never answered by the level (#1020). */
		waitForAsks?: boolean;
		gateway?: GatewayAsks;
		/** Who reviews at Auto now, read at each ask: the session can reach another mode than asked. */
		reviewer?: () => AutoReviewer;
		/** The workspace and chosen folders Auto-accept edits may change, read at each ask. */
		folder?: () => ThreadFolder;
		/** Asks a person allowed always on this schedule; matched on kind and title exactly (#1020). */
		remembered?: readonly RememberedAsk[];
		/** What a person allowed always in this project or thread; never for a run nobody watches. */
		allowed?: Allowed;
	} = {},
): PermissionPolicy {
	const card = opts.unattended ? unattendedPolicy : channel.policy;
	return (req, ctx) => {
		if (req.toolCall?.kind === "switch_mode")
			return deny(req, "mode_kept", "the run stays in its mode");
		if (isGatewayToolCall(req, opts.gateway)) return allowed(req, ctx, card);
		// Only the exact operation a person allowed; anything else goes on to the card below.
		if (isRemembered(req, opts.remembered)) return allowed(req, ctx, card);
		const standing =
			opts.allowed && !opts.unattended && !opts.waitForAsks
				? standingFor(req.toolCall, opts.allowed.cwd, opts.allowed.now())
				: undefined;
		if (standing) return allowed(req, ctx, card, standing.id);
		const answer = levelVerdict(
			{
				level,
				reviewer: opts.reviewer?.() ?? null,
				...(opts.folder ? { folder: opts.folder() } : {}),
				unattended: opts.unattended,
				waitForAsks: opts.waitForAsks,
			},
			req.toolCall ?? {},
		);
		if (answer.verdict === "allow") return allowed(req, ctx, card);
		ctx.why = answer.why;
		return card(req, ctx);
	};
}

/** What the conversation and the row show of an ask that waits. */
export interface PendingAsk {
	askId: string;
	askedAt: Date;
	expiresAt: Date;
}

/** How an answered ask ended, and a deny's reason when the run does not hand it over itself. */
export interface AskResult {
	outcome: "approved" | "denied" | "answered" | "declined";
	reason?: string;
}

/** A non-permission ask the channel holds: an elicitation, or a PrismaLens tool's ask (#1024). */
export interface HeldAsk {
	kind: "question" | "input" | "permission" | "secret";
	/** Checked before it settles; false answers the caller with a 409. */
	accepts(answer: AskAnswer): boolean;
}

/** How a held ask ended: its answer, or why none came. */
export type HeldOutcome =
	| {
			outcome: "answered" | "approved" | "denied" | "declined";
			answer: AskAnswer;
	  }
	| { outcome: "expired" | "stopped" | "restarted" | "unattended" };

export interface AskChannel {
	policy: PermissionPolicy;
	/** The operator's answer; null when no ask by that id waits, `invalid` when it does not fit (the ask stays open). */
	answer(askId: string, answer: AskAnswer): AskResult | "invalid" | null;
	/**
	 * Hold an ask until it is answered, its window lapses (`expired`) or the run ends.
	 * `timeoutMs <= 0` never lapses.
	 */
	hold(
		askId: string,
		ask: HeldAsk,
		ctx: { signal?: AbortSignal; timeoutMs: number },
	): Promise<HeldOutcome>;
	/** The asks still waiting, oldest first. */
	pending(): PendingAsk[];
	/** The run ended: every waiting ask is refused as `stopped`. */
	close(): void;
}

/**
 * The host side of the ask lifecycle: each ask waits for {@link AskChannel.answer},
 * the turn's cancel, or `timeoutMs`, whichever comes first. `onChange` hears the
 * oldest waiting ask's time, or null once none waits, so the row can show it.
 */
export function createAskChannel(
	opts: {
		timeoutMs?: number;
		onChange?: (oldest: Date | null) => void;
		now?: () => Date;
	} = {},
): AskChannel {
	const timeoutMs = opts.timeoutMs ?? ASK_TIMEOUT_MS;
	const now = opts.now ?? (() => new Date());
	const waiting = new Map<
		string,
		PendingAsk & {
			req: PermissionRequest;
			settle: (d: PermissionDecision) => void;
		}
	>();
	const held = new Map<
		string,
		PendingAsk & { ask: HeldAsk; settle: (o: HeldOutcome) => void }
	>();
	let closed = false;
	const changed = () => {
		const oldest = [...waiting.values(), ...held.values()]
			.map((w) => w.askedAt)
			.sort((a, b) => a.getTime() - b.getTime())[0];
		opts.onChange?.(oldest ?? null);
	};

	const policy: PermissionPolicy = (req, ctx) => {
		if (closed) return deny(req, "stopped", "the run ended");
		const windowMs = ctx.timeoutMs === undefined ? timeoutMs : ctx.timeoutMs;
		if (windowMs !== null && windowMs <= 0)
			return deny(req, "timed_out", "the run's time limit was reached");
		return new Promise<PermissionDecision>((resolve) => {
			const askedAt = now();
			const settle = (d: PermissionDecision) => {
				if (!waiting.delete(ctx.askId)) return;
				clock.clearTimeout(timer);
				ctx.signal.removeEventListener("abort", onAbort);
				resolve(d);
				changed();
			};
			const onAbort = () =>
				settle(
					isShutdown(ctx.signal)
						? deny(req, "restarted", "PrismaLens restarted")
						: deny(req, "stopped", "the turn was stopped"),
				);
			const timer =
				windowMs === null
					? undefined
					: clock.setTimeout(
							() =>
								settle(
									deny(
										req,
										"timed_out",
										ctx.clamped
											? "no answer before the run's time limit"
											: `no answer in ${Math.round(windowMs / 60_000)} minutes`,
									),
								),
							windowMs,
						);
			timer?.unref?.();
			waiting.set(ctx.askId, {
				askId: ctx.askId,
				askedAt,
				// No window: the latest date a Date holds, as a held ask's.
				expiresAt:
					windowMs === null
						? new Date(8.64e15)
						: new Date(askedAt.getTime() + windowMs),
				req,
				settle,
			});
			changed();
			if (ctx.signal.aborted) onAbort();
			else ctx.signal.addEventListener("abort", onAbort, { once: true });
		});
	};

	/** A sub-agent's session takes no message, so its reason goes back to the host to queue. */
	const refuse = (
		entry: {
			req: PermissionRequest;
			settle: (d: PermissionDecision) => void;
		},
		refusal: PermissionDecision,
		reason: string | undefined,
	): AskResult => {
		const handed = !!reason && !entry.req.sessionId;
		entry.settle(
			handed ? ({ ...refusal, reason } as PermissionDecision) : refusal,
		);
		return {
			outcome: "denied",
			...(reason && !handed ? { reason } : {}),
		};
	};

	return {
		policy,
		answer(askId, answer) {
			const kept = held.get(askId);
			if (kept) {
				if (!kept.ask.accepts(answer)) return "invalid";
				const outcome =
					answer.kind === "decline"
						? "declined"
						: answer.kind === "permission"
							? answer.decision === "approve"
								? "approved"
								: "denied"
							: "answered";
				kept.settle({ outcome, answer });
				return {
					outcome,
					...(answer.kind === "permission" && answer.reason
						? { reason: answer.reason }
						: {}),
				};
			}
			const entry = waiting.get(askId);
			if (!entry || answer.kind !== "permission") return null;
			const approve = answer.decision === "approve";
			if (!approve && answer.scope === "always") {
				const reject = entry.req.options.find(
					(o) => o.kind === "reject_always",
				);
				if (!reject) return "invalid";
				return refuse(
					entry,
					{
						allow: false,
						optionId: reject.optionId,
						outcome: "denied",
						why: "you denied it",
					},
					answer.reason,
				);
			}
			const always = entry.req.options.find((o) => o.kind === "allow_always");
			if (
				approve &&
				answer.scope !== "always" &&
				!optionOf(entry.req, "allow") &&
				always
			)
				return "invalid";
			// The answer goes back as one of the agent's own options (ACP session/request_permission).
			const allow = approve
				? ((answer.scope === "always" ? always : undefined) ??
					optionOf(entry.req, "allow"))
				: undefined;
			if (!allow)
				return refuse(
					entry,
					deny(
						entry.req,
						"denied",
						approve ? "the agent offered no allow option" : "you denied it",
					),
					approve ? undefined : answer.reason,
				);
			entry.settle({
				allow: true,
				optionId: allow.optionId,
				outcome: "approved",
			});
			return { outcome: "approved" };
		},
		hold(askId, ask, ctx) {
			if (closed) return Promise.resolve({ outcome: "stopped" });
			return new Promise<HeldOutcome>((resolve) => {
				const askedAt = now();
				let timer: ReturnType<typeof setTimeout> | undefined;
				const settle = (o: HeldOutcome) => {
					if (!held.delete(askId)) return;
					if (timer) clock.clearTimeout(timer);
					ctx.signal?.removeEventListener("abort", onAbort);
					resolve(o);
					changed();
				};
				const onAbort = () =>
					settle({
						outcome:
							ctx.signal && isShutdown(ctx.signal) ? "restarted" : "stopped",
					});
				if (ctx.timeoutMs > 0) {
					timer = clock.setTimeout(
						() => settle({ outcome: "expired" }),
						ctx.timeoutMs,
					);
					timer.unref?.();
				}
				held.set(askId, {
					askId,
					askedAt,
					// No window: the latest date a Date holds, not a sum past it.
					expiresAt:
						ctx.timeoutMs > 0
							? new Date(askedAt.getTime() + ctx.timeoutMs)
							: new Date(8.64e15),
					ask,
					settle,
				});
				changed();
				if (ctx.signal?.aborted) onAbort();
				else ctx.signal?.addEventListener("abort", onAbort, { once: true });
			});
		},
		pending: () =>
			[...waiting.values(), ...held.values()]
				.map(({ askId, askedAt, expiresAt }) => ({ askId, askedAt, expiresAt }))
				.sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime()),
		close() {
			closed = true;
			for (const entry of [...waiting.values()])
				entry.settle(deny(entry.req, "stopped", "the run ended"));
			for (const entry of [...held.values()])
				entry.settle({ outcome: "stopped" });
		},
	};
}

/** A fresh ask id. */
export const newAskId = (): string => randomUUID();
