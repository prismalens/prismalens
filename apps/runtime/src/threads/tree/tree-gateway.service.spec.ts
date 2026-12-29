// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { THREAD_TREE_DEFAULTS } from "@prismalens/wire";
import { fail, isFailure } from "../../integrations/harness/index.js";
import { describe, expect, it, vi } from "vitest";
import type { TreePort } from "../../transport/gateway/gateway.service.js";
import { TreeGateway } from "./tree-gateway.service.js";
import { startService } from "../../../test/support/running.js";

function bound(opts: { root?: string | null; setting?: "ask" | "allow" | "never" } = {}) {
	let port: TreePort | undefined;
	const gateway = { tools: [], bindTree: (p: TreePort) => (port = p) };
	const tree = {
		links: vi.fn(async () => (opts.root === null ? null : { chainId: opts.root ?? "root" })),
		send: vi.fn(async () => ({ value: "sent" })),
		bindRewind: vi.fn(async (): Promise<unknown> => ({ messageId: "m1", bound: true })),
	};
	const actions = {
		gate: vi.fn(async () => ({ value: "gated" })),
		recorded: vi.fn(async (): Promise<unknown> => null),
	};
	const proposals = { propose: vi.fn(async () => ({ id: "p" })) };
	const settings = { get: async () => ({ ...THREAD_TREE_DEFAULTS, agentsStartThreads: opts.setting ?? "ask" }) };
	void startService(new TreeGateway(gateway as never, tree as never, actions as never, proposals as never, settings as never));
	return { port: port as TreePort, tree, actions, proposals };
}

describe("the gateway's thread port (#1101 cat 10, 2cc93e1ad)", () => {
	it("sends act calls through the gate keyed by where the caller's chain began, with its requestId", async () => {
		const { port, actions } = bound({ root: "r1" });
		await port.tree.start("run", { requestId: "q1", title: "t", brief: "b", workspace: { kind: "new_from_parent" } } as never);
		expect(actions.gate).toHaveBeenCalledWith(expect.objectContaining({ callerId: "run", rootId: "r1", tool: "pl_thread_start", requestId: "q1" }));
	});

	it("answers run_ended for a thread that is gone", async () => {
		const { port } = bound({ root: null });
		const r = await port.tree.start("run", { requestId: "q" } as never);
		expect(isFailure(r) && r.failure.error).toBe("run_ended");
	});

	it("passes messages and proposals through, and turns the act tools off on Never", async () => {
		const { port, tree, proposals } = bound({ setting: "never" });
		expect(await port.actsOff()).toBe(true);
		await port.tree.send("run", { to: "starter" } as never);
		await port.proposals.propose("run", { kind: "project_add", source: "/x" }, "why");
		expect(tree.send).toHaveBeenCalledWith("run", { to: "starter" });
		expect(proposals.propose).toHaveBeenCalled();
		expect(await bound({ setting: "ask" }).port.actsOff()).toBe(false);
	});
});

type RewindAsk = Parameters<TreePort["tree"]["rewind"]>[1];
const ask = (requestId: string): RewindAsk => ({ id: "t2", back: 1, text: "Use port 8080", requestId });

describe("the gateway's rewind tool (#1193)", () => {
	it("answers a retried requestId with its recorded result, without binding a new preview", async () => {
		const { port, tree, actions } = bound({ root: "r1" });
		actions.recorded.mockResolvedValueOnce({ value: { rewound: "first answer" } });
		tree.bindRewind.mockResolvedValueOnce(
			fail("invalid_input", "That thread is running.", "Stop it first with pl_thread_stop."),
		);
		const r = await port.tree.rewind("run", ask("q1"));
		expect(r).toEqual({ value: { rewound: "first answer" } });
		expect(actions.recorded).toHaveBeenCalledWith("run", "q1");
		expect(tree.bindRewind).not.toHaveBeenCalled();
		expect(actions.gate).not.toHaveBeenCalled();
	});

	it("binds a preview for an unseen requestId and gates the bound call", async () => {
		const { port, tree, actions } = bound({ root: "r1" });
		const r = await port.tree.rewind("run", ask("q2"));
		expect(r).toEqual({ value: "gated" });
		expect(tree.bindRewind).toHaveBeenCalledWith("run", ask("q2"));
		expect(actions.gate).toHaveBeenCalledWith({
			callerId: "run",
			rootId: "r1",
			tool: "pl_thread_rewind",
			args: { messageId: "m1", bound: true },
			requestId: "q2",
		});
	});
});
