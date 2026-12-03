// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@/components/kit/registry";
import { GITLESS_WHY, NO_PROJECT_WHY } from "@/components/shell/app.actions";
import { appFacts } from "@/lib/app-commands";
import { SendTestAlert } from "./SendTestAlert";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
	projects: [] as { id: string; fullName: string; plain: boolean }[],
	query: "success" as "success" | "pending" | "error" | "partial",
	retry: vi.fn(),
	mutate: vi.fn(),
	navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => h.navigate }));
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({
		data:
			h.query === "success" || h.query === "partial"
				? { data: h.projects }
				: undefined,
		isLoading: h.query === "pending",
		isPending: h.query === "pending",
		failure:
			h.query === "error"
				? { error: new Error("down"), partial: false, retry: h.retry }
				: h.query === "partial"
					? { error: new Error("page 2 down"), partial: true, retry: h.retry }
					: null,
		settled: h.query !== "pending",
	});
	return { useRepositories, useAllRepositories: useRepositories };
});
vi.mock("@/lib/api/hooks/use-webhooks-orpc", () => ({
	useSendTestAlert: () => ({ mutate: h.mutate, isPending: false, error: null }),
	webhookUrl: () => "http://localhost:3000/api/webhooks/generic",
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.projects = [];
	h.query = "success";
	h.retry.mockReset();
	h.mutate.mockReset();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

const button = () =>
	host.querySelector<HTMLButtonElement>(
		'[data-testid="send-test-alert-button"]',
	);
const why = () =>
	host.querySelector('[data-testid="send-test-alert-why"]')?.textContent;

describe("SendTestAlert", () => {
	it("while the projects load, shows the loading rows and not the add-a-project line", () => {
		h.query = "pending";
		act(() => root.render(createElement(SendTestAlert)));

		expect(host.querySelector('[data-testid="state-loading"]')).not.toBeNull();
		expect(why()).toBeUndefined();
		expect(button()).toBeNull();
		expect(appFacts().is.sendTestAlert).toBeUndefined();
		expect(entryOf("app.sendTestAlert", { facts: appFacts() })).toBeNull();
	});

	it("when the projects fail to load, says so and retries the query", () => {
		h.query = "error";
		act(() => root.render(createElement(SendTestAlert)));

		const problem = host.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toBe("Projects did not load.Retry");
		expect(why()).toBeUndefined();
		expect(appFacts().is.sendTestAlert).toBeUndefined();
		expect(entryOf("app.sendTestAlert", { facts: appFacts() })).toBeNull();
		act(() => problem?.querySelector<HTMLButtonElement>("button")?.click());
		expect(h.retry).toHaveBeenCalledTimes(1);
	});

	it("when only some projects loaded, shows Couldn't load every project. with Retry calling retry", () => {
		h.projects = [{ id: "p1", fullName: "demo-proj", plain: false }];
		h.query = "partial";
		act(() => root.render(createElement(SendTestAlert)));

		const problem = host.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toBe("Couldn't load every project.Retry");
		act(() => problem?.querySelector<HTMLButtonElement>("button")?.click());
		expect(h.retry).toHaveBeenCalledTimes(1);
	});

	it("with no project, disables the button and says to add one", () => {
		act(() => root.render(createElement(SendTestAlert)));

		expect(button()?.disabled).toBe(true);
		expect(why()).toBe(NO_PROJECT_WHY);
	});

	it("hands the palette what blocks it, so the palette lists it as the page does", () => {
		act(() => root.render(createElement(SendTestAlert)));

		expect(appFacts().is).toMatchObject({
			sendTestAlert: true,
			noProject: true,
			gitless: false,
			sending: false,
		});
		const row = entryOf("app.sendTestAlert", { facts: appFacts() });
		expect(row && !("separator" in row) && [row.disabled, row.why]).toEqual([
			true,
			NO_PROJECT_WHY,
		]);
		act(() => root.unmount());
		expect(appFacts().is).toEqual({});
		root = createRoot(host);
	});

	it("for a folder with no git, disables the button and says to start git", () => {
		act(() =>
			root.render(
				createElement(SendTestAlert, {
					project: { id: "p1", fullName: "notes", plain: true },
				}),
			),
		);

		expect(button()?.disabled).toBe(true);
		expect(why()).toBe(GITLESS_WHY);
	});

	it("for a git project, sends the test alert named for that project", () => {
		act(() =>
			root.render(
				createElement(SendTestAlert, {
					project: { id: "p1", fullName: "demo-proj", plain: false },
				}),
			),
		);

		expect(button()?.disabled).toBe(false);
		expect(why()).toBeUndefined();
		act(() => button()?.click());
		expect(h.mutate).toHaveBeenCalledTimes(1);
		expect(h.mutate.mock.calls[0]?.[0]).toEqual({ serviceName: "demo-proj" });
	});

	it("picks the first git project over a folder with no git when the workspace has both", () => {
		h.projects = [
			{ id: "p1", fullName: "notes", plain: true },
			{ id: "p2", fullName: "demo-proj", plain: false },
		];
		act(() => root.render(createElement(SendTestAlert)));

		act(() => button()?.click());
		expect(h.mutate.mock.calls[0]?.[0]).toEqual({ serviceName: "demo-proj" });
	});

	it("shows the curl with a token placeholder and never a real token", () => {
		act(() =>
			root.render(
				createElement(SendTestAlert, {
					project: { id: "p1", fullName: "demo-proj", plain: false },
				}),
			),
		);

		const text = host.querySelector("details code")?.textContent;
		expect(text).toBe(
			[
				"curl -X POST http://localhost:3000/api/webhooks/generic",
				'  -H "Authorization: Bearer <TOKEN>"',
				'  -H "Content-Type: application/json"',
				`  -d '{"title":"Checkout is failing","severity":"high","serviceName":"demo-proj"}'`,
			].join(" \\\n"),
		);
		expect(host.querySelector("details p")?.textContent).toBe(
			"Replace <TOKEN> with a token from Settings, Alert intake.",
		);
	});
});
