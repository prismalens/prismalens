// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_SCOPE } from "../../host/auth/index.js";
import { describe, expect, it, vi } from "vitest";
import { ThreadTreeController } from "./thread-tree.controller.js";

type Handler = (args: { input: unknown; context: { request: unknown } }) => Promise<unknown>;

const device = (scopes: string[]) => ({ operator: { device: { id: "dev-1", scopes } } });
const PHONE = device(["threads:read", "threads:operate"]);
const HOST = device(["threads:read", "threads:operate", ACCESS_SCOPE]);
/** A run's bearer never reaches the API with an operator session. */
const BEARER = {};

const LINKS = {
	startedBy: null,
	started: [],
	chainId: "r",
};
const SELF = { id: "t", title: "t", link: "/threads/t", state: "running", unread: 0 };

function setup() {
	const tree = {
		links: vi.fn(async (id: string) => (id === "gone" ? null : LINKS)),
		self: vi.fn(async () => SELF),
	};
	const proposals = { apply: vi.fn(async () => ({ state: "applied" })), dismiss: vi.fn(async () => ({ state: "dismissed" })) };
	const routes = new ThreadTreeController(tree as never, proposals as never).routes() as unknown as Record<
		string,
		{ "~orpc": { handler: Handler } }
	>;
	const h = (name: string) => routes[name]?.["~orpc"].handler as Handler;
	return { h, tree, proposals };
}

describe("the agent-started thread routes (#1101 cat 10, 2cc93e1ad)", () => {
	it("serves a thread's start links, and 404 for none", async () => {
		const { h } = setup();
		await expect(h("links")({ input: { id: "t" }, context: { request: PHONE } })).resolves.toEqual(LINKS);
		await expect(h("links")({ input: { id: "gone" }, context: { request: PHONE } })).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("refuses a paired device and a run's bearer applying what an agent proposed", async () => {
		const { h, proposals } = setup();
		for (const request of [PHONE, BEARER])
			await expect(h("applyProposal")({ input: { id: "t", pid: "p" }, context: { request } })).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(proposals.apply).not.toHaveBeenCalled();
	});

	it("lets the host apply; a paired device may dismiss", async () => {
		const { h, proposals } = setup();
		await h("applyProposal")({ input: { id: "t", pid: "p" }, context: { request: HOST } });
		expect(proposals.apply).toHaveBeenCalledWith("t", "p", "dev-1");
		await h("dismissProposal")({ input: { id: "t", pid: "p" }, context: { request: PHONE } });
		expect(proposals.dismiss).toHaveBeenCalledWith("t", "p");
	});
});
