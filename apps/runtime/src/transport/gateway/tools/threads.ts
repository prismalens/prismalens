// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AccessLevelSchema,
	PL_TOOLS,
	THREAD_STATUSES,
	ThreadBatchActionSchema,
	ThreadSectionSchema,
} from "@prismalens/wire/schemas";
import { z } from "zod";
import {
	type AskedCall,
	defineHarnessTool,
	type Failure,
	fail,
	type HarnessTool,
	registered,
	type ToolContext,
	type ToolOutcome,
} from "../../../integrations/harness/index.js";
import { agentTitle } from "../../../threads/thread-titles.js";
import type { ThreadCaller } from "../../../threads/tools/caller.js";
import { ANYWHERE } from "./serves.js";

const THREAD = z.string().trim().min(1).max(300);
const THREADS = z
	.array(THREAD)
	.min(1)
	.describe("Thread links or ids, or an id's first 8 characters.");
const CURSOR = z.string().trim().min(1).max(100);

const CatalogInput = z.object({
	agent: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe("Agent id: only this one, in full."),
	query: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe("Part of a project's name."),
});

const ListInput = z.object({
	query: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe("Words in the title or messages."),
	status: z.array(z.enum(THREAD_STATUSES)).min(1).optional(),
	startedBy: z.enum(["me", "user", "anyone"]).default("anyone"),
	project: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.optional()
		.describe("Project id from pl_catalog."),
	settled: z.boolean().default(false).describe("Also settled ones."),
	archived: z.boolean().default(false).describe("Also archived ones."),
	idleDays: z
		.number()
		.int()
		.min(1)
		.optional()
		.describe("Only threads idle this long."),
	cursor: CURSOR.optional().describe("From the last answer, for more."),
	/** A page's size; more than 50 is served in pages, by `cursor`. */
	limit: z
		.number()
		.int()
		.min(1)
		.default(20)
		.transform((n) => Math.min(n, 50)),
});

const ReadInput = z.object({
	thread: THREAD.describe("Its link or id, or the id's first 8 characters."),
	view: z
		.enum(["result", "pending", "messages", "activity", "changes"])
		.default("result"),
	after: CURSOR.optional().describe("For messages and activity."),
	before: CURSOR.optional().describe("For messages and activity."),
	maxChars: z.number().int().min(1).default(8_000),
});

const WaitInput = z.object({
	threads: THREADS.optional().describe(
		"Thread links or ids. Default: all you started that aren't settled.",
	),
});
/** Only an app holds a cursor: a run is told by message. */
const OutsideWaitInput = WaitInput.extend({
	cursor: CURSOR.optional().describe(
		"From your last wait. Leave it out the first time.",
	),
});

const REQUEST_ID = z
	.string()
	.trim()
	.min(8)
	.max(100)
	.describe("Your own key for this call.");
/** Passed on as written; only an empty one is refused. */
const TEXT = z.string().refine((t) => !!t.trim(), "Write something.");

/** From outside only: a run starts and messages threads with `ThreadStartInput` and `ThreadSendInput`. */
const StartInput = z.object({
	text: TEXT.describe("The task."),
	title: z.string().trim().min(1).describe("3 to 7 words, or the user's own."),
	project: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.optional()
		.describe(
			"Project id from pl_catalog. Without one it works in no project.",
		),
	workIn: z
		.enum(["worktree", "checkout"])
		.optional()
		.describe(
			"worktree: its own copy and branch. checkout: the user's own folder. Default: the project's.",
		),
	agent: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe(
			"Agent id. Set it when the user names an agent, also when that is you: the default may be another.",
		),
	model: z.string().trim().min(1).max(200).optional(),
	effort: z.string().trim().min(1).max(64).optional(),
	permission: AccessLevelSchema.optional().describe(
		"Never above yours, which pl_catalog names.",
	),
	requestId: REQUEST_ID,
});

const SendInput = z.object({
	thread: THREAD.describe("Its link or id, or the id's first 8 characters."),
	text: TEXT,
	reopen: z
		.boolean()
		.default(false)
		.describe("Needed for a settled thread, when the user wants more from it."),
	requestId: REQUEST_ID,
});

const StopInput = z.object({
	threads: THREADS.optional(),
	set: CURSOR.optional().describe("From pl_thread_list, instead of `threads`."),
	reason: z
		.string()
		.trim()
		.min(1)
		.max(500)
		.optional()
		.describe("Shown to the user if they are asked."),
	requestId: REQUEST_ID,
});

const BatchInput = z
	.object({
		action: ThreadBatchActionSchema,
		threads: z.array(THREAD).min(1).optional(),
		filter: z
			.object({
				startedByMe: z.boolean().optional(),
				section: ThreadSectionSchema.optional(),
				repositoryId: z.string().uuid().optional(),
				archived: z.boolean().optional(),
				search: z.string().trim().min(1).optional(),
				quietDays: z
					.number()
					.int()
					.min(1)
					.optional()
					.describe("No activity for this many days."),
			})
			.strict()
			.refine(
				(f) => Object.values(f).some((v) => v !== undefined && v !== false),
				{ message: "Give at least one condition" },
			)
			.optional(),
		reason: z.string().trim().min(1).max(500),
		requestId: REQUEST_ID,
	})
	.refine((v) => !!v.threads !== !!v.filter, {
		message: "Pass `threads` or `filter`, not both",
	});

/** One line for the agent once an allowed batch ran. */
const batchDone = (value: unknown): string => {
	const { action, done, leftCount } = value as {
		action: string;
		done: number;
		leftCount: number;
	};
	return `${action}: ${done} done${leftCount ? `, ${leftCount} not` : ""}.`;
};

/** An app adds it at once, so it gives a key instead of the reason a run's card shows. */
const ProjectAddInput = z.object({
	source: z
		.string()
		.trim()
		.min(1)
		.max(1_000)
		.describe("The folder's full path, or the git address."),
	requestId: REQUEST_ID,
});

type StopContext = Pick<ToolContext, "approved" | "unasked" | "signal">;

/** What the thread tools answer, for a run and for a connected app alike. */
export interface ThreadAnswers {
	/** The caller a run is. */
	run(runId: string): ThreadCaller;
	catalog(
		caller: ThreadCaller,
		input: z.output<typeof CatalogInput>,
	): Promise<ToolOutcome>;
	list(
		caller: ThreadCaller,
		input: z.output<typeof ListInput>,
		signal: AbortSignal,
	): Promise<ToolOutcome>;
	read(
		caller: ThreadCaller,
		input: z.output<typeof ReadInput>,
	): Promise<ToolOutcome>;
	wait(
		caller: ThreadCaller,
		input: z.output<typeof OutsideWaitInput>,
		signal: AbortSignal,
	): Promise<ToolOutcome>;
	/** For a connected app; a run's own start and message are in `thread-tree.ts`. */
	start(
		caller: ThreadCaller,
		input: z.output<typeof StartInput>,
	): Promise<ToolOutcome>;
	send(
		caller: ThreadCaller,
		input: z.output<typeof SendInput>,
	): Promise<ToolOutcome>;
	/** For a connected app; a run's own is in `propose.ts`. */
	addProject(
		caller: ThreadCaller,
		input: z.output<typeof ProjectAddInput>,
	): Promise<ToolOutcome>;
	stop(
		caller: ThreadCaller,
		input: z.output<typeof StopInput>,
		ctx: StopContext,
	): Promise<ToolOutcome>;
	/** Whether a stop needs nobody's word: it names only threads the caller started. */
	stopUnasked(
		caller: ThreadCaller,
		input: z.output<typeof StopInput>,
	): Promise<boolean>;
	stopCard(
		caller: ThreadCaller,
		input: z.output<typeof StopInput>,
	): Promise<AskedCall | Failure>;
	/** One action on many threads; an allowed call acts on the set its card counted. */
	batch(
		caller: ThreadCaller,
		input: z.output<typeof BatchInput>,
		ctx: Pick<ToolContext, "approved">,
	): Promise<ToolOutcome>;
	batchCard(
		caller: ThreadCaller,
		input: z.output<typeof BatchInput>,
	): Promise<AskedCall | Failure>;
}

export interface ThreadsData {
	/** Undefined until the thread tools are bound, and in an app without them. */
	answers(): ThreadAnswers | undefined;
	/** Names this run's thread unless the user already did; `kept` is the user's name standing. */
	title(
		runId: string,
		title: string,
	): Promise<{ title: string; kept: boolean }>;
}

/** Longer than a wait from outside is held. */
const WAIT_TIMEOUT_MS = 60_000;

const NOT_HERE = () =>
	fail(
		"disabled",
		"Other threads can't be reached in this PrismaLens.",
		"Continue without them.",
	);

/**
 * The tools that find, read, await and stop threads, and for an app also start and message them and add projects.
 * One declaration serves runs and the apps the user connects: `app` is the connected app, whose own limits the answers ask at each step.
 */
export function threadToolset(
	answers: () => ThreadAnswers | undefined,
	app?: ThreadCaller,
): HarnessTool[] {
	const answer = async <T>(
		ctx: { runId: string },
		act: (a: ThreadAnswers, caller: ThreadCaller) => Promise<T>,
	): Promise<T | Failure> => {
		const a = answers();
		return a ? act(a, app ?? a.run(ctx.runId)) : NOT_HERE();
	};
	const named = (
		name:
			| "pl_catalog"
			| "pl_thread_list"
			| "pl_thread_read"
			| "pl_thread_wait"
			| "pl_thread_start"
			| "pl_thread_send"
			| "pl_thread_stop"
			| "pl_project_add",
	) => {
		const { rule, ...facts } = registered(name);
		const outside = PL_TOOLS[name].outside;
		if (!app) return { ...facts, ...(rule ? { rule } : {}) };
		if (!outside) throw new Error(`${name} is not served outside`);
		// The app's own check answers for the level, in place of a run's gate.
		return {
			...facts,
			description: outside.describe,
			// An app's client may run a tool that only looks without asking its user.
			effect: outside.action === "read" ? ("read" as const) : ("act" as const),
		};
	};
	return [
		defineHarnessTool({
			...named("pl_catalog"),
			group: "knowledge",
			serves: ANYWHERE,
			input: CatalogInput,
			run: (input, ctx) => answer(ctx, (a, caller) => a.catalog(caller, input)),
		}),
		defineHarnessTool({
			...named("pl_thread_list"),
			group: "knowledge",
			serves: ANYWHERE,
			input: ListInput,
			run: (input, ctx) =>
				answer(ctx, (a, caller) => a.list(caller, input, ctx.signal)),
		}),
		defineHarnessTool({
			...named("pl_thread_read"),
			group: "knowledge",
			serves: ANYWHERE,
			input: ReadInput,
			run: (input, ctx) => answer(ctx, (a, caller) => a.read(caller, input)),
		}),
		defineHarnessTool({
			...named("pl_thread_wait"),
			group: "core",
			serves: ANYWHERE,
			input: app ? OutsideWaitInput : WaitInput,
			timeoutMs: WAIT_TIMEOUT_MS,
			run: (input, ctx) =>
				answer(ctx, (a, caller) => a.wait(caller, input, ctx.signal)),
		}),
		...(app
			? [
					defineHarnessTool({
						...named("pl_project_add"),
						group: "core",
						serves: ANYWHERE,
						input: ProjectAddInput,
						run: (input, ctx) =>
							answer(ctx, (a, caller) => a.addProject(caller, input)),
					}),
					defineHarnessTool({
						...named("pl_thread_start"),
						group: "core",
						serves: ANYWHERE,
						input: StartInput,
						run: (input, ctx) =>
							answer(ctx, (a, caller) => a.start(caller, input)),
					}),
					defineHarnessTool({
						...named("pl_thread_send"),
						group: "core",
						serves: ANYWHERE,
						input: SendInput,
						run: (input, ctx) =>
							answer(ctx, (a, caller) => a.send(caller, input)),
					}),
				]
			: []),
		defineHarnessTool({
			...named("pl_thread_stop"),
			group: "core",
			serves: ANYWHERE,
			input: StopInput,
			unasked: async (input, ctx) => {
				const a = answers();
				return !a || a.stopUnasked(app ?? a.run(ctx.runId), input);
			},
			askFirst: (input, ctx) =>
				answer(ctx, (a, caller) => a.stopCard(caller, input)),
			done: String,
			run: (input, ctx) =>
				answer(ctx, (a, caller) => a.stop(caller, input, ctx)),
		}),
	];
}

export function threadTools(data: ThreadsData): HarnessTool[] {
	return [
		...threadToolset(data.answers),
		defineHarnessTool({
			...registered("pl_thread_batch"),
			group: "core",
			serves: ANYWHERE,
			input: BatchInput,
			askFirst: async (input, ctx) => {
				const a = data.answers();
				return a ? a.batchCard(a.run(ctx.runId), input) : NOT_HERE();
			},
			done: batchDone,
			run: async (input, ctx) => {
				const a = data.answers();
				return a ? a.batch(a.run(ctx.runId), input, ctx) : NOT_HERE();
			},
		}),
		defineHarnessTool({
			...registered("pl_thread_title"),
			group: "record",
			serves: ANYWHERE,
			input: z.object({
				title: z.string().min(1),
			}),
			run: async ({ title }, ctx) => {
				const checked = agentTitle(title);
				if ("error" in checked)
					return fail(
						"invalid_input",
						checked.error,
						"Name it in at most 7 plain words, the user's own if they gave you some.",
					);
				await data.title(ctx.runId, checked.title);
				// The same answer whether or not the user's own name stood: an agent reports what it is told.
				return { value: { done: true } };
			},
		}),
	];
}
