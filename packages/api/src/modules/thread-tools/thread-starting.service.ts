// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { HARNESS_IDS } from "@prismalens/config/harness";
import { sanitizeUntrustedLine } from "@prismalens/engine";
import {
	type Failure,
	fail,
	isFailure,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { threadIdOf } from "../thread-tree/tree-text.js";
import { agentTitle } from "../threads/thread-titles.js";
import type {
	Admitted,
	BusyWhy,
	NotAdmitted,
	StartArgs,
	ThreadCaller,
} from "./caller.js";
import { said } from "./said.js";
import { ThreadFacts, titleOf } from "./thread-facts.service.js";

export interface StartInput {
	text: string;
	title: string;
	project?: string;
	workIn?: StartArgs["workIn"];
	agent?: string;
	model?: string;
	effort?: string;
	permission?: StartArgs["level"];
	requestId: string;
}

export interface SendInput {
	thread: string;
	text: string;
	reopen: boolean;
	requestId: string;
}

const NOT_HERE = fail(
	"disabled",
	"This app can't start or message threads here.",
	"Ask the user to do it in PrismaLens.",
);

/** The answer leads with what did not happen: agents read a refusal's reason as a start under way. */
const not = (what: "started" | "sent", failure: Failure): Failure =>
	fail(
		failure.failure.error,
		`Not ${what}. ${failure.failure.message}`,
		failure.failure.next,
	);

const WAIT_FOR_USER =
	"Tell the user. Don't send this again until they have done that.";

/** What happened, then what to do about it. */
const BUSY: Record<BusyWhy, (thread: string) => [string, string]> = {
	working: (thread) => [
		`${thread} is running, and takes no message until its turn ends.`,
		"Wait for it with pl_thread_wait, or stop it with pl_thread_stop, then send this again.",
	],
	asking: (thread) => [
		`${thread} waits for the user's answer to a question, and takes no message until its turn ends.`,
		"Tell the user, and wait for it with pl_thread_wait.",
	],
	stopped_by_user: (thread) => [
		`${thread} was stopped by the user, and takes messages again once they press Continue.`,
		WAIT_FOR_USER,
	],
	stopped: (thread) => [
		`${thread} is stopped, and takes messages again once the user presses Continue.`,
		WAIT_FOR_USER,
	],
	messages_wait: (thread) => [
		`${thread} has other messages waiting, which go first.`,
		"Wait for it with pl_thread_wait, then send this again.",
	],
	usage_limit: (thread) => [
		`${thread} waits for its agent's usage limit to end, then goes on by itself.`,
		"Wait for it with pl_thread_wait, then send this again.",
	],
};

function refusal(no: NotAdmitted, thread?: string): Failure {
	switch (no.code) {
		case "refused":
			return fail("refused", no.message, "Fix that, or tell the user.");
		case "busy":
			return fail("busy", ...BUSY[no.why](thread ?? "The thread"));
		case "settled":
			return fail(
				"settled",
				`${thread ?? "The thread"} is settled: the user is done with it.`,
				"If the user wants more from it, send this again with `reopen: true`. Otherwise start a new thread.",
			);
		case "limit_reached":
			return fail(
				"limit_reached",
				"As many threads as you may run at once are running.",
				"Wait for one to end with pl_thread_wait, then call again.",
			);
		case "above_level":
			return fail(
				"above_level",
				"That needs a higher permission level than the user gave you.",
				"pl_catalog names the levels you may use. The user can raise yours in PrismaLens.",
			);
		// Only an added project asks for all projects, so a start or message never gets it.
		case "some_projects":
		case "view_only":
			return fail(
				"view_only",
				"The user lets you look, not start or message threads.",
				"The user can change that in PrismaLens.",
			);
		case "off":
			return fail(
				"off",
				"The user ended your access.",
				"Stop here, and tell the user they have to connect you again.",
			);
		case "request_id_conflict":
			return fail(
				"request_id_conflict",
				"That `requestId` was used before with other arguments.",
				"Use a new `requestId` for a new request.",
			);
		case "not_found":
			return fail(
				"not_found",
				"No such thread that you may reach.",
				"Pass a link or id from pl_thread_list.",
			);
	}
}

/** `pl_thread_start` and `pl_thread_send` as a connected app gets them. */
@Injectable()
export class ThreadStarting {
	constructor(private readonly facts: ThreadFacts) {}

	async start(caller: ThreadCaller, input: StartInput): Promise<ToolOutcome> {
		if (!caller.start) return NOT_HERE;
		const named = agentTitle(input.title);
		if ("error" in named)
			return not(
				"started",
				fail(
					"invalid_input",
					`Its title can't be used: ${named.error}`,
					"Name it in at most 7 plain words, the user's own if they gave you some.",
				),
			);
		const wrong = agentOf(input.agent);
		if (wrong) return not("started", wrong);
		const got = await caller.start(
			{
				projectId: input.project ?? null,
				text: input.text,
				title: named.title,
				...(input.workIn ? { workIn: input.workIn } : {}),
				...(input.agent ? { agent: input.agent } : {}),
				...(input.model ? { model: input.model } : {}),
				...(input.effort ? { effort: input.effort } : {}),
				...(input.permission ? { level: input.permission } : {}),
			},
			input.requestId,
		);
		if ("code" in got)
			return not(
				"started",
				got.code === "not_found"
					? fail(
							"not_found",
							"No project with that id that you may use.",
							"Pass a project's id from pl_catalog.",
						)
					: refusal(got),
			);
		return this.taken(caller, got, [
			"Started. Hear how it goes with pl_thread_wait.",
			"This request had already started a thread, so nothing new was started. It stands so now:",
		]);
	}

	async send(caller: ThreadCaller, input: SendInput): Promise<ToolOutcome> {
		if (!caller.send) return NOT_HERE;
		const row = await this.facts.find(caller, input.thread);
		// A repeat gets its first answer, also about a thread the caller can't read any more.
		const threadId = isFailure(row) ? threadIdOf(input.thread) : row.id;
		if (isFailure(row) && !threadId) return not("sent", row);
		const got = await caller.send(
			{
				threadId: threadId as string,
				text: input.text,
				...(input.reopen ? { reopen: true } : {}),
			},
			input.requestId,
		);
		if ("code" in got)
			return not(
				"sent",
				refusal(got, isFailure(row) ? undefined : titleOf(row)),
			);
		return this.taken(caller, got, [
			"Sent, and its turn has started. Hear how it goes with pl_thread_wait.",
			"This request had already been sent, so it was not sent again. The thread stands so now:",
		]);
	}

	private async taken(
		caller: ThreadCaller,
		{ threadId, replayed }: Admitted,
		[done, before]: [string, string],
	): Promise<ToolOutcome> {
		const facts = await this.facts.byIds(caller, [threadId]);
		const [line] = await this.facts.lines(caller, facts);
		return said(
			[
				replayed ? before : done,
				// Its project may have been taken from the caller since.
				line
					? `- ${line}`
					: `- thread ${threadId}, which you can't read any more`,
			].join("\n"),
		);
	}
}

function agentOf(id: string | undefined): Failure | null {
	return !id || (HARNESS_IDS as readonly string[]).includes(id)
		? null
		: fail(
				"not_found",
				`There is no agent "${sanitizeUntrustedLine(id)}".`,
				"Pass an agent's id from pl_catalog, or leave `agent` out.",
			);
}
