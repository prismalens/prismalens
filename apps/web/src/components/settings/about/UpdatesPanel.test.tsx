// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import type { About } from "@prismalens/contracts";
import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orpc } from "@/lib/api/orpc-client";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { feedbackScreen } from "@/test/feedback-screen";
import { waitForUi } from "@/test/wait-for-ui";
import { UpdateAvailable } from "./UpdatesPanel";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const posted = vi.hoisted(() => ({
	install: vi.fn(),
	cancelHeld: vi.fn(),
	status: vi.fn(),
	about: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => ({ hash: "" }),
	Link: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("@/lib/api/orpc-client", async (original) => {
	const actual = await original<typeof import("@/lib/api/orpc-client")>();
	return {
		...actual,
		orpc: new Proxy(actual.orpc, {
			get(target, key, receiver) {
				if (key !== "settings") return Reflect.get(target, key, receiver);
				return new Proxy(target.settings, {
					get(settings, name, settingsReceiver) {
						if (name === "about")
							return new Proxy(settings.about, {
								get(group, prop, groupReceiver) {
									if (prop !== "get")
										return Reflect.get(group, prop, groupReceiver);
									return new Proxy(group.get, {
										get(get, method, getReceiver) {
											if (method !== "queryOptions")
												return Reflect.get(get, method, getReceiver);
											return () => ({
												queryKey: get.queryKey(),
												queryFn: () => posted.about(),
											});
										},
									});
								},
							});
						if (name !== "update")
							return Reflect.get(settings, name, settingsReceiver);
						return new Proxy(settings.update, {
							get(update, prop, updateReceiver) {
								if (prop === "install")
									return {
										mutationOptions: (options: object = {}) => ({
											mutationFn: (input: unknown) => posted.install(input),
											...options,
										}),
									};
								if (prop === "cancelHeld")
									return {
										mutationOptions: (options: object = {}) => ({
											mutationFn: (input: unknown) => posted.cancelHeld(input),
											...options,
										}),
									};
								if (prop === "status")
									return {
										queryOptions: () => ({
											queryKey: ["update-status"],
											queryFn: () => posted.status(),
										}),
									};
								return Reflect.get(update, prop, updateReceiver);
							},
						});
					},
				});
			},
		}),
	};
});

vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadFeed: () => ({ data: undefined }),
}));

const LATEST = "0.6.0";

const aboutWith = (install: Record<string, unknown>) =>
	({
		workspaceDir: "/data/workspace",
		version: "0.5.2",
		channel: "standalone",
		latestBackup: null,
		upgradeCommand: "pl upgrade",
		update: {
			available: true,
			latest: LATEST,
			notes: null,
			install,
		},
	}) as unknown as About;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	posted.install.mockReset();
	posted.cancelHeld.mockReset();
	posted.status.mockReset();
	posted.status.mockResolvedValue(null);
	posted.about.mockReset();
	posted.install.mockResolvedValue({ phase: "downloading", version: LATEST });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const render = (about: About) =>
	act(async () =>
		root.render(
			createElement(
				QueryClientProvider,
				{ client: new QueryClient() },
				createElement(UpdateAvailable, { about, liveRuns: 0 }),
			),
		),
	);
const byId = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) =>
	act(async () => {
		byId(id)?.click();
	});

describe("UpdateAvailable with turns running", () => {
	it("opens the choice on Install, naming how many turns stop, and posts nothing yet", async () => {
		await render(aboutWith({ available: true, liveTurns: 2 }));
		expect(byId("about-install-choice")).toBeNull();
		await click("about-install");
		expect(byId("about-install-choice")?.textContent).toContain(
			"Stop the running turns and install?",
		);
		expect(byId("about-install-choice")?.textContent).toContain(
			"2 turns are running. Installing now stops them; each can continue once after the restart.",
		);
		expect(byId("about-install-choice-ok")?.textContent).toBe(
			"Stop them and install",
		);
		expect(byId("about-install-choice-second")?.textContent).toBe(
			"Install when idle",
		);
		expect(posted.install).not.toHaveBeenCalled();
	});

	it("says 1 turn is running in the singular", async () => {
		await render(aboutWith({ available: true, liveTurns: 1 }));
		await click("about-install");
		expect(byId("about-install-choice")?.textContent).toContain(
			"1 turn is running. Installing now stops them; each can continue once after the restart.",
		);
	});

	it("Stop them and install posts whenBusy stop", async () => {
		await render(aboutWith({ available: true, liveTurns: 2 }));
		await click("about-install");
		await click("about-install-choice-ok");
		expect(posted.install).toHaveBeenCalledTimes(1);
		expect(posted.install.mock.calls[0][0]).toEqual({
			version: LATEST,
			whenBusy: "stop",
		});
	});

	it("Install when idle posts whenBusy idle", async () => {
		await render(aboutWith({ available: true, liveTurns: 2 }));
		await click("about-install");
		await click("about-install-choice-second");
		expect(posted.install).toHaveBeenCalledTimes(1);
		expect(posted.install.mock.calls[0][0]).toEqual({
			version: LATEST,
			whenBusy: "idle",
		});
	});
});

describe("UpdateAvailable with nothing running", () => {
	it("installs directly with no whenBusy and opens no choice", async () => {
		await render(aboutWith({ available: true }));
		await click("about-install");
		expect(byId("about-install-choice")).toBeNull();
		expect(posted.install).toHaveBeenCalledTimes(1);
		expect(posted.install.mock.calls[0][0]).toEqual({ version: LATEST });
	});
});

describe("UpdateAvailable waiting for idle", () => {
	it("says it installs when the running turns end once the hold names the offered version", async () => {
		await render(aboutWith({ available: true, liveTurns: 2, idleFor: LATEST }));
		expect(byId("about-install-idle")?.textContent).toBe(
			"Installs when the running turns end",
		);
	});

	it("shows no waiting line when the hold names another version", async () => {
		await render(
			aboutWith({ available: true, liveTurns: 2, idleFor: "0.5.9" }),
		);
		expect(byId("about-install-idle")).toBeNull();
	});
});

/** UpdateAvailable fed by the About query, as the settings page feeds it. */
function FromAboutQuery() {
	const { data } = useQuery(orpc.settings.about.get.queryOptions());
	return data?.update.available
		? createElement(UpdateAvailable, { about: data, liveRuns: 0 })
		: null;
}

const tick = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

async function renderFromQuery() {
	vi.useFakeTimers();
	// A mounted query keeps the client it began with.
	await act(async () => root.render(null));
	await act(async () =>
		root.render(
			createElement(
				QueryClientProvider,
				{ client: new QueryClient({ mutationCache: saveErrors() }) },
				createElement(FromAboutQuery),
			),
		),
	);
	await tick(10);
}

describe("UpdateAvailable when the server knows more than the loaded About", () => {
	it("refetches About on a turns-running CONFLICT and opens the choice with the new count", async () => {
		posted.about.mockResolvedValueOnce(aboutWith({ available: true }));
		posted.about.mockResolvedValue(
			aboutWith({ available: true, liveTurns: 2 }),
		);
		posted.install.mockRejectedValue(
			new ORPCError("CONFLICT", {
				message:
					"2 turns are running. Installing now stops them; each can continue once after the restart.",
			}),
		);
		await renderFromQuery();
		await click("about-install");
		await tick(10);
		expect(posted.install.mock.calls.map((c) => c[0])).toEqual([
			{ version: LATEST },
		]);
		expect(byId("about-install-choice")?.textContent ?? "").toContain(
			"2 turns are running. Installing now stops them; each can continue once after the restart.",
		);
	});

	it("says why Install was refused when the update is no longer offered and its panel is gone", async () => {
		const screen = feedbackScreen();
		posted.about.mockResolvedValueOnce(aboutWith({ available: true }));
		const gone = aboutWith({});
		posted.about.mockResolvedValue({
			...gone,
			update: { ...gone.update, available: false },
		});
		posted.install.mockRejectedValue(
			new ORPCError("CONFLICT", { message: "Update checks are off." }),
		);
		await renderFromQuery();
		await click("about-install");
		await tick(10);
		expect(byId("about-update-available")).toBeNull();
		expect(screen.shown()).toBe("Update checks are off.");

		// The offer comes back, and an Install that is taken ends the notice.
		posted.about.mockResolvedValue(aboutWith({ available: true }));
		posted.install.mockResolvedValue({ phase: "downloading", version: LATEST });
		await renderFromQuery();
		expect(screen.shown()).toBe("Update checks are off.");
		await click("about-install");
		await tick(10);
		expect(posted.install).toHaveBeenCalledTimes(2);
		expect(screen.shown()).toBeNull();
		resetFeedback();
	});

	it("shows this Install's refusal over what the last one left in the status", async () => {
		posted.status.mockResolvedValue({
			phase: "failed",
			version: LATEST,
			error: "The download broke.",
		});
		posted.install.mockResolvedValueOnce({ phase: "failed", version: LATEST });
		posted.install.mockRejectedValue(new Error("That version changed."));
		await render(aboutWith({ available: true }));
		await click("about-install");
		await waitForUi(() =>
			expect(byId("about-install-error")?.textContent).toBe(
				"The download broke.",
			),
		);
		await click("about-install");
		await waitForUi(() =>
			expect(byId("about-install-error")?.textContent).toBe(
				"That version changed.",
			),
		);
	});

	it("tracks the install when Install when idle is answered with downloading", async () => {
		posted.about.mockResolvedValueOnce(
			aboutWith({ available: true, liveTurns: 2 }),
		);
		posted.about.mockResolvedValue(
			aboutWith({ available: false, blockedBy: "busy" }),
		);
		posted.status.mockResolvedValue({ phase: "downloading", version: LATEST });
		await renderFromQuery();
		await click("about-install");
		await click("about-install-choice-second");
		await tick(1600);
		expect(posted.status).toHaveBeenCalled();
		expect(byId("about-install")?.textContent).toBe("Downloading");
	});

	it("shows the working phase once a held install starts on the server", async () => {
		posted.about.mockResolvedValue(
			aboutWith({ available: true, liveTurns: 2, idleFor: LATEST }),
		);
		posted.status.mockResolvedValue({ phase: "idle", version: "0.5.2" });
		await renderFromQuery();
		expect(byId("about-install")?.textContent).toBe("Install and restart");
		posted.status.mockResolvedValue({ phase: "downloading", version: LATEST });
		await tick(1600);
		expect(byId("about-install")?.textContent).toBe("Downloading");
	});
	it("updates the turn count in the open choice when another turn starts", async () => {
		posted.about.mockResolvedValueOnce(
			aboutWith({ available: true, liveTurns: 1 }),
		);
		posted.about.mockResolvedValue(
			aboutWith({ available: true, liveTurns: 2 }),
		);
		await renderFromQuery();
		await click("about-install");
		expect(byId("about-install-choice")?.textContent ?? "").toContain(
			"1 turn is running.",
		);
		await tick(3000);
		expect(byId("about-install-choice")?.textContent ?? "").toContain(
			"2 turns are running. Installing now stops them; each can continue once after the restart.",
		);
	});
});

describe("UpdateAvailable taking back Install when idle", () => {
	const held = () =>
		aboutWith({ available: true, liveTurns: 2, idleFor: LATEST });

	it("offers Cancel beside the waiting line only when the hold names the offered version", async () => {
		await render(
			aboutWith({ available: true, liveTurns: 2, idleFor: "0.5.9" }),
		);
		expect(byId("about-install-idle-cancel")).toBeNull();
		await render(held());
		expect(byId("about-install-idle-cancel")?.textContent).toBe("Cancel");
		expect(byId("about-install-idle-cancel")?.previousElementSibling).toBe(
			byId("about-install-idle"),
		);
	});

	it("posts cancelHeld with no input, refetches About and drops the waiting line and Cancel", async () => {
		posted.about.mockResolvedValueOnce(held());
		posted.about.mockResolvedValue(
			aboutWith({ available: true, liveTurns: 2 }),
		);
		posted.status.mockResolvedValue({ phase: "idle", version: "0.5.2" });
		posted.cancelHeld.mockResolvedValue({ phase: "idle", version: "0.5.2" });
		await renderFromQuery();
		expect(posted.about).toHaveBeenCalledTimes(1);
		await click("about-install-idle-cancel");
		await tick(10);
		expect(posted.cancelHeld.mock.calls).toEqual([[{}]]);
		expect(posted.about).toHaveBeenCalledTimes(2);
		expect(byId("about-install-idle")).toBeNull();
		expect(byId("about-install-idle-cancel")).toBeNull();
		expect(byId("about-install-cancel-error")).toBeNull();
		expect(posted.install).not.toHaveBeenCalled();
	});

	it("shows the server's message when the install has begun and can't be cancelled", async () => {
		const message =
			"The turns ended and the install has begun, so it can't be cancelled now.";
		posted.status.mockResolvedValue({ phase: "idle", version: "0.5.2" });
		posted.cancelHeld.mockRejectedValue(new ORPCError("CONFLICT", { message }));
		posted.about.mockResolvedValue(held());
		await renderFromQuery();
		expect(byId("about-install-cancel-error")).toBeNull();
		await click("about-install-idle-cancel");
		await tick(10);
		expect(byId("about-install-cancel-error")?.textContent).toBe(message);
	});

	it("takes Cancel away once the held install is working", async () => {
		posted.about.mockResolvedValue(held());
		posted.status.mockResolvedValue({ phase: "idle", version: "0.5.2" });
		await renderFromQuery();
		expect(byId("about-install-idle-cancel")?.textContent).toBe("Cancel");
		posted.status.mockResolvedValue({ phase: "downloading", version: LATEST });
		await tick(1600);
		expect(byId("about-install")?.textContent).toBe("Downloading");
		expect(byId("about-install-idle-cancel")).toBeNull();
	});

	it("drops the waiting line and Cancel when the server drops the hold while the status stays idle", async () => {
		posted.about.mockResolvedValueOnce(held());
		posted.about.mockResolvedValue(
			aboutWith({ available: true, liveTurns: 2 }),
		);
		posted.status.mockResolvedValue({ phase: "idle", version: "0.5.2" });
		await renderFromQuery();
		expect(byId("about-install-idle")?.textContent).toBe(
			"Installs when the running turns end",
		);
		await tick(5100);
		expect(byId("about-install-idle")).toBeNull();
		expect(byId("about-install-idle-cancel")).toBeNull();
	});

	it("keeps polling the status and reloads on the new version after About stops showing a hold the server started", async () => {
		const reload = vi
			.spyOn(window.location, "reload")
			.mockImplementation(() => {});
		posted.about.mockResolvedValueOnce(held());
		posted.about.mockResolvedValue(
			aboutWith({ available: true, liveTurns: 0, blockedBy: "busy" }),
		);
		posted.status.mockResolvedValue({ phase: "downloading", version: LATEST });
		await renderFromQuery();
		await tick(5100);
		expect(byId("about-install-idle")).toBeNull();
		const polls = posted.status.mock.calls.length;
		await tick(1600);
		expect(posted.status.mock.calls.length).toBe(polls + 1);
		posted.status.mockResolvedValue({ phase: "done", version: LATEST });
		await tick(1600);
		expect(reload).toHaveBeenCalledOnce();
	});
});
