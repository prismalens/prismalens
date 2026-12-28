// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Delivery = {
	notice: null | {
		eventId: string;
		threadId: string | null;
		kind: string;
		channel: "native" | "app";
		sound: boolean;
		interrupt: boolean;
	};
	active: string[];
	body: string;
	target: null | { eventId: string; threadId: string | null };
};

const quiet: Delivery = { notice: null, active: [], body: "", target: null };

const h = vi.hoisted(() => ({
	focused: false,
	events: { data: [] as unknown[], isError: false },
	presence: vi.fn(),
	delivery: vi.fn(),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
	useRouterState: ({
		select,
	}: {
		select: (s: { location: { pathname: string; search: object } }) => unknown;
	}) => select({ location: { pathname: "/", search: {} } }),
	useNavigate: () => vi.fn(() => Promise.resolve()),
}));
vi.mock("@/components/shell/ThreadList", () => ({
	useThreadListModel: () => ({ model: { needsCount: 0 } }),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	client: {
		attention: {
			presence: (...a: unknown[]) => h.presence(...a),
			delivery: (...a: unknown[]) => h.delivery(...a),
			markRead: vi.fn(() => Promise.resolve()),
		},
	},
}));
vi.mock("@/lib/attention/use-attention", () => ({
	useNotifyPrefs: () => ({}),
	useTabFocused: () => h.focused,
	useUnreadAttention: () => h.events,
}));
vi.mock("@/lib/attention/sound", () => ({ playNeedsYou: vi.fn() }));
vi.mock("@/lib/random-id", () => ({ randomId: () => "sender-1" }));

import { dataOf, toaster } from "@/lib/toast";
import { AttentionRuntime } from "./AttentionRuntime.js";

const shown: { body: string; tag: string }[] = [];
let root: Root;
let host: HTMLElement;

function stubNotification(permission: NotificationPermission) {
	class FakeNotification {
		static permission = permission;
		onclose: (() => void) | null = null;
		onclick: (() => void) | null = null;
		constructor(
			public title: string,
			opts: { body: string; tag: string },
		) {
			shown.push({ body: opts.body, tag: opts.tag });
		}
		close() {}
	}
	vi.stubGlobal("Notification", FakeNotification);
}

/** Draws the visible toasts the way the toast layer's list does. */
function VisibleToasts() {
	const toasts = useSyncExternalStore(toaster.subscribe, toaster.toasts);
	return (
		<ul>
			{toasts
				.filter((t) => dataOf(t).kind === "thread")
				.map((t) => (
					<li key={t.id}>{`${t.title}|${t.description}`}</li>
				))}
		</ul>
	);
}

function App() {
	return (
		<>
			<AttentionRuntime />
			<VisibleToasts />
		</>
	);
}

async function mount() {
	await act(async () => {
		root.render(<App />);
	});
}

/** A new data reference is what a poll that found something new looks like. */
async function trigger() {
	h.events = { data: [{}], isError: false };
	await act(async () => {
		root.render(<App />);
	});
}

async function advance(ms: number) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	shown.length = 0;
	h.focused = false;
	h.events = { data: [], isError: false };
	h.presence.mockReset().mockResolvedValue(undefined);
	h.delivery.mockReset().mockResolvedValue(quiet);
	stubNotification("granted");
	vi.stubGlobal(
		"fetch",
		vi.fn(() => Promise.resolve(new Response())),
	);
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("AttentionRuntime in a background tab", () => {
	it("polls delivery every 25 s past 60 s on unchanged data, holds no focused presence, and shows the native notice once the vanished shell's lease expires", async () => {
		const notice = {
			eventId: "ev-1",
			threadId: "11111111-1111-4111-8111-111111111111",
			kind: "blocked",
			channel: "native" as const,
			sound: false,
			interrupt: true,
		};
		// The shell vanished at t=0; the server expires its lease at 60 s, so the
		// first delivery answer past that carries the notice.
		h.delivery.mockImplementation(async () =>
			Date.now() - start > 60_000
				? { notice, active: ["ev-1"], body: "Thread blocked", target: null }
				: quiet,
		);
		const start = Date.now();
		await mount();
		expect(h.delivery).toHaveBeenCalledTimes(1);

		await advance(75_000);

		expect(h.delivery).toHaveBeenCalledTimes(4);
		expect(
			h.presence.mock.calls.filter(
				([a]) => (a as { visible: boolean }).visible,
			),
		).toEqual([]);
		expect(shown).toEqual([{ body: "Thread blocked", tag: "thread-updates" }]);
	});
});

describe("AttentionRuntime reports notification permission", () => {
	it.each([
		["granted", true],
		["denied", false],
	] as const)(
		"permission %s sends native:%s on delivery",
		async (permission, native) => {
			stubNotification(permission);
			await mount();

			expect(h.delivery).toHaveBeenCalledTimes(1);
			expect(h.delivery.mock.calls[0]?.[0]).toMatchObject({
				id: "sender-1",
				native,
			});
		},
	);
});

describe("AttentionRuntime serialises delivery calls", () => {
	it("a focused tab's pending quiet answer, then a later app notice with a body, leaves that body visible", async () => {
		h.focused = true;
		vi.spyOn(document, "hasFocus").mockReturnValue(true);
		const notice = {
			eventId: "ev-app",
			threadId: "11111111-1111-4111-8111-111111111111",
			kind: "failed",
			channel: "app" as const,
			sound: false,
			interrupt: true,
		};
		let release: (d: Delivery) => void = () => {};
		h.delivery.mockReset();
		h.delivery
			.mockImplementationOnce(() => new Promise<Delivery>((r) => (release = r)))
			.mockResolvedValueOnce({
				notice,
				active: ["ev-app"],
				body: "A thread failed.",
				target: null,
			})
			.mockResolvedValue({
				notice: null,
				active: ["ev-app"],
				body: "A thread failed.",
				target: null,
			});
		await mount();
		expect(h.delivery).toHaveBeenCalledTimes(1);
		await trigger();
		await trigger();
		expect(h.delivery).toHaveBeenCalledTimes(1);
		expect(host.querySelectorAll("li")).toHaveLength(0);

		await act(async () => release(quiet));
		await advance(0);

		expect({
			calls: h.delivery.mock.calls.length,
			toasts: [...host.querySelectorAll("li")].map((li) => li.textContent),
		}).toEqual({ calls: 2, toasts: ["A thread failed.|Open thread"] });

		await advance(25_000);
		expect({
			calls: h.delivery.mock.calls.length,
			toasts: [...host.querySelectorAll("li")].map((li) => li.textContent),
		}).toEqual({ calls: 3, toasts: ["A thread failed.|Open thread"] });
		expect(shown).toEqual([]);
	});
});

describe("AttentionRuntime recovery", () => {
	it("a transient rejected request after the baseline does not send reset:true on recovery", async () => {
		h.delivery.mockReset();
		h.delivery
			.mockResolvedValueOnce(quiet)
			.mockRejectedValueOnce(new Error("network"))
			.mockResolvedValue(quiet);
		await mount();
		await trigger();
		await trigger();

		const resets = h.delivery.mock.calls.map(
			([a]) => (a as { reset: boolean }).reset,
		);
		expect(resets).toEqual([true, false, false]);
	});
});
