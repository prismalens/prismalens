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
	useQuery: () => ({ data: undefined }),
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

	it("scrolls only its body: the panel clips, the title and the footer sit outside the body, the close button last", async () => {
		await act(async () =>
			root.render(
				<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />,
			),
		);
		const body = dialog().querySelector(
			'[data-testid="add-project-body"]',
		) as HTMLElement;
		expect(body.parentElement).toBe(dialog());
		expect(body.className).toContain("overflow-y-auto");
		expect(body.className).toContain("min-h-0");
		expect(dialog().className).toContain("overflow-hidden");
		expect(dialog().className).not.toContain("overflow-y-auto");
		expect(
			Array.from(dialog().children, (c) =>
				c === body ? "body" : c.tagName.toLowerCase(),
			),
		).toEqual(["h2", "body", "div", "button"]);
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
