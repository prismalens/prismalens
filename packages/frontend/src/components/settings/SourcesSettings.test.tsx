// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AuthTemplateResponse,
	ConnectionWithIntegration,
	GitHostView,
	SourceRow,
} from "@prismalens/contracts/schemas";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostDetail } from "./SourceDetail";
import { SourcesSettings } from "./SourcesSettings";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockData = {
	sources: [] as SourceRow[],
	gitHosts: [] as GitHostView[],
};

const mockHooks = {
	connections: [] as ConnectionWithIntegration[],
	templates: [] as AuthTemplateResponse[],
};

const pinMutate = vi.fn();

// Its rows have their own tests.
vi.mock("./SourceDisplaySettings", () => ({ SourceDisplayGroup: () => null }));
vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({
		invalidateQueries: vi.fn(),
	}),
	useMutation: () => ({
		mutate: pinMutate,
		isPending: false,
	}),
}));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		sources: {
			key: () => ["sources"],
		},
		repositories: {
			setCredential: {
				mutationOptions: () => ({}),
			},
		},
	},
}));

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useSourcesOverview: () => ({
		// A fresh object, as a refetch gives, so swapping the rows reaches the memo.
		data: { ...mockData },
		isError: false,
		isPending: false,
		refetch: vi.fn(),
	}),
	useSourcesPreRun: () => ({
		data: { kinds: [] },
	}),
	useSetRepositoryCredential: () => ({
		mutate: pinMutate,
		isPending: false,
	}),
	useTestConnection: () => ({
		mutateAsync: vi.fn(),
		isPending: false,
	}),
	useTestSource: () => ({
		mutateAsync: vi.fn(),
		reset: vi.fn(),
		isPending: false,
		error: null,
	}),
	useConnectSource: () => ({
		mutateAsync: vi.fn(),
		reset: vi.fn(),
		isPending: false,
		error: null,
	}),
}));

vi.mock("@/lib/api/hooks", () => ({
	useIntegrations: () => ({ data: [] }),
	useTemplates: () => ({ data: mockHooks.templates }),
	useConnections: () => ({ data: mockHooks.connections }),
	useDeleteConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useCreateConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useCreateIntegration: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useDeleteIntegration: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useUpdateConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useTestConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useConnectionDeletionImpact: () => ({ data: null, isLoading: false }),
}));

vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "(max-width: 767px)",
	SIDEBAR_FULL: "(min-width: 1280px)",
	useMediaQuery: () => false,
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
	mockHooks.connections = [];
	mockHooks.templates = [];
	vi.restoreAllMocks();
});

describe("SourcesSettings (cases 4, 9, and Many layout)", () => {
	it("renders Overrides note when overridesEnv is present (case 4)", async () => {
		mockData.sources = [
			{
				connectionId: "s1",
				kind: "prometheus",
				label: "Prometheus",
				address: "http://localhost:9090",
				status: "ACTIVE",
				testedAt: "2026-10-25T00:00:00Z",
				problem: null,
				lastErrorMessage: null,
				credential: "stored",
				credentialKind: "bearer",
				overridesEnv: "PROMETHEUS_TOKEN",
				alsoInAlertIntake: false,
				usedBy: [],
			},
		];
		mockData.gitHosts = [];

		await act(async () => root.render(createElement(SourcesSettings)));
		const overrides = container.querySelector(
			'[data-testid="source-overrides"]',
		);
		expect(overrides).not.toBeNull();
		expect(overrides?.textContent).toContain("PROMETHEUS_TOKEN");
	});

	it("renders Also in Alert intake only when not overridden (case 9)", async () => {
		mockData.sources = [
			{
				connectionId: "s2",
				kind: "alertmanager",
				label: "Alertmanager",
				address: "http://localhost:9093",
				status: "ACTIVE",
				testedAt: "2026-10-25T00:00:00Z",
				problem: null,
				lastErrorMessage: null,
				credential: "none",
				alsoInAlertIntake: true,
				usedBy: [],
			},
			{
				connectionId: "s3",
				kind: "prometheus",
				label: "Prom 2",
				address: "http://localhost:9091",
				status: "ACTIVE",
				testedAt: "2026-10-25T00:00:00Z",
				problem: null,
				lastErrorMessage: null,
				credential: "stored",
				credentialKind: "bearer",
				overridesEnv: "PROM_KEY",
				alsoInAlertIntake: true,
				usedBy: [],
			},
		];
		mockData.gitHosts = [];

		await act(async () => root.render(createElement(SourcesSettings)));
		const alsoInNotes = container.querySelectorAll(
			'[data-testid="source-also-in"]',
		);
		expect(alsoInNotes.length).toBe(1);
		expect(alsoInNotes[0]?.textContent).toContain("Also in Alert intake");
	});

	it("switches to sources-many layout with tiles when > 8 items exist", async () => {
		mockData.sources = Array.from({ length: 9 }).map((_, i) => ({
			connectionId: `s-${i}`,
			kind: "prometheus",
			label: `Prometheus ${i}`,
			address: `http://localhost:${9090 + i}`,
			status: i === 0 ? "ERROR" : "ACTIVE",
			testedAt: "2026-10-25T00:00:00Z",
			problem: i === 0 ? "cant-reach" : null,
			lastErrorMessage: null,
			credential: "none",
			alsoInAlertIntake: false,
			usedBy: [],
		}));
		mockData.gitHosts = [];

		await act(async () => root.render(createElement(SourcesSettings)));
		const many = container.querySelector('[data-testid="sources-many"]');
		expect(many).not.toBeNull();
		expect(
			container.querySelector('[data-testid="sources-tile-all"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="sources-tile-attention"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="sources-tile-unused"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="sources-search"]'),
		).not.toBeNull();
	});

	it("opens the source a coverage Fix names, Few and Many (#848)", async () => {
		const row = (i: number): SourceRow => ({
			connectionId: `s-${i}`,
			kind: "prometheus",
			label: `Prometheus ${i}`,
			address: `http://localhost:${9090 + i}`,
			status: "ACTIVE",
			testedAt: "2026-10-25T00:00:00Z",
			problem: null,
			lastErrorMessage: null,
			credential: "none",
			alsoInAlertIntake: false,
			usedBy: [],
		});
		mockData.gitHosts = [];
		mockData.sources = [0, 1, 2].map(row);
		await act(async () =>
			root.render(createElement(SourcesSettings, { source: "s-1" })),
		);
		const open = Array.from(
			container.querySelectorAll('[data-testid="source-row"]'),
		).filter((r) => r.querySelector('[data-testid="source-detail"]'));
		expect(open.map((r) => r.getAttribute("data-source"))).toEqual([
			"Prometheus 1",
		]);

		await act(async () => root.unmount());
		root = createRoot(container);
		mockData.sources = Array.from({ length: 9 }, (_, i) => row(i));
		await act(async () =>
			root.render(createElement(SourcesSettings, { source: "s-4" })),
		);
		const selected = container.querySelectorAll('[aria-selected="true"]');
		expect(
			Array.from(selected).map((r) => r.getAttribute("data-source")),
		).toEqual(["Prometheus 4"]);
	});

	it("follows the source when it changes while mounted, Few and Many (#848)", async () => {
		const row = (i: number): SourceRow => ({
			connectionId: `s-${i}`,
			kind: "prometheus",
			label: `Prometheus ${i}`,
			address: `http://localhost:${9090 + i}`,
			status: "ACTIVE",
			testedAt: "2026-10-25T00:00:00Z",
			problem: null,
			lastErrorMessage: null,
			credential: "none",
			alsoInAlertIntake: false,
			usedBy: [],
		});
		const openRows = () =>
			Array.from(container.querySelectorAll('[data-testid="source-row"]'))
				.filter((r) => r.querySelector('[data-testid="source-detail"]'))
				.map((r) => r.getAttribute("data-source"));
		const selectedRows = () =>
			Array.from(container.querySelectorAll('[aria-selected="true"]')).map(
				(r) => r.getAttribute("data-source"),
			);
		mockData.gitHosts = [];
		mockData.sources = [0, 1, 2].map(row);
		for (const source of ["s-1", "s-2"])
			await act(async () =>
				root.render(createElement(SourcesSettings, { source })),
			);
		expect(openRows()).toEqual(["Prometheus 2"]);

		mockData.sources = Array.from({ length: 9 }, (_, i) => row(i));
		for (const source of ["s-4", "s-6"])
			await act(async () =>
				root.render(createElement(SourcesSettings, { source })),
			);
		expect(selectedRows()).toEqual(["Prometheus 6"]);
	});

	it("keeps an open edit and its draft when the source changes (#848)", async () => {
		const row = (i: number): SourceRow => ({
			connectionId: `s-${i}`,
			kind: "prometheus",
			label: `Prometheus ${i}`,
			address: `http://localhost:${9090 + i}`,
			status: "ACTIVE",
			testedAt: "2026-10-25T00:00:00Z",
			problem: null,
			lastErrorMessage: null,
			credential: "none",
			alsoInAlertIntake: false,
			usedBy: [],
		});
		mockData.gitHosts = [];
		mockData.sources = [0, 1, 2].map(row);
		mockHooks.templates = [
			{
				id: "prometheus",
				name: "Prometheus",
				version: "1.0",
				category: "metrics",
				authMode: "basic",
				hasOAuth: false,
				authModeLabel: "Basic",
				connectionCreationMode: "form",
				postCreationAction: "none",
				connectionFields: [
					{ name: "baseUrl", label: "Address", type: "string" },
				],
			},
		];
		mockHooks.connections = [
			{
				id: "s-1",
				integrationId: "i-1",
				label: "Prometheus 1",
				status: "ACTIVE",
				tokenExpiresAt: null,
				grantedScopes: [],
				lastUsedAt: null,
				lastRefreshedAt: null,
				lastErrorMessage: null,
				lastErrorAt: null,
				consecutiveErrors: 0,
				createdAt: "2026-10-25T00:00:00Z",
				updatedAt: "2026-10-25T00:00:00Z",
				baseUrl: "http://localhost:9091",
				templateId: "prometheus",
			},
		];
		await act(async () =>
			root.render(createElement(SourcesSettings, { source: "s-1" })),
		);
		const edit = container.querySelector<HTMLButtonElement>(
			'[data-testid="source-edit"]',
		);
		await act(async () => edit?.click());
		const address = () =>
			document.getElementById("cred-baseUrl") as HTMLInputElement | null;
		const input = address();
		expect(input?.value).toBe("http://localhost:9091");
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, "http://draft:9091");
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(address()?.value).toBe("http://draft:9091");

		await act(async () =>
			root.render(createElement(SourcesSettings, { source: "s-2" })),
		);
		expect(address()?.value).toBe("http://draft:9091");
		const open = Array.from(
			container.querySelectorAll('[data-testid="source-row"]'),
		).filter((r) => r.querySelector('[data-testid="source-detail"]'));
		expect(open.map((r) => r.getAttribute("data-source"))).toEqual([
			"Prometheus 2",
		]);
	});

	it("renders pick-token-select for unpinned repositories (case 8)", async () => {
		const host: GitHostView = {
			host: "github.com",
			order: ["stored"],
			ambiguous: true,
			stored: [
				{
					connectionId: "conn-1",
					label: "Personal Token",
					fingerprint: "fp-1",
					status: "ACTIVE",
					testedAt: "2026-10-25T00:00:00Z",
					pinnedRepos: [],
				},
			],
			env: null,
			machine: null,
			unpinnedRepos: [
				{
					repositoryId: "repo-1",
					url: "https://github.com/org/repo1",
				},
			],
		};

		await act(async () =>
			root.render(
				createElement(HostDetail, {
					host,
					actions: {
						onEdit: vi.fn(),
						onDelete: vi.fn(),
						onAddToken: vi.fn(),
						onReplaceToken: vi.fn(),
					},
				}),
			),
		);

		const select = container.querySelector('[data-testid="pick-token-select"]');
		expect(select).not.toBeNull();
	});

	describe("a git host with one stored token", () => {
		const host: GitHostView = {
			host: "bitbucket.org",
			order: ["stored"],
			ambiguous: false,
			stored: [
				{
					connectionId: "conn-bb",
					label: "work token",
					fingerprint: "fp-bb",
					status: "ACTIVE",
					testedAt: "2026-10-25T00:00:00Z",
					pinnedRepos: [],
				},
			],
			env: null,
			machine: null,
			unpinnedRepos: [],
		};
		const press = async (testId: string) =>
			act(async () =>
				container
					.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
					?.click(),
			);

		it("reads 1 token stored once when its row is open, as when it is closed", async () => {
			mockData.sources = [];
			mockData.gitHosts = [host];
			await act(async () => root.render(createElement(SourcesSettings)));
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>('[data-testid="source-row"] button')
					?.click(),
			);
			expect(
				container.querySelector('[data-testid="host-detail"]'),
			).not.toBeNull();
			expect(
				Array.from(
					container.querySelectorAll('[data-testid="source-credential"]'),
				).map((chip) => chip.textContent),
			).toEqual(["1 token stored"]);
			expect(container.textContent?.match(/token stored/g)).toHaveLength(1);
		});

		it("names the code host on the row and in the detail's Replace token action", async () => {
			mockData.sources = [];
			mockData.gitHosts = [host];
			await act(async () => root.render(createElement(SourcesSettings)));
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>('[data-testid="source-row"] button')
					?.click(),
			);
			expect(container.textContent).toContain("Bitbucket");
			expect(
				container.querySelector('[data-testid="host-replace-token"]')
					?.textContent,
			).toBe("Replace token");
		});

		it("hands the token's connection, host and label to onReplaceToken", async () => {
			const onReplaceToken = vi.fn();
			await act(async () =>
				root.render(
					createElement(HostDetail, {
						host,
						actions: {
							onEdit: vi.fn(),
							onDelete: vi.fn(),
							onAddToken: vi.fn(),
							onReplaceToken,
						},
					}),
				),
			);
			expect(container.textContent).not.toContain("token stored");
			await press("host-replace-token");
			expect(onReplaceToken).toHaveBeenCalledExactlyOnceWith({
				connectionId: "conn-bb",
				host: "bitbucket.org",
				label: "work token",
			});
		});

		it("opens the replace dialog on that token from the page", async () => {
			mockData.sources = [];
			mockData.gitHosts = [host];
			await act(async () => root.render(createElement(SourcesSettings)));
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>('[data-testid="source-row"] button')
					?.click(),
			);
			await press("host-replace-token");
			expect(
				document.body.querySelector('[role="dialog"] h2')?.textContent,
			).toBe('Replace the "work token" token');
		});
	});
});
