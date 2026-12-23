// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CODE_HOSTS, memberOf } from "@prismalens/config/code-hosts";
import type { GitHostView } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRepoPicker, hostChoices } from "./HostRepoPicker";

const { useHostRepositoriesMock } = vi.hoisted(() => ({
	useHostRepositoriesMock: vi.fn(),
}));

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => true,
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useHostRepositories: (host: string | null, search: string) =>
		useHostRepositoriesMock(host, search),
}));

vi.mock("@/components/settings/SourceConnectDialog", () => ({
	SourceConnectDialog: ({ forHost }: { forHost: string }) => (
		<div data-testid="connect-dialog">{forHost}</div>
	),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	useHostRepositoriesMock.mockReset();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("HostRepoPicker", () => {
	it("lists GitHub, GitLab and Bitbucket disconnected when no host has a credential", () => {
		expect(hostChoices([])).toEqual([
			{
				host: "github.com",
				label: "GitHub",
				kindId: "github",
				connected: false,
			},
			{
				host: "gitlab.com",
				label: "GitLab",
				kindId: "gitlab",
				connected: false,
			},
			{
				host: "bitbucket.org",
				label: "Bitbucket",
				kindId: "bitbucket",
				connected: false,
			},
		]);
	});

	it("keeps the declared order when only GitLab is connected", () => {
		const gitlabView: GitHostView = {
			host: "gitlab.com",
			order: ["stored"],
			stored: [
				{
					connectionId: "conn-gitlab-1",
					label: "Personal Access Token",
					fingerprint: "fp-gitlab",
					status: "ACTIVE",
					testedAt: "2026-11-01T00:00:00Z",
					pinnedRepos: [],
				},
			],
			env: null,
			machine: null,
			ambiguous: false,
			unpinnedRepos: [],
		};

		expect(hostChoices([gitlabView])).toEqual([
			{
				host: "github.com",
				label: "GitHub",
				kindId: "github",
				connected: false,
			},
			{
				host: "gitlab.com",
				label: "GitLab",
				kindId: "gitlab",
				connected: true,
			},
			{
				host: "bitbucket.org",
				label: "Bitbucket",
				kindId: "bitbucket",
				connected: false,
			},
		]);
	});

	const hostView = (over: Partial<GitHostView>): GitHostView => ({
		host: "github.com",
		order: ["stored", "env", "machine"],
		stored: [
			{
				connectionId: "conn-1",
				label: "Personal Access Token",
				fingerprint: "fp",
				status: "ACTIVE",
				testedAt: "2026-11-01T00:00:00Z",
				pinnedRepos: [],
			},
		],
		env: { variable: "GITHUB_TOKEN", fingerprint: "fp-env" },
		machine: { helper: "osxkeychain" },
		ambiguous: false,
		unpinnedRepos: [],
		...over,
	});
	const github = (hosts: GitHostView[]) =>
		hostChoices(hosts).find((c) => c.host === "github.com");

	it.each(["signed-out", "unknown"] as const)(
		"does not offer Browse when access is %s, whatever helper, env or active token is configured",
		(state) => {
			expect(github([hostView({ access: { state } })])).toMatchObject({
				connected: false,
				access: { state },
			});
		},
	);

	it("offers Browse when access is ready via gh, with no helper, saved token or env", () => {
		const access = { state: "ready", account: "octocat", via: "gh" } as const;
		expect(
			github([hostView({ access, stored: [], env: null, machine: null })]),
		).toMatchObject({ connected: true, access });
	});

	it("lists a host no member names after the declared ones, under the member that claims it", () => {
		const selfManaged: GitHostView = {
			host: "git.corp.example",
			order: ["env"],
			stored: [],
			env: { variable: "GITLAB_TOKEN", fingerprint: "fp" },
			machine: null,
			ambiguous: false,
			unpinnedRepos: [],
		};
		expect(
			hostChoices([selfManaged]).map((c) => [c.host, c.kindId, c.connected]),
		).toEqual([
			["github.com", "github", false],
			["gitlab.com", "gitlab", false],
			["bitbucket.org", "bitbucket", false],
			["git.corp.example", "gitlab", true],
		]);
	});

	it("lists a host's choice for every code host in the registry, in its order", () => {
		expect(hostChoices([]).map((c) => c.kindId)).toEqual(
			CODE_HOSTS.map((c) => memberOf(c)),
		);
	});

	it("shows Connect GitHub for a none credential and opens the connect dialog for github.com", async () => {
		useHostRepositoriesMock.mockReturnValue({
			data: { credential: "none", repositories: [] },
			isLoading: false,
			error: null,
			refetch: vi.fn(),
		});

		const onChoose = vi.fn();

		await act(async () => {
			root.render(
				<HostRepoPicker
					choice={{
						host: "github.com",
						label: "GitHub",
						kindId: "github",
						connected: false,
					}}
					onChoose={onChoose}
					pending={false}
				/>,
			);
		});

		expect(container.textContent).toContain("Connect GitHub");

		const connectButton = container.querySelector<HTMLButtonElement>(
			'[data-testid="host-repos-connect-button"]',
		);
		await act(async () => {
			connectButton?.click();
		});

		const connectDialog = container.querySelector(
			'[data-testid="connect-dialog"]',
		);
		expect(connectDialog?.textContent).toBe("github.com");
	});

	it("renders repository items for resolved credential and updates hook on search input", async () => {
		useHostRepositoriesMock.mockReturnValue({
			data: {
				credential: "resolved",
				repositories: [
					{
						fullName: "prismalens/frontend",
						url: "https://github.com/prismalens/frontend.git",
						ownerAvatarUrl: null,
						private: false,
						pushedAt: null,
					},
					{
						fullName: "prismalens/api",
						url: "https://github.com/prismalens/api.git",
						ownerAvatarUrl: null,
						private: true,
						pushedAt: null,
					},
				],
				hasMore: false,
			},
			isLoading: false,
			error: null,
			refetch: vi.fn(),
		});

		const onChoose = vi.fn();

		await act(async () => {
			root.render(
				<HostRepoPicker
					choice={{
						host: "github.com",
						label: "GitHub",
						kindId: "github",
						connected: true,
					}}
					onChoose={onChoose}
					pending={false}
				/>,
			);
		});

		const buttons = container.querySelectorAll<HTMLButtonElement>(
			'[data-testid="host-repo"]',
		);
		expect(buttons.length).toBe(2);

		await act(async () => {
			buttons[1].click();
		});
		expect(onChoose).toHaveBeenCalledWith(
			"https://github.com/prismalens/api.git",
		);

		const searchInput = container.querySelector<HTMLInputElement>(
			'[data-testid="host-repos-search"]',
		);
		expect(searchInput).not.toBeNull();
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(searchInput as HTMLInputElement, "api");
			(searchInput as HTMLInputElement).dispatchEvent(
				new Event("input", { bubbles: true }),
			);
		});

		await vi.waitFor(() => {
			expect(useHostRepositoriesMock).toHaveBeenLastCalledWith(
				"github.com",
				"api",
			);
		});
	});

	it("displays No repositories for empty repository list with no search text", async () => {
		useHostRepositoriesMock.mockReturnValue({
			data: {
				credential: "resolved",
				repositories: [],
				hasMore: false,
			},
			isLoading: false,
			error: null,
			refetch: vi.fn(),
		});

		const onChoose = vi.fn();

		await act(async () => {
			root.render(
				<HostRepoPicker
					choice={{
						host: "github.com",
						label: "GitHub",
						kindId: "github",
						connected: true,
					}}
					onChoose={onChoose}
					pending={false}
				/>,
			);
		});

		const empty = container.querySelector('[data-testid="host-repos-empty"]');
		expect(empty?.textContent).toBe("No repositories");
	});
});
