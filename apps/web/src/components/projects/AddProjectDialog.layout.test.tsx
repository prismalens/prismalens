// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DIALOG_WIDTH,
	Dialog,
	DialogContent,
	DialogTitle,
} from "@/components/ui/dialog";
import { AddProjectDialog } from "./AddProjectDialog";

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => true,
}));
vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useGitHosts: () => ({ data: [] }),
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
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	// The folder that is typed reads as a repository, so Add can take it.
	useQuery: () => ({
		data: {
			ok: true,
			path: "/work/project",
			parent: "/work",
			git: true,
			entries: [],
			truncated: false,
		},
	}),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useAllRepositories: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useImportAvailability: () => ({ data: undefined }),
}));
vi.mock("@/lib/desktop", () => ({
	desktopBridge: () => null,
	titleRowHeight: () => 0,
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
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const dialog = () =>
	document.body.querySelector(
		'[data-testid="add-project-dialog"]',
	) as HTMLElement;

describe("the Add project dialog's layout", () => {
	it("is 640 px wide, the large dialog width", async () => {
		await act(async () =>
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />,
			),
		);
		expect(DIALOG_WIDTH.lg).toBe("w-[min(640px,calc(100%-2rem))]");
		expect(dialog().className).toContain(DIALOG_WIDTH.lg);
		expect(dialog().className).not.toContain(DIALOG_WIDTH.sm);
	});

	it("keeps the title, the tiles and the footer outside the body, the close button last", async () => {
		await act(async () =>
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />,
			),
		);
		const body = dialog().querySelector(
			'[data-testid="add-project-body"]',
		) as HTMLElement;
		expect(body.parentElement).toBe(dialog());
		const tiles = dialog().querySelector('[data-testid="add-project-from"]');
		const submit = dialog().querySelector(
			'[data-testid="add-project-submit"]',
		) as HTMLButtonElement;
		expect(body.contains(tiles)).toBe(false);
		expect(body.contains(submit)).toBe(false);
		expect(dialog().lastElementChild?.tagName).toBe("BUTTON");
	});

	it("keeps Add outside the body, tied to the form, with its shortcut beside the word", async () => {
		await act(async () =>
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />,
			),
		);
		const submit = dialog().querySelector(
			'[data-testid="add-project-submit"]',
		) as HTMLButtonElement;
		expect(submit.getAttribute("form")).toBe("add-project-form");
		expect(submit.textContent?.startsWith("Add project")).toBe(true);
		const mac = /Mac|iPhone|iPad/.test(navigator.platform);
		expect(submit.getAttribute("aria-keyshortcuts")).toBe(
			mac ? "Meta+Enter" : "Control+Enter",
		);
		expect(submit.querySelector("kbd")?.textContent).toBe(
			mac ? "Cmd Enter" : "Ctrl Enter",
		);
		expect(submit.querySelector("kbd")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
	});
});

describe("dialog submit shortcuts", () => {
	it("keeps a nested dialog's shortcut from submitting its parent", async () => {
		const submit = vi.fn((e: React.FormEvent) => e.preventDefault());
		await act(async () =>
			root.render(
				<Dialog open>
					<DialogContent>
						<DialogTitle>Outer</DialogTitle>
						<form onSubmit={submit}>
							<input data-testid="outer-input" />
							<button type="submit">Save</button>
						</form>
						<Dialog open>
							<DialogContent>
								<DialogTitle>Inner</DialogTitle>
								<input data-testid="inner-input" />
							</DialogContent>
						</Dialog>
					</DialogContent>
				</Dialog>,
			),
		);
		const press = async (id: string) =>
			act(async () => {
				document.querySelector(`[data-testid="${id}"]`)?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Enter",
						ctrlKey: true,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
		await press("inner-input");
		expect(submit).not.toHaveBeenCalled();
		await press("outer-input");
		expect(submit).toHaveBeenCalledTimes(1);
	});

	it.each([{ isComposing: true }, { keyCode: 229 }])(
		"does not submit a project while composing (%s), but submits on ordinary Mod+Enter",
		async (composition) => {
			const choose = vi.fn();
			await act(async () =>
				root.render(
					<AddProjectDialog open onOpenChange={vi.fn()} onChoose={choose} />,
				),
			);
			const input = document.querySelector<HTMLInputElement>(
				'[data-testid="add-project-source"]',
			);
			if (!input) throw new Error("Project source input is missing");
			await act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(input, "/work/project");
				input.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await act(async () =>
				input.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Enter",
						ctrlKey: true,
						bubbles: true,
						cancelable: true,
						...composition,
					}),
				),
			);
			expect(choose).not.toHaveBeenCalled();
			await act(async () =>
				input.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Enter",
						ctrlKey: true,
						bubbles: true,
						cancelable: true,
					}),
				),
			);
			expect(choose).toHaveBeenCalledExactlyOnceWith("/work/project");
		},
	);
});
