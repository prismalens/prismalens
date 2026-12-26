// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** AP-03 (#1365): typed permission answers through the real controller and ask channel. */

import { Test, type TestingModule } from "@nestjs/testing";
import type { AskAnswer } from "@prismalens/contracts";
import {
	askIdentity,
	createAskChannel,
	levelPolicy,
	type PermissionOption,
	type PermissionRequest,
} from "@prismalens/engine";
import { composerStubs, telemetryStub } from "../../../test/factories/index.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { TelemetryService } from "../../core/telemetry/telemetry.service.js";
import { MutationThrottleGuard } from "../../core/throttle/mutation-throttle.guard.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { AllowancesService } from "../asks/allowances.service.js";
import { AsksService } from "../asks/asks.service.js";
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { AttachmentsService } from "./attachments.service.js";
import { InvestigationsController } from "./investigations.controller.js";
import { InvestigationsService } from "./investigations.service.js";

const CONFLICT_MESSAGE =
	"This ask is no longer waiting: it was answered, timed out, or the run ended.";

const ONCE_ALLOW = { optionId: "k9#Qa", kind: "allow_once" };
const ALWAYS_ALLOW = { optionId: "Zz-03", kind: "allow_always" };
const ONCE_REJECT = { optionId: "m.71", kind: "reject_once" };
const ALWAYS_REJECT = { optionId: "p_4f!", kind: "reject_always" };

describe("AP-03: standing and once-only permission answers (#1365)", () => {
	let controller: InvestigationsController;
	let channel: ReturnType<typeof createAskChannel>;
	const rememberAsk = vi.fn(async () => "remembered");

	beforeEach(async () => {
		vi.clearAllMocks();
		channel = createAskChannel({ timeoutMs: 900 });
		const dispatch = {
			answerAsk: (_id: string, askId: string, answer: AskAnswer) =>
				channel.answer(askId, answer),
		};
		const module: TestingModule = await Test.createTestingModule({
			controllers: [InvestigationsController],
			providers: [
				...composerStubs(dispatch),
				{
					provide: InvestigationsService,
					useValue: {
						findById: async () => ({ id: "inv-1", scheduleId: null, triggerType: "manual" }),
						rememberAsk,
					},
				},
				{ provide: DispatchService, useValue: dispatch },
				{ provide: TelemetryService, useValue: telemetryStub() },
				{ provide: AttachmentsService, useValue: { forJob: async () => [] } },
				{ provide: HarnessService, useValue: { launchProbe: () => ({}) } },
				{ provide: SessionLifecycleService, useValue: { sessionOf: async () => undefined } },
			],
		})
			.overrideGuard(MutationThrottleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		controller = module.get(InvestigationsController);
	});

	afterEach(() => channel.close());

	const post = (askId: string, decision: "approve" | "deny", scope?: "once" | "always") => {
		const procs = controller.investigations() as unknown as {
			answerAsk: { "~orpc": { handler: (a: unknown) => Promise<{ outcome: string }> } };
		};
		return procs.answerAsk["~orpc"].handler({
			input: {
				id: "inv-1",
				askId,
				answer: { kind: "permission", decision, ...(scope ? { scope } : {}) },
			},
			context: { request: { operator: { device: { id: "d", scopes: ["admin:access"] } } } },
		});
	};
	const open = (askId: string, options: PermissionOption[]) =>
		Promise.resolve(
			channel.policy({ options }, { askId, signal: new AbortController().signal }),
		);
	const waiting = () => channel.pending().map((a) => a.askId);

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
				waitForAsks: true,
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

describe("what an Always allow answers with", () => {
	const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
	const allow = { kind: "command" as const, rule: "pnpm test", label: "pnpm test" };
	const held = { kind: "command", label: "pnpm test" };
	const options = [ONCE_ALLOW, ONCE_REJECT];
	let controller: InvestigationsController;
	let allowances: AllowancesService;
	let row: string | null;
	let repositoryId: string | null;
	let asked: { threadId: string; permission: object };
	let delivered: boolean;

	beforeEach(async () => {
		row = null;
		repositoryId = "repo-1";
		asked = { threadId: "inv-1", permission: { allow, options } };
		delivered = true;
		const dispatch = {
			answerAsk: (_id: string, _askId: string, answer: AskAnswer) =>
				delivered && answer.kind === "permission"
					? { outcome: answer.decision === "approve" ? "approved" : "denied" }
					: null,
		};
		const prisma = {
			investigation: { findUnique: async () => ({ repositoryId }), findMany: async () => [] },
			repository: { findMany: async () => [] },
			setting: {
				findUnique: async () => (row === null ? null : { value: row }),
				upsert: async ({ update }: { update: { value: string } }) => {
					row = update.value;
				},
			},
		};
		const module: TestingModule = await Test.createTestingModule({
			controllers: [InvestigationsController],
			providers: [
				...composerStubs(dispatch),
				AllowancesService,
				{ provide: PrismaService, useValue: prisma },
				{
					provide: InvestigationsService,
					useValue: {
						findById: async () => ({ id: "inv-1", scheduleId: null, triggerType: "manual" }),
					},
				},
				{ provide: DispatchService, useValue: dispatch },
				{ provide: TelemetryService, useValue: telemetryStub() },
				{ provide: AttachmentsService, useValue: { forJob: async () => [] } },
				{ provide: HarnessService, useValue: { launchProbe: () => ({}) } },
				{ provide: SessionLifecycleService, useValue: { sessionOf: async () => undefined } },
			],
		})
			.overrideGuard(MutationThrottleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		controller = module.get(InvestigationsController);
		allowances = module.get(AllowancesService);
		vi.spyOn(module.get(AsksService), "get").mockImplementation(
			async () => ({ ask: asked, closed: null }) as never,
		);
	});

	const post = (decision: "approve" | "deny", scope: "once" | "always") => {
		const procs = controller.investigations() as unknown as {
			answerAsk: {
				"~orpc": {
					handler: (a: unknown) => Promise<{ outcome: string; standing?: { id: string | null } }>;
				};
			};
		};
		return procs.answerAsk["~orpc"].handler({
			input: { id: "inv-1", askId: "ask-1", answer: { kind: "permission", decision, scope } },
			context: { request: { operator: { device: { id: "d", scopes: ["admin:access"] } } } },
		});
	};
	const rules = () => (row === null ? [] : (JSON.parse(row) as { id: string }[]).map((r) => r.id));

	it.each([
		["project", "repo-1"],
		["thread", null],
	])("names the rule it now holds, its id and its %s", async (place, repository) => {
		repositoryId = repository;
		const result = await post("approve", "always");
		expect(result).toEqual({
			outcome: "approved",
			standing: { ...held, place, id: expect.stringMatching(UUID) },
		});
		expect(rules()).toEqual([result.standing?.id]);
	});

	it("gives no id for a rule it already held, and a new one once that rule is removed", async () => {
		const first = await post("approve", "always");
		await expect(post("approve", "always")).resolves.toEqual({
			outcome: "approved",
			standing: { ...held, place: "project", id: null },
		});
		expect(rules()).toEqual([first.standing?.id]);
		await allowances.remove(first.standing?.id as string);
		expect(rules()).toEqual([]);
		const again = await post("approve", "always");
		expect(again.standing?.id).toMatch(UUID);
		expect(again.standing?.id).not.toBe(first.standing?.id);
	});

	it.each([
		["a once-only approve", "approve", "once", "approved"],
		["a once-only deny", "deny", "once", "denied"],
	] as const)("says nothing stands after %s", async (_name, decision, scope, outcome) => {
		await expect(post(decision, scope)).resolves.toEqual({ outcome });
		expect(rules()).toEqual([]);
	});

	it.each([
		["an ask with no rule PrismaLens can name", { threadId: "inv-1", permission: { options } }],
		["another thread's ask", { threadId: "inv-2", permission: { allow, options } }],
	])("says nothing stands for an always on %s", async (_name, ask) => {
		asked = ask;
		await expect(post("approve", "always")).resolves.toEqual({ outcome: "approved" });
		expect(rules()).toEqual([]);
	});

	it("keeps no rule when the answer finds the ask gone", async () => {
		delivered = false;
		await expect(post("approve", "always")).rejects.toMatchObject({
			code: "CONFLICT",
			message: CONFLICT_MESSAGE,
		});
		expect(row).toBe("[]");
	});
});
