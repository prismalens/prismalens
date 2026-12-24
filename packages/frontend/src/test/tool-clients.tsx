// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Fixtures and page driving for the connected apps screens' tests. */
import type {
	Preview,
	ToolClient,
	ToolClientList,
	ToolClientRequest,
} from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { type ApiMap, type ApiRequest, renderWithApp } from "./render";

export const ALPHA = "project-alpha";

export const limits = (
	over: Partial<ToolClient["limits"]> = {},
): ToolClient["limits"] => ({
	scope: "work",
	level: "auto-edits",
	projects: null,
	...over,
});

// biome-ignore lint/plugin: a test fixture, not a registry.
export const client = (over: Partial<ToolClient> = {}): ToolClient => ({
	id: "app-1",
	name: "Lab Notebook",
	kind: "other",
	address: "local",
	state: "connected",
	offReason: null,
	offAt: null,
	limits: limits(),
	through: "localhost:6474",
	allowedAt: "2026-10-12T10:00:00Z",
	lastUsedAt: null,
	running: 0,
	...over,
});

// biome-ignore lint/plugin: a test fixture, not a registry.
export const request = (
	over: Partial<ToolClientRequest> = {},
): ToolClientRequest => ({
	id: "req-1",
	name: "Field Kit",
	kind: "other",
	state: "asking",
	clientId: null,
	limits: limits(),
	through: "localhost:6474",
	returnsTo: "localhost",
	needsCode: false,
	nameInUse: false,
	askedAt: "2026-10-12T10:00:00Z",
	expiresAt: "2026-10-12T10:05:00Z",
	...over,
});

export const appList = (
	over: Partial<ToolClientList> = {},
): ToolClientList => ({
	clients: [],
	requests: [],
	startLimits: limits(),
	addresses: {
		local: { state: "open", url: "http://localhost:6474/mcp" },
		https: { state: "none", url: null },
	},
	...over,
});

export const owner = (is = true) => ({
	via: "device",
	scopes: is ? ["admin:access"] : [],
});

/** The previews answer with Connected apps on, or off. */
// biome-ignore lint/plugin: a test fixture, not a registry.
export const previews = (on = true): Preview[] => [
	{
		id: "connected-apps",
		label: "Connected apps",
		sentence: "Let another app on this computer start threads and read them.",
		on,
		problem: null,
		turnedOff: { says: "Apps are cut off at once.", stopsWork: false },
		issue: null,
	},
];

/** Every route the screens read; a test overrides what it is about. */
export const api = (over: ApiMap = {}): ApiMap => ({
	"operator.whoami": owner(),
	"previews.list": previews(),
	"toolClients.manage.list": appList(),
	"repositories.list": {
		data: [{ id: ALPHA, fullName: "demo/alpha" }],
		total: 1,
	},
	"toolClients.manage.activity": { events: [], next: null },
	...over,
});

/** A route that keeps each request it got. */
export function record(answer: unknown) {
	const seen: ApiRequest[] = [];
	const route = (req: ApiRequest) => {
		seen.push(req);
		return answer;
	};
	return { seen, route };
}

export async function mount(ui: ReactNode, map: ApiMap) {
	const root = createRootRoute();
	const at = (path: string) =>
		createRoute({
			getParentRoute: () => root,
			path,
			component: () => <>{ui}</>,
		});
	const router = createRouter({
		routeTree: root.addChildren([at("/settings")]),
		history: createMemoryHistory({ initialEntries: ["/settings"] }),
	});
	const app = await renderWithApp(<RouterProvider router={router} />, {
		api: map,
	});
	await act(async () => {
		await router.load();
	});
	return app;
}

export const all = (testId: string) => [
	...document.body.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];
export const find = (testId: string) => all(testId)[0] ?? null;
export function get(testId: string): HTMLElement {
	const found = find(testId);
	if (!found) throw new Error(`no element with testid ${testId}`);
	return found;
}
export const text = (testId: string) => get(testId).textContent;
export const buttons = (within: ParentNode = document.body) =>
	[...within.querySelectorAll("button")].map((b) => b.textContent);
export function button(label: string, within: ParentNode = document.body) {
	const found = [...within.querySelectorAll("button")].find(
		(b) => b.textContent === label,
	);
	if (!found) throw new Error(`no button "${label}"`);
	return found;
}

export const click = (el: HTMLElement) =>
	act(async () => {
		el.click();
	});

/** Sets a controlled input the way typing does. */
export const type = (el: HTMLElement, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});

const pointer = (name: string) =>
	new PointerEvent(name, { bubbles: true, button: 0, pointerType: "mouse" });

/** Opens the select behind `testId` and picks the option whose text starts with `label`. */
export async function choose(testId: string, label: string) {
	await act(async () => {
		get(testId).dispatchEvent(pointer("pointerdown"));
	});
	const option = [
		...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
	].find((o) => o.textContent?.startsWith(label));
	if (!option) throw new Error(`no option "${label}"`);
	await act(async () => {
		option.dispatchEvent(pointer("pointerup"));
		option.click();
	});
}

/** Answers the next Allow with the server's refusal over the code. */
export function refuseAllow(data: {
	reason: "code_needed" | "code_wrong";
	triesLeft: number;
}) {
	const answered = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		if (!url.endsWith("/allow")) return answered(input, init);
		return new Response(
			JSON.stringify({
				defined: true,
				code: "PRECONDITION_FAILED",
				status: 412,
				message: "Enter the code shown in the other browser",
				data,
			}),
			{ status: 412, headers: { "Content-Type": "application/json" } },
		);
	}) as typeof fetch;
}
