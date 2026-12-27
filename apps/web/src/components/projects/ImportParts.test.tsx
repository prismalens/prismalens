// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ImportAgentLine,
	ImportCandidate,
	ProjectImportScan,
} from "@prismalens/contracts";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	agentLineText,
	ImportFailed,
	ImportList,
	ImportResults,
	ImportScanning,
} from "./ImportProjects";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let calls: string[];
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	calls = [];
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const draw = (node: React.ReactNode) =>
	act(() => root.render(<TooltipProvider>{node}</TooltipProvider>));
const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) => act(() => byId(id)?.click());

const cand = (name: string, alreadyAdded = false): ImportCandidate => ({
	path: `/home/u/${name}`,
	shownPath: `~/${name}`,
	name,
	remote: null,
	plain: false,
	lastUsed: 1_000,
	agents: [{ agent: "codex", lastUsed: 1_000, sessions: 1 }],
	checked: !alreadyAdded,
	alreadyAdded,
});
const scan = (candidates: ImportCandidate[]): ProjectImportScan => ({
	candidates,
	agents: [
		{
			agent: "codex",
			name: "Codex",
			state: "found",
			found: 1,
			cutShort: false,
		},
	],
	dropped: { otherDrives: 0, notInTime: 0, overLimit: 0 },
});

function List({
	data,
	initial,
	initialFilter = "",
	pending = false,
	doneAction,
}: {
	data: ProjectImportScan;
	initial: string[];
	initialFilter?: string;
	pending?: boolean;
	doneAction?: { label: string; onClick: () => void };
}) {
	const [picked, setPicked] = useState(new Set(initial));
	const [filter, setFilter] = useState(initialFilter);
	return (
		<ImportList
			data={data}
			picked={picked}
			setPicked={setPicked}
			filter={filter}
			setFilter={setFilter}
			pending={pending}
			error={null}
			onAdd={(p) => calls.push(`add:${p.join(",")}`)}
			onChooseFolder={() => calls.push("folder")}
			doneAction={doneAction}
		/>
	);
}

// FILTER_FROM is 20: the filter shows from 20 candidates.
const many = Array.from({ length: 22 }, (_, i) =>
	cand(i < 2 ? `alpha${i}` : `beta${String(i).padStart(2, "0")}`),
);

const selectionText = () =>
	byId("import-selection")?.textContent?.replace(
		byId("import-clear")?.textContent ?? "",
		"",
	);
const checkedRows = () =>
	[...container.querySelectorAll('[data-testid="import-row"]')].filter(
		(e) => e.getAttribute("data-checked") === "true",
	).length;

const three = [cand("one"), cand("two"), cand("three")];
const addButton = () => byId("import-add") as HTMLButtonElement;

describe("ImportList Add button (#1239)", () => {
	it("labels 0, 1 and 3 checked rows Add projects, Add 1 project and Add 3 projects, disabled only at 0", () => {
		const seen = [0, 1, 3].map((n) => {
			draw(
				<List
					key={n}
					data={scan(three)}
					initial={three.slice(0, n).map((c) => c.path)}
				/>,
			);
			return [addButton().textContent, addButton().disabled];
		});
		expect(seen).toEqual([
			["Add projects", true],
			["Add 1 project", false],
			["Add 3 projects", false],
		]);
	});

	it("is disabled with 2 checked rows while pending", () => {
		draw(
			<List
				data={scan(three)}
				initial={three.slice(0, 2).map((c) => c.path)}
				pending
			/>,
		);
		expect(addButton().textContent).toBe("Add 2 projects");
		expect(addButton().disabled).toBe(true);
	});

	it("calls onAdd with the checked paths /home/u/one and /home/u/three", () => {
		draw(<List data={scan(three)} initial={[three[0].path, three[2].path]} />);
		click("import-add");
		expect(calls).toEqual(["add:/home/u/one,/home/u/three"]);
	});
});

describe("ImportList hidden selection and clear (#1239 round 2)", () => {
	it("says 20 checked projects are hidden by the filter alpha, and Clear selection unchecks all 22", () => {
		draw(
			<List
				data={scan(many)}
				initial={many.map((c) => c.path)}
				initialFilter="alpha"
			/>,
		);
		expect(selectionText()).toBe(
			"20 checked projects are hidden by the filter.",
		);
		click("import-clear");
		expect(checkedRows()).toBe(0);
		expect(byId("import-add")?.textContent).toBe("Add projects");
		expect(byId("import-selection")).toBeNull();
	});

	it("uses the singular when one checked project is hidden", () => {
		draw(
			<List
				data={scan(many)}
				initial={[many[0].path, many[5].path]}
				initialFilter="alpha"
			/>,
		);
		expect(selectionText()).toBe("1 checked project is hidden by the filter.");
	});
});

describe("ImportList empty state (#1239 round 2)", () => {
	it("reads No projects found with no candidates, and Choose a folder calls back", () => {
		draw(<List data={scan([])} initial={[]} />);
		expect(byId("import-list")?.textContent).toContain("No projects found");
		click("import-choose-folder");
		expect(calls).toEqual(["folder"]);
	});

	it("reads All already added when every candidate is already added", () => {
		draw(<List data={scan([cand("a", true), cand("b", true)])} initial={[]} />);
		expect(byId("import-list")?.textContent).toContain("All already added");
		expect(byId("import-list")?.textContent).not.toContain("No projects found");
		expect(byId("import-choose-folder")?.textContent).toBe("Choose a folder");
	});
});

describe("ImportList empty state done action (#1239 round 2)", () => {
	const buttons = () =>
		[
			...(byId("import-list")?.querySelectorAll(
				'[data-testid="import-done"], [data-testid="import-choose-folder"]',
			) ?? []),
		].map((b) => [
			b.getAttribute("data-testid"),
			b.textContent,
			b.getAttribute("data-variant"),
		]);
	const done = { label: "Open PrismaLens", onClick: () => calls.push("done") };

	it("puts Open PrismaLens first as default and Choose a folder secondary when No projects found", () => {
		draw(<List data={scan([])} initial={[]} doneAction={done} />);
		expect(byId("import-list")?.textContent).toContain("No projects found");
		expect(buttons()).toEqual([
			["import-done", "Open PrismaLens", "default"],
			["import-choose-folder", "Choose a folder", "secondary"],
		]);
		click("import-done");
		click("import-choose-folder");
		expect(calls).toEqual(["done", "folder"]);
	});

	it("puts Open PrismaLens first when All already added", () => {
		draw(
			<List data={scan([cand("a", true)])} initial={[]} doneAction={done} />,
		);
		expect(byId("import-list")?.textContent).toContain("All already added");
		expect(buttons()).toEqual([
			["import-done", "Open PrismaLens", "default"],
			["import-choose-folder", "Choose a folder", "secondary"],
		]);
	});

	it("keeps Choose a folder the only, default button without a done action", () => {
		draw(<List data={scan([])} initial={[]} />);
		expect(buttons()).toEqual([
			["import-choose-folder", "Choose a folder", "default"],
		]);
	});
});

describe("ImportList row marks (#1239 round 2)", () => {
	it("draws each agent mark at the 16 px of a page row", () => {
		const two = {
			...cand("web"),
			agents: [
				{ agent: "codex", lastUsed: 1_000, sessions: 1 },
				{ agent: "claude-code", lastUsed: 900, sessions: 2 },
			],
		};
		draw(<List data={scan([two])} initial={[]} />);
		const marks = [
			...(byId("import-row")?.querySelectorAll('[role="img"]') ?? []),
		].map((m) => [
			m.getAttribute("aria-label"),
			m.firstElementChild?.classList.contains("size-4"),
		]);
		expect(marks).toEqual([
			["Codex", true],
			["claude-code", true],
		]);
	});
});

describe("ImportList row checkbox name (#1239 round 2)", () => {
	it("labels each checkbox by the row's name and path", () => {
		draw(<List data={scan([cand("web")])} initial={[]} />);
		const box = byId("import-row")?.querySelector<HTMLElement>(
			'[role="checkbox"], input[type="checkbox"]',
		);
		const ids = (box?.getAttribute("aria-labelledby") ?? "").split(/\s+/);
		expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
			"web",
			"~/web",
		]);
	});
});

describe("ImportResults retry error (#1239 round 2)", () => {
	const byPath = new Map([
		["/home/u/a", cand("a")],
		["/home/u/b", cand("b")],
	]);
	const results = [
		{ path: "/home/u/a", outcome: "added" as const, repositoryId: "r:a" },
		{
			path: "/home/u/b",
			outcome: "failed" as const,
			repositoryId: null,
			reason: "No access",
		},
	];

	it("shows the Retry failure under the kept rows, with Continue primary and Retry on the failure line", () => {
		draw(
			<ImportResults
				results={results}
				byPath={byPath}
				pending={false}
				error="network down"
				onRetry={() => calls.push("retry")}
				onContinue={() => calls.push("continue")}
				onChooseFolder={() => calls.push("folder")}
			/>,
		);
		expect(byId("import-retry-error")?.textContent).toBe(
			"Retry did not go through: network down",
		);
		expect(
			[...container.querySelectorAll('[data-testid="import-result"]')].map(
				(e) => e.getAttribute("data-outcome"),
			),
		).toEqual(["added", "failed"]);
		expect(byId("import-retry")?.getAttribute("data-variant")).toBe("text");
		expect(
			byId("import-retry")?.closest('[data-testid="import-results-summary"]'),
		).not.toBeNull();
		expect(byId("import-continue")?.getAttribute("data-variant")).toBe(
			"default",
		);
	});

	it("shows no retry error when error is null", () => {
		draw(
			<ImportResults
				results={results}
				byPath={byPath}
				pending={false}
				onRetry={() => undefined}
				onContinue={() => undefined}
				onChooseFolder={() => undefined}
			/>,
		);
		expect(byId("import-retry-error")).toBeNull();
	});
});

describe("ImportScanning (#1239 round 2)", () => {
	it("reads Looking for projects", () => {
		draw(<ImportScanning />);
		expect(byId("import-scanning")?.textContent).toBe("Looking for projects");
	});
});

describe("agentLineText (#1239 round 2)", () => {
	const line = (
		state: ImportAgentLine["state"],
		reason?: string,
	): ImportAgentLine => ({
		agent: "codex",
		name: "Codex",
		state,
		found: 0,
		cutShort: false,
		...(reason ? { reason } : {}),
	});

	it("words none, not-installed, unknown-format and each unreadable reason", () => {
		expect(
			[
				line("none"),
				line("not-installed"),
				line("unknown-format"),
				line("unreadable", "EACCES"),
				line("unreadable", "EPERM"),
				line("unreadable", "EBUSY"),
				line("unreadable", "EIO"),
			].map(agentLineText),
		).toEqual([
			"Codex: no projects in its history",
			"Codex: no history on this computer",
			"Codex: history format not recognized",
			"Codex: history could not be read (permission denied)",
			"Codex: history could not be read (permission denied)",
			"Codex: history could not be read (file in use)",
			"Codex: history could not be read (EIO)",
		]);
	});
});

describe("ImportFailed (#1239 round 2)", () => {
	it("says it could not look, and Retry and Choose a folder call back", () => {
		draw(
			<ImportFailed
				busy={false}
				onRetry={() => calls.push("retry")}
				onChooseFolder={() => calls.push("folder")}
			/>,
		);
		expect(container.textContent).toContain("Could not look for projects.");
		const buttons = [...container.querySelectorAll("button")];
		expect(buttons.map((b) => b.textContent)).toEqual([
			"Retry",
			"Choose a folder",
		]);
		act(() => buttons[0].click());
		act(() => buttons[1].click());
		expect(calls).toEqual(["retry", "folder"]);
	});

	it("says the last search is still finishing when busy", () => {
		draw(
			<ImportFailed
				busy
				onRetry={() => undefined}
				onChooseFolder={() => undefined}
			/>,
		);
		expect(container.textContent).toContain(
			"The last search is still finishing. Try again in a moment.",
		);
		expect(container.textContent).not.toContain("Could not look for projects.");
	});
});

describe("ImportResults partial failure (COMP1)", () => {
	it('puts Retry inside the line that says "2 of 5 could not be added.", not beside Continue', () => {
		const results = ["a", "b", "c", "d", "e"].map((n, i) => ({
			path: `/home/u/${n}`,
			outcome: i < 2 ? ("failed" as const) : ("added" as const),
			repositoryId: i < 2 ? null : `r:${n}`,
		}));
		draw(
			<ImportResults
				results={results}
				byPath={new Map()}
				pending={false}
				onRetry={() => undefined}
				onContinue={() => undefined}
				onChooseFolder={() => undefined}
			/>,
		);
		const retry = byId("import-retry");
		const summary = retry?.closest('[data-testid="import-results-summary"]');
		expect(summary?.textContent ?? "").toContain("2 of 5 could not be added.");
		expect(summary?.contains(byId("import-continue") ?? null)).toBe(false);
	});
});
