// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddProjectDialog } from "./AddProjectDialog";

let mockGitHosts: GitHostView[] = [];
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
	useHostImages: () => true,
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@tanstack/react-query", () => ({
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
	it("offers Connect GitHub for a token beside the copyable gh command", async () => {
		mockGitHosts = [signedOutGithub()];
		await act(async () => {
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />,
			);
		});
		const copy = document.body.querySelector('[data-testid="sign-in-gh-copy"]');
		expect(copy?.textContent).toContain("gh auth login --hostname github.com");
		const connect = document.body.querySelector<HTMLButtonElement>(
			'[data-testid="add-project-connect-github"]',
		);
		expect(connect?.getAttribute("aria-label")).toBe("Connect GitHub");
		await act(async () => connect?.click());
		expect(
			document.body.querySelector('[data-testid="connect-dialog"]')
				?.textContent,
		).toBe("github.com");
		expect(mockDialogHost).toBe("github.com");
	});
});
