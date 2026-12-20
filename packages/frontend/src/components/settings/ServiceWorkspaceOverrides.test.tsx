// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	RunWorkspaceSettings,
	ServiceWorkspace,
} from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { ServiceWorkspaceOverrides } from "./ServiceWorkspaceOverrides";

// Radix Select opens on a pointer event and reads pointer capture.
const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

const ID_A = "6f1c1b0e-0b0a-4c55-9d52-0d3a0a1a00a1";
const ID_B = "6f1c1b0e-0b0a-4c55-9d52-0d3a0a1a00b2";
const FIELD_KEYS = [
	"method",
	"location",
	"retention",
	"setup",
	"teardown",
	"copyIn",
	"submodules",
	"branch",
];

const settings: RunWorkspaceSettings = {
	method: "worktree",
	location: null,
	retention: { kind: "remove-unless-changed" },
	setup: { posix: "pnpm install", windows: "pnpm install" },
	teardown: {},
	copyIn: [".env"],
	submodules: "skip",
	branch: "detached",
};

const globalRead = {
	settings,
	defaultLocation: "/default/worktrees",
	copies: { location: null, defaultLocation: "/default/repos", previous: [] },
	canEdit: true,
};

const serviceRead = (serviceId: string): ServiceWorkspace => ({
	serviceId,
	override: {},
	effective: settings,
	inherited: Object.keys(settings),
	canEdit: true,
});

const svc = (id: string, name: string, displayName: string) => ({
	id,
	name,
	displayName,
});
const list = (...data: ReturnType<typeof svc>[]) => ({
	data,
	total: data.length,
});

const group = () =>
	document.body.querySelector<HTMLElement>(
		'[data-testid="service-workspace-overrides"]',
	);
const picker = () =>
	document.body.querySelector<HTMLElement>(
		'[data-testid="service-workspace-pick"]',
	);
const options = () =>
	Array.from(document.body.querySelectorAll('[role="option"]'), (o) =>
		o.textContent?.trim(),
	);
const rows = () =>
	Array.from(
		document.body.querySelectorAll<HTMLElement>(
			'[data-testid^="service-workspace-"]',
		),
		(r) => r.dataset.testid,
	).filter(
		(t) =>
			!["service-workspace-overrides", "service-workspace-pick"].includes(
				t ?? "",
			),
	);

async function open() {
	await act(async () => {
		picker()?.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
	});
}

async function choose(text: string) {
	const option = Array.from(
		document.body.querySelectorAll<HTMLElement>('[role="option"]'),
	).find((o) => o.textContent?.trim() === text);
	await act(async () => {
		option?.dispatchEvent(
			new PointerEvent("pointerup", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
		option?.click();
	});
}

describe("ServiceWorkspaceOverrides", () => {
	it("offers one option per service by displayName, falling back to name, and shows no workspace fields before a pick", async () => {
		await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: {
				"services.list": list(
					svc(ID_A, "checkout-api", "Checkout API"),
					svc(ID_B, "billing-worker", ""),
				),
			},
		});
		await vi.waitFor(() => expect(group()).not.toBeNull());
		expect(picker()?.textContent).toBe("Choose a service");
		expect(rows()).toEqual([]);
		await open();
		expect(options()).toEqual(["Checkout API", "billing-worker"]);
	});

	// The service id travels in the route path; the body carries only the override.
	it("reads the picked second service's workspace by its id and saves its override under that id", async () => {
		const reads: string[] = [];
		const sent: unknown[] = [];
		const app = await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: {
				"services.list": list(
					svc(ID_A, "checkout-api", "Checkout API"),
					svc(ID_B, "billing-worker", "Billing worker"),
				),
				"runWorkspaces.get": globalRead,
				"runWorkspaces.getService": ({ params }) => {
					reads.push(params.serviceId ?? "");
					return serviceRead(params.serviceId ?? "");
				},
				"runWorkspaces.updateService": ({ params, body }) => {
					sent.push({ params, body });
					return serviceRead(params.serviceId ?? "");
				},
			},
		});
		await vi.waitFor(() => expect(picker()).not.toBeNull());
		await open();
		await choose("Billing worker");
		await vi.waitFor(() =>
			expect(
				document.body.querySelector(
					'[data-testid="service-workspace-location"]',
				),
			).not.toBeNull(),
		);
		expect(reads).toEqual([ID_B]);
		expect(rows().sort()).toEqual(
			[...FIELD_KEYS.map((k) => `service-workspace-${k}`)].sort(),
		);
		const locationRow = document.body.querySelector<HTMLElement>(
			'[data-testid="service-workspace-location"]',
		);
		expect(locationRow?.textContent).toContain(
			"From global settings · /default/worktrees",
		);

		const setButton = Array.from(
			locationRow?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Set for this service");
		await act(async () => {
			setButton?.click();
		});
		const input = locationRow?.querySelector<HTMLInputElement>(
			'input[aria-label="Location"]',
		);
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				window.HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, "/billing/checkouts");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
			input?.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await act(async () => {
			document.body
				.querySelector<HTMLElement>('[data-testid="service-workspace-save"]')
				?.click();
		});
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		expect(sent).toEqual([
			{
				params: { serviceId: ID_B },
				body: { override: { location: "/billing/checkouts" } },
			},
		]);
		expect(app.calls).toContain("runWorkspaces.updateService");
	});

	it("draws nothing when there are no services", async () => {
		const app = await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: { "services.list": list() },
		});
		await vi.waitFor(() => expect(app.calls).toEqual(["services.list"]));
		expect(app.container.innerHTML).toBe("");
	});

	it("shows the failure text with Retry, and Retry reads the list again", async () => {
		let reads = 0;
		const app = await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: {
				"services.list": () => {
					reads += 1;
					if (reads === 1) throw new Error("catalog unavailable");
					return list(svc(ID_A, "checkout-api", "Checkout API"));
				},
			},
		});
		await vi.waitFor(() =>
			expect(document.body.querySelector('[role="alert"]')).not.toBeNull(),
		);
		const alert = document.body.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Workspace overrides did not load.");
		expect(group()).toBeNull();
		const retry = Array.from(alert?.querySelectorAll("button") ?? []).find(
			(b) => b.textContent?.trim() === "Retry",
		);
		expect(retry).toBeDefined();
		await act(async () => {
			retry?.click();
		});
		await vi.waitFor(() => expect(group()).not.toBeNull());
		expect(reads).toBe(2);
		expect(app.calls).toEqual(["services.list", "services.list"]);
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
	});
});
