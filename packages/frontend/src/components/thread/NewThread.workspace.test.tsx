// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunBase, WorkIn } from "@prismalens/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEnvelope } from "@/lib/composer-send";
import { seedNewThread } from "./composer/quote";
import { NewThread } from "./NewThread";

const h = vi.hoisted(() => ({
	send: null as ((s: SendEnvelope) => Promise<unknown>) | null,
	settings: undefined as
		| { newThreadsWorkIn?: "worktree" | "checkout" }
		| undefined,
	startThread: vi.fn(),
}));

// The box itself is not under test: it draws what NewThread hands it and sends on request.
vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (s: SendEnvelope) => Promise<unknown>;
		top?: ReactNode;
		branch?: string | null;
	}) => {
		h.send = props.onSend;
		return (
			<div data-testid="composer">
				{props.top}
				{props.branch && (
					<span data-testid="composer-branch">{props.branch}</span>
				)}
			</div>
		);
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		harnesses: [],
		effective: undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({
	useCreateIncident: () => ({ mutateAsync: vi.fn() }),
	useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
	useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: h.startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: h.settings }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./CarryLine", () => ({
	CarryLine: ({ threadId }: { threadId: string }) => (
		<span data-testid="carry-line">{threadId}</span>
	),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const base = (over: Partial<RunBase> = {}): RunBase => ({
	workspace: "worktree",
	branch: "main",
	head: "abc123",
	worktrees: [
		{ path: "C:/work/shop-fix", branch: "fix/cart" },
		{ path: "C:/work/shop-spike", branch: null },
	],
	...over,
});
const message = {
	text: "go",
	attachments: [],
	quotes: [],
	references: [],
} as unknown as SendEnvelope;

async function sendMessage() {
	await act(async () => {
		if (!h.send) throw new Error("Composer did not mount");
		await h.send(message);
	});
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	window.matchMedia = vi.fn().mockImplementation((query: string) => ({
		matches: false,
		media: query,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	})) as unknown as typeof window.matchMedia;
	h.send = null;
	h.settings = undefined;
	h.startThread.mockReset();
	h.startThread.mockResolvedValue({ investigationId: "t1" });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

const project = (id: string, runBase?: RunBase) => (
	<NewThread
		subject={{ kind: "project", repositoryId: id }}
		branch="main"
		runBase={runBase}
	/>
);
const chip = () =>
	container.querySelector('[data-testid="composer-workspace"]') as HTMLElement;
const pick = async (testId: string, nth = 0) => {
	await act(async () => chip().click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	const row = document.querySelectorAll(`[data-testid="${testId}"]`)[
		nth
	] as HTMLElement;
	await act(async () => row.click());
};
const branchLine = () =>
	container.querySelector<HTMLElement>('[data-testid="composer-branch"]');
const sent = () => h.startThread.mock.calls[0]?.[0] as Record<string, unknown>;

describe("the composer's workspace chip", () => {
	it("shows on a project whose run base lists worktrees, beside the Run copy line, which a new worktree makes true", async () => {
		await act(async () => root.render(project("r1", base())));
		expect(chip()?.getAttribute("aria-label")).toBe("Workspace: New worktree");
		expect(branchLine()?.textContent).toBe("main");
	});

	it("shows an empty worktree list too: the chip is for any local git project, with its Run copy line", async () => {
		await act(async () => root.render(project("r1", base({ worktrees: [] }))));
		expect(chip()).not.toBeNull();
		expect(branchLine()?.textContent).toBe("main");
	});

	it("is absent on a URL project, which keeps the branch line", async () => {
		await act(async () =>
			root.render(project("r1", base({ worktrees: undefined }))),
		);
		expect(chip()).toBeNull();
		expect(
			container.querySelector('[data-testid="composer-branch"]')?.textContent,
		).toBe("main");
	});

	it("is absent with no run base yet, and on a service or no subject", async () => {
		await act(async () => root.render(project("r1")));
		expect(chip()).toBeNull();
		await act(async () =>
			root.render(
				<NewThread
					subject={{ kind: "service", serviceId: "s1" }}
					branch="main"
					runBase={base()}
				/>,
			),
		);
		expect(chip()).toBeNull();
		await act(async () =>
			root.render(
				<NewThread subject={{ kind: "none" }} branch="main" runBase={base()} />,
			),
		);
		expect(chip()).toBeNull();
	});

	it("lists New worktree, My checkout and each existing worktree by its branch, or its short path when detached, under a heading that says it is for this time only", async () => {
		await act(async () => root.render(project("r1", base())));
		await act(async () => chip().click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const rows = (id: string) =>
			Array.from(
				document.querySelectorAll(`[data-testid="${id}"]`),
				(e) => e.textContent,
			);
		expect(rows("workspace-new")).toEqual(["New worktree"]);
		expect(rows("workspace-checkout")).toEqual(["My checkout"]);
		expect(rows("workspace-existing")).toEqual(["fix/cart", "shop-spike"]);
		expect(
			Array.from(
				document.querySelectorAll("[cmdk-group-heading]"),
				(e) => e.textContent,
			),
		).toEqual(["Existing worktrees, this time only"]);
	});
});

describe("what a send carries from the workspace chip", () => {
	it("sends neither workIn nor worktree while the chip is untouched and the default is known", async () => {
		// Settings are loaded, so the default is known and an untouched send names nothing.
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await sendMessage();
		expect(h.startThread).toHaveBeenCalledTimes(1);
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("sends workIn checkout after My checkout is picked", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-checkout");
		await sendMessage();
		expect(sent()).toMatchObject({ workIn: "checkout" });
		expect(sent()).not.toHaveProperty("rememberWorkIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("sends workIn worktree after New worktree is picked, even on a project that remembers its checkout", async () => {
		await act(async () =>
			root.render(project("r1", base({ workIn: "checkout" }))),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: My checkout");
		await pick("workspace-new");
		await sendMessage();
		expect(sent()).toMatchObject({ workIn: "worktree" });
		expect(sent()).not.toHaveProperty("rememberWorkIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("sends the worktree's path, and no workIn, after an existing worktree is picked", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 1);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: shop-spike");
		await sendMessage();
		expect(sent()).toMatchObject({ worktree: "C:/work/shop-spike" });
		expect(sent()).not.toHaveProperty("workIn");
	});

	it("forgets the pick when the project changes, and sends nothing for the new one", async () => {
		// Settings are loaded, so the default is known and an untouched send names nothing.
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: fix/cart");
		await act(async () => root.render(project("r2", base())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await sendMessage();
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it.each<[string, WorkIn | undefined, WorkIn | undefined, string]>([
		[
			"the project's remembered choice over Settings",
			"checkout",
			"worktree",
			"My checkout",
		],
		[
			"Settings when the project remembers none",
			undefined,
			"checkout",
			"My checkout",
		],
		["a new worktree when neither says", undefined, undefined, "New worktree"],
	])("starts the chip on %s", async (_, remembered, fromSettings, name) => {
		h.settings = fromSettings ? { newThreadsWorkIn: fromSettings } : undefined;
		await act(async () =>
			root.render(
				project("r1", base(remembered ? { workIn: remembered } : {})),
			),
		);
		expect(chip().getAttribute("aria-label")).toBe(`Workspace: ${name}`);
	});
});

describe("worktrees that share a folder name", () => {
	const twins = base({
		worktrees: [
			{ path: "C:/alpha/latest", branch: "fix/a" },
			{ path: "C:/beta/latest", branch: null },
		],
	});

	it("read apart: the branch leads, and a detached one falls back to its shortest unshared path, in the rows and on the chip", async () => {
		await act(async () => root.render(project("r1", twins)));
		await act(async () => chip().click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(
			Array.from(
				document.querySelectorAll('[data-testid="workspace-existing"]'),
				(e) => e.textContent,
			),
		).toEqual(["fix/a", "beta/latest"]);
		await act(async () =>
			(
				document.querySelectorAll(
					'[data-testid="workspace-existing"]',
				)[1] as HTMLElement
			).click(),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: beta/latest");
	});
});

describe("a run folder named by a uuid", () => {
	const uuid = "pl-0b9d6f3e-4c1a-4f7e-9d52-8a3c1e7b2f10";

	it("is named by its branch, never by its folder, in the row and on the chip", async () => {
		await act(async () =>
			root.render(
				project(
					"r1",
					base({
						worktrees: [{ path: `C:/runs/${uuid}`, branch: "agent/fix-cart" }],
					}),
				),
			),
		);
		await pick("workspace-existing");
		expect(chip().getAttribute("aria-label")).toBe("Workspace: agent/fix-cart");
		await sendMessage();
		expect(sent()).toMatchObject({ worktree: `C:/runs/${uuid}` });
	});
});

describe("a run base that could not be read", () => {
	const retry = vi.fn();
	beforeEach(() => retry.mockClear());
	const failed = (kind: "project" | "service" = "project") => (
		<NewThread
			subject={
				kind === "project"
					? { kind: "project", repositoryId: "r1" }
					: { kind: "service", serviceId: "s1" }
			}
			branch={null}
			onRetryRunBase={retry}
		/>
	);
	const problem = () =>
		container.querySelector<HTMLElement>('[data-testid="state-problem"]');

	it("says so in the chip's place, with a Retry that calls the caller's retry", async () => {
		await act(async () => root.render(failed()));
		expect(chip()).toBeNull();
		expect(problem()?.textContent).toBe(
			"Couldn't read this project's worktrees.Retry",
		);
		const button = problem()?.querySelector("button") as HTMLButtonElement;
		expect(button.textContent).toBe("Retry");
		await act(async () => button.click());
		expect(retry).toHaveBeenCalledTimes(1);
	});

	it("says nothing when no retry is given, and nothing on a service", async () => {
		await act(async () => root.render(project("r1")));
		expect(problem()).toBeNull();
		await act(async () => root.render(failed("service")));
		expect(problem()).toBeNull();
	});
});

describe("a send that fails in a worktree", () => {
	const gone = Object.assign(
		new Error("C:/work/shop-fix is not a worktree of this project any more."),
		{ code: "CONFLICT" },
	);
	const withFocus = (runBase: RunBase, onFocusBox: () => void) => (
		<NewThread
			subject={{ kind: "project", repositoryId: "r1" }}
			branch="main"
			runBase={runBase}
			onFocusBox={onFocusBox}
		/>
	);
	const failOnce = async (error: unknown) => {
		h.startThread.mockRejectedValueOnce(error);
		await act(async () => {
			await expect(h.send?.(message)).rejects.toBe(error);
		});
	};

	it("keeps the picked worktree through a failed send, asks the caller to read the run base again, and the retry sends the same worktree", async () => {
		const focus = vi.fn();
		await act(async () => root.render(withFocus(base(), focus)));
		await pick("workspace-existing", 0);
		// Focus entering the box also reads the run base, and when that lands is timing. It passes
		// its focus event; the failure's own read passes nothing, so only that one is counted.
		const failureReads = () =>
			focus.mock.calls.filter((args) => args.length === 0).length;
		expect(failureReads()).toBe(0);
		await failOnce(new Error("The connection dropped"));
		expect(failureReads()).toBe(1);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: fix/cart");
		await sendMessage();
		expect(h.startThread).toHaveBeenCalledTimes(2);
		expect(h.startThread.mock.calls[1]?.[0]).toMatchObject({
			worktree: "C:/work/shop-fix",
		});
		expect(h.startThread.mock.calls[1]?.[0]).not.toHaveProperty("workIn");
	});

	it("drops the pick to the default once the run base comes back without that worktree, and the error still surfaces", async () => {
		// Settings are loaded, so the default is known and an untouched send names nothing.
		h.settings = {};
		const focus = vi.fn();
		await act(async () => root.render(withFocus(base(), focus)));
		await pick("workspace-existing", 0);
		await failOnce(gone);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: fix/cart");
		await act(async () =>
			root.render(
				withFocus(
					base({ worktrees: [{ path: "C:/work/shop-spike", branch: null }] }),
					focus,
				),
			),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await sendMessage();
		expect(h.startThread.mock.calls[1]?.[0]).not.toHaveProperty("worktree");
		expect(h.startThread.mock.calls[1]?.[0]).not.toHaveProperty("workIn");
	});

	it("keeps the pick while the run base still lists the worktree, whatever else changes in it", async () => {
		const focus = vi.fn();
		await act(async () => root.render(withFocus(base(), focus)));
		await pick("workspace-existing", 0);
		await act(async () =>
			root.render(withFocus(base({ head: "def456" }), focus)),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: fix/cart");
	});

	it("keeps a My checkout pick through a failed send", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-checkout");
		h.startThread.mockRejectedValueOnce(new Error("busy"));
		await act(async () => {
			await expect(h.send?.(message)).rejects.toThrow("busy");
		});
		expect(chip().getAttribute("aria-label")).toBe("Workspace: My checkout");
	});
});

describe("a run base whose worktrees git could not list", () => {
	const unread = base({ worktrees: [], worktreesUnread: true });
	const problem = () =>
		container.querySelector<HTMLElement>('[data-testid="state-problem"]');
	const render = (over: Partial<React.ComponentProps<typeof NewThread>> = {}) =>
		act(async () =>
			root.render(
				<NewThread
					subject={{ kind: "project", repositoryId: "r1" }}
					branch="main"
					runBase={unread}
					{...over}
				/>,
			),
		);

	it("says so and keeps the chip, with New worktree and My checkout still offered", async () => {
		await render();
		// Neither retry is given here, so there is no button to press.
		expect(problem()?.textContent).toBe(
			"Couldn't read this project's worktrees.",
		);
		expect(problem()?.querySelector("button")).toBeNull();
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await act(async () => chip().click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(
			Array.from(
				document.querySelectorAll(
					'[data-testid="workspace-new"], [data-testid="workspace-checkout"], [data-testid="workspace-existing"]',
				),
				(e) => e.textContent,
			),
		).toEqual(["New worktree", "My checkout"]);
	});

	it("retries through onRetryRunBase when given, else through onFocusBox", async () => {
		const retry = vi.fn();
		const focus = vi.fn();
		await render({ onRetryRunBase: retry, onFocusBox: focus });
		await act(async () => problem()?.querySelector("button")?.click());
		expect(retry).toHaveBeenCalledTimes(1);
		expect(focus).not.toHaveBeenCalled();
		await render({ onRetryRunBase: undefined, onFocusBox: focus });
		await act(async () => problem()?.querySelector("button")?.click());
		expect(retry).toHaveBeenCalledTimes(1);
		expect(focus).toHaveBeenCalledTimes(1);
	});

	it("says nothing for a run base that listed its worktrees, even none", async () => {
		await render({ runBase: base({ worktrees: [] }) });
		expect(problem()).toBeNull();
	});

	it("says nothing on a service whose run base says so", async () => {
		await render({ subject: { kind: "service", serviceId: "s1" } });
		expect(problem()).toBeNull();
	});
});

describe("a picked worktree the run base stops listing", () => {
	const GONE = "Worktree gone. Pick another workspace.";
	const unread = () => base({ worktrees: [], worktreesUnread: true });
	const gone = () =>
		Array.from(
			container.querySelectorAll<HTMLElement>('[data-testid="state-problem"]'),
		).find((e) => e.textContent?.startsWith("Worktree gone"));
	const existingRows = async () => {
		await act(async () => chip().click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const rows = Array.from(
			document.querySelectorAll('[data-testid="workspace-existing"]'),
			(e) => e.textContent,
		);
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		});
		return rows;
	};

	it("keeps the pick when the list is unread: the row is still offered, the chip names it, and the send carries it", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r1", unread())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: shop-fix");
		expect(gone()).toBeUndefined();
		await sendMessage();
		expect(sent()).toMatchObject({ worktree: "C:/work/shop-fix" });
		expect(sent()).not.toHaveProperty("workIn");
	});

	it("offers the kept path as a row named by its short path, with no branch", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r1", unread())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: shop-fix");
		expect(await existingRows()).toEqual(["shop-fix"]);
	});

	it("resets to the default when a good read no longer lists it, and says so with no Retry", async () => {
		// Settings are loaded, so the default is known and an untouched send names nothing.
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () =>
			root.render(
				project(
					"r1",
					base({ worktrees: [{ path: "C:/work/shop-spike", branch: null }] }),
				),
			),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		expect(gone()?.textContent).toBe(GONE);
		expect(gone()?.querySelector("button")).toBeNull();
		await sendMessage();
		expect(sent()).not.toHaveProperty("worktree");
		expect(sent()).not.toHaveProperty("workIn");
	});

	it("hides the notice once any workspace is picked", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r1", base({ worktrees: [] }))));
		expect(gone()?.textContent).toBe(GONE);
		await pick("workspace-checkout");
		expect(gone()).toBeUndefined();
		expect(chip().getAttribute("aria-label")).toBe("Workspace: My checkout");
	});

	it("hides the notice when the project changes", async () => {
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r1", base({ worktrees: [] }))));
		expect(gone()?.textContent).toBe(GONE);
		await act(async () => root.render(project("r2", base())));
		expect(gone()).toBeUndefined();
	});

	it("shows no notice when nothing was picked, whatever the list holds", async () => {
		await act(async () => root.render(project("r1", base({ worktrees: [] }))));
		expect(gone()).toBeUndefined();
	});
});

describe("the Run copy line beside the workspace chip", () => {
	it("shows for a new worktree, hides for My checkout or an existing worktree, and returns for a new worktree", async () => {
		await act(async () => root.render(project("r1", base())));
		expect(branchLine()?.textContent).toBe("main");
		await pick("workspace-checkout");
		expect(branchLine()).toBeNull();
		await pick("workspace-new");
		expect(branchLine()?.textContent).toBe("main");
		await pick("workspace-existing", 0);
		expect(branchLine()).toBeNull();
		await pick("workspace-new");
		expect(branchLine()?.textContent).toBe("main");
	});

	it("starts hidden when the project remembers My checkout, and shown when it remembers a new worktree", async () => {
		await act(async () =>
			root.render(project("r1", base({ workIn: "checkout" }))),
		);
		expect(branchLine()).toBeNull();
		await act(async () =>
			root.render(project("r1", base({ workIn: "worktree" }))),
		);
		expect(branchLine()?.textContent).toBe("main");
	});

	it("keeps the line on a URL project, which has no chip", async () => {
		await act(async () =>
			root.render(project("r1", base({ worktrees: undefined }))),
		);
		expect(chip()).toBeNull();
		expect(branchLine()?.textContent).toBe("main");
	});
});

describe("one workspace for the chip and the send", () => {
	it("names workIn worktree on an untouched send while the default is unknown, as the chip shows", async () => {
		h.settings = undefined;
		await act(async () => root.render(project("r1", base())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await sendMessage();
		// A stand-in for the unknown default: it runs this thread and is never remembered.
		expect(sent()).toMatchObject({ workIn: "worktree", rememberWorkIn: false });
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("names New worktree as a pick, with no rememberWorkIn, when it was chosen over another row while the default is unknown", async () => {
		h.settings = undefined;
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-checkout");
		await pick("workspace-new");
		await sendMessage();
		expect(sent()).toMatchObject({ workIn: "worktree" });
		expect(sent()).not.toHaveProperty("rememberWorkIn");
	});

	it("sends no workIn and no rememberWorkIn once the default is known", async () => {
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await sendMessage();
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("rememberWorkIn");
	});

	it("names nothing once the settings load, and the chip still reads New worktree", async () => {
		h.settings = undefined;
		await act(async () => root.render(project("r1", base())));
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await sendMessage();
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("names nothing, with the chip on My checkout, when the run base carries workIn checkout, whatever the settings", async () => {
		h.settings = undefined;
		await act(async () =>
			root.render(project("r1", base({ workIn: "checkout" }))),
		);
		expect(chip().getAttribute("aria-label")).toBe("Workspace: My checkout");
		await sendMessage();
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("worktree");
	});

	it("names the worktree alone when one is picked, settings unread or not", async () => {
		h.settings = undefined;
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 1);
		await sendMessage();
		expect(sent()).toMatchObject({ worktree: "C:/work/shop-spike" });
		expect(sent()).not.toHaveProperty("workIn");
		expect(sent()).not.toHaveProperty("rememberWorkIn");
	});
});

describe("a pick belongs to its project", () => {
	const GONE = "Worktree gone. Pick another workspace.";
	const note = () =>
		Array.from(
			container.querySelectorAll<HTMLElement>('[data-testid="state-problem"]'),
		).find((e) => e.textContent?.startsWith("Worktree gone"));
	const other = () =>
		base({ worktrees: [{ path: "C:/work/other-tree", branch: "other" }] });

	it("raises no gone note when the project switches to one whose run base lacks the path, and B's send names no worktree", async () => {
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r2", other())));
		expect(note()).toBeUndefined();
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		await sendMessage();
		expect(sent()).not.toHaveProperty("worktree");
		expect(sent()).not.toHaveProperty("workIn");
	});

	it("does not bring the pick back when the person returns to the first project", async () => {
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r2", other())));
		await act(async () => root.render(project("r1", base())));
		expect(chip().getAttribute("aria-label")).toBe("Workspace: New worktree");
		expect(note()).toBeUndefined();
	});

	it("still says gone, on the project it was picked on, when a good read drops it", async () => {
		h.settings = {};
		await act(async () => root.render(project("r1", base())));
		await pick("workspace-existing", 0);
		await act(async () => root.render(project("r1", other())));
		expect(note()?.textContent).toBe(GONE);
	});
});

describe("a fork", () => {
	const fork = () => (
		<NewThread
			subject={{ kind: "project", repositoryId: "r1" }}
			branch="main"
			draft="d1"
			runBase={base()}
			onRetryRunBase={vi.fn()}
		/>
	);

	it("offers no workspace chip and no worktrees Problem, though the run base lists worktrees", async () => {
		seedNewThread("d1", {
			quotes: [],
			references: [],
			forkOf: { id: "t0" },
		});
		await act(async () => root.render(fork()));
		expect(
			container.querySelector('[data-testid="carry-line"]')?.textContent,
		).toBe("t0");
		expect(chip()).toBeNull();
		expect(container.querySelector('[data-testid="state-problem"]')).toBeNull();
	});

	it("is the same box with a chip once the seed has no fork", async () => {
		sessionStorage.clear();
		await act(async () => root.render(fork()));
		expect(chip()).not.toBeNull();
		expect(container.querySelector('[data-testid="carry-line"]')).toBeNull();
	});
});

describe("the new-thread box while the run base loads (COMP1)", () => {
	const reserve = () =>
		container.querySelector<HTMLElement>('[data-testid="workspace-reserve"]');
	const loading = (runBase: RunBase | undefined, pending: boolean) => (
		<NewThread
			subject={{ kind: "project", repositoryId: "r1" }}
			branch={null}
			runBase={runBase}
			{...({ runBaseLoading: pending } as object)}
		/>
	);

	it("holds the workspace chip's place with a status Reading workspaces h-7 reserve, then swaps it for the picker", async () => {
		await act(async () => root.render(loading(undefined, true)));
		expect(reserve()?.getAttribute("role")).toBe("status");
		expect(reserve()?.textContent).toBe("Reading workspaces");
		// The chip's own height class (kit/Picker).
		expect(reserve()?.classList.contains("h-7")).toBe(true);
		expect(chip()).toBeNull();

		await act(async () => root.render(loading(base(), false)));
		expect(chip()?.getAttribute("aria-label")).toBe("Workspace: New worktree");
		expect(reserve()).toBeNull();
	});
});
