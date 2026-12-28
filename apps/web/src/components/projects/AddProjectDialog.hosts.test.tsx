// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView } from "@prismalens/wire";
import { CODE_HOSTS, memberOf } from "@prismalens/wire/config/code-hosts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForUi } from "@/test/wait-for-ui";
import { AddProjectDialog } from "./AddProjectDialog";

let mockGitHosts: GitHostView[] | undefined = [];
let mockHostsError = false;
const mockHostsRefetch = vi.fn();
const mockHostRepos = {
	credential: "resolved",
	repositories: [
		{
			fullName: "prismalens/frontend",
			url: "https://github.com/prismalens/frontend.git",
			ownerAvatarUrl: null,
			private: false,
			pushedAt: null,
		},
	],
	hasMore: false,
};

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => true,
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useGitHosts: () => ({
		data: mockGitHosts,
		isError: mockHostsError,
		refetch: mockHostsRefetch,
	}),
	useHostRepositories: () => ({
		data: mockHostRepos,
		isLoading: false,
		error: null,
		refetch: vi.fn(),
	}),
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => () => {},
	Link: ({ children }: { children?: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useAllRepositories: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useImportAvailability: () => ({ data: undefined }),
}));

let mockDialogProps: {
	forHost?: string;
	onSaved?: (connectionId: string) => void;
} = {};
vi.mock("@/components/settings/SourceConnectDialog", () => ({
	SourceConnectDialog: (props: typeof mockDialogProps) => {
		mockDialogProps = props;
		return <div data-testid="connect-dialog">{props.forHost}</div>;
	},
}));

let mockBridge: { pickFolder?: () => Promise<unknown> } | null = null;
vi.mock("@/lib/desktop", () => ({
	desktopBridge: () => mockBridge,
	titleRowHeight: () => 0,
}));

const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	mockGitHosts = [];
	mockHostsError = false;
	mockHostsRefetch.mockReset();
	mockBridge = null;
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("AddProjectDialog (git hosts)", () => {
	it("omits git host switch element when folderOnly is true", async () => {
		await act(async () => {
			root.render(
				<AddProjectDialog
					open={true}
					onOpenChange={vi.fn()}
					onChoose={vi.fn()}
					folderOnly={true}
				/>,
			);
		});

		const switcher = document.body.querySelector(
			'[data-testid="add-project-from"]',
		);
		expect(switcher).toBeNull();
		expect(
			document.body.querySelector('[data-testid="add-project-source"]'),
		).not.toBeNull();
	});

	const hostView = (host: string): GitHostView => ({
		host,
		order: ["stored"],
		stored: [
			{
				connectionId: `conn-${host}`,
				label: "Token",
				fingerprint: "fp",
				status: "ACTIVE",
				testedAt: "2026-11-01T00:00:00Z",
				pinnedRepos: [],
			},
		],
		env: null,
		machine: null,
		ambiguous: false,
		unpinnedRepos: [],
	});
	const tiles = () =>
		Array.from(
			document.body.querySelectorAll(
				'[data-testid="add-project-from"] [role="tab"]',
			),
			(t) => t.textContent,
		);
	const render = async () =>
		act(async () => {
			root.render(
				<AddProjectDialog
					open={true}
					onOpenChange={vi.fn()}
					onChoose={vi.fn()}
				/>,
			);
		});
	const byId = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const chosen = (id: string) => byId(id)?.getAttribute("aria-selected");
	/** A tile picks on its way down, so the press starts there. */
	const press = async (id: string) =>
		act(async () => {
			const el = byId(id);
			if (!el) throw new Error(`no ${id}`);
			el.dispatchEvent(
				new MouseEvent("mousedown", { bubbles: true, button: 0 }),
			);
			el.click();
		});
	const type = async (id: string, value: string) =>
		act(async () => {
			const input = byId(id) as HTMLInputElement;
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});

	const ORDER = ["This computer", "GitHub", "GitLab", "Bitbucket", "Git URL"];

	it("lists This computer, every declared host and Git URL, with no host connected", async () => {
		await render();
		expect(tiles()).toEqual(ORDER);
		expect(byId("add-project-source")).not.toBeNull();
	});

	it("keeps the same order and opens This computer when only GitLab is connected", async () => {
		mockGitHosts = [hostView("gitlab.com")];
		await render();
		expect(tiles()).toEqual(ORDER);
		expect(chosen("add-project-row-folder")).toBe("true");
		expect(byId("add-project-source")).not.toBeNull();
		expect(byId("host-repos")).toBeNull();
	});

	it("opens the connect dialog for a host that is not signed in", async () => {
		await render();
		await press("add-project-row-bitbucket");
		expect(byId("add-project-signed-out")).not.toBeNull();
		await press("add-project-connect-bitbucket");
		expect(byId("connect-dialog")?.textContent).toBe("bitbucket.org");
	});

	describe("after a token is saved from a host's sign-in", () => {
		/** Opens Bitbucket's sign-in, saves its token, and holds the host reload open. */
		const saveBitbucket = async () => {
			let reload: () => void = () => undefined;
			mockHostsRefetch.mockImplementation(
				() => new Promise<void>((resolve) => (reload = resolve)),
			);
			await render();
			await press("add-project-row-bitbucket");
			await press("add-project-connect-bitbucket");
			await act(async () => mockDialogProps.onSaved?.("conn-new"));
			const finish = async () => {
				mockGitHosts = [...(mockGitHosts ?? []), hostView("bitbucket.org")];
				await act(async () => reload());
			};
			return finish;
		};

		it("lists its repositories once the reload has brought the host", async () => {
			const finish = await saveBitbucket();
			expect(mockHostsRefetch).toHaveBeenCalledTimes(1);
			expect(byId("host-repos")).toBeNull();
			await finish();
			// The reload lands in the next render of the open dialog.
			await render();
			expect(chosen("add-project-row-bitbucket")).toBe("true");
			expect(byId("host-repos")).not.toBeNull();
		});

		it("selects nothing when the dialog closed while the reload ran", async () => {
			const finish = await saveBitbucket();
			// Every owner closes the dialog by taking it away.
			await act(async () => root.render(null));
			await finish();
			await render();
			await waitForUi(() =>
				expect([
					chosen("add-project-row-folder"),
					chosen("add-project-row-bitbucket"),
				]).toEqual(["true", "false"]),
			);
			expect(byId("host-repos")).toBeNull();
		});

		it.each([
			["Git URL", "add-project-row-url"],
			["This computer", "add-project-row-folder"],
			["another connected host", "add-project-row-github"],
		])(
			"keeps %s when the user picked it while the reload ran",
			async (_name, row) => {
				mockGitHosts = [hostView("github.com")];
				const finish = await saveBitbucket();
				await press(row);
				const before = chosen(row);
				await finish();
				await render();
				expect(before).toBe("true");
				expect(chosen(row)).toBe("true");
				expect(chosen("add-project-row-bitbucket")).toBe("false");
			},
		);
	});

	it.each(CODE_HOSTS.map((c) => memberOf(c)))(
		"lists %s on Add project",
		async (member) => {
			await render();
			expect(
				document.body.querySelector(
					`[data-testid="add-project-row-${member}"]`,
				),
			).not.toBeNull();
		},
	);

	const pickFolder = async (answer: () => Promise<unknown>) => {
		mockBridge = { pickFolder: answer };
	};

	it("offers the Browse… button beside the folder list when the desktop bridge picks folders", async () => {
		await pickFolder(async () => ({ path: "/work" }));
		await render();
		expect(byId("add-project-pick-folder")?.textContent).toBe("Browse…");
		expect(byId("add-project-entries")).not.toBeNull();
	});

	it("enables Add on the URL tile only for a git URL", async () => {
		await render();
		await press("add-project-row-url");
		const submit = () => byId("add-project-submit") as HTMLButtonElement;
		expect(submit().disabled).toBe(true);
		await type("add-project-url", "not-a-repository-url");
		expect(submit().disabled).toBe(true);
		await type("add-project-url", "https://github.com/prismalens/frontend.git");
		expect(submit().disabled).toBe(false);
	});

	it("keeps the URL tile apart from a connected host that is named url", async () => {
		mockGitHosts = [hostView("url")];
		await render();
		await press("add-project-row-url");
		expect(byId("add-project-url")).not.toBeNull();
		expect(byId("host-repos")).toBeNull();
	});

	it("says the code hosts did not load, retries, and keeps This computer and Git URL usable", async () => {
		mockGitHosts = undefined;
		mockHostsError = true;
		await render();
		await press("add-project-row-github");
		expect(byId("state-problem")?.textContent).toContain(
			"Code hosts did not load.",
		);
		await act(async () => {
			byId("state-problem")?.querySelector("button")?.click();
		});
		expect(mockHostsRefetch).toHaveBeenCalledTimes(1);
		await press("add-project-row-url");
		expect(byId("add-project-url")).not.toBeNull();
		await press("add-project-row-folder");
		expect(byId("add-project-source")).not.toBeNull();
	});

	it("shows loading rows, and no sign-in, while the code hosts load", async () => {
		mockGitHosts = undefined;
		await render();
		await press("add-project-row-github");
		expect(byId("state-loading")).not.toBeNull();
		expect(byId("add-project-signed-out")).toBeNull();
	});

	it("locks the tiles while the computer's folder dialog is open", async () => {
		let answer: (v: unknown) => void = () => undefined;
		await pickFolder(() => new Promise((resolve) => (answer = resolve)));
		await render();
		await press("add-project-pick-folder");
		const sources = () =>
			[
				"add-project-row-folder",
				"add-project-row-url",
				"add-project-row-github",
				"add-project-pick-folder",
			].map((id) => (byId(id) as HTMLButtonElement).disabled);
		expect(sources()).toEqual([true, true, true, true]);
		await act(async () => answer({ path: null }));
		expect(sources()).toEqual([false, false, false, false]);
	});

	/** Choosing a folder for a field, where a pick is handed over at once. */
	const folderDialog = (
		onChoose: () => void,
		over: { open?: boolean; pending?: boolean } = {},
	) => (
		<AddProjectDialog
			folderOnly
			open={over.open ?? true}
			pending={over.pending}
			onOpenChange={vi.fn()}
			onChoose={onChoose}
		/>
	);

	it.each([
		["closed", folderDialog(vi.fn(), { open: false })],
		["unmounted by its owner", <div key="gone" />],
	])(
		"hands nothing over when the dialog was %s before the folder dialog answered",
		async (_, after) => {
			let answer: (v: unknown) => void = () => undefined;
			await pickFolder(() => new Promise((resolve) => (answer = resolve)));
			const onChoose = vi.fn();
			await act(async () => root.render(folderDialog(onChoose)));
			await press("add-project-pick-folder");
			await act(async () => root.render(after));
			await act(async () => answer({ path: "/work" }));
			expect(onChoose).not.toHaveBeenCalled();
		},
	);

	it("leaves the typed path alone when an add started before the folder dialog answered", async () => {
		let answer: (v: unknown) => void = () => undefined;
		await pickFolder(() => new Promise((resolve) => (answer = resolve)));
		const onChoose = vi.fn();
		await act(async () => root.render(folderDialog(onChoose)));
		await type("add-project-source", "/typed");
		await press("add-project-pick-folder");
		await act(async () =>
			root.render(folderDialog(onChoose, { pending: true })),
		);
		await act(async () => answer({ path: "/work" }));
		expect((byId("add-project-source") as HTMLInputElement).value).toBe(
			"/typed",
		);
		expect(onChoose).not.toHaveBeenCalled();
	});

	it("hands over a folder the computer's dialog picked at once when only a folder is asked for", async () => {
		await pickFolder(async () => ({ path: "/work" }));
		const onChoose = vi.fn();
		await act(async () => root.render(folderDialog(onChoose)));
		await press("add-project-pick-folder");
		expect(onChoose).toHaveBeenCalledExactlyOnceWith("/work");
	});

	it("fills the field with the computer's pick on Add project, and adds nothing yet", async () => {
		await pickFolder(async () => ({ path: "/work" }));
		const onChoose = vi.fn();
		await act(async () =>
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={onChoose} />,
			),
		);
		await press("add-project-pick-folder");
		expect((byId("add-project-source") as HTMLInputElement).value).toBe(
			"/work",
		);
		expect(onChoose).not.toHaveBeenCalled();
	});

	it("says so, and keeps Browse, when the folder dialog failed on the way", async () => {
		await pickFolder(async () => {
			throw new TypeError("Failed to fetch");
		});
		await render();
		await press("add-project-pick-folder");
		expect(byId("add-project-pick-failed")?.textContent).toBe(
			"The folder dialog did not open. Try again.",
		);
		expect(
			(byId("add-project-pick-folder") as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it("shows GitHub's repositories once its tile is picked on a connected GitHub", async () => {
		mockGitHosts = [hostView("github.com")];
		await render();
		await press("add-project-row-github");
		expect(byId("host-repos")).not.toBeNull();
	});
});
