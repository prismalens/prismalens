// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHostsSettings } from "./GitHostsSettings";

let mockHosts: {
	data: GitHostView[] | undefined;
	isPending: boolean;
	isError: boolean;
	isFetching: boolean;
};
const refetch = vi.fn();
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useGitHosts: () => ({ ...mockHosts, refetch }),
}));
vi.mock("./SourceConnectDialog", () => ({
	SourceConnectDialog: (props: {
		forHost?: string;
		replacing?: { connectionId: string; host: string; label: string };
	}) => (
		<div data-testid="connect-dialog">
			{props.replacing ? JSON.stringify(props.replacing) : props.forHost}
		</div>
	),
}));
vi.mock("./DeleteConnectionDialog", () => ({
	DeleteConnectionDialog: (props: {
		open: boolean;
		connectionId: string | null;
		onDelete: () => Promise<unknown>;
	}) =>
		props.open ? (
			<button
				type="button"
				data-testid="delete-dialog"
				onClick={() => void props.onDelete()}
			>
				{props.connectionId}
			</button>
		) : null,
}));
const deleteConnection = vi.fn(() => Promise.resolve());
vi.mock("@/lib/api/hooks", () => ({
	useDeleteConnection: () => ({ mutateAsync: deleteConnection }),
	useTestConnection: () => ({ mutateAsync: vi.fn() }),
}));
const pin = vi.fn();
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useSetRepositoryCredential: () => ({ mutate: pin }),
}));
// Its row has its own tests.
vi.mock("./SourceDisplaySettings", () => ({ SourceDisplayGroup: () => null }));
vi.mock("./GitLogin", () => ({ GitLogin: () => null }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	refetch.mockReset();
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const github: GitHostView = {
	host: "github.com",
	access: { state: "ready", account: "octo", via: "token" },
	order: ["stored"],
	stored: [],
	env: null,
	machine: null,
	ambiguous: false,
	unpinnedRepos: [],
};
const ok = {
	data: [github],
	isPending: false,
	isError: false,
	isFetching: false,
};

const queryClient = new QueryClient();
const page = () => (
	<QueryClientProvider client={queryClient}>
		<GitHostsSettings />
	</QueryClientProvider>
);
const byId = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const token = (connectionId: string, label: string) => ({
	connectionId,
	label,
	fingerprint: `fp-${connectionId}`,
	status: "ACTIVE",
	testedAt: "2026-10-25T00:00:00Z",
	pinnedRepos: [],
});
const show = async (...data: GitHostView[]) => {
	mockHosts = { ...ok, data };
	await act(async () => root.render(page()));
};

describe("GitHostsSettings stored tokens", () => {
	const ownServer: GitHostView = {
		...github,
		host: "git.corp.example",
		access: undefined,
		stored: [token("conn-own", "work token")],
	};

	it("lists a self-managed host with a stored token and leaves out a host with neither", async () => {
		await show(ownServer, {
			...github,
			host: "unused.example",
			access: undefined,
		});
		expect(
			Array.from(container.querySelectorAll("[data-host]")).map((r) =>
				r.getAttribute("data-host"),
			),
		).toEqual(["git.corp.example"]);
		expect(byId("host-detail")?.textContent).toContain("work token");
		expect(byId("token-state")?.textContent).toBe("Connected");
	});

	it("names the environment variable a host's token comes from", async () => {
		await show({
			...github,
			env: { variable: "GITHUB_TOKEN" } as GitHostView["env"],
		});
		expect(byId("host-detail")?.textContent).toBe(
			"From environmentGITHUB_TOKEN",
		);
	});

	it("adds a token for a host the list does not show by asking for the host first", async () => {
		await show(github);
		await act(async () => byId("git-hosts-add")?.click());
		expect(byId("connect-dialog")?.textContent).toBe("");
	});

	it("opens the replace dialog on the token's connection, host and label", async () => {
		await show(ownServer);
		await act(async () => byId("host-replace-token")?.click());
		expect(JSON.parse(byId("connect-dialog")?.textContent ?? "")).toEqual({
			connectionId: "conn-own",
			host: "git.corp.example",
			label: "work token",
		});
	});

	it("deletes the token the dialog was opened for", async () => {
		await show(ownServer);
		await act(async () => byId("host-delete-token")?.click());
		expect(byId("delete-dialog")?.textContent).toBe("conn-own");
		await act(async () => byId("delete-dialog")?.click());
		expect(deleteConnection).toHaveBeenCalledExactlyOnceWith({
			id: "conn-own",
		});
	});

	it("asks which token an unpinned repository clones with when a host holds two", async () => {
		await show({
			...github,
			ambiguous: true,
			stored: [token("a", "work"), token("b", "home")],
			unpinnedRepos: [
				{ repositoryId: "repo-1", url: "https://github.com/org/repo1" },
			],
		});
		expect(byId("pick-token")?.textContent).toContain(
			"https://github.com/org/repo1",
		);
		expect(byId("pick-token-select")?.getAttribute("aria-label")).toBe(
			"Token for https://github.com/org/repo1",
		);
	});
});

describe("GitHostsSettings background refresh failure", () => {
	it("keeps the Add token dialog mounted and offers retry when a refetch errors with cached data", async () => {
		mockHosts = ok;
		const view = () => root.render(page());
		await act(async () => view());
		await act(async () => {
			document.body
				.querySelector<HTMLButtonElement>(
					'[aria-label="Add token for github.com"]',
				)
				?.click();
		});
		expect(
			document.body.querySelector('[data-testid="connect-dialog"]')
				?.textContent,
		).toBe("github.com");

		mockHosts = { ...ok, isError: true };
		await act(async () => view());

		expect(
			document.body.querySelector('[data-testid="connect-dialog"]')
				?.textContent,
		).toBe("github.com");
		const problem = document.body.querySelector(
			'[data-testid="state-problem"]',
		);
		expect(problem?.textContent).toContain("Could not check Git hosts.");
		await act(async () => {
			problem?.querySelector<HTMLButtonElement>("button")?.click();
		});
		expect(refetch).toHaveBeenCalledTimes(1);
	});
});
