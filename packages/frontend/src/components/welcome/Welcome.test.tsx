// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectImportAvailability } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportDone } from "@/components/projects/ImportProjects";
import { orpc } from "@/lib/api/orpc-client";
import {
	afterFirstPaint,
	firstContentPending,
	holdForFirstPaint,
} from "@/lib/first-paint";
import type { FolderPick } from "@/lib/folder-picker";
import type { ImportedAgent } from "@/lib/import-agent";
import { listedNames, WELCOME_TITLE, Welcome, WelcomeFrame } from "./Welcome";

/** Every call the screen makes on its way out, in order. */
const log: unknown[][] = [];
let dismissFails = false;
let folder: { desktop: boolean; available: boolean; pick: FolderPick };
/** The folder picker's traffic: "requested" per pick, then its result's status. */
const picked: string[] = [];
let addFails: string | null = null;
let availability: ProjectImportAvailability | undefined;
let importDone: ImportDone;
let search: { next?: string; skip?: boolean };
/** What leftFirstRun answers: this device already left first run. */
let leftBefore = false;
/** When set, leftFirstRun waits on this instead of answering. */
let leftHeld: Promise<boolean> | null = null;
/** The props Welcome last handed ImportProjects. */
let importProps: {
	doneAction?: { label: string; onClick: () => void };
	onOpenRows?: (rows: number | null) => void;
};

vi.mock("@tanstack/react-router", () => ({
	useSearch: () => search,
	useNavigate: () => (to: unknown) => {
		log.push(["navigate", to]);
		return Promise.resolve();
	},
	Navigate: ({ to }: { to: string }) => (
		<span data-testid="redirect" data-to={to} />
	),
}));
vi.mock("@/components/home/use-import-handoff", () => ({
	useImportHandOff: () => (repositoryId: string, agents: ImportedAgent[]) => ({
		project: repositoryId,
		draft: "draft-1",
		setup: agents[0]?.agent ?? "none",
	}),
}));
vi.mock("@/components/projects/ImportProjects", () => ({
	ImportProjects: ({
		onDone,
		autoStart,
		onChooseFolder,
		doneAction,
		onOpenRows,
	}: {
		onDone: (d: ImportDone) => void;
		autoStart?: boolean;
		onChooseFolder: () => void;
		doneAction?: { label: string; onClick: () => void };
		onOpenRows?: (rows: number | null) => void;
	}) => {
		importProps = { doneAction, onOpenRows };
		return (
			<div>
				{autoStart && <span data-testid="fake-row">Project</span>}
				<button
					type="button"
					data-testid="welcome-choose-folder"
					onClick={onChooseFolder}
				>
					Choose folder
				</button>
				<button
					type="button"
					data-testid="import-done"
					onClick={doneAction?.onClick}
				>
					{doneAction?.label}
				</button>
				<button
					type="button"
					data-testid="fake-done"
					onClick={() => onDone(importDone)}
				/>
			</div>
		);
	},
}));
vi.mock("@/lib/first-run", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/first-run")>()),
	markLeftFirstRun: async () => {
		log.push(["left"]);
	},
	leftFirstRun: async () => leftHeld ?? leftBefore,
}));
vi.mock("@/components/projects/AddProjectFlow", () => ({
	AddProjectFlow: ({
		initialPath,
		initialError,
	}: {
		initialPath?: string;
		initialError: string | null;
	}) => (
		<span
			data-testid="add-flow"
			data-path={initialPath ?? ""}
			data-error={initialError ?? ""}
		/>
	),
}));
vi.mock("@/components/TitleBarStrip", () => ({ TitleBarStrip: () => null }));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@/hooks/use-page-title", () => ({ usePageTitle: () => undefined }));
vi.mock("@/hooks/use-toast", () => ({
	useToast: () => ({
		toast: (t: { title: string }) => log.push(["toast", t.title]),
	}),
}));
vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({
		data: {
			harnesses: [
				{ id: "claude-code", installed: true },
				{ id: "codex", installed: false },
				{ id: "copilot", installed: true },
			],
		},
	}),
	useAddRepositorySource: () => ({
		mutateAsync: async ({ source }: { source: string }) => {
			log.push(["add", source]);
			if (addFails) throw new Error(addFails);
			return { id: "repo-picked" };
		},
	}),
}));
vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useImportAvailability: () => ({ data: availability }),
	useDismissImport: () => ({
		isPending: false,
		mutateAsync: async (input: { dismissed: boolean }) => {
			log.push(["dismiss", input]);
			if (dismissFails) throw new Error("save failed");
			return { ...availability, dismissed: true };
		},
	}),
}));
vi.mock("@/lib/folder-picker", () => ({
	useFolderPicker: () => ({
		desktop: folder.desktop,
		available: folder.available,
		pick: async () => {
			picked.push("requested");
			const got = folder.pick;
			picked.push(got.status);
			return got;
		},
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const AVAILABLE: ProjectImportAvailability = {
	available: true,
	dismissed: false,
	agents: [
		{ id: "claude-code", name: "Claude Code" },
		{ id: "codex", name: "Codex" },
		{ id: "copilot", name: "GitHub Copilot" },
	],
};
const AVAIL_KEY = orpc.projectImport.importAvailable.queryKey({ input: {} });

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	queryClient = new QueryClient();
	log.length = 0;
	picked.length = 0;
	dismissFails = false;
	addFails = null;
	folder = {
		desktop: false,
		available: false,
		pick: { status: "cancelled" },
	};
	availability = AVAILABLE;
	search = {};
	leftBefore = false;
	leftHeld = null;
	importProps = {};
	importDone = {
		repositoryId: "repo-1",
		agents: [{ agent: "codex", lastUsed: 5 }],
		added: 1,
	};
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The Add project flow's initial path and error. */
const flowProps = () =>
	["data-path", "data-error"].map((a) => byId("add-flow")?.getAttribute(a));

/** Click, then let every awaited step of the way out settle. */
async function press(id: string) {
	await act(async () => {
		byId(id)?.click();
		for (let i = 0; i < 5; i++) await Promise.resolve();
	});
}

/** Renders, lets the left-first-run check settle, and drops the mount's first-content mark. */
async function renderWelcome() {
	await act(async () => {
		root.render(
			<QueryClientProvider client={queryClient}>
				<Welcome />
			</QueryClientProvider>,
		);
		for (let i = 0; i < 5; i++) await Promise.resolve();
	});
	const at = log.findIndex((e) => e[0] === "first-content");
	if (at >= 0) log.splice(at, 1);
}

describe("listedNames", () => {
	it("joins none, one, two and three names as prose", () => {
		expect([
			listedNames([]),
			listedNames(["Codex"]),
			listedNames(["Codex", "GitHub Copilot"]),
			listedNames(["Claude Code", "Codex", "GitHub Copilot"]),
		]).toEqual([
			"",
			"Codex",
			"Codex and GitHub Copilot",
			"Claude Code, Codex and GitHub Copilot",
		]);
	});
});

describe("WelcomeFrame", () => {
	it("titles the screen and disables Skip while skipping", () => {
		act(() =>
			root.render(
				<WelcomeFrame names="" onSkip={() => {}} skipping>
					<span data-testid="child" />
				</WelcomeFrame>,
			),
		);
		expect(byId("welcome")?.tagName).toBe("SECTION");
		expect(container.querySelector("h1")?.textContent).toBe(WELCOME_TITLE);
		expect(byId("child")?.tagName).toBe("SPAN");
		expect((byId("welcome-skip") as HTMLButtonElement).disabled).toBe(true);
	});

	it("shows the source with and without agent names", () => {
		act(() =>
			root.render(
				<WelcomeFrame names="Codex" onSkip={() => {}}>
					<span />
				</WelcomeFrame>,
			),
		);
		expect(byId("welcome-source")?.textContent).toBe(
			"From Codex history \u00b7 Stays on this computer",
		);
		act(() =>
			root.render(
				<WelcomeFrame names="" onSkip={() => {}}>
					<span />
				</WelcomeFrame>,
			),
		);
		expect(byId("welcome-source")?.textContent).toBe("Stays on this computer");
	});

	it("calls onSkip when Skip is pressed", () => {
		let skipped = 0;
		act(() =>
			root.render(
				<WelcomeFrame names="" onSkip={() => skipped++}>
					<span />
				</WelcomeFrame>,
			),
		);
		act(() => byId("welcome-skip")?.click());
		expect(skipped).toBe(1);
	});
});

describe("Welcome: every way out records leaving, dismisses, then lands on /new", () => {
	it("starts the project list without a click and names its sources", async () => {
		await renderWelcome();
		expect(byId("fake-row")?.textContent).toBe("Project");
		expect(byId("import-look")).toBeNull();
		expect(byId("welcome-source")?.textContent).toBe(
			"From Claude Code, Codex and GitHub Copilot history \u00b7 Stays on this computer",
		);
	});

	it("shows Skip with open rows and only Open PrismaLens when empty", async () => {
		await renderWelcome();
		act(() => importProps.onOpenRows?.(2));
		expect(byId("welcome-skip")?.textContent).toBe("Skip");
		act(() => importProps.onOpenRows?.(0));
		expect(byId("welcome-skip")).toBeNull();
		expect(
			[...container.querySelectorAll("button")].filter(
				(b) => b.textContent === "Open PrismaLens",
			),
		).toHaveLength(1);
	});

	it("hands ImportProjects an Open PrismaLens done action that leaves for /new", async () => {
		await renderWelcome();
		expect(importProps.doneAction?.label).toBe("Open PrismaLens");
		await act(async () => {
			importProps.doneAction?.onClick();
			for (let i = 0; i < 5; i++) await Promise.resolve();
		});
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			["navigate", { href: "/new", replace: true }],
		]);
	});

	it("Skip dismisses, then opens plain /new", async () => {
		await renderWelcome();
		await press("welcome-skip");
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			["navigate", { href: "/new", replace: true }],
		]);
	});

	it("Skip returns to the redirected load's next path", async () => {
		search = { next: "/threads/t1?tab=files" };
		await renderWelcome();
		await press("welcome-skip");
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			["navigate", { href: "/threads/t1?tab=files", replace: true }],
		]);
	});

	it("Skip ignores a next that points back at /welcome and opens /new", async () => {
		search = { next: "/welcome" };
		await renderWelcome();
		await press("welcome-skip");
		expect(log.at(-1)).toEqual(["navigate", { href: "/new", replace: true }]);
	});

	it("?skip leaves at once, drawing nothing", async () => {
		search = { skip: true, next: "/settings" };
		await act(async () => {
			root.render(
				<QueryClientProvider client={queryClient}>
					<Welcome />
				</QueryClientProvider>,
			);
			for (let i = 0; i < 5; i++) await Promise.resolve();
		});
		expect(byId("welcome")).toBeNull();
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			["navigate", { href: "/settings", replace: true }],
		]);
	});

	it("a finished import of one project dismisses, then opens /new with its hand-off and no toast", async () => {
		await renderWelcome();
		await press("fake-done");
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			[
				"navigate",
				{
					to: "/new",
					search: { project: "repo-1", draft: "draft-1", setup: "codex" },
					replace: true,
				},
			],
		]);
	});

	it("a finished import of 3 projects toasts Added 3 projects", async () => {
		importDone = { ...importDone, added: 3 };
		await renderWelcome();
		await press("fake-done");
		expect(log).toEqual([
			["toast", "Added 3 projects"],
			["left"],
			["dismiss", { dismissed: true }],
			[
				"navigate",
				{
					to: "/new",
					search: { project: "repo-1", draft: "draft-1", setup: "codex" },
					replace: true,
				},
			],
		]);
	});

	it("a desktop folder pick that adds dismisses, then opens /new on that project with no agents", async () => {
		folder = {
			desktop: true,
			available: true,
			pick: { status: "picked", path: "/home/u/shop" },
		};
		await renderWelcome();
		await press("welcome-choose-folder");
		expect(log).toEqual([
			["add", "/home/u/shop"],
			["left"],
			["dismiss", { dismissed: true }],
			[
				"navigate",
				{
					to: "/new",
					search: { project: "repo-picked", draft: "draft-1", setup: "none" },
					replace: true,
				},
			],
		]);
		expect(byId("add-flow")).toBeNull();
	});

	it("a desktop pick that Add refuses opens Add project with its path and error, and stays", async () => {
		folder = {
			desktop: true,
			available: true,
			pick: { status: "picked", path: "/home/u/notes" },
		};
		addFails = "not a git repository";
		await renderWelcome();
		await press("welcome-choose-folder");
		expect(log).toEqual([["add", "/home/u/notes"]]);
		expect(flowProps()).toEqual(["/home/u/notes", "not a git repository"]);
	});

	it("a browser opens Add project empty, without picking", async () => {
		await renderWelcome();
		await press("welcome-choose-folder");
		expect([picked, log, flowProps()]).toEqual([[], [], ["", ""]]);
	});

	it("a cancelled desktop pick changes nothing", async () => {
		folder = { desktop: true, available: true, pick: { status: "cancelled" } };
		await renderWelcome();
		await press("welcome-choose-folder");
		expect([picked, log, byId("add-flow")]).toEqual([
			["requested", "cancelled"],
			[],
			null,
		]);
	});

	it("a failed dismiss marks the cached availability dismissed and still opens /new", async () => {
		dismissFails = true;
		queryClient.setQueryData(AVAIL_KEY, AVAILABLE);
		await renderWelcome();
		await press("welcome-skip");
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			["navigate", { href: "/new", replace: true }],
		]);
		expect(queryClient.getQueryData(AVAIL_KEY)).toEqual({
			...AVAILABLE,
			dismissed: true,
		});
	});

	it("sends a device that cannot import to /new", async () => {
		availability = { ...AVAILABLE, available: false };
		await renderWelcome();
		expect(byId("redirect")?.dataset.to).toBe("/new");
		expect(byId("welcome")).toBeNull();
	});
});

describe("Welcome: the mount (#1239 (e))", () => {
	const mount = async () => {
		await act(async () => {
			root.render(
				<QueryClientProvider client={queryClient}>
					<Welcome />
				</QueryClientProvider>,
			);
			for (let i = 0; i < 5; i++) await Promise.resolve();
		});
	};

	it("releases the first paint's hold on mount, so a held call goes out after the screen is drawn", async () => {
		holdForFirstPaint("/new");
		const sent = vi.fn();
		void afterFirstPaint("/api/held", async () => sent());
		const before = [firstContentPending(), sent.mock.calls.length];
		await mount();
		await vi.waitFor(() => {
			if (firstContentPending())
				throw new Error("the hold is not released yet");
		});
		await vi.waitFor(() => {
			if (!sent.mock.calls.length)
				throw new Error("the held call has not gone out");
		});
		expect([before, byId("welcome")?.tagName, sent.mock.calls.length]).toEqual([
			[true, 0],
			"SECTION",
			1,
		]);
	});

	it("draws nothing while the left-first-run check is pending, then the screen", async () => {
		let answer: (left: boolean) => void = () => {};
		leftHeld = new Promise((r) => {
			answer = r;
		});
		await mount();
		const pending = container.innerHTML;
		await act(async () => {
			answer(false);
			for (let i = 0; i < 5; i++) await Promise.resolve();
		});
		expect([pending, byId("welcome")?.tagName, log]).toEqual([
			"",
			"SECTION",
			[],
		]);
	});

	it("a device that already left draws nothing and leaves again for next", async () => {
		leftBefore = true;
		search = { next: "/settings" };
		await mount();
		expect(container.innerHTML).toBe("");
		expect(log).toEqual([
			["left"],
			["dismiss", { dismissed: true }],
			["navigate", { href: "/settings", replace: true }],
		]);
	});
});
