// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Schedule, ScheduleTick } from "@prismalens/contracts";
import { type StatusKind, statusWord } from "@/components/kit/Status";

/** What a schedule is about, in the list and on its page (#1020). */
export function aboutText(
	s: Pick<Schedule, "subject" | "serviceName" | "repositoryName">,
): string {
	if (s.subject === "service") return `Check ${s.serviceName}`;
	if (s.subject === "project") return s.repositoryName ?? "A project";
	return "No project";
}

export type Tone = "ok" | "bad" | "warn" | "live" | "muted";

export interface TickLine {
	tone: Tone;
	/** The closed-set status the row shows with the kit Status (#1101). */
	status: StatusKind;
	text: string;
	link: { kind: "run"; id: string; label: string } | null;
}

const runs = (n: number, overflow: boolean) =>
	overflow ? "many runs" : n === 1 ? "a run" : `${n} runs`;

/** One history row in words (#979): what the slot became, and where to look. */
export function tickLine(
	t: ScheduleTick,
	time: (iso: string) => string,
): TickLine {
	const r = t.run;
	const missed = (why: string): TickLine => ({
		tone: "muted",
		status: "idle",
		text:
			t.missedCount > 1 || t.missedOverflow
				? `Missed ${runs(t.missedCount, t.missedOverflow)}: ${why}`
				: `Missed: ${why}`,
		link: null,
	});
	switch (t.outcome) {
		case "missed_asleep":
			return missed("this computer was asleep");
		case "missed_off":
			return missed("PrismaLens was off");
		case "missed_late":
			return missed("PrismaLens was not running checks at that time");
		case "skipped_overlap":
			return {
				tone: "muted",
				status: "idle",
				text: "Skipped: the previous run was still going",
				link: null,
			};
		case "skipped_agent_not_ready":
			return {
				tone: "muted",
				status: "idle",
				text: `Skipped: ${t.reason ?? "the agent was not ready to run"}`,
				link: null,
			};
		case "skipped_bindings_changed":
			return {
				tone: "warn",
				status: "blocked",
				text: "Skipped and paused: its repositories or notes changed",
				link: null,
			};
		case "expired_host_busy":
			return {
				tone: "muted",
				status: "idle",
				text: "Not started: PrismaLens was busy with other runs",
				link: r ? { kind: "run", id: r.id, label: "Open run" } : null,
			};
	}
	// The outcome leads, as the row's status word (#1101); a late start follows it.
	const late =
		t.outcome === "late_started"
			? ` (ran late at ${time(t.decidedAt)}${t.reason === "asleep" ? " after sleep" : t.reason === "off" ? " after PrismaLens was off" : ""})`
			: "";
	if (!r)
		return {
			tone: "muted",
			status: "idle",
			text: `Started${late}`,
			link: null,
		};
	const open = { kind: "run" as const, id: r.id, label: "Open run" };
	// A run waiting on its agent's limit is Limited, whatever its status says (#1101).
	if (r.limit)
		return {
			tone: "warn",
			status: "limited",
			text: `${limitLine(r.limit.resetsAt, time)}${late}`,
			link: open,
		};
	if (r.status === "pending" || r.status === "running")
		return {
			tone: "live",
			status: r.status === "running" ? "working" : "waiting",
			text: `${r.status === "running" ? "Running now" : "Waiting to start"}${late}`,
			link: open,
		};
	if (r.status === "failed")
		return {
			tone: "bad",
			status: "failed",
			text: `Failed: ${firstLine(r.error) ?? firstLine(r.summary) ?? "the run stopped"}${late}`,
			link: open,
		};
	if (r.status === "cancelled")
		return {
			tone: "muted",
			status: "stopped",
			text: `Stopped${late}`,
			link: open,
		};
	const answer = firstLine(r.summary);
	return {
		tone: "ok",
		status: "done",
		text: `${answer ? `Done: ${answer}` : "Nothing wrong found"}${late}`,
		link: open,
	};
}

/** The first non-empty line of a run's answer or error, or null. */
function firstLine(text: string | null | undefined): string | null {
	const line = text
		?.split(/\r?\n/)
		.map((l) => l.trim())
		.find(Boolean);
	return line || null;
}

/** A run waiting on its agent's usage limit (#1101 category 22 item 5). */
export function limitLine(
	resetsAt: string | null,
	time: (iso: string) => string,
): string {
	return resetsAt
		? `Usage limit, resets ${time(resetsAt)}`
		: "Usage limit, reset time unknown";
}

/**
 * Which sentence the schedule page puts above its runs for the newest slot: a
 * failure, a late start after sleep, or none. A run held by a limit is not a failure.
 */
export function latestNote(t: ScheduleTick): "failed" | "asleep" | null {
	if (t.run?.status === "failed" && !t.run.limit) return "failed";
	if (t.outcome === "late_started" && t.reason === "asleep") return "asleep";
	return null;
}

/** A run row that shows its thread's own status says the thread's word, then why it stopped. */
export const threadWord = (status: StatusKind, why: string | null) =>
	[statusWord(status), why].filter(Boolean).join(": ");
