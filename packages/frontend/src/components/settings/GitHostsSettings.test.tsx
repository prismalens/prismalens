// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView } from "@prismalens/contracts";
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
	SourceConnectDialog: (props: { forHost?: string }) => (
		<div data-testid="connect-dialog">{props.forHost}</div>
	),
}));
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

describe("GitHostsSettings background refresh failure", () => {
	it("keeps the Add token dialog mounted and offers retry when a refetch errors with cached data", async () => {
		mockHosts = ok;
		const view = () => root.render(<GitHostsSettings />);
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
