// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { fail, isFailure } from "../../integrations/harness/index.js";
import { describe, expect, it, vi } from "vitest";
import type { TreePort } from "../../transport/gateway/gateway.service.js";
import { TreeGateway } from "./tree-gateway.service.js";

function bound(opts: { root?: string | null } = {}) {
	let port: TreePort | undefined;
	const gateway = { tools: [], bindTree: (p: TreePort) => (port = p) };
	const tree = {
		links: vi.fn(async () => (opts.root === null ? null : { chainId: opts.root ?? "root" })),
		send: vi.fn(async () => ({ value: "sent" })),
		startRefusal: vi.fn(async (): Promise<unknown> => null),
		bindRewind: vi.fn(async (): Promise<unknown> => ({ messageId: "m1", card: "Folds 1 turn." })),
	};
	const actions = {
		run: vi.fn(async () => ({ value: "ran" })),
		recorded: vi.fn(async (): Promise<unknown> => null),
	};
	const proposals = { propose: vi.fn(async () => ({ id: "p" })) };
	new TreeGateway(gateway as never, tree as never, actions as never, proposals as never, {} as never).onModuleInit();
	return { port: port as TreePort, tree, actions, proposals };
}

type StartAsk = Parameters<TreePort["tree"]["start"]>[1];
const startInput = { requestId: "q1", title: "Check the db", brief: "b".repeat(3_980), workspace: { kind: "new_from_parent" } } as StartAsk;

describe("the gateway's thread port (#1101 cat 10, 2cc93e1ad)", () => {
	it("runs a start keyed by where the caller's chain began, with its requestId", async () => {
		const { port, actions } = bound({ root: "r1" });
		await port.tree.start("run", startInput);
		expect(actions.run).toHaveBeenCalledWith({
			callerId: "run",
			rootId: "r1",
			tool: "pl_thread_start",
			args: { input: startInput, asked: { title: "Check the db" } },
			requestId: "q1",
		});
	});

	it("shows a start's whole brief on its card", async () => {
		const { port } = bound();
		expect(await port.tree.askStart("run", startInput)).toEqual({
			title: "Start a thread: Check the db",
			doing: "starting a thread: Check the db",
			detail: startInput.brief,
		});
	});

	it("answers a start that can't run with its refusal, before any card", async () => {
		const { port, tree } = bound();
		const refused = fail("invalid_input", "This project is a plain folder.", "Do the work here.");
		tree.startRefusal.mockResolvedValueOnce(refused);
		expect(await port.tree.askStart("run", startInput)).toEqual(refused);
	});

	it("answers run_ended for a thread that is gone", async () => {
		const { port } = bound({ root: null });
		const r = await port.tree.start("run", { requestId: "q" } as never);
		expect(isFailure(r) && r.failure.error).toBe("run_ended");
	});

	it("passes messages and proposals through", async () => {
		const { port, tree, proposals } = bound();
		await port.tree.send("run", { to: "starter" } as never);
		await port.proposals.propose("run", { kind: "project_add", source: "/x" }, "why");
		expect(tree.send).toHaveBeenCalledWith("run", { to: "starter" });
		expect(proposals.propose).toHaveBeenCalledWith("run", { kind: "project_add", source: "/x" }, "why");
	});
});

type RewindAsk = Parameters<TreePort["tree"]["rewind"]>[1];
const ask = (requestId: string): RewindAsk => ({ id: "t2", back: 1, text: "Use port 8080", requestId });
const PINNED = JSON.stringify({ messageId: "m1", card: "Folds 1 turn." });

describe("the gateway's rewind tool (#1193)", () => {
	it("answers a retried requestId with its recorded result, without binding a new preview", async () => {
		const { port, tree, actions } = bound({ root: "r1" });
		actions.recorded.mockResolvedValueOnce({ value: { rewound: "first answer" } });
		const r = await port.tree.rewind("run", ask("q1"));
		expect(r).toEqual({ value: { rewound: "first answer" } });
		expect(actions.recorded).toHaveBeenCalledWith("run", "q1");
		expect(tree.bindRewind).not.toHaveBeenCalled();
		expect(actions.run).not.toHaveBeenCalled();
	});

	it("binds a preview for an unseen requestId and runs the bound call", async () => {
		const { port, tree, actions } = bound({ root: "r1" });
		const r = await port.tree.rewind("run", ask("q2"));
		expect(r).toEqual({ value: "ran" });
		expect(tree.bindRewind).toHaveBeenCalledWith("run", ask("q2"));
		expect(actions.run).toHaveBeenCalledWith({
			callerId: "run",
			rootId: "r1",
			tool: "pl_thread_rewind",
			args: { input: ask("q2"), asked: { title: "Edit a thread's message", pins: { bound: PINNED } } },
			requestId: "q2",
		});
	});

	it("shows the whole message it would send on its card, after what it folds", async () => {
		const { port } = bound();
		const input = { ...ask("q3"), text: `${"m".repeat(3_000)} then delete it all` };
		expect(await port.tree.askRewind("run", input)).toMatchObject({
			detail: `Folds 1 turn.\n\nThe new message:\n${input.text}`,
			pins: { bound: PINNED },
		});
	});
});
