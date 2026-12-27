// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderOpener } from "@/components/kit/folder-opener";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OpenFolder } from "./OpenFolder";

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

const opener = (over: Partial<FolderOpener> = {}): FolderOpener => ({
	apps: [
		{ id: "vscode", label: "VS Code" },
		{ id: "git-bash", label: "Git Bash" },
		{ id: "system", label: "Files" },
	],
	current: "vscode",
	owner: true,
	open: vi.fn(),
	openIn: vi.fn(),
	terminal: vi.fn(),
	...over,
});

const render = (folder: FolderOpener, of?: string) =>
	act(async () => {
		root.render(
			<TooltipProvider>
				<OpenFolder folder={folder} {...(of ? { of } : {})} />
			</TooltipProvider>,
		);
	});

const byId = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const rows = () => [
	...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
];

/** Opens the chevron's menu; a menu trigger opens on the press. */
const chevron = () =>
	act(async () => {
		byId("details-open-with")?.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
		);
	});

const press = (label: string) =>
	act(async () => {
		rows()
			.find((r) => r.textContent === label)
			?.click();
	});

describe("the folder's Open button", () => {
	it("opens the default app when pressed, once", async () => {
		const folder = opener();
		await render(folder);

		await act(async () => byId("details-open-folder")?.click());

		expect(folder.open).toHaveBeenCalledTimes(1);
		expect(folder.openIn).not.toHaveBeenCalled();
		expect(folder.terminal).not.toHaveBeenCalled();
	});

	it("names the default app, with its logo", async () => {
		await render(opener());

		const button = byId("details-open-folder");
		expect(button?.getAttribute("aria-label")).toBe("Open in VS Code");
		expect(
			button
				?.querySelector("[data-brand-mark]")
				?.getAttribute("data-brand-mark"),
		).toBe("vscode");
		expect(byId("details-open-with")?.getAttribute("aria-label")).toBe(
			"Open in",
		);
	});

	it("says what it opens where several stand on one page", async () => {
		await render(opener(), "shop");

		expect(byId("details-open-folder")?.getAttribute("aria-label")).toBe(
			"Open in VS Code: shop",
		);
		expect(byId("details-open-with")?.getAttribute("aria-label")).toBe(
			"Open shop in",
		);
	});

	it("lists every app, the default ticked, and the terminal last", async () => {
		await render(opener());
		await chevron();

		expect(rows().map((r) => r.textContent)).toEqual([
			"VS Code",
			"Git Bash",
			"Files",
			"Open terminal here",
		]);
		expect(
			rows()
				.filter((r) => r.querySelector('[aria-label="On"]'))
				.map((r) => r.textContent),
		).toEqual(["VS Code"]);
	});

	it("opens the folder in the app picked from the chevron", async () => {
		const folder = opener();
		await render(folder);
		await chevron();

		await press("Git Bash");

		expect(folder.openIn).toHaveBeenCalledExactlyOnceWith("git-bash");
		expect(folder.open).not.toHaveBeenCalled();
	});

	it("opens PrismaLens's terminal from the chevron", async () => {
		const folder = opener();
		await render(folder);
		await chevron();

		await press("Open terminal here");

		expect(folder.terminal).toHaveBeenCalledTimes(1);
		expect(folder.openIn).not.toHaveBeenCalled();
	});

	it("has no terminal row where this device has no terminal", async () => {
		await render(opener({ terminal: undefined }));
		await chevron();

		expect(rows().map((r) => r.textContent)).toEqual([
			"VS Code",
			"Git Bash",
			"Files",
		]);
	});

	it("says on another device that the owner sets the default, in a row that does nothing", async () => {
		await render(opener({ owner: false, terminal: undefined }));
		await chevron();

		expect(rows().map((r) => r.textContent)).toEqual([
			"VS Code",
			"Git Bash",
			"Files",
			"Default set by the owner",
		]);
		expect(rows().at(-1)?.getAttribute("aria-disabled")).toBe("true");
	});
});
