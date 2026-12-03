// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ImportCandidate, ProjectImportScan } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ImportList } from "./ImportProjects";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const candidate = (i: number): ImportCandidate => ({
	path: `/home/u/project-${i}`,
	shownPath: `~/project-${i}`,
	name: `project-${i}`,
	remote: null,
	plain: false,
	lastUsed: 1_000 + i,
	agents: [{ agent: "codex", lastUsed: 1_000 + i, sessions: 1 }],
	checked: true,
	alreadyAdded: false,
});
const DATA: ProjectImportScan = {
	candidates: Array.from({ length: 36 }, (_, i) => candidate(i)),
	agents: [
		{
			agent: "codex",
			name: "Codex",
			state: "found",
			found: 36,
			cutShort: false,
		},
	],
	dropped: { otherDrives: 0, notInTime: 0, overLimit: 0 },
};
const PICKED = new Set(DATA.candidates.map((c) => c.path));

let container: HTMLDivElement;
let footer: HTMLDivElement;
let root: Root;
const onAdd = vi.fn();
const onChooseFolder = vi.fn();
beforeEach(() => {
	onAdd.mockClear();
	onChooseFolder.mockClear();
	container = document.createElement("div");
	footer = document.createElement("div");
	document.body.append(container, footer);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	footer.remove();
});

const render = (actionsIn?: HTMLElement | null, picked: Set<string> = PICKED) =>
	act(async () =>
		root.render(
			<TooltipProvider>
				<ImportList
					data={DATA}
					picked={picked}
					setPicked={vi.fn()}
					filter=""
					setFilter={vi.fn()}
					pending={false}
					error={null}
					onAdd={onAdd}
					onChooseFolder={onChooseFolder}
					actionsIn={actionsIn}
				/>
			</TooltipProvider>,
		),
	);
const list = () =>
	container.querySelector<HTMLElement>('ul[aria-label="Projects found"]');
const inside = (el: HTMLElement, id: string) =>
	el.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("ImportList with actionsIn", () => {
	it("renders Choose a folder and Add 36 projects into that element, and nowhere in the list", async () => {
		await render(footer);
		expect(
			Array.from(footer.querySelectorAll("button"), (b) => b.textContent),
		).toEqual(["Choose a folder", "Add 36 projects"]);
		expect(inside(container, "import-add")).toBeNull();
		expect(inside(container, "import-choose-folder")).toBeNull();
	});

	it("keeps the actions working from there", async () => {
		const subset = [candidate(1).path, candidate(4).path];
		await render(footer, new Set(subset));
		expect(inside(footer, "import-add")?.textContent).toBe("Add 2 projects");
		await act(async () => inside(footer, "import-add")?.click());
		expect(onAdd).toHaveBeenCalledTimes(1);
		expect(onAdd).toHaveBeenCalledWith(subset);
		await act(async () => inside(footer, "import-choose-folder")?.click());
		expect(onChooseFolder).toHaveBeenCalledTimes(1);
	});

	it("drops the list's own height cap and scroll, leaving scrolling to the dialog", async () => {
		await render(footer);
		expect(list()?.querySelectorAll('[data-testid="import-row"]')).toHaveLength(
			36,
		);
		expect(list()?.className).not.toContain("max-h-80");
		expect(list()?.className).not.toContain("overflow-y-auto");
	});

	it("waits for the element: with null it draws the actions inline, as without one", async () => {
		await render(null);
		expect(inside(container, "import-add")?.textContent).toBe(
			"Add 36 projects",
		);
		expect(footer.children).toHaveLength(0);
	});
});

describe("ImportList without actionsIn", () => {
	it("keeps the actions inline, after the list", async () => {
		await render();
		const add = inside(container, "import-add") as HTMLElement;
		const choose = inside(container, "import-choose-folder") as HTMLElement;
		expect(add.textContent).toBe("Add 36 projects");
		expect(choose.textContent).toBe("Choose a folder");
		expect(
			(list() as HTMLElement).compareDocumentPosition(add) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(list()?.contains(add)).toBe(false);
		expect(footer.children).toHaveLength(0);
	});

	it("keeps the list's own cap: 20rem tall and scrolling", async () => {
		await render();
		expect(list()?.className).toContain("max-h-80");
		expect(list()?.className).toContain("overflow-y-auto");
	});
});
