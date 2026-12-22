// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The events a recorded conversation is stored as: its updates go through the adapter a live run
// uses, so an imported thread and a replayed one hold the same record.
import { createHash } from "node:crypto";
import type { CanonicalEvent } from "@prismalens/contracts";
import {
	AcpAdapter,
	CANCELLED_MESSAGE,
	elicitationAsk,
	flattenAcpContent,
	mapStopReason,
} from "@prismalens/engine";
import type {
	Frame,
	Recording,
} from "../../../scripts/sim/transcripts/recording.mjs";

/** The kinds a transcript is made of; the rest of a run's record is the app's own bookkeeping. */
const TRANSCRIPT = [
	"operator_message",
	"agent_step",
	"thought",
	"tool_result",
	"plan",
	"compaction",
	"subagent",
	"permission_ask",
	"permission_answer",
	"ask_opened",
	"ask_closed",
	"error",
	"branch_done",
];

/** The options the fake agent offers with a recorded ask. */
const OPTIONS: Parameters<AcpAdapter["permissionAsk"]>[5] = [
	{ optionId: "allow", name: "Allow", kind: "allow_once" },
	{ optionId: "reject", name: "Reject", kind: "reject_once" },
];

function askIdOf(runId: string, turn: number, frame: number): string {
	const h = createHash("sha1")
		.update(`${runId}:${turn}:${frame}`)
		.digest("hex");
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** What a run stores when an agent plays `recording`, stamped with the recorded times. */
export function recordingEvents(
	recording: Recording,
	{ runId }: { runId: string },
): CanonicalEvent[] {
	const events: CanonicalEvent[] = [];
	for (const [index, turn] of recording.replay.entries()) {
		const start = Date.parse(turn.startedAt);
		let now = start;
		const adapter = new AcpAdapter({
			runId,
			branchId: "main",
			now: () => new Date(now),
			seqStart: (events.at(-1)?.seq ?? -1) + 1,
		});
		let answered = false;
		/** The context the agent last reported, and what a compaction started from. */
		let used: number | undefined;
		let before: number | undefined;
		events.push(adapter.operatorMessage(turn.message, "queue", true));

		const play = (f: Frame, i: number) => {
			const askId = askIdOf(runId, index, i);
			if (f.ask) {
				events.push(
					...adapter.flush(),
					adapter.permissionAsk(
						askId,
						f.ask.toolCall,
						null,
						false,
						f.on,
						OPTIONS,
					),
				);
				now += f.ask.waitMs;
				events.push(
					adapter.permissionAnswer(
						askId,
						f.ask.answer === "approve" ? "approved" : "denied",
					),
				);
				return;
			}
			if (f.elicit) {
				const ask = elicitationAsk({ mode: "form", ...f.elicit });
				if (!ask) return;
				const flushed = adapter.flushText();
				if (flushed) events.push(flushed);
				events.push(
					adapter.askOpened({
						askId,
						threadId: runId,
						kind: ask.kind,
						requiresHost: false,
						source: adapter.askSource(f.on),
						title: ask.title,
						openedAt: new Date(now).toISOString(),
						...(ask.kind === "question"
							? { questions: ask.questions }
							: { input: { schema: ask.schema } }),
					}),
				);
				now += f.elicit.waitMs;
				const answer =
					ask.kind === "question" ? questionAnswer(f.elicit.answer) : null;
				events.push(
					adapter.askClosed(
						askId,
						answer ? "answered" : "declined",
						answer ?? { kind: "decline" },
					),
				);
				return;
			}
			const u = f.update as Parameters<AcpAdapter["events"]>[0] | undefined;
			if (!u) return;
			if (!f.on)
				answered ||=
					u.sessionUpdate.startsWith("tool_call") ||
					(u.sessionUpdate === "agent_message_chunk" &&
						!!flattenAcpContent(u.content).trim());
			if (u.sessionUpdate === "usage_update") used = u.used;
			if (u.sessionUpdate === "compaction_update") {
				const flushed = adapter.flushText();
				if (flushed) events.push(flushed);
				if (u.status === "in_progress") {
					before = used;
					events.push(adapter.compaction("started", "agent_auto", { before }));
				} else
					events.push(
						adapter.compaction(
							u.status === "completed" ? "completed" : "failed",
							"agent_auto",
							{ before, ...(used !== before ? { after: used } : {}) },
						),
					);
			}
			events.push(...adapter.events(u, f.on));
		};
		for (const [i, f] of turn.frames.entries()) {
			now = Math.max(now, start + f.at);
			play(f, i);
		}
		events.push(
			...adapter.flush(),
			...adapter.endSubagents(turn.end === "cancelled"),
			typeof turn.end === "object"
				? adapter.error(turn.end.error.message)
				: turn.end === "cancelled"
					? adapter.error(CANCELLED_MESSAGE)
					: answered
						? adapter.branchDone(mapStopReason(turn.end))
						: adapter.error("The agent stopped without an answer"),
		);
	}
	return events;
}

/** A recorded answer as the API takes it; null when nobody answered. */
export function questionAnswer(answer: NonNullable<Frame["elicit"]>["answer"]) {
	return answer && Object.keys(answer).length
		? { kind: "question" as const, answers: answer }
		: null;
}

/** The transcript in `events` without what differs between two runs of one recording: ids and times. */
export function comparable(
	events: CanonicalEvent[],
): Record<string, unknown>[] {
	return events
		.filter((e) => TRANSCRIPT.includes(e.kind))
		.map((e) => {
			if (e.kind === "operator_message") return { kind: e.kind, text: e.text };
			if (e.kind === "error") return { kind: e.kind, message: e.message };
			const {
				runId: _run,
				branchId: _branch,
				seq: _seq,
				ts: _ts,
				...rest
			} = e as Record<string, unknown> & CanonicalEvent;
			const own = rest as Record<string, unknown>;
			delete own.askId;
			// Why the app asked, and until when, are the run's settings, not the conversation.
			delete own.why;
			delete own.expiresAt;
			delete own.clamped;
			delete own.sharedRevision;
			if (e.kind === "ask_opened") {
				const { askId: _a, threadId: _t, openedAt: _o, ...ask } = e.ask;
				delete (ask as { expiresAt?: string }).expiresAt;
				own.ask = ask;
			}
			return JSON.parse(JSON.stringify(own)) as Record<string, unknown>;
		});
}
