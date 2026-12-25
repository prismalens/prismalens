// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TelemetryConsent, TelemetrySettings } from "./TelemetrySettings";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
	choice: null as "on" | "off" | null,
	owner: false,
	mutate: vi.fn(),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: h.owner }),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		settings: {
			telemetry: {
				get: { queryOptions: () => ({}), queryKey: () => [] },
				update: { mutationOptions: () => ({}) },
			},
		},
	},
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({
		data: {
			choice: h.choice,
			enabled: h.choice === "on",
			forcedOff: false,
			recentlySent: [],
		},
	}),
	useMutation: () => ({
		mutate: h.mutate,
		isPending: false,
		isError: false,
		error: null,
	}),
	useQueryClient: () => ({ setQueryData: vi.fn() }),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.choice = null;
	h.owner = false;
	h.mutate.mockReset();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});
const button = (text: string) =>
	Array.from(host.querySelectorAll("button")).find(
		(item) => item.textContent?.trim() === text,
	);

describe("telemetry consent", () => {
	it("lists only the events PrismaLens sends", () => {
		act(() => root.render(createElement(TelemetrySettings)));
		const text = host.querySelector(
			'[data-testid="telemetry-disclosure"]',
		)?.textContent;
		expect(text).toContain(
			"setup finished; an integration was set up (GitHub, Slack or other); a turn started (which coding agent, and whether a chat message started it); a turn ended (its outcome, how long it took as one of four ranges, and a category for a failure).",
		);
		expect(text).not.toMatch(/alert|incident|report|service gained/i);
	});
	it("shows Inbox consent to the owner but not to a non-owner", () => {
		act(() => root.render(createElement(TelemetryConsent)));
		expect(button("Share usage counts")).toBeUndefined();
		expect(button("Don't share")).toBeUndefined();
		h.owner = true;
		act(() => root.render(createElement(TelemetryConsent)));
		expect(button("Share usage counts")).not.toBeUndefined();
		expect(button("Don't share")).not.toBeUndefined();
	});
	it("lets an unanswered user decline directly", () => {
		act(() => root.render(createElement(TelemetrySettings)));
		const decline = button("Don't share");
		expect(decline).not.toBeUndefined();
		act(() => decline?.click());
		expect(h.mutate.mock.calls).toEqual([[{ choice: "off" }]]);
	});
	it("lets an unanswered user share directly", () => {
		act(() => root.render(createElement(TelemetrySettings)));
		const share = button("Share usage counts");
		expect(share).not.toBeUndefined();
		act(() => share?.click());
		expect(h.mutate.mock.calls).toEqual([[{ choice: "on" }]]);
	});
	it("shows a switch for a saved off choice instead of a decline button", () => {
		h.choice = "off";
		act(() => root.render(createElement(TelemetrySettings)));
		expect(host.querySelector('[role="switch"]')).not.toBeNull();
		expect(button("Don't share")).toBeUndefined();
	});
});
