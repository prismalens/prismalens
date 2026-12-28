// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	RecurrenceInput,
	Schedule,
	ThreadSchedule,
} from "@prismalens/wire";
import type { AccessLevel } from "@prismalens/wire/config/harness";
import { shortProject } from "./ProjectName";
import { cadenceText } from "./schedule-form";
import { whenText } from "./schedule-time";

/** A schedule of either kind, as its row in a list reads it. */
export interface Scheduled {
	/** Of its schedule or its thread's job: its page's address. */
	id: string;
	name: string;
	message: string;
	project: { id: string | null; name: string | null };
	/** The one thread it messages; null: a new thread each time. */
	thread: { id: string; title: string } | null;
	/** `held`: a Stop holds it until Resume or its switch. `sent`: its one time is over. */
	state: "on" | "off" | "held" | "stuck" | "sent";
	/** Why it can't send, while `stuck`. */
	stuck: string | null;
	/** What the row can put right itself; the stored switch stays as it is meanwhile. */
	fault: "folder_missing" | "thread_gone" | null;
	/** Its one time has passed: a thread can't take it before it has a new one. */
	past: boolean;
	/** How often, in words. */
	when: string;
	next: string | null;
	/** What its next message waits for; `failed`: its last thread, which needs a person. */
	waits: { threadId: string; title: string; failed: boolean } | null;
	/** Where and when its one time went. */
	sent: { threadId: string; at: string } | null;
	/** What its new threads run with. */
	agent: {
		harness: string;
		model: string | null;
		effort: string | null;
		/** Null: the person's default. */
		access: AccessLevel | null;
	} | null;
	of:
		| { kind: "new"; schedule: Schedule }
		| { kind: "thread"; schedule: ThreadSchedule };
}

const titled = (title: string | null) => title?.trim() || "New thread";

const cadence = (
	r: RecurrenceInput | null,
	next: string | null,
	words: string | null,
) =>
	r?.type === "once"
		? next
			? `Once, ${whenText(next)}`
			: "Once"
		: ((r && cadenceText(r)) ?? words ?? "");

export function ofSchedule(s: Schedule): Scheduled {
	const once = s.recurrence.type === "once";
	const sent = once && s.enabled && !s.nextRunAt;
	const fault = s.fault?.kind ?? null;
	const stuck = fault
		? "its project folder is gone."
		: s.enabled
			? null
			: s.pausedReason;
	const run = s.lastTick?.run;
	return {
		id: s.id,
		name: s.name,
		message: s.brief,
		project: { id: s.repositoryId, name: s.repositoryName },
		thread: null,
		state: stuck ? "stuck" : sent ? "sent" : s.enabled ? "on" : "off",
		stuck,
		fault,
		past: false,
		when: cadence(s.recurrence, s.nextRunAt, s.description),
		next: s.nextRunAt,
		waits:
			s.waitsFor && !sent
				? { ...s.waitsFor, title: titled(s.waitsFor.title) }
				: null,
		sent:
			sent && run && s.lastTick
				? { threadId: run.id, at: s.lastTick.decidedAt }
				: null,
		agent: {
			harness: s.harness,
			model: s.model,
			effort: s.effort,
			access: s.accessLevel,
		},
		of: { kind: "new", schedule: s },
	};
}

export function ofThreadSchedule(s: ThreadSchedule): Scheduled {
	const { job } = s;
	const sent = !job.recurring && !job.next && !job.pending && !job.paused;
	const thread = s.threadId ? { id: s.threadId, title: titled(s.title) } : null;
	const fault = s.fault?.kind ?? null;
	const past =
		job.recurrence?.type === "once" &&
		Date.parse(job.recurrence.at) <= Date.now();
	const stuck = fault
		? "its thread was deleted."
		: job.recurrence
			? null
			: "Its saved times can't be read.";
	return {
		id: job.id,
		name: job.name,
		message: job.prompt,
		project: { id: s.repositoryId, name: s.repositoryName },
		thread,
		state: stuck
			? "stuck"
			: sent
				? "sent"
				: job.paused === "stopped"
					? "held"
					: job.paused
						? "off"
						: "on",
		stuck,
		fault,
		past,
		when: cadence(job.recurrence, job.next, s.description),
		next: job.next,
		waits:
			job.pending && thread
				? { threadId: thread.id, title: thread.title, failed: false }
				: null,
		sent:
			sent && job.lastFiredAt && thread
				? { threadId: thread.id, at: job.lastFiredAt }
				: null,
		agent: null,
		of: { kind: "thread", schedule: s },
	};
}

const RANK = { stuck: 0, on: 1, held: 2, off: 3, sent: 4 } as const;

/** What can't send first, then by the next time, then what is off, then what is over. */
export const inOrder = (list: Scheduled[]): Scheduled[] =>
	[...list].sort(
		(a, b) =>
			RANK[a.state] - RANK[b.state] ||
			(a.next ?? "").localeCompare(b.next ?? "") ||
			a.name.localeCompare(b.name),
	);

export interface ProjectGroup {
	/** The project's id, or "" for none. */
	key: string;
	name: string | null;
	rows: Scheduled[];
}

/** By project, by name; "No project" last. */
export function byProject(list: Scheduled[]): ProjectGroup[] {
	const groups = new Map<string, ProjectGroup>();
	for (const s of list) {
		const key = s.project.id ?? "";
		const group = groups.get(key) ?? { key, name: s.project.name, rows: [] };
		group.rows.push(s);
		groups.set(key, group);
	}
	return [...groups.values()].sort((a, b) =>
		a.key === ""
			? 1
			: b.key === ""
				? -1
				: shortProject(a.name ?? "").localeCompare(shortProject(b.name ?? "")),
	);
}

/** Its name, project or thread holds every word of `query`. */
export function found(s: Scheduled, query: string): boolean {
	const text = [s.name, s.project.name ?? "No project", s.thread?.title ?? ""]
		.join(" ")
		.toLowerCase();
	return query
		.toLowerCase()
		.split(/\s+/)
		.every((word) => text.includes(word));
}
