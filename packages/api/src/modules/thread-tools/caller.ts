// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import type { OutsideAction, StoppedBy } from "@prismalens/contracts/schemas";
import type { Prisma } from "@prismalens/database";
import type { Failure, ToolOutcome } from "@prismalens/integrations/harness";

/** What a call would act on: the thread's project and the level PrismaLens stored for it. */
export interface ThreadTarget {
	/** Null: a thread with no project. */
	projectId: string | null;
	/** Null: no stored level. From outside that counts as Full access. */
	level: AccessLevel | null;
}

/** How many more threads the caller may have running. */
export interface Room {
	running: number;
	limit: number;
	/** It may start none at all. */
	off?: true;
}

export interface OnceCall {
	tool: string;
	requestId: string;
	args: unknown;
	action: OutsideAction;
	/** The one thread it is about, when it is one. */
	threadId?: string;
}

export interface StartArgs {
	/** Null: a thread with no project. */
	projectId: string | null;
	text: string;
	title?: string;
	/** Absent: the project's remembered choice. */
	workIn?: "worktree" | "checkout";
	agent?: string;
	model?: string | null;
	effort?: string | null;
	/** Absent: the user's default, or the caller's highest when that is lower. */
	level?: AccessLevel;
}

export interface SendArgs {
	threadId: string;
	text: string;
	/** Goes on with a settled thread. */
	reopen?: boolean;
}

export interface Admitted {
	state: "started";
	threadId: string;
	/** This request was admitted before, and nothing was done now. */
	replayed: boolean;
}

/** What keeps a thread from taking an app's message now. */
export type BusyWhy =
	| "working"
	| "asking"
	| "stopped_by_user"
	| "stopped"
	| "messages_wait"
	| "usage_limit";

export type NotAdmitted =
	| {
			code:
				| "off"
				| "not_found"
				| "view_only"
				| "above_level"
				| "some_projects"
				| "limit_reached"
				| "settled"
				| "request_id_conflict";
	  }
	| { code: "busy"; why: BusyWhy }
	/** In the words the user's own start or message would have got. */
	| { code: "refused"; message: string };

/**
 * Who calls the thread tools: a run, or an app the user connected. The tools ask it for every
 * limit, so one implementation serves both.
 */
export interface ThreadCaller {
	audience: "inside" | "outside";
	/** `run:<id>` or `app:<id>`; a set or cursor belongs to the caller that got it. */
	id: string;
	/** The threads it may know of, read again at each use. */
	visible(): Promise<Prisma.InvestigationWhereInput>;
	/** The threads it started. */
	mine(): Promise<Prisma.InvestigationWhereInput>;
	/** The projects it may know of. */
	projects(): Promise<Prisma.RepositoryWhereInput>;
	/** Only some projects: figures counted over all of them are left out. */
	limited?(): Promise<boolean>;
	/**
	 * Null when it may do this now. Awaited right before a tool acts, for each thread it acts on,
	 * and again before it gives a result.
	 */
	check(
		action: OutsideAction,
		target: ThreadTarget | null,
		threadId?: string,
	): Promise<Failure | null>;
	/** The highest level it may give a thread. */
	level(): Promise<AccessLevel>;
	room(): Promise<Room>;
	/** A path in the app as this caller can open it. */
	link(path: string): string;
	/** The thread that started it, for `starter`. */
	starter?(): Promise<string | null>;
	/** The run itself, which no tool acts on. */
	self?: string;
	/**
	 * Only from outside: starts a turn at most once per request id. Every check is made in the
	 * transaction that queues it, so neither `check` nor `once` goes around these.
	 */
	start?(args: StartArgs, requestId: string): Promise<Admitted | NotAdmitted>;
	send?(args: SendArgs, requestId: string): Promise<Admitted | NotAdmitted>;
	/** One answer holds this thread's words. Called once per answer, however often `check` ran. */
	noteRead(threadId: string): Promise<void>;
	/** Refused without `check`: a thread it may not know of (null), or one it may not stop. */
	noteDenied?(
		reason: "not_found" | "above_level",
		threadId: string | null,
	): Promise<void>;
	/** This caller as the thread it stops will name it. */
	stopper(): Promise<StoppedBy>;
	/** A turn of this thread was stopped at this caller's word. */
	noteStopped?(threadId: string): Promise<void>;
	/**
	 * Runs `act` once for a request id and gives a repeat the first answer; the same id with other
	 * arguments is refused. `act` binds what it is about to change before it changes it: run again
	 * after a crash, it gets that back as `bound` and must do only what is left. From outside,
	 * an answer given without binding isn't kept: nothing changed, so the request may be made again.
	 */
	once(
		call: OnceCall,
		act: (
			bind: (bound: string) => Promise<void>,
			bound: string | null,
		) => Promise<ToolOutcome>,
	): Promise<ToolOutcome>;
}
