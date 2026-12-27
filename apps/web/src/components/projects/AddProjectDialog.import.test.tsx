// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ImportCandidate, ProjectImportScan } from "@prismalens/wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AddProjectDialog } from "./AddProjectDialog";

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
const SCAN: ProjectImportScan = {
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
const scanState = { data: undefined as ProjectImportScan | undefined };

vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useImportAvailability: () => ({ data: { available: true } }),
	useScanImport: () => ({
		data: scanState.data,
		isPending: false,
		isError: false,
		error: null,
		mutate: (
			_: unknown,
			o?: { onSuccess?: (d: ProjectImportScan) => void },
		) => {
			scanState.data = SCAN;
			o?.onSuccess?.(SCAN);
		},
	}),
	useCommitImport: () => ({
		isPending: false,
		isError: false,
		error: null,
		mutate: vi.fn(),
	}),
}));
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

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => ({
	useAllRepositories: () => ({ data: undefined }),
}));
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	scanState.data = undefined;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const openImport = async () => {
	await act(async () =>
		root.render(
			<TooltipProvider>
				<AddProjectDialog
					open
					onOpenChange={vi.fn()}
					onChoose={vi.fn()}
					onImported={vi.fn()}
				/>
			</TooltipProvider>,
		),
	);
	await act(async () => {
		const tile = q("add-project-row-agents");
		tile?.dispatchEvent(
			new MouseEvent("mousedown", { bubbles: true, button: 0 }),
		);
		tile?.click();
	});
};

describe("Add project → Your agents, with 36 projects found", () => {
	it("puts Add 36 projects and Choose a folder in the footer beside Cancel, outside the body", async () => {
		await openImport();
		const add = q("import-add");
		const choose = q("import-choose-folder");
		expect(add?.textContent).toBe("Add 36 projects");
		expect(choose?.textContent).toBe("Choose a folder");
		const body = q("add-project-body") as HTMLElement;
		expect(body.contains(add)).toBe(false);
		expect(body.contains(choose)).toBe(false);
		const footer =
			add?.closest('[data-testid="add-project-dialog"] > div') ?? null;
		expect(footer?.contains(choose)).toBe(true);
		expect(
			Array.from(
				footer?.querySelectorAll("button") ?? [],
				(b) => b.textContent,
			),
		).toEqual(["Cancel", "Choose a folder", "Add 36 projects"]);
	});

	it("has one scroller in the body: the Projects found list has no cap of its own", async () => {
		await openImport();
		const body = q("add-project-body") as HTMLElement;
		const list = body.querySelector('ul[aria-label="Projects found"]');
		expect(list?.querySelectorAll('[data-testid="import-row"]')).toHaveLength(
			36,
		);
		expect(list?.className).not.toContain("overflow-y-auto");
		expect(list?.className).not.toContain("max-h-80");
		const scrollers = q("add-project-dialog")?.querySelectorAll(
			'[class~="overflow-y-auto"]',
		);
		expect(scrollers).toHaveLength(1);
		expect(body.contains(scrollers?.[0] ?? null)).toBe(true);
		expect(scrollers?.[0]?.contains(list ?? null)).toBe(true);
	});
});
