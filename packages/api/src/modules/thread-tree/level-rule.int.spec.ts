// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Merging, opening a pull request (which pushes) and undoing a turn, called as an agent calls them:
 * over the run's MCP address, through the real gateway, approval and asks services and a real
 * database. Only git, the git host and the run itself are stand-ins.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { AccessLevel } from "@prismalens/config/harness";
import type { AskAction, AskAnswer, PendingAsk } from "@prismalens/contracts";
import { levelPolicy } from "@prismalens/engine";
import { resultValue } from "@prismalens/integrations/harness";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskAnswerer } from "../asks/asks.contract.js";

vi.setConfig({ testTimeout: 10_000 });

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-level-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { AsksService } = await import("../asks/asks.service.js");
const { GatewayService } = await import("../gateway/gateway.service.js");
const { PendingActionsService } = await import("./pending-actions.service.js");
const { ThreadTreeService } = await import("./thread-tree.service.js");
const { TreeGateway } = await import("./tree-gateway.service.js");
const { TreeIo } = await import("./tree-io.service.js");
const { TreeSettings } = await import("./tree-settings.service.js");
const { ProposalsService } = await import("./proposals.service.js");
const { InvestigationsController } = await import("../investigations/investigations.controller.js");
const { InvestigationsService } = await import("../investigations/investigations.service.js");
const { tryExclusive } = await import("../threads/thread-gate.js");

const SERVER = "prismalens-abcdefgh23";
const HEAD = "a".repeat(40);
const HOST: AskAnswerer = { host: true, via: "session" };
const PHONE: AskAnswerer = { host: false, via: "device" };

const MERGE = {
	prId: "22222222-2222-4222-8222-222222222222",
	headSha: HEAD,
	baseRef: "main",
	account: "alice",
	method: "squash",
	action: "merge",
	confirmKey: "11111111-1111-4111-8111-111111111111",
};
const OPEN = { title: "Fix the pool", body: "", base: "main", head: "feat", labels: [] };

const WHERE = { host: "github", repository: "acme/shop", head: "feat", base: "main" } as const;
const REQUEST = { ...WHERE, number: 7, url: "https://github.com/acme/shop/pull/7", title: "Fix the pool" } as const;
const FACTS: Record<string, AskAction> = {
	merge: { kind: "merge", ...REQUEST, method: "squash" },
	enable: { kind: "auto_merge_on", ...REQUEST, method: "squash" },
	open: { kind: "open_pr", ...WHERE, title: "Fix the pool", commits: 4 },
	undo: { kind: "undo_turn", turn: 2, changes: { total: 1, additions: 3, deletions: 1, files: [{ path: "a.ts", additions: 3, deletions: 1 }] } },
};

/** What reached git or the host: one line per action that really ran. */
const ran: [string, ...unknown[]][] = [];
/** The branch's newest commit, as git would say now. */
let tip = HEAD;

const watches = {
	supportsPr: async () => true,
	toOpen: vi.fn(async (_id: string, input: { head: string }) =>
		input.head === "gone"
			? ({ error: "invalid_input", message: "The checked-out branch changed. Review it again.", next: "Correct the problem and retry." } as const)
			: ({ pins: { commit: tip, destination: "github.com/acme/shop" }, action: FACTS.open }),
	),
	createPr: vi.fn(async (_id: string, input: unknown, _signal: AbortSignal, approved?: { commit: string; destination: string }) => {
		if (approved && approved.commit !== tip)
			return { error: true, message: "The branch changed after the user was asked." };
		ran.push(["open", input]);
		return { message: "Opened https://github.com/acme/shop/pull/7", url: "https://github.com/acme/shop/pull/7" };
	}),
	toFinish: vi.fn(async (_id: string, input: { action: string }) => ({ action: FACTS[input.action] })),
	finish: vi.fn(async (_id: string, input: unknown) => {
		ran.push(["finish", input]);
		return { value: { state: "confirmed" } };
	}),
	toUndo: vi.fn(async (_id: string, turn?: number) => ({ turn: turn ?? 3, action: FACTS.undo })),
	undoTurn: vi.fn(async (_id: string, turn: number) => {
		ran.push(["undo", turn]);
		return { value: { turn, message: "Undid 1 file from turn 3." } };
	}),
};
// Where the undo went before it was gated, so this spec also describes that code.
vi.mock("../investigations/turn-revert.js", () => ({
	queueRevert: async (_id: string, turn?: number) => {
		ran.push(["undo", turn]);
		return { value: { turn, message: "queued, runs when this turn ends" } };
	},
}));

const ACTIONS = [
	{
		does: "merge a pull request",
		tool: "pl_pr_finish",
		args: MERGE,
		ran: ["finish", MERGE],
		input: MERGE,
		title: "Merge PR #7",
		doing: "merging PR #7",
		action: FACTS.merge,
	},
	{
		does: "turn on auto-merge",
		tool: "pl_pr_finish",
		args: { ...MERGE, action: "enable" },
		ran: ["finish", { ...MERGE, action: "enable" }],
		input: { ...MERGE, action: "enable" },
		title: "Turn on auto-merge for PR #7",
		doing: "turning on auto-merge for PR #7",
		action: FACTS.enable,
	},
	{
		does: "push and open a pull request",
		tool: "pl_pr_create",
		args: { title: "Fix the pool", base: "main", head: "feat" },
		ran: ["open", OPEN],
		input: OPEN,
		title: "Open PR: Fix the pool",
		doing: "opening PR: Fix the pool",
		action: FACTS.open,
	},
	{
		does: "undo a turn",
		tool: "pl_turn_revert",
		args: { turn: 3 },
		ran: ["undo", 3],
		input: { turn: 3 },
		title: "Undo turn 2",
		doing: "undoing turn 2",
		action: FACTS.undo,
	},
] as const;
/** A call reaches the gateway through the agent's own prompt or straight: the thread's level decides both. */
const AGENTS = [
	{ agent: "claude-code", prompted: true },
	{ agent: "claude-code", prompted: false },
	{ agent: "opencode", prompted: false },
] as const;
const ASKING: readonly AccessLevel[] = ["supervised", "auto-edits", "auto"];

/** The app's modules as the gateway looks them up: only the pull request and undo actions are here. */
const modules = {
	get: (token: symbol) => {
		if (token.description !== "THREAD_WATCHES") throw new Error("absent");
		return watches;
	},
};

let prisma: InstanceType<typeof PrismaService>;
let gateway: InstanceType<typeof GatewayService>;
let actions: InstanceType<typeof PendingActionsService>;
let asks: InstanceType<typeof AsksService>;
let settings: InstanceType<typeof TreeSettings>;
let tree: InstanceType<typeof ThreadTreeService>;
let boot: () => Promise<void>;
/** Runs that hear a Stop: 1 while the turn is held here, 0 when nothing holds it. */
let holders = 1;
/** Outcomes that reached the agent as messages. */
const heard: string[] = [];
/** What each outcome says was decided, for the thread's own line about it. */
const about: (string | undefined)[] = [];

/** The Stop button's own route. */
let stop: (id: string) => Promise<void>;

/** Everything PrismaLens keeps in memory, made again over the same database: a restart. */
function start() {
	const dispatch = {
		onBoot: (hook: () => Promise<void>) => {
			boot = hook;
		},
		addPromptNote: () => {},
		requestCancel: async () => holders,
		cancelOrphanedRun: async () => {},
		holdLine: async () => {},
		restoreFollowUp: async () => false,
		sendMessage: (_id: string, { text, origin }: { text: string; origin: { about?: string } }) => {
			heard.push(text);
			about.push(origin.about);
			return "queued";
		},
	};
	const investigations = {
		lastEventSeq: async () => 0,
		appendEvents: async () => ({ inserted: 1, duplicates: 0 }),
		allEvents: async () => [],
		onEventsAppended: () => {},
	};
	const bus = { publish: async () => {} };
	settings = new TreeSettings(prisma);
	asks = new AsksService(prisma, dispatch as never, investigations as never, bus as never);
	const io = new TreeIo(prisma, dispatch as never, investigations as never, { isActive: () => false, emit: () => {} } as never);
	actions = new PendingActionsService(prisma, settings, io, asks);
	tree = new ThreadTreeService(prisma, {} as never, dispatch as never, investigations as never, settings, actions, io);
	const http = {
		httpAdapter: { getHttpServer: () => ({ address: () => ({ address: "127.0.0.1", family: "IPv4", port: 3001 }) }) },
	};
	gateway = new GatewayService(prisma, http as never, modules as never);
	const proposals = new ProposalsService(prisma, io, settings, {} as never, {} as never);
	new TreeGateway(gateway, tree, actions, proposals, settings).onModuleInit();
	const controller = new InvestigationsController(new InvestigationsService(prisma, {} as never), dispatch as never, ...([] as unknown as [never, never, never, never, never, never, never]));
	stop = async (id) => {
		const { cancel } = controller.investigations() as unknown as Record<string, { "~orpc": { handler: (call: unknown) => Promise<unknown> } }>;
		await cancel?.["~orpc"].handler({ input: { id }, context: { request: { operator: { device: { id: "dev", scopes: ["investigate:operate"] } } } } });
	};
}

async function thread(accessLevel: string | null) {
	return (await prisma.investigation.create({ data: { status: "running", kind: "chat", title: "Fix the pool", accessLevel } })).id;
}

const REPOS = [{ name: "shop", dir: "C:/work/shop" }] as never;

/** A run of `agent` on the thread, calling PrismaLens's tools as that agent does. */
async function run(
	id: string,
	{ agent, prompted, attended = true, waitForAsks, level = "supervised" }: { agent: string; prompted: boolean; attended?: boolean; waitForAsks?: boolean; level?: AccessLevel },
) {
	const lease = await gateway.lease(id, SERVER, agent, undefined, { subject: "project", attended, waitForAsks, agent, dock: false }, null, REPOS);
	if (!lease) throw new Error("no lease");
	/** The agent's own approval cards, each answered Allow. */
	const own: string[] = [];
	const policy = levelPolicy(
		level,
		{
			policy: (req) => {
				own.push(req.toolCall?.title ?? "");
				return { allow: true, optionId: "allow", outcome: "approved" };
			},
		},
		{ unattended: !attended, gateway: { ...lease, connected: () => true } },
	);
	const rpc = async (tool: string, args: unknown) => {
		const res = await gateway.serve(
			id,
			new Request(`http://gateway/api/mcp/runs/${id}`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"mcp-protocol-version": "2025-06-18",
					authorization: `Bearer ${lease.token}`,
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
			}),
		);
		const text = await res.text();
		const json = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))?.slice(6);
		return JSON.parse(json ?? "null") as {
			error?: { message: string };
			result?: { isError?: boolean; content: { text: string }[] };
		};
	};
	const call = async (tool: string, args: unknown) => {
		if (prompted && level !== "full-access") {
			const answer = await policy(
				{
					options: [
						{ optionId: "allow", kind: "allow_once" },
						{ optionId: "deny", kind: "reject_once" },
					],
					toolCall: { title: `mcp__${SERVER}__${tool}`, rawInput: args, _meta: { claudeCode: { mcpServer: { name: SERVER } } } },
				},
				{ askId: randomUUID(), signal: new AbortController().signal },
			);
			if (!answer.allow) return { refusedByAgent: answer.why };
		}
		const out = await rpc(tool, args);
		if (out.error) return { protocolError: out.error.message };
		return { isError: out.result?.isError === true, body: resultValue(out.result?.content[0]?.text ?? "null") as Record<string, unknown> };
	};
	return { own, call };
}

const cards = (id: string): Promise<PendingAsk[]> => asks.pending(id);
async function answer(id: string, decision: "approve" | "deny", by = HOST, more: Partial<Extract<AskAnswer, { kind: "permission" }>> = {}) {
	const [card] = await cards(id);
	if (!card) throw new Error("no card to answer");
	await asks.answer(id, card.askId, { kind: "permission", decision, ...more }, by);
	await vi.waitFor(async () => {
		const row = await prisma.pendingAction.findFirstOrThrow({ where: { askId: card.askId } });
		expect(row.deliveredAt).not.toBeNull();
	});
}

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("@prismalens/database/migrator");
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
});
afterAll(async () => {
	await prisma?.$disconnect();
	rmSync(env.root, { recursive: true, force: true });
});
beforeEach(async () => {
	for (const m of ["pendingAction", "toolAsk", "treeAllowance", "investigationEvent", "setting"] as const)
		await (prisma[m] as unknown as { deleteMany: () => Promise<unknown> }).deleteMany();
	await prisma.investigation.deleteMany();
	ran.length = 0;
	heard.length = 0;
	about.length = 0;
	tip = HEAD;
	holders = 1;
	vi.clearAllMocks();
	start();
});

describe.each(AGENTS)("$agent, through its own prompt: $prompted", ({ agent, prompted }) => {
	describe.each(ACTIONS)("to $does", (action) => {
		it.each(ASKING)("at %s: one card, nothing runs before the answer, and Allow runs it once", async (level) => {
			const id = await thread(level);
			const { own, call } = await run(id, { agent, prompted, level });

			const out = await call(action.tool, action.args);

			expect(ran).toEqual([]);
			expect(out).toMatchObject({ isError: false, body: { status: "pending_approval" } });
			const open = await cards(id);
			expect([...own, ...open.map((c) => c.title)]).toEqual([action.title]);
			expect(open[0]).toMatchObject({ kind: "permission", source: { kind: "tool", tool: action.tool } });
			// The whole of it: the call as the agent made it, and no commit or account of ours.
			expect(open[0]).not.toHaveProperty("detail");
			const { input, ...permission } = open[0]?.permission ?? {};
			expect(JSON.parse(input ?? "null")).toEqual(action.input);
			expect(permission).toEqual({
					toolKind: "act",
					action: action.action,
					why: { supervised: "level", "auto-edits": "not_an_edit", auto: "auto_passed_on" }[level as "auto"],
					options: [
						{ optionId: "allow", name: "Allow once", kind: "allow_once" },
						{ optionId: "deny", name: "Deny", kind: "reject_once" },
					],
			});

			await answer(id, "approve");

			expect(ran).toEqual([action.ran]);
			expect(heard).toHaveLength(1);
			expect(heard[0]).toContain(`Your ${action.tool} call was approved:`);
			expect(about).toEqual([action.doing]);
			expect(await cards(id)).toEqual([]);
		});

		it("at Full access: runs in the call, with no card", async () => {
			const id = await thread("full-access");
			const { own, call } = await run(id, { agent, prompted, level: "full-access" });

			const out = await call(action.tool, action.args);

			expect(out).toMatchObject({ isError: false });
			expect(ran).toEqual([action.ran]);
			expect([...own, ...(await cards(id))]).toEqual([]);
		});

		it("Deny: nothing runs, and the agent is told", async () => {
			const id = await thread("supervised");
			const { call } = await run(id, { agent, prompted });
			await call(action.tool, action.args);

			await answer(id, "deny", HOST, { reason: "Not today" });

			expect(ran).toEqual([]);
			expect(heard).toEqual([`[PrismaLens] Your ${action.tool} call was denied by the user: Not today Do not ask again for the same thing.`]);
			expect(about).toEqual([action.doing]);
		});
	});

	it.each(ASKING)("unwatched at %s: opening a pull request is refused at once, with no card", async (level) => {
		const id = await thread(level);
		const { own, call } = await run(id, { agent, prompted, level, attended: false });

		const out = await call("pl_pr_create", OPEN);

		expect(out).toEqual({
			isError: true,
			body: {
				error: "disabled",
				message: "Create a pull request needs the user's approval at this thread's permission level, and nobody is watching this run.",
				next: "Leave it undone and say so in your answer.",
			},
		});
		expect(ran).toEqual([]);
		expect([...own, ...(await cards(id))]).toEqual([]);
	});

	it("unwatched at Full access: opening a pull request runs, as the level says", async () => {
		const id = await thread("full-access");
		const { call } = await run(id, { agent, prompted, level: "full-access", attended: false });
		await call("pl_pr_create", OPEN);
		expect(ran).toEqual([["open", OPEN]]);
	});

	it.each([
		["pl_pr_finish", MERGE],
		["pl_turn_revert", { turn: 3 }],
	])("unwatched at Full access: %s is not one of the run's tools", async (tool, args) => {
		const id = await thread("full-access");
		const { call } = await run(id, { agent, prompted, level: "full-access", attended: false });
		expect(await call(tool, args)).toEqual({ protocolError: expect.stringContaining(`Unknown tool: ${tool}`) });
		expect(ran).toEqual([]);
	});
});

describe("what decides is the thread's stored level", () => {
	const direct = { agent: "opencode", prompted: false };

	it.each([[null], ["yolo"]])("a stored level of %s asks", async (stored) => {
		const id = await thread(stored);
		const { call } = await run(id, direct);
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ body: { status: "pending_approval" } });
		expect(ran).toEqual([]);
	});

	it.each(ACTIONS)("a scheduled run set to wait for the person asks to $does at Full access too", async (action) => {
		const id = await thread("full-access");
		const { call } = await run(id, { ...direct, level: "full-access", waitForAsks: true });
		expect(await call(action.tool, action.args)).toMatchObject({ body: { status: "pending_approval" } });
		expect((await cards(id)).map((c) => c.permission?.why)).toEqual(["wait_for_me"]);
		expect(ran).toEqual([]);
	});

	it("neither agents being allowed to start threads nor an allowance on them lets it through", async () => {
		await settings.set({ agentsStartThreads: "allow", children: 4, perTree: 10, turnsPerDay: 200 });
		const id = await thread("supervised");
		await prisma.treeAllowance.create({ data: { rootId: id, grantedBy: "host" } });
		const { call } = await run(id, direct);
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ body: { status: "pending_approval" } });
		expect(ran).toEqual([]);
	});

	it("an answer meant for started threads allows this call only", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await answer(id, "approve", HOST, { scope: "tree" });
		expect(ran).toEqual([["finish", MERGE]]);
		expect(await prisma.treeAllowance.count()).toBe(0);
	});

	it("a level the person changes while the agent works counts from the next call", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		expect(ran).toEqual([]);
		await prisma.investigation.update({ where: { id }, data: { accessLevel: "full-access" } });
		await call("pl_turn_revert", { turn: 3 });
		expect(ran).toEqual([["undo", 3]]);
	});

	it("a thread that is gone runs nothing", async () => {
		const id = await thread("full-access");
		const { call } = await run(id, direct);
		await prisma.investigation.delete({ where: { id } });
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ isError: true, body: { error: "run_ended" } });
		expect(ran).toEqual([]);
	});

	it("a level that can't be read runs nothing and opens no card", async () => {
		const id = await thread("full-access");
		const { call } = await run(id, direct);
		const read = vi.spyOn(prisma.investigation, "findUnique").mockRejectedValueOnce(new Error("disk I/O error"));
		const out = await call("pl_pr_finish", MERGE);
		read.mockRestore();
		expect(out).toMatchObject({ isError: true, body: { error: "internal" } });
		expect(ran).toEqual([]);
		expect(await cards(id)).toEqual([]);
	});
});

describe("the card", () => {
	const direct = { agent: "opencode", prompted: false };

	it("can be answered from a paired phone, as the agent's own approvals can", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		expect((await cards(id))[0]?.requiresHost).toBe(false);
		await answer(id, "approve", PHONE);
		expect(ran).toEqual([["finish", MERGE]]);
	});

	it("opens once when the agent repeats the call while it waits", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		const [a, b] = await Promise.all([call("pl_pr_create", OPEN), call("pl_pr_create", OPEN)]);
		const c = await call("pl_pr_create", OPEN);
		expect(await cards(id)).toHaveLength(1);
		expect([b, c]).toEqual([a, a]);
	});

	it("stays the same card when only a fact on it changed, such as a check that finished", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		const checks = (running: number) => ({ total: 2, failed: 0, running, passed: 2 - running, failing: [] });
		watches.toFinish.mockResolvedValueOnce({ action: { ...FACTS.merge, checks: checks(1) } as AskAction });
		const first = await call("pl_pr_finish", MERGE);
		const [card] = await cards(id);
		watches.toFinish.mockResolvedValueOnce({ action: { ...FACTS.merge, checks: checks(0) } as AskAction });
		expect(await call("pl_pr_finish", MERGE)).toEqual(first);
		expect((await cards(id)).map((c) => c.askId)).toEqual([card?.askId]);
	});

	it("is replaced when the branch has a newer commit, and Allow opens that one", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_create", OPEN);
		const [old] = await cards(id);
		tip = "b".repeat(40);
		await call("pl_pr_create", OPEN);
		const open = await cards(id);
		expect(open).toHaveLength(1);
		expect(open[0]?.askId).not.toBe(old?.askId);
		await answer(id, "approve");
		expect(ran).toEqual([["open", OPEN]]);
	});

	it("allows only the commit it named: a newer one is not pushed", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_create", OPEN);
		tip = "b".repeat(40);
		await answer(id, "approve");
		expect(ran).toEqual([]);
		expect(heard).toEqual([
			"[PrismaLens] Your pl_pr_create call was approved but did not run: The branch changed after the user was asked. Next: Correct the problem and retry.",
		]);
	});

	it("is not opened for a call that can't work, and the agent hears why", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		expect(await call("pl_pr_create", { ...OPEN, head: "gone" })).toEqual({
			isError: true,
			body: { error: "invalid_input", message: "The checked-out branch changed. Review it again.", next: "Correct the problem and retry." },
		});
		expect(await cards(id)).toEqual([]);
	});

	it("a second call after a denial opens a new card", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await answer(id, "deny");
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ body: { status: "pending_approval" } });
		expect(await cards(id)).toHaveLength(1);
	});

	it("stopping the thread closes it, and nothing runs", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		const [card] = await cards(id);
		await stop(id);
		await tree.tick();
		expect(await cards(id)).toEqual([]);
		await expect(asks.answer(id, card?.askId ?? "", { kind: "permission", decision: "approve" }, HOST)).rejects.toThrow("This ask is no longer waiting.");
		expect(ran).toEqual([]);
	});

	it.each([
		["is still ending its turn", {}],
		["has ended that turn", { status: "completed", stopRequestedAt: null, lastTurnOutcome: "stopped" }],
		["was cancelled", { status: "cancelled", stopRequestedAt: null }],
	])("an Allow given before the card closes runs nothing when the stopped thread %s", async (_how, state) => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await stop(id);
		await prisma.investigation.update({ where: { id }, data: state });
		await answer(id, "approve");
		expect(ran).toEqual([]);
		expect(heard).toEqual([]);
		expect((await prisma.pendingAction.findFirstOrThrow()).state).toBe("cancelled");
	});

	it("an Allow given after the turn ended on its own still runs", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await prisma.investigation.update({ where: { id }, data: { status: "completed", lastTurnOutcome: "answered" } });
		await answer(id, "approve");
		expect(ran).toEqual([["finish", MERGE]]);
	});

	it("a call whose card could not open gets one when it is made again", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		vi.spyOn(asks, "open").mockRejectedValueOnce(new Error("disk I/O error"));
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ isError: true });
		expect(await cards(id)).toEqual([]);
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ body: { status: "pending_approval" } });
		await answer(id, "approve");
		expect(ran).toEqual([["finish", MERGE]]);
	});

	it.each(["the same call", "a restart"])("a call cut off before its card was kept no longer waits after %s", async (then) => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		const [cut] = await cards(id);
		await prisma.toolAsk.deleteMany();
		const row = await prisma.pendingAction.findFirstOrThrow();
		await prisma.pendingAction.update({ where: { id: row.id }, data: { askId: null } });
		if (then === "a restart") {
			start();
			await actions.resume();
		} else await call("pl_pr_finish", MERGE);
		const after = await prisma.pendingAction.findUniqueOrThrow({ where: { id: row.id } });
		expect(after.state).toBe(then === "a restart" ? "expired" : "cancelled");
		const open = await cards(id);
		expect(open.map((c) => c.title)).toEqual(then === "a restart" ? [] : ["Merge PR #7"]);
		expect(open.map((c) => c.askId)).not.toContain(cut?.askId);
	});

	it("nothing rewinds or undoes the thread while an allowed merge runs, and an undo takes that hold itself", async () => {
		const held: boolean[] = [];
		const free = (id: string) => {
			const release = tryExclusive(id);
			release?.();
			held.push(!release);
		};
		watches.finish.mockImplementationOnce(async (id) => {
			free(id);
			return { value: { state: "confirmed" } };
		});
		watches.undoTurn.mockImplementationOnce(async (id, turn) => {
			free(id);
			return { value: { turn, message: "Undid 1 file from turn 3." } };
		});
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await answer(id, "approve");
		await call("pl_turn_revert", { turn: 3 });
		await answer(id, "approve");
		expect(held).toEqual([true, false]);
	});

	it.each([
		[{ state: "confirmed" }, "the host confirmed it."],
		[{ state: "confirmed", stateOnly: true }, "the host shows it done, but not that this call did it or how. Check there if that matters."],
		[{ state: "uncertain" }, "the host has not confirmed it. Check the result there before trying again."],
	])("a merge that ends %j is told as it is", async (value, says) => {
		watches.finish.mockResolvedValueOnce({ value } as never);
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await answer(id, "approve");
		expect(heard).toEqual([`[PrismaLens] Your pl_pr_finish call was approved: ${says}`]);
	});

	it("a restart closes an unanswered one, and nothing runs", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		start();
		await boot();
		await actions.resume();
		expect(await cards(id)).toEqual([]);
		expect(ran).toEqual([]);
		expect((await prisma.pendingAction.findFirstOrThrow()).state).toBe("expired");
	});

	it("an allowed call cut off by a restart runs once at boot", async () => {
		const id = await thread("supervised");
		const { call } = await run(id, direct);
		await call("pl_pr_finish", MERGE);
		await prisma.pendingAction.updateMany({ data: { state: "approved", decidedAt: new Date() } });
		start();
		await actions.resume();
		await actions.resume();
		expect(ran).toEqual([["finish", MERGE]]);
	});
});

describe("without PrismaLens's approvals", () => {
	it.each(ASKING)("nothing that needs one runs at %s", async (level) => {
		const bare = new GatewayService(
			prisma,
			{ httpAdapter: { getHttpServer: () => ({ address: () => ({ address: "127.0.0.1", family: "IPv4", port: 3001 }) }) } } as never,
			modules as never,
		);
		gateway = bare;
		const id = await thread(level);
		const { call } = await run(id, { agent: "opencode", prompted: false, level });
		expect(await call("pl_pr_finish", MERGE)).toMatchObject({ isError: true, body: { error: "disabled" } });
		expect(ran).toEqual([]);
	});
});
