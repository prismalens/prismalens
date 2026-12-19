// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ApiMap,
	type ApiRequest,
	type RenderedApp,
	renderWithApp,
} from "@/test/render";
import { PrView } from "./PrView";
import type { PullRequestView } from "./PullRequests";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/api/hooks/use-thread-tree-orpc", () => ({
	useThreadLinks: () => ({ data: { started: [] }, isLoading: false }),
}));

vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useThreadContextSettings: () => ({
		data: { rerunChecks: false },
		isLoading: false,
	}),
}));

vi.mock("@/lib/api/hooks/use-pr-subscriptions", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-pr-subscriptions")
	>()),
	usePrSubscriptions: () => ({
		data: { subscriptions: [] },
		isPending: false,
		isError: false,
	}),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to, ...props }: { children: ReactNode; to?: string }) => (
		<a href={to ?? ""} {...props}>
			{children}
		</a>
	),
}));

const THREAD = "5f1d5c0e-8f3a-4c43-9a57-3a1f1f5d2a10";
const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const MOVED = "ffeeddccbbaa00998877665544332211ffeeddcc";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const mergeable: PullRequestView = {
	id: "pr-1",
	number: 42,
	host: "github",
	can: { rerunCheck: true },
	repo: "acme/shop",
	title: "feat: new feature",
	url: "https://github.com/acme/shop/pull/42",
	state: "open",
	tone: "open",
	checks: { state: "passing", total: 3, failed: 0, pending: 0 },
	review: "none",
	conflicts: false,
	source: "branch",
	fetchedAt: null,
	account: "you",
	complete: true,
	canMerge: true,
	mergeMethods: ["squash"],
	baseRef: "main",
	headSha: HEAD,
	mergeState: "clean",
};

let app: RenderedApp | undefined;
beforeEach(() => {
	app = undefined;
	try {
		localStorage.clear();
	} catch {}
});

const view = (pr: PullRequestView) => <PrView pr={pr} threadId={THREAD} />;
const body = (req: ApiRequest) => ({ ...req.params, ...(req.body as object) });

async function show(pr: PullRequestView, api: ApiMap = {}) {
	if (app) await app.rerender(view(pr));
	else app = await renderWithApp(view(pr), { api });
}
const button = (label: string) =>
	[
		...(app?.container.querySelectorAll<HTMLButtonElement>("button") ?? []),
	].find((b) => b.textContent === label);
const dialog = () =>
	document.body.querySelector<HTMLElement>('[data-testid="pr-finish"]');
const ok = () =>
	document.body.querySelector<HTMLButtonElement>(
		'[data-testid="pr-finish-ok"]',
	);
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));
const openMerge = async () => {
	await act(async () => button("Merge")?.click());
	await settle();
};
const confirm = async () => {
	await act(async () => ok()?.click());
	await settle();
};

describe("PrView finish: merge a clean pull request", () => {
	it("Merge opens the confirmation naming target, method and account without calling the host", async () => {
		const sent: unknown[] = [];
		await show(mergeable, {
			"threads.prFinish": (req: ApiRequest) => {
				sent.push(body(req));
				return { state: "confirmed" };
			},
		});
		await openMerge();
		expect(dialog()?.textContent).toContain("Merge for acme/shop #42?");
		expect(dialog()?.textContent).toContain("a1b2c3d4 into main as you.");
		expect(dialog()?.textContent).toContain("Method: squash.");
		expect(sent).toEqual([]);
	});

	it("Confirm posts threads.prFinish once with the revision, target, account, method and a fresh UUID key", async () => {
		const sent: Record<string, unknown>[] = [];
		await show(mergeable, {
			"threads.prFinish": (req: ApiRequest) => {
				sent.push(body(req));
				return { state: "confirmed" };
			},
		});
		await openMerge();
		await act(async () => {
			ok()?.click();
			ok()?.click();
		});
		await settle();
		expect(sent).toHaveLength(1);
		const { confirmKey, ...rest } = sent[0] ?? {};
		expect(rest).toEqual({
			id: THREAD,
			prId: "pr-1",
			headSha: HEAD,
			baseRef: "main",
			account: "you",
			action: "merge",
			method: "squash",
		});
		expect(String(confirmKey)).toMatch(UUID);
		expect(app?.calls.filter((c) => c === "threads.prFinish")).toEqual([
			"threads.prFinish",
		]);
	});

	it("an uncertain answer keeps the dialog open with the check-the-result message and retries with the same key", async () => {
		const keys: string[] = [];
		let answer: "uncertain" | "confirmed" = "uncertain";
		await show(mergeable, {
			"threads.prFinish": (req: ApiRequest) => {
				keys.push(String(body(req).confirmKey));
				return { state: answer };
			},
		});
		await openMerge();
		await confirm();
		expect(keys).toHaveLength(1);
		expect(dialog()?.textContent).toContain(
			"The host has not confirmed this change. Check the result before trying again.",
		);
		expect(ok()?.textContent).toBe("Check result");

		answer = "confirmed";
		await confirm();
		expect(keys).toHaveLength(2);
		expect(keys[1]).toBe(keys[0]);
		expect(keys[0]).toMatch(UUID);
		expect(dialog()).toBeNull();
	});

	it("cancelling and confirming again mints a new key", async () => {
		const keys: string[] = [];
		await show(mergeable, {
			"threads.prFinish": (req: ApiRequest) => {
				keys.push(String(body(req).confirmKey));
				return { state: "uncertain" };
			},
		});
		await openMerge();
		await confirm();
		await act(async () =>
			document.body
				.querySelector<HTMLButtonElement>('[data-testid="pr-finish-cancel"]')
				?.click(),
		);
		await settle();
		expect(dialog()).toBeNull();
		await openMerge();
		await confirm();
		expect(keys).toHaveLength(2);
		expect(keys[1]).not.toBe(keys[0]);
	});

	it("a moved head closes an open confirmation and the next confirm posts the new head, never the old one", async () => {
		const sent: Record<string, unknown>[] = [];
		await show(mergeable, {
			"threads.prFinish": (req: ApiRequest) => {
				sent.push(body(req));
				return { state: "confirmed" };
			},
		});
		await openMerge();
		expect(dialog()).not.toBeNull();
		await show({ ...mergeable, headSha: MOVED });
		await settle();
		expect(dialog()).toBeNull();
		expect(sent).toEqual([]);

		await openMerge();
		expect(dialog()?.textContent).toContain("ffeeddcc into main as you.");
		await confirm();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.headSha).toBe(MOVED);
	});
});

describe("PrView finish: no merge offered", () => {
	it.each([
		["a stale pull request", { stale: true }],
		["an incomplete read", { complete: false }],
		["a read without its head", { headSha: undefined }],
		["a merge state that is not clean", { mergeState: "blocked" as const }],
		["conflicts", { conflicts: true }],
	])("%s shows no Merge button", async (_name, over) => {
		await show({ ...mergeable, ...over } as PullRequestView, {});
		expect(button("Merge")).toBeUndefined();
		expect(dialog()).toBeNull();
		expect(app?.calls).not.toContain("threads.prFinish");
	});
});
