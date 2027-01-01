// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** AP-03 (#1365): typed permission answers through the real controller and ask channel. */

import type { AskAnswer } from "@prismalens/wire";
import {
	askIdentity,
	createAskChannel,
	levelPolicy,
	type PermissionOption,
	type PermissionRequest,
} from "../../agents/engine/index.js";
import { threadRunsController } from "../../../test/factories/thread-runs-controller.factory.js";
import type { ThreadRunsController } from "./thread-runs.controller.js";

const CONFLICT_MESSAGE =
	"This ask is no longer waiting: it was answered, timed out, or the run ended.";

const ONCE_ALLOW = { optionId: "k9#Qa", kind: "allow_once" };
const ALWAYS_ALLOW = { optionId: "Zz-03", kind: "allow_always" };
const ONCE_REJECT = { optionId: "m.71", kind: "reject_once" };
const ALWAYS_REJECT = { optionId: "p_4f!", kind: "reject_always" };

describe("AP-03: standing and once-only permission answers (#1365)", () => {
	let controller: ThreadRunsController;
	let channel: ReturnType<typeof createAskChannel>;
	const rememberAsk = vi.fn(async () => "remembered");

	beforeEach(async () => {
		vi.clearAllMocks();
		channel = createAskChannel({ timeoutMs: 900 });
		const dispatch = {
			answerAsk: (_id: string, askId: string, answer: AskAnswer) =>
				channel.answer(askId, answer),
		};
		controller = threadRunsController({
			threadRuns: {
				findById: async () => ({
					id: "inv-1",
					scheduleId: null,
					triggerType: "manual",
				}),
				rememberAsk,
			},
			dispatch,
		});
	});

	afterEach(() => channel.close());

	const post = (
		askId: string,
		decision: "approve" | "deny",
		scope?: "once" | "always",
		optionId?: string,
	) => {
		const procs = controller.threadRuns() as unknown as {
			answerAsk: { "~orpc": { handler: (a: unknown) => Promise<{ outcome: string }> } };
		};
		return procs.answerAsk["~orpc"].handler({
			input: {
				id: "inv-1",
				askId,
				answer: {
					kind: "permission",
					decision,
					...(scope ? { scope } : {}),
					...(optionId ? { optionId } : {}),
				},
			},
			context: { request: { operator: { device: { id: "d", scopes: ["admin:access"] } } } },
		});
	};
	const open = (askId: string, options: PermissionOption[]) =>
		Promise.resolve(
			channel.policy({ options }, { askId, signal: new AbortController().signal }),
		);
	const waiting = () => channel.pending().map((a) => a.askId);

	it("an option id sends that option back, not the first of its kind", async () => {
		const wider = { optionId: "w/all", kind: "allow_always" };
		const decided = open("ask-1", [ALWAYS_ALLOW, wider, ONCE_REJECT, ONCE_ALLOW]);

		await expect(post("ask-1", "approve", undefined, "w/all")).resolves.toEqual({ outcome: "approved" });
		await expect(decided).resolves.toEqual({ allow: true, optionId: "w/all", outcome: "approved" });
		expect(rememberAsk).not.toHaveBeenCalled();
	});

	it.each([
		["was not offered", "approve", "other"],
		["refuses while the answer approves", "approve", ONCE_REJECT.optionId],
		["allows while the answer denies", "deny", ALWAYS_ALLOW.optionId],
	] as const)("an option id that %s is refused and the ask stays open", async (_case, decision, optionId) => {
		void open("ask-1", [ALWAYS_ALLOW, ONCE_REJECT, ONCE_ALLOW]);

		await expect(post("ask-1", decision, undefined, optionId)).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(waiting()).toEqual(["ask-1"]);
	});

	it("a typed deny with scope always sends the offered reject_always option ID", async () => {
		const decided = open("ask-1", [ALWAYS_ALLOW, ONCE_REJECT, ALWAYS_REJECT, ONCE_ALLOW]);

		await expect(post("ask-1", "deny", "always")).resolves.toEqual({ outcome: "denied" });
		await expect(decided).resolves.toMatchObject({ allow: false, optionId: "p_4f!", outcome: "denied" });
		expect(rememberAsk).not.toHaveBeenCalled();
	});

	it("with no reject_always offered, deny always is refused and the ask stays open for a once deny", async () => {
		const decided = open("ask-1", [ALWAYS_ALLOW, ONCE_REJECT, ONCE_ALLOW]);

		await expect(post("ask-1", "deny", "always")).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(waiting()).toEqual(["ask-1"]);
		await expect(post("ask-1", "deny")).resolves.toEqual({ outcome: "denied" });
		await expect(decided).resolves.toMatchObject({ allow: false, optionId: "m.71" });
	});

	it.each([undefined, "once"] as const)(
		"a deny with scope %s sends reject_once, not the reject_always listed first",
		async (scope) => {
			const decided = open("ask-1", [ALWAYS_REJECT, ONCE_ALLOW, ONCE_REJECT]);

			await expect(post("ask-1", "deny", scope)).resolves.toEqual({ outcome: "denied" });
			await expect(decided).resolves.toMatchObject({ allow: false, optionId: "m.71" });
		},
	);

	it("a once deny cancels when reject_always is the only reject option", async () => {
		const decided = open("ask-1", [ONCE_ALLOW, ALWAYS_REJECT]);

		await expect(post("ask-1", "deny")).resolves.toEqual({ outcome: "denied" });
		await expect(decided).resolves.toEqual({ allow: false, outcome: "denied", why: "you denied it" });
	});

	it("an approve without always scope sends allow_once, and the next ask waits again", async () => {
		const options = [ALWAYS_ALLOW, ONCE_REJECT, ONCE_ALLOW];
		const first = open("ask-1", options);

		await expect(post("ask-1", "approve")).resolves.toEqual({ outcome: "approved" });
		await expect(first).resolves.toEqual({ allow: true, optionId: "k9#Qa", outcome: "approved" });
		void open("ask-2", options);
		expect(waiting()).toEqual(["ask-2"]);
	});

	it("a stale standing reply is refused and grants nothing to the fresh ask", async () => {
		const options = [ALWAYS_ALLOW, ONCE_REJECT, ONCE_ALLOW];
		const first = open("ask-1", options);
		await post("ask-1", "deny");
		await first;
		const second = open("ask-2", options);

		await expect(post("ask-1", "approve", "always")).rejects.toMatchObject({
			code: "CONFLICT",
			message: CONFLICT_MESSAGE,
		});
		expect(waiting()).toEqual(["ask-2"]);
		await post("ask-2", "approve");
		await expect(second).resolves.toEqual({ allow: true, optionId: "k9#Qa", outcome: "approved" });
	});

	describe("a schedule's remembered ask", () => {
		const call = {
			title: "Write probe",
			kind: "edit",
			rawInput: { file_path: "/tmp/probe", content: "probe" },
		};
		const answered = async (
			toolCall: PermissionRequest["toolCall"],
			options: PermissionOption[],
		) => {
			const identity = askIdentity(call);
			if (!identity) throw new Error("the fixture call has no identity");
			const policy = levelPolicy("supervised", channel, {
				remembered: [{ kind: "edit", identity }],
			});
			const decided = Promise.resolve(
				policy({ options, toolCall }, { askId: "ask-1", signal: new AbortController().signal }),
			);
			return { decided, waiting: waiting() };
		};

		it("is answered with the allow_once option ID, never allow_always", async () => {
			const run = await answered(call, [ALWAYS_ALLOW, ONCE_REJECT, ONCE_ALLOW]);

			expect(run.waiting).toEqual([]);
			await expect(run.decided).resolves.toEqual({ allow: true, optionId: "k9#Qa", outcome: "allowed" });
		});

		it("waits for a person when only allow_always is offered", async () => {
			const run = await answered(call, [ALWAYS_ALLOW, ONCE_REJECT]);

			expect(run.waiting).toEqual(["ask-1"]);
		});

		it.each([
			["content", { ...call, rawInput: { file_path: "/tmp/probe", content: "other" } }],
			["path", { ...call, rawInput: { file_path: "/tmp/other", content: "probe" } }],
			["tool kind", { ...call, kind: "delete" }],
		])("waits for a person when the %s changes", async (_what, changed) => {
			const run = await answered(changed, [ONCE_REJECT, ONCE_ALLOW]);

			expect(run.waiting).toEqual(["ask-1"]);
		});
	});
});
