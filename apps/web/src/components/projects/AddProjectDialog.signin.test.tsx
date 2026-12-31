// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView } from "@prismalens/wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddProjectDialog } from "./AddProjectDialog";

let mockGitHosts: GitHostView[] = [];
vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => true,
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useGitHosts: () => ({
		data: mockGitHosts,
		isError: false,
		refetch: vi.fn(),
	}),
	useHostRepositories: () => ({
		data: undefined,
		isLoading: false,
		error: null,
		refetch: vi.fn(),
	}),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useAllRepositories: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useImportAvailability: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({ data: undefined }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: false }),
}));
vi.mock("@/lib/desktop", () => ({
	desktopBridge: () => null,
	titleRowHeight: () => 0,
}));

let mockDialogHost: string | undefined;
vi.mock("@/components/settings/SourceConnectDialog", () => ({
	SourceConnectDialog: (props: { forHost?: string }) => {
		mockDialogHost = props.forHost;
		return <div data-testid="connect-dialog">{props.forHost}</div>;
	},
}));

for (const [k, v] of Object.entries({
	hasPointerCapture: (): boolean => false,
	setPointerCapture: (): void => undefined,
	releasePointerCapture: (): void => undefined,
	scrollIntoView: (): void => undefined,
})) {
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
	mockDialogHost = undefined;
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

/** A tile picks on its way down, so the press starts there. */
const press = (testId: string) =>
	act(async () => {
		const el = document.body.querySelector<HTMLButtonElement>(
			`[data-testid="${testId}"]`,
		);
		if (!el) throw new Error(`no ${testId}`);
		el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
		el.click();
	});

const signedOutGithub = (): GitHostView => ({
	host: "github.com",
	access: { state: "signed-out", cli: "gh", fix: "Sign in with gh." },
	order: ["stored"],
	stored: [],
	env: null,
	machine: null,
	ambiguous: false,
	unpinnedRepos: [],
});

describe("AddProjectDialog (signed-out github.com, cli gh, no terminal)", () => {
	it("offers a token beside the copyable gh command once GitHub's tile is picked", async () => {
		mockGitHosts = [signedOutGithub()];
		await act(async () => {
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />,
			);
		});
		await press("add-project-row-github");
		const copy = document.body.querySelector('[data-testid="sign-in-gh-copy"]');
		expect(copy?.textContent).toContain("gh auth login --hostname github.com");
		const connect = document.body.querySelector<HTMLButtonElement>(
			'[data-testid="add-project-connect-github"]',
		);
		expect(connect?.textContent).toBe("Use a token");
		await act(async () => connect?.click());
		expect(
			document.body.querySelector('[data-testid="connect-dialog"]')
				?.textContent,
		).toBe("github.com");
		expect(mockDialogHost).toBe("github.com");
	});
});

const signedOutGitlabNoCli = (): GitHostView => ({
	host: "gitlab.com",
	access: { state: "signed-out", fix: "Sign in." },
	order: ["stored"],
	stored: [],
	env: null,
	machine: null,
	ambiguous: false,
	unpinnedRepos: [],
});

const GITLAB_URL = "https://gitlab.com/a/b.git";
const byText = (tag: string, text: string) =>
	[...document.body.querySelectorAll<HTMLElement>(tag)].find(
		(e) => e.textContent === text,
	);

/** Pastes the URL, presses Add, and comes back with the answer the add gave. */
async function pasteGitlab(error: string | null) {
	mockGitHosts = [signedOutGitlabNoCli()];
	const view = (answer: string | null) => (
		<AddProjectDialog
			open
			onOpenChange={vi.fn()}
			onChoose={vi.fn()}
			error={answer}
		/>
	);
	await act(async () => root.render(view(null)));
	await press("add-project-row-url");
	const input = document.body.querySelector<HTMLInputElement>(
		'[data-testid="add-project-url"]',
	);
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, GITLAB_URL);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await press("add-project-submit");
	await act(async () => root.render(view(error)));
	return input;
}

describe("AddProjectDialog (pasted GitLab URL, signed out, no glab)", () => {
	it("offers no sign-in while the add has no error", async () => {
		await pasteGitlab(null);
		expect(byText("button", "Sign in to GitLab")).toBeUndefined();
	});

	it("offers a sign-in beside the error, and the token dialog keeps the URL", async () => {
		const input = await pasteGitlab("No credential for gitlab.com");
		expect(
			document.body.querySelector('[data-testid="add-project-error"]')
				?.textContent,
		).toBe("Signed out of GitLab");
		await act(async () => byText("button", "Sign in to GitLab")?.click());
		expect(mockDialogHost).toBe("gitlab.com");
		expect(
			document.body.querySelector('[data-testid="connect-dialog"]')
				?.textContent,
		).toBe("gitlab.com");
		expect(input?.value).toBe(GITLAB_URL);
	});
});
