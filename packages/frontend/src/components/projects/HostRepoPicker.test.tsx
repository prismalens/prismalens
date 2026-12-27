// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CODE_HOSTS, memberOf } from "@prismalens/config/code-hosts";
import type {
	GitHostView,
	HostRepository,
	Repository,
} from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HostChoice, HostRepoPicker, hostChoices } from "./HostRepoPicker";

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

/** `ui` as the one page of a real router, so its links are the app's own. */
async function routed(ui: ReactNode) {
	const router = createRouter({
		routeTree: createRootRoute({ component: () => ui }),
		history: createMemoryHistory(),
	});
	await router.load();
	return <RouterProvider router={router} />;
}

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
				saved: true,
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

	const github_: HostChoice = {
		host: "github.com",
		label: "GitHub",
		kindId: "github",
		connected: true,
	};
	const repo = (fullName: string, over: Partial<HostRepository> = {}) => ({
		fullName,
		url: `https://github.com/${fullName}.git`,
		private: false,
		pushedAt: null,
		...over,
	});
	const show = async (
		repositories: HostRepository[],
		{
			picked = "",
			projects = [] as Repository[],
			onPick = vi.fn(),
			hasMore = false,
		} = {},
	) => {
		useHostRepositoriesMock.mockReturnValue({
			data: { credential: "resolved", repositories, hasMore },
			isLoading: false,
			error: null,
			refetch: vi.fn(),
		});
		const page = await routed(
			<HostRepoPicker
				choice={github_}
				picked={picked}
				onPick={onPick}
				onToken={vi.fn()}
				projects={projects}
			/>,
		);
		await act(async () => root.render(page));
		return {
			onPick,
			rows: () => [
				...container.querySelectorAll<HTMLButtonElement>(
					'[data-testid="host-repo"]',
				),
			],
		};
	};

	it("selects the pressed repository, naming what stands behind it", async () => {
		const p = await show([repo("prismalens/frontend"), repo("prismalens/api")]);
		await act(async () => p.rows()[1]?.click());
		expect(p.onPick).toHaveBeenCalledExactlyOnceWith({
			is: "repo",
			source: "https://github.com/prismalens/api.git",
			name: "api",
			host: "github.com",
			repository: "prismalens/api",
			adds: true,
		});
	});

	it("marks only the picked repository as pressed", async () => {
		const p = await show(
			[repo("prismalens/frontend"), repo("prismalens/api")],
			{
				picked: "https://github.com/prismalens/api.git",
			},
		);
		expect(p.rows().map((r) => r.getAttribute("aria-pressed"))).toEqual([
			"false",
			"true",
		]);
	});

	it("drops the pick and searches the host as text is typed", async () => {
		const p = await show([repo("prismalens/api")]);
		const input = container.querySelector<HTMLInputElement>(
			'[data-testid="host-repos-search"]',
		) as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, "api");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(p.onPick).toHaveBeenCalledExactlyOnceWith(null);
		await vi.waitFor(() => {
			expect(useHostRepositoriesMock).toHaveBeenLastCalledWith(
				"github.com",
				"api",
			);
		});
	});

	it("says a repository is private and archived beside its name, then what it is", async () => {
		const p = await show([
			repo("acme/shop", {
				private: true,
				archived: true,
				description: "The store.",
				language: "TypeScript",
				topics: ["web", "api", "shop", "extra"],
				pushedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
			}),
		]);
		const row = p.rows()[0] as HTMLElement;
		expect(
			[...row.querySelectorAll("svg[aria-label]")].map((s) =>
				s.getAttribute("aria-label"),
			),
		).toEqual(["Private", "Archived"]);
		expect(
			row.querySelector('[data-testid="host-repo-about"]')?.textContent,
		).toBe("TypeScriptThe store.webapi");
		expect(row.textContent?.endsWith("2h")).toBe(true);
	});

	it("shows nothing for a fact a repository does not have", async () => {
		const p = await show([repo("acme/shop")]);
		const row = p.rows()[0] as HTMLElement;
		expect(row.querySelector('[data-testid="host-repo-about"]')).toBeNull();
		expect(row.querySelector("svg[aria-label]")).toBeNull();
		expect(row.textContent).toBe("Sacme/shop");
	});

	it("says there are more when the host has them", async () => {
		await show([repo("acme/shop")], { hasMore: true });
		expect(container.textContent).toContain("Search to find more");
	});

	it("says a repository that is a project already is one", async () => {
		const p = await show([repo("acme/shop")], {
			projects: [
				{
					id: "p1",
					sourceKind: "url",
					subPath: null,
					place: {
						state: "here",
						branch: null,
						remote: {
							host: "github.com",
							name: "acme/shop",
							url: "https://github.com/acme/shop",
						},
					},
				} as Repository,
			],
		});
		await act(async () => p.rows()[0]?.click());
		expect(p.onPick.mock.lastCall?.[0]).toMatchObject({
			already: "p1",
			adds: false,
		});
	});

	it("displays No repositories for empty repository list with no search text", async () => {
		await show([]);
		const empty = container.querySelector('[data-testid="host-repos-empty"]');
		expect(empty?.textContent).toBe("No repositories");
	});

	describe("the account in use", () => {
		const change = () =>
			[...container.querySelectorAll<HTMLElement>("a, button")].find(
				(e) => e.textContent === "Change account",
			);
		/** What stands beside the search. */
		const beside = () => change()?.parentElement?.textContent;
		const onToken = vi.fn();
		const open = async (
			choice: HostChoice,
			answer: { error?: Error; repositories?: HostRepository[] },
		) => {
			onToken.mockReset();
			useHostRepositoriesMock.mockReturnValue({
				data: answer.error
					? undefined
					: {
							credential: "resolved",
							repositories: answer.repositories ?? [],
							hasMore: false,
						},
				isLoading: false,
				error: answer.error ?? null,
				refetch: vi.fn(),
			});
			const page = await routed(
				<HostRepoPicker
					choice={choice}
					picked=""
					onPick={vi.fn()}
					onToken={onToken}
					projects={[]}
				/>,
			);
			await act(async () => root.render(page));
		};
		const signedIn: HostChoice = {
			...github_,
			access: { state: "ready", account: "octocat", via: "gh" },
		};
		const saved: HostChoice = { ...signedIn, saved: true };
		const listed = { repositories: [repo("acme/shop")] };

		/** A button that asks for a token in place: nothing to navigate to. */
		const asksForToken = async () => {
			expect(change()?.tagName).toBe("BUTTON");
			expect(change()?.getAttribute("type")).toBe("button");
			await act(async () => change()?.click());
			expect(onToken).toHaveBeenCalledTimes(1);
		};
		const linksToSettings = () => {
			expect(change()?.tagName).toBe("A");
			expect(change()?.getAttribute("href")).toBe("/settings?tab=gitHosts");
		};

		it("is named beside the search, with a button that asks for a token when none is saved", async () => {
			await open(signedIn, listed);
			expect(beside()).toBe("octocatChange account");
			await asksForToken();
		});

		it("is named beside the search, with a link to the Git hosts settings when a token is saved", async () => {
			await open(saved, listed);
			expect(beside()).toBe("octocatChange account");
			linksToSettings();
			expect(onToken).not.toHaveBeenCalled();
		});

		it.each([
			["nothing is said of the access", github_],
			[
				"the access names no account",
				{ ...github_, access: { state: "ready" as const } },
			],
		])(
			"is left out where %s, and the token button stays",
			async (_name, choice) => {
				await open(choice, listed);
				expect(beside()).toBe("Change account");
				await asksForToken();
			},
		);

		const none = [
			["the list failed to load", { error: new Error("Bad credentials") }],
			["the list is empty", { repositories: [] }],
		] as const;

		it.each(none)(
			"keeps the token button when %s and no token is saved",
			async (_name, answer) => {
				await open(signedIn, { ...answer, repositories: [] });
				expect(container.querySelector('[data-testid="host-repo"]')).toBeNull();
				expect(beside()).toBe("octocatChange account");
				await asksForToken();
			},
		);

		it.each(none)(
			"keeps the settings link when %s and a token is saved",
			async (_name, answer) => {
				await open(saved, { ...answer, repositories: [] });
				expect(container.querySelector('[data-testid="host-repo"]')).toBeNull();
				expect(beside()).toBe("octocatChange account");
				linksToSettings();
			},
		);
	});

	it.each([
		["a saved token", [{ status: "ACTIVE" }], true],
		["no saved token", [], undefined],
	])("hostChoices marks a host with %s", (_name, stored, saved) => {
		const [github] = hostChoices([
			{ host: "github.com", stored, env: null } as unknown as GitHostView,
		]);
		expect(github?.saved).toBe(saved);
	});
});
