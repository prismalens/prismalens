// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * GitHub conversation resolution. Seam: github.setReviewResolved and the canResolve
 * flag github.readReviewThreads reads from viewerCanResolve / viewerCanUnresolve.
 */
import { describe, expect, it } from "vitest";
import { sourceRequestFn } from "../../integrations/api/source-request.js";
import { github } from "./github.js";

const BASE = "https://api.github.com";

interface Sent {
	origin: string;
	path: string;
	query: string;
	variables: Record<string, unknown>;
}

/** A fetch that records each GraphQL request and answers with the queued bodies in order. */
function graphql(...answers: unknown[]) {
	return graphqlAt(BASE, ...answers);
}

function graphqlAt(base: string, ...answers: unknown[]) {
	const sent: Sent[] = [];
	const queue = [...answers];
	const impl = (async (input: string | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as {
			query: string;
			variables: Record<string, unknown>;
		};
		sent.push({
			origin: new URL(String(input)).origin,
			path: new URL(String(input)).pathname,
			query: body.query,
			variables: body.variables,
		});
		return new Response(JSON.stringify(queue.shift()), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;
	const client = sourceRequestFn(
		base,
		{ kind: "none" },
		{ fetchImpl: impl, maxRedirects: 0, maxBytes: 1024 * 1024 },
	);
	return { client, sent };
}

const resolved = (id: string, isResolved: boolean) => ({
	data: { resolveReviewThread: { thread: { id, isResolved } } },
});
const reopened = (id: string, isResolved: boolean) => ({
	data: { unresolveReviewThread: { thread: { id, isResolved } } },
});

const threadNode = (over: Record<string, unknown>) => ({
	id: "T_1",
	isResolved: false,
	isOutdated: false,
	path: "src/a.ts",
	line: 3,
	comments: {
		totalCount: 1,
		nodes: [{ author: { login: "rev" }, body: "note", url: "https://x/1" }],
	},
	...over,
});
const threadsAnswer = (...nodes: unknown[]) => ({
	data: { repository: { pullRequest: { reviewThreads: { nodes } } } },
});

describe("github.setReviewResolved", () => {
	it("resolves thread T_1 with the resolveReviewThread mutation and the thread id as the only variable", async () => {
		const { client, sent } = graphql(resolved("T_1", true));
		await expect(
			github.setReviewResolved(client, "T_1", true, BASE),
		).resolves.toBeUndefined();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.path).toBe("/graphql");
		expect(sent[0]?.query).toContain("resolveReviewThread");
		expect(sent[0]?.query).not.toContain("unresolveReviewThread");
		expect(sent[0]?.variables).toEqual({ thread: "T_1" });
	});

	it("reopens thread T_1 with the unresolveReviewThread mutation", async () => {
		const { client, sent } = graphql(reopened("T_1", false));
		await expect(
			github.setReviewResolved(client, "T_1", false, BASE),
		).resolves.toBeUndefined();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.query).toContain("unresolveReviewThread");
		expect(sent[0]?.variables).toEqual({ thread: "T_1" });
	});

	it("routes to the parent graphql path on an enterprise host", async () => {
		const ENTERPRISE = "https://ghe.local/api/v3";
		const { client, sent } = graphqlAt(ENTERPRISE, resolved("T_1", true));
		await github.setReviewResolved(client, "T_1", true, ENTERPRISE);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.origin).toBe("https://ghe.local");
		expect(sent[0]?.path).toBe("/api/graphql");
	});

	it("rejects a resolve whose answer names another thread id", async () => {
		const { client } = graphql(resolved("T_other", true));
		await expect(
			github.setReviewResolved(client, "T_1", true, BASE),
		).rejects.toMatchObject({ name: "HostWriteError", failure: "rejected" });
	});

	it("rejects a resolve whose answer still says isResolved false", async () => {
		const { client } = graphql(resolved("T_1", false));
		await expect(
			github.setReviewResolved(client, "T_1", true, BASE),
		).rejects.toMatchObject({ name: "HostWriteError", failure: "rejected" });
	});

	it("rejects a reopen whose answer names another thread id", async () => {
		const { client } = graphql(reopened("T_other", false));
		await expect(
			github.setReviewResolved(client, "T_1", false, BASE),
		).rejects.toMatchObject({ name: "HostWriteError", failure: "rejected" });
	});

	it("rejects a reopen whose answer still says isResolved true", async () => {
		const { client } = graphql(reopened("T_1", true));
		await expect(
			github.setReviewResolved(client, "T_1", false, BASE),
		).rejects.toMatchObject({ name: "HostWriteError", failure: "rejected" });
	});

	it("rejects an answer with no thread, and reports a scope refusal as scope with the host's words", async () => {
		const empty = graphql({ data: { resolveReviewThread: null } });
		await expect(
			github.setReviewResolved(empty.client, "T_1", true, BASE),
		).rejects.toMatchObject({ name: "HostWriteError", failure: "rejected" });
		const scope = graphql({
			errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }],
		});
		await expect(
			github.setReviewResolved(scope.client, "T_1", true, BASE),
		).rejects.toMatchObject({
			name: "HostWriteError",
			failure: "scope",
			message: "Resource not accessible by integration",
		});
	});
});

describe("github.readReviewThreads canResolve", () => {
	it("asks for viewerCanResolve and viewerCanUnresolve", async () => {
		const { client, sent } = graphql(threadsAnswer());
		await github.readReviewThreads(client, "acme/cart", 7, BASE);
		expect(sent[0]?.query).toContain("viewerCanResolve");
		expect(sent[0]?.query).toContain("viewerCanUnresolve");
	});

	it("is true for an open thread the viewer can resolve and for a resolved thread the viewer can reopen", async () => {
		const { client } = graphql(
			threadsAnswer(
				threadNode({ id: "T_open", viewerCanResolve: true, viewerCanUnresolve: false }),
				threadNode({
					id: "T_done",
					isResolved: true,
					viewerCanResolve: false,
					viewerCanUnresolve: true,
				}),
			),
		);
		const { threads: got } = await github.readReviewThreads(client, "acme/cart", 7, BASE);
		expect(got).toMatchObject([
			{ id: "T_open", resolved: false, canResolve: true },
			{ id: "T_done", resolved: true, canResolve: true },
		]);
	});

	it("is false when the viewer can do neither, and when the host omits both fields", async () => {
		const { client } = graphql(
			threadsAnswer(
				threadNode({ id: "T_no", viewerCanResolve: false, viewerCanUnresolve: false }),
				threadNode({ id: "T_missing" }),
			),
		);
		const { threads: got } = await github.readReviewThreads(client, "acme/cart", 7, BASE);
		expect(got).toMatchObject([
			{ id: "T_no", canResolve: false },
			{ id: "T_missing", canResolve: false },
		]);
	});
});
