// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FixPreview } from "@prismalens/contracts";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { invalidateTopics } from "@/lib/api/live-refresh";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { FixThreadDialog } from "./FixDialogs";

vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));

const place: NonNullable<FixPreview["place"]> = {
	projectId: "proj-1",
	projectName: "acme/shop",
	source: "folder",
	headRef: "fix/orders-index",
	headSha: "0123456789abcdef0123456789abcdef01234567",
	fetch: false,
	push: "branch",
	pushUrl: "https://github.com/acme/shop.git",
	pushNote: null,
	own: false,
	harness: "mock-harness",
	model: "mock-model",
	effort: "medium",
	accessLevel: "full-access",
};

const reviewed: FixPreview = {
	title: "Fix unit tests on PR #412",
	items: [{ kind: "check", ident: "app:1:test", label: "unit tests" }],
	covered: [],
	failed: [],
	text: "Fix the failing check",
	evidence: "Log excerpt",
	digest: "a".repeat(64),
	place,
	refusal: null,
};

const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

it("a live change while the fix dialog is open keeps the reviewed preview, and Start sends its digest", async () => {
	let current = reviewed;
	const started: unknown[] = [];
	const app = await renderWithApp(
		<FixThreadDialog
			threadId="thread-1"
			prId="pr-1"
			items={[{ kind: "check", runId: "1" }]}
			onClose={vi.fn()}
		/>,
		{
			api: {
				"threads.fixPreview": () => current,
				"threads.fixStart": (req: ApiRequest) => {
					started.push({ ...req.params, body: req.body });
					return { investigationId: "new-thread" };
				},
				"settings.harnesses.getHarnesses": { harnesses: [] },
			},
		},
	);
	await settle();
	const title = () =>
		document.body.querySelector('[data-testid="fix-title"]')?.textContent;
	expect(title()).toBe("Fix unit tests on PR #412");

	current = {
		...reviewed,
		title: "Fix unit tests on PR #412, now on its branch",
		digest: "b".repeat(64),
		place: { ...place, own: true },
	};
	act(() => invalidateTopics(app.queryClient, ["threads", "investigations"]));
	await settle();

	expect(title()).toBe("Fix unit tests on PR #412");
	expect(app.calls.filter((c) => c === "threads.fixPreview")).toEqual([
		"threads.fixPreview",
	]);
	await act(async () => {
		document.body
			.querySelector<HTMLButtonElement>('[data-testid="fix-start"]')
			?.click();
	});
	await settle();
	expect(started).toEqual([
		{
			id: "thread-1",
			prId: "pr-1",
			body: { items: [{ kind: "check", runId: "1" }], digest: "a".repeat(64) },
		},
	]);
});
