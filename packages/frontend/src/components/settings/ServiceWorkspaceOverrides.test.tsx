// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	RunWorkspaceSettings,
	ServiceWorkspace,
} from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it } from "vitest";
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

/** Waits inside `act`, so a read that lands between two checks updates React there too. */
const settle = async (check: () => void) => {
	const deadline = Date.now() + 2_000;
	for (;;) {
		await act(async () => new Promise((r) => setTimeout(r, 10)));
		try {
			return check();
		} catch (error) {
			if (Date.now() > deadline) throw error;
		}
	}
};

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
	"branchPrefix",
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
	branchPrefix: "",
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

const loading = () =>
	document.body.querySelector<HTMLElement>(
		'[role="status"][aria-label="Loading"]',
	);
const locationRow = () =>
	document.body.querySelector<HTMLElement>(
		'[data-testid="service-workspace-location"]',
	);
const button = (within: ParentNode | null, text: string) =>
	Array.from(within?.querySelectorAll("button") ?? []).find(
		(b) => b.textContent?.trim() === text,
	);

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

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
		await settle(() => expect(group()).not.toBeNull());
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
		await settle(() => expect(picker()).not.toBeNull());
		await open();
		await choose("Billing worker");
		await settle(() =>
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
		await settle(() => expect(sent).toHaveLength(1));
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
		await settle(() => expect(loading()).toBeNull());
		expect(app.calls).toEqual(["services.list"]);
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
		await settle(() =>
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
		await settle(() => expect(group()).not.toBeNull());
		expect(reads).toBe(2);
		expect(app.calls).toEqual(["services.list", "services.list"]);
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
	});
});

describe("ServiceWorkspaceOverrides loading and switching", () => {
	const TWO = list(
		svc(ID_A, "checkout-api", "Checkout API"),
		svc(ID_B, "billing-worker", "Billing worker"),
	);
	const api = () => ({
		"services.list": TWO,
		"runWorkspaces.get": globalRead,
		"runWorkspaces.getService": ({
			params,
		}: {
			params: { serviceId?: string };
		}) => serviceRead(params.serviceId ?? ""),
	});
	const typeLocation = async (value: string) => {
		await act(async () => {
			button(locationRow(), "Set for this service")?.click();
		});
		const input = locationRow()?.querySelector<HTMLInputElement>(
			'input[aria-label="Location"]',
		);
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				window.HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input?.dispatchEvent(new Event("input", { bubbles: true }));
			input?.dispatchEvent(new Event("change", { bubbles: true }));
		});
	};
	const locationValue = () =>
		locationRow()?.querySelector<HTMLInputElement>(
			'input[aria-label="Location"]',
		)?.value;
	const pickFirstAndEdit = async () => {
		await renderWithApp(<ServiceWorkspaceOverrides />, { api: api() });
		await settle(() => expect(picker()).not.toBeNull());
		await open();
		await choose("Checkout API");
		await settle(() => expect(locationRow()).not.toBeNull());
		await typeLocation("/typed/here");
	};

	it("draws the Loading status while the service list loads, then the picker", async () => {
		const gate = deferred<ReturnType<typeof list>>();
		await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: { "services.list": () => gate.promise },
		});
		expect(loading()?.getAttribute("aria-label")).toBe("Loading");
		expect(group()).toBeNull();

		await act(async () => gate.resolve(TWO));
		await settle(() => expect(group()).not.toBeNull());
		expect(loading()).toBeNull();
	});

	it("draws Loading while the picked service's workspace loads, then its fields", async () => {
		const gate = deferred<ServiceWorkspace>();
		await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: {
				...api(),
				"runWorkspaces.getService": () => gate.promise,
			},
		});
		await settle(() => expect(picker()).not.toBeNull());
		await open();
		await choose("Checkout API");
		await settle(() => expect(loading()).not.toBeNull());
		expect(rows()).toEqual([]);

		await act(async () => gate.resolve(serviceRead(ID_A)));
		await settle(() => expect(locationRow()).not.toBeNull());
		expect(loading()).toBeNull();
	});

	it("says This service's workspace did not load. with Retry, and Retry reads it again and draws the fields", async () => {
		let reads = 0;
		await renderWithApp(<ServiceWorkspaceOverrides />, {
			api: {
				...api(),
				"runWorkspaces.getService": ({ params }) => {
					reads += 1;
					if (reads === 1) throw new Error("workspace unavailable");
					return serviceRead(params.serviceId ?? "");
				},
			},
		});
		await settle(() => expect(picker()).not.toBeNull());
		await open();
		await choose("Checkout API");
		await settle(() =>
			expect(document.body.querySelector('[role="alert"]')).not.toBeNull(),
		);
		const alert = document.body.querySelector<HTMLElement>('[role="alert"]');
		expect(alert?.textContent).toContain(
			"This service's workspace did not load.",
		);
		expect(rows()).toEqual([]);

		await act(async () => {
			button(alert, "Retry")?.click();
		});
		await settle(() => expect(locationRow()).not.toBeNull());
		expect(reads).toBe(2);
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
	});

	it("holds the picker with a note while the open service has an unsaved edit, and Discard frees it", async () => {
		await pickFirstAndEdit();
		expect(locationValue()).toBe("/typed/here");
		expect(picker()?.hasAttribute("disabled")).toBe(true);
		expect(group()?.querySelector('[role="note"]')?.textContent).toBe(
			"Save or discard to choose another service.",
		);

		await act(async () => {
			button(group(), "Discard")?.click();
		});
		expect(picker()?.hasAttribute("disabled")).toBe(false);
		expect(group()?.querySelector('[role="note"]')).toBeNull();
	});

	it("switches at once when the open service has no unsaved edit", async () => {
		await renderWithApp(<ServiceWorkspaceOverrides />, { api: api() });
		await settle(() => expect(picker()).not.toBeNull());
		await open();
		await choose("Checkout API");
		await settle(() => expect(locationRow()).not.toBeNull());

		await open();
		await choose("Billing worker");

		expect(picker()?.textContent).toBe("Billing worker");
	});
});
