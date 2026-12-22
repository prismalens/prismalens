// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CreatePr } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitCredential } from "../../core/harness/git-credential.js";
import { GitActionError, openRequest } from "./git-host-write.js";

vi.mock("./git-local.js", () => ({ localGit: vi.fn() }));

const GH_URL = "https://github.com/acme/shop.git";
const GL_URL = "https://gitlab.com/acme/shop.git";
const PR = "https://github.com/acme/shop/pull/7";
const GH_LOST =
	"GitHub failed to confirm the pull request. It may still appear on GitHub. Retrying is safe: it looks for an existing request first.";

const credential = () =>
	({ apiAuthorization: vi.fn(() => "Bearer tok") }) as unknown as GitCredential;
const input = (over: Partial<CreatePr> = {}): CreatePr => ({
	title: "Fix pool",
	body: "Body text",
	base: "main",
	head: "feat",
	draft: false,
	labels: [],
	...over,
});
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status });

const fetchMock = vi.fn();
const methods = () =>
	fetchMock.mock.calls.map(([, init]) => (init as RequestInit).method);
// Retries may sleep; the fake clock lets them finish without real waiting.
const settle = async <T>(run: Promise<T>) => {
	const done = run.then(
		(value) => ({ value }),
		(error: unknown) => ({ error }),
	);
	await vi.runAllTimersAsync();
	return done;
};

beforeEach(() => {
	fetchMock.mockReset();
	vi.useFakeTimers();
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("openRequest recovery when the create outcome is unknown", () => {
	it.each([
		["a 500 response", () => new Response("boom", { status: 500 })],
		["a lost response", () => Promise.reject(new TypeError("fetch failed"))],
	])(
		"links the pull request that %s left behind as created, without a second POST",
		async (_name, failCreate) => {
			fetchMock
				.mockResolvedValueOnce(json([]))
				.mockImplementationOnce(async () => failCreate())
				.mockResolvedValueOnce(
					json([{ html_url: PR, number: 7, draft: false }]),
				);
			const out = await settle(openRequest(GH_URL, input(), credential()));
			expect(out).toMatchObject({ value: { link: PR, created: true } });
			expect(methods()).toEqual(["GET", "POST", "GET"]);
		},
	);

	it("says GitHub failed, the request may still appear and a retry is safe after persistent 5xx", async () => {
		fetchMock.mockImplementation(async (_u, init: RequestInit) =>
			init.method === "GET" && fetchMock.mock.calls.length === 1
				? json([])
				: new Response("down", { status: 503 }),
		);
		const out = await settle(openRequest(GH_URL, input(), credential()));
		expect(out).toMatchObject({ error: expect.any(GitActionError) });
		expect((out as { error: Error }).error.message).toBe(GH_LOST);
		expect(methods().filter((m) => m === "POST")).toHaveLength(1);
	});
});

describe("openRequest on GitLab rejections", () => {
	it("includes the host's message when the create is refused with 400", async () => {
		fetchMock
			.mockResolvedValueOnce(json([]))
			.mockResolvedValueOnce(
				json({ message: "Source branch does not exist" }, 400),
			);
		const out = await settle(openRequest(GL_URL, input(), credential()));
		expect(out).toMatchObject({ error: expect.any(GitActionError) });
		expect((out as { error: Error }).error.message).toBe(
			"GitLab declined the request: Source branch does not exist",
		);
		expect(methods()).toEqual(["GET", "POST"]);
	});
});
