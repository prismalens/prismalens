// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PreRunDetail, PreRunSource } from "@prismalens/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preRunRead, snapshotLine } from "./PreRunCoverage";
import { RunRunbooks } from "./RunRunbooks";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, ...props }: { children?: React.ReactNode }) =>
		createElement("a", props, children),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

const sampleSources: PreRunSource[] = [
	{
		kind: "prometheus",
		label: "Prometheus",
		from: "set",
		status: "found",
		detail: "10 metrics",
	},
	{
		kind: "alertmanager",
		label: "Alertmanager",
		from: "env",
		status: "empty",
		detail: "No alerts",
	},
	{
		kind: "loki",
		label: "Loki",
		from: "set",
		status: "skipped",
		detail: "Auth refused",
	},
];

describe("snapshotLine and preRunRead (#848 case 23)", () => {
	const readyPreRun: PreRunDetail = {
		state: "ready",
		fetchedAt: "2026-10-25T00:00:00Z",
		window: { start: "2026-10-25T00:00:00Z", end: "2026-10-25T01:00:00Z" },
		notConfigured: [],
		runbooks: [],
		files: [],
		sources: sampleSources,
		checkoutsSkipped: [],
	};

	const notSavedPreRun: PreRunDetail = {
		state: "not-saved",
		saveError: "disk full",
		fetchedAt: "2026-10-25T00:00:00Z",
		window: { start: "2026-10-25T00:00:00Z", end: "2026-10-25T01:00:00Z" },
		notConfigured: [],
		runbooks: [],
		files: [],
		sources: sampleSources,
		checkoutsSkipped: [],
	};

	const unavailablePreRun: PreRunDetail = {
		state: "unavailable",
		reason: "no snapshot stored",
		checkoutsSkipped: [],
	};

	it("computes snapshotLine for null, unavailable, ready, and not-saved", () => {
		expect(snapshotLine(null)).toBe("No snapshot");
		expect(snapshotLine(undefined)).toBe("No snapshot");
		expect(snapshotLine(unavailablePreRun)).toBe("No snapshot");
		expect(snapshotLine(readyPreRun)).toBe("2 read, 1 skipped");
		expect(snapshotLine(notSavedPreRun)).toBe("2 read, 1 skipped, not saved");
	});

	it("computes preRunRead returning null for null, undefined, unavailable, and returning object otherwise", () => {
		expect(preRunRead(null)).toBeNull();
		expect(preRunRead(undefined)).toBeNull();
		expect(preRunRead(unavailablePreRun)).toBeNull();
		expect(preRunRead(readyPreRun)).toBe(readyPreRun);
		expect(preRunRead(notSavedPreRun)).toBe(notSavedPreRun);
	});
});

describe("RunRunbooks on a detail (#848 case 24)", () => {
	it("renders runbooks-no-snapshot for unavailable detail", async () => {
		const preRun: PreRunDetail = {
			state: "unavailable",
			reason: "missing",
			checkoutsSkipped: [],
		};

		await act(async () => {
			root.render(createElement(RunRunbooks, { runId: "run-1", preRun }));
		});
		expect(
			container.querySelector('[data-testid="runbooks-no-snapshot"]'),
		).not.toBeNull();
	});

	it("lists runbooks on a not-saved detail", async () => {
		const preRun: PreRunDetail = {
			state: "not-saved",
			saveError: "error",
			fetchedAt: "2026-10-25T00:00:00Z",
			window: { start: "2026-10-25T00:00:00Z", end: "2026-10-25T01:00:00Z" },
			notConfigured: [],
			files: [],
			sources: [],
			checkoutsSkipped: [],
			runbooks: [
				{
					title: "Deploy guide",
					path: "docs/deploy.md",
					service: "auth-service",
					origin: "repo",
				},
			],
		};

		await act(async () => {
			root.render(createElement(RunRunbooks, { runId: "run-1", preRun }));
		});
		expect(
			container.querySelectorAll('[data-testid="runbook-card"]').length,
		).toBe(1);
	});

	it("runbooksSkipped wins over an empty list on a detail", async () => {
		const preRun: PreRunDetail = {
			state: "ready",
			fetchedAt: "2026-10-25T00:00:00Z",
			window: { start: "2026-10-25T00:00:00Z", end: "2026-10-25T01:00:00Z" },
			notConfigured: [],
			files: [],
			sources: [],
			checkoutsSkipped: [],
			runbooks: [],
			runbooksSkipped: "the scan timed out",
		};

		await act(async () => {
			root.render(createElement(RunRunbooks, { runId: "run-1", preRun }));
		});
		expect(
			container.querySelector('[data-testid="runbooks-skipped"]'),
		).not.toBeNull();
	});
});
