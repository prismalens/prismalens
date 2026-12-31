// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHookWithApp } from "@/test/render";
import { useManagedInstall, useManagedJobs } from "./use-managed-agents";
import { useHarnesses, useHarnessSettings } from "./use-settings-orpc";

const api = vi.hoisted(() => ({
	status: vi.fn(),
	install: vi.fn(),
	cancel: vi.fn(),
	harnesses: vi.fn(),
	settings: vi.fn(),
}));

vi.mock("../orpc-client", async () => {
	const { createTanstackQueryUtils } = await import("@orpc/tanstack-query");
	return {
		orpc: createTanstackQueryUtils({
			agents: {
				managed: {
					status: api.status,
					install: api.install,
					cancel: api.cancel,
				},
			},
			settings: {
				harnesses: {
					getSettings: api.settings,
					getHarnesses: api.harnesses,
				},
			},
		}),
	};
});

const operation = { agent: "opencode" as const, id: "run", version: "1.2.3" };

beforeEach(() => {
	notifyManager.setNotifyFunction((notify) => act(notify));
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	for (const f of Object.values(api)) f.mockReset();
	api.settings.mockResolvedValue({ canEditRuntime: true });
	api.harnesses.mockResolvedValue({ harnesses: [] });
	api.cancel.mockResolvedValue({});
});

afterEach(() => {
	notifyManager.setNotifyFunction((notify) => notify());
	vi.useRealTimers();
});

describe("useManagedInstall (#1557)", () => {
	it("can still cancel an accepted install whose first status refresh fails, and polls until the status reads again", async () => {
		let accepted = false;
		let offline = true;
		api.status.mockImplementation(async (input: { agent?: string }) => {
			if (input.agent)
				return { jobs: [], offer: { version: "1.2.3", source: "npm" } };
			if (!accepted) return { jobs: [], offer: null };
			if (offline) throw new Error("offline");
			return { jobs: [{ ...operation, phase: "checking" }], offer: null };
		});
		api.install.mockImplementation(async () => {
			accepted = true;
			return operation;
		});
		const hook = await renderHookWithApp(() =>
			useManagedInstall("opencode", true),
		);
		await vi.waitFor(() =>
			expect(hook.result.current.offer).toEqual({
				version: "1.2.3",
				source: "npm",
			}),
		);

		await act(async () => hook.result.current.start());
		await vi.waitFor(() => expect(hook.result.current.pending).toBe(false));

		await vi.waitFor(() => expect(hook.result.current.job?.id).toBe("run"));
		await act(async () => hook.result.current.cancel());
		await vi.waitFor(() =>
			expect(api.cancel.mock.calls.map(([input]) => input)).toEqual([
				{ agent: "opencode", id: "run" },
			]),
		);

		offline = false;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000);
		});
		await vi.waitFor(() =>
			expect(hook.result.current.job?.phase).toBe("checking"),
		);
		await hook.unmount();
	});
});

describe("useManagedJobs (#1557)", () => {
	it("re-reads harness status and settings when an install fails, keeping the failed reason", async () => {
		let failed = false;
		api.status.mockImplementation(async () => ({
			jobs: [
				failed
					? {
							...operation,
							phase: "finished",
							outcome: {
								...operation,
								kind: "agent-install",
								destination: "agent-settings",
								occurredAt: "2026-01-01T00:00:00.000Z",
								result: "failed",
								reason: "The check did not pass.",
							},
						}
					: { ...operation, phase: "downloading" },
			],
			offer: null,
		}));
		api.harnesses.mockImplementation(async () => ({
			harnesses: [],
			read: failed ? "committed" : "before",
		}));
		api.settings.mockImplementation(async () => ({
			canEditRuntime: true,
			read: failed ? "committed" : "before",
		}));
		const hook = await renderHookWithApp(() => ({
			jobs: useManagedJobs(),
			harnesses: useHarnesses(),
			settings: useHarnessSettings(),
		}));
		const read = () => ({
			harnesses: (hook.result.current.harnesses.data as { read?: string })
				?.read,
			settings: (hook.result.current.settings.data as { read?: string })?.read,
		});
		await vi.waitFor(() => {
			expect(hook.result.current.jobs[0]?.phase).toBe("downloading");
			expect(read()).toEqual({ harnesses: "before", settings: "before" });
		});

		failed = true;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1000);
		});
		await vi.waitFor(() =>
			expect(hook.result.current.jobs[0]?.outcome?.result).toBe("failed"),
		);
		await vi.waitFor(() =>
			expect(read()).toEqual({
				harnesses: "committed",
				settings: "committed",
			}),
		);
		expect(hook.result.current.jobs[0]?.outcome?.reason).toBe(
			"The check did not pass.",
		);
		await hook.unmount();
	});
});

describe("useManagedInstall after a finished update", () => {
	it("still offers the agent's install", async () => {
		const done = { ...operation, target: "cli" as const };
		api.status.mockImplementation(async (input: { agent?: string }) =>
			input.agent
				? { jobs: [], offer: { version: "1.3.0", source: "npm" } }
				: {
						jobs: [
							{
								...done,
								phase: "finished",
								outcome: {
									...done,
									kind: "agent-install",
									destination: "agent-settings",
									occurredAt: "2026-01-01T00:00:00.000Z",
									result: "installed",
								},
							},
						],
						offer: null,
					},
		);
		const hook = await renderHookWithApp(() => ({
			jobs: useManagedJobs(),
			install: useManagedInstall("opencode", true),
		}));
		await vi.waitFor(() =>
			expect(hook.result.current.jobs.map((job) => job.id)).toEqual(["run"]),
		);

		await vi.waitFor(() =>
			expect(hook.result.current.install.offer).toEqual({
				version: "1.3.0",
				source: "npm",
			}),
		);
		expect(hook.result.current.install.job).toBeUndefined();
		await hook.unmount();
	});
});
