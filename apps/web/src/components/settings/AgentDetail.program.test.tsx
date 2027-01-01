// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import { notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RenderedApp, renderWithApp } from "@/test/render";
import { AgentDetail } from "./AgentDetail";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => ({ available: true }),
}));
vi.mock("@/lib/terminal/store", () => ({
	terminalStore: { stage: vi.fn() },
	useTerminalState: (pick: (s: { hosts: number }) => unknown) =>
		pick({ hosts: 1 }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		search,
	}: {
		children: React.ReactNode;
		to?: string;
		search?: Record<string, string>;
	}) => <a href={`${to}?${new URLSearchParams(search)}`}>{children}</a>,
}));
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	AgentLimitsRow: () => null,
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		effective: undefined,
		model: "",
		efforts: {},
		axes: { accessLevels: {} },
		setting: "opencode",
		customModels: {},
		hiddenModels: {},
		modelOrder: {},
		models: {},
		isLoading: false,
		isError: false,
	}),
	modelName: (_h: unknown, id: string) => id,
	agentCurrentModel: () => null,
	AgentModelPicker: () => null,
	EffortChip: () => null,
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

const PATH = "C:/tools/opencode.exe";

type Readiness = NonNullable<HarnessStatus["readiness"]>;
interface Component {
	active: string | null;
	previous: string | null;
	sizeOnDisk: number;
}

let readiness: Partial<Readiness>;
let program: { cli: Component; adapter: Component | null };
let canEdit: boolean;
let source: "own" | "managed" | undefined;

const managed = (version = "1.19.6"): Partial<Readiness> => ({
	binary: { source: "managed", version, path: "C:/pl/agents/bin/opencode" },
	adapter: null,
});
const own = (path = PATH): Partial<Readiness> => ({
	binary: { source: "own", version: "1.19.0", path },
	adapter: null,
});

const api = {
	program: vi.fn(),
	rollback: vi.fn(),
	repair: vi.fn(),
	remove: vi.fn(),
	update: vi.fn(),
	updates: vi.fn(),
	apply: vi.fn(),
	cancel: vi.fn(),
	status: vi.fn(),
	about: vi.fn(),
};

beforeEach(() => {
	notifyManager.setNotifyFunction((notify) => act(notify));
	for (const f of Object.values(api)) f.mockReset().mockReturnValue({});
	api.program.mockImplementation(() => program);
	api.updates.mockImplementation(serverRows);
	api.status.mockReturnValue({ jobs: [], offer: null });
	api.about.mockReturnValue(about());
	readiness = managed();
	source = "managed";
	program = {
		cli: { active: "1.19.6", previous: "1.19.5", sizeOnDisk: 150_000_000 },
		adapter: null,
	};
	canEdit = true;
});

afterEach(() => {
	notifyManager.setNotifyFunction((notify) => notify());
});

const status = (): HarnessStatus => ({
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	installed: true,
	runnable: true,
	tested: null,
	install: "npm i -g opencode",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: { source: "harness", asOf: "", entries: [] },
	checked: null,
	readiness: {
		ready: true,
		shared: false,
		state: "ready",
		missing: null,
		...readiness,
	},
});

/** What the server lists for copies that have nothing to update: their rollback. */
const serverRows = () => ({
	rows: (["cli", "adapter"] as const).flatMap((target) => {
		const { active, previous } = program[target] ?? {};
		if (!active || !previous) return [];
		const rollback = { active, previous };
		const row = { agent: "opencode", target, active, rollback };
		return [{ ...row, update: null, needsApp: null }];
	}),
});

const about = (over: Record<string, unknown> = {}) => ({
	checkForUpdates: true,
	autoInstall: "off",
	update: { available: false, latest: null },
	...over,
});

// The spec writes a straight apostrophe, the app a curly one; either is the same copy.
const plain = (s: string | null | undefined) => (s ?? "").replace(/’/g, "'");

let mounted: RenderedApp;
const tick = () =>
	act(async () => void (await new Promise((r) => setTimeout(r, 0))));
/** Waits until no query or mutation is in flight and none starts on the next ticks. */
async function settle() {
	let quiet = 0;
	await vi.waitFor(
		async () => {
			await tick();
			const busy =
				mounted.queryClient.isFetching() + mounted.queryClient.isMutating();
			quiet = busy ? 0 : quiet + 1;
			if (quiet < 3) throw new Error("queries or mutations still in flight");
		},
		{ timeout: 5000, interval: 1 },
	);
}

async function show(): Promise<RenderedApp> {
	const app = await renderWithApp(<AgentDetail id="opencode" />, {
		api: {
			"settings.harnesses.getHarnesses": () => ({
				harnesses: [status()],
				instances: [],
				selection: { harness: "opencode" },
			}),
			"settings.harnesses.getSettings": () => ({
				harness: "opencode",
				canEditRuntime: canEdit,
				...(source ? { agentSource: { opencode: source } } : {}),
			}),
			"settings.harnesses.updateSettings": ({ body }) => api.update(body),
			"agents.managed.status": () => api.status(),
			"agents.managed.cancel": ({ body }) => api.cancel(body),
			"agents.updates.list": () => api.updates(),
			"agents.updates.apply": ({ body }) => api.apply(body),
			"settings.about.get": () => api.about(),
			"agents.managed.program": ({ body }) => api.program(body),
			"agents.managed.rollback": ({ body }) => api.rollback(body),
			"agents.managed.repair": ({ body }) => api.repair(body),
			"agents.managed.remove": ({ body }) => api.remove(body),
		},
	});
	mounted = app;
	await settle();
	return app;
}

const buttons = (root: ParentNode = document.body) =>
	Array.from(root.querySelectorAll("button"));
const button = (name: string) =>
	buttons().find((b) => plain(b.textContent).trim() === name);
const dialog = () => document.body.querySelector('[data-float="dialog"]');
const press = async (el: Element | undefined) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => (el as HTMLElement).click());
	await settle();
};

describe("AgentDetail Program section", () => {
	it("is headed Program and names the PrismaLens copy and its version, asking the host for this agent", async () => {
		const { container } = await show();
		const headings = Array.from(
			container.querySelectorAll("h1, h2, h3, h4, h5, h6"),
		).filter((el) => el.textContent === "Program");
		expect(headings.map((el) => el.tagName)).toEqual(["H3"]);
		expect(plain(container.textContent)).toContain("PrismaLens copy 1.19.6");
		expect(api.program.mock.calls[0]).toEqual([{ agent: "opencode" }]);
	});

	it("names your install with its version and whole long path", async () => {
		const long = `C:/Users/someone/${"a-very-long-folder-name/".repeat(10)}opencode.exe`;
		readiness = own(long);
		const { container } = await show();
		expect(plain(container.textContent)).toContain(
			`Your install 1.19.0 · ${long}`,
		);
	});

	it("shows the adapter's source and version", async () => {
		readiness = {
			...managed(),
			adapter: { source: "managed", version: "0.117.1" },
		};
		program.adapter = {
			active: "0.117.1",
			previous: null,
			sizeOnDisk: 1_000_000,
		};
		const { container } = await show();
		expect(plain(container.textContent)).toMatch(
			/adapter.{0,10}PrismaLens copy 0\.117\.1/i,
		);
	});

	it.each([
		["managed", "Use mine", "own"],
		["own", "Use PrismaLens's copy", "managed"],
		["unset", "Use PrismaLens's copy", "managed"],
	] as const)(
		"from the %s source, %s saves agentSource %s",
		async (from, label, to) => {
			// Unset, with no install of the person's own: the copy on disk is still only offered.
			readiness =
				from === "managed"
					? managed()
					: from === "own"
						? own()
						: { ...own(), binary: undefined };
			source = from === "unset" ? undefined : from;
			await show();
			await press(button(label));
			expect(api.update.mock.calls).toEqual([
				[{ agentSource: { opencode: to } }],
			]);
		},
	);

	it("Roll back to the previous version rolls the CLI back", async () => {
		await show();
		await press(button("Roll back to 1.19.5"));
		expect(api.rollback.mock.calls).toEqual([
			[
				{
					agent: "opencode",
					target: "cli",
					expected: { active: "1.19.6", previous: "1.19.5" },
				},
			],
		]);
	});

	it("Roll back to the adapter's previous version rolls the adapter back", async () => {
		readiness = {
			...managed(),
			adapter: { source: "managed", version: "0.117.1" },
		};
		program.adapter = {
			active: "0.117.1",
			previous: "0.116.0",
			sizeOnDisk: 1_000_000,
		};
		await show();
		await press(button("Roll back to 0.116.0"));
		expect(api.rollback.mock.calls).toEqual([
			[
				{
					agent: "opencode",
					target: "adapter",
					expected: { active: "0.117.1", previous: "0.116.0" },
				},
			],
		]);
	});

	it("offers no roll back without a previous version", async () => {
		program.cli.previous = null;
		await show();
		expect(button("Repair")?.textContent).toBe("Repair");
		expect(
			buttons().filter((b) => b.textContent?.startsWith("Roll back")),
		).toEqual([]);
	});

	it("Repair repairs the CLI", async () => {
		await show();
		await press(button("Repair"));
		expect(api.repair.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli" }],
		]);
	});

	it("says a damaged copy fell back to your install, with a Repair that works", async () => {
		readiness = { ...own(), fellBack: "managed-missing" };
		const { container } = await show();
		expect(plain(container.textContent)).toContain(
			"PrismaLens's copy is missing or damaged; running your install.",
		);
		await press(button("Repair"));
		expect(api.repair.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli" }],
		]);
	});

	it("Remove asks first with the agent and size, and confirming removes the CLI copy", async () => {
		await show();
		await press(button("Remove PrismaLens's copy"));
		expect(plain(dialog()?.textContent)).toContain(
			"Remove PrismaLens's copy of OpenCode (150 MB)?",
		);
		expect(plain(dialog()?.textContent)).toContain(
			"Your sign-ins and history stay.",
		);
		expect(api.remove).not.toHaveBeenCalled();
		await press(
			buttons(dialog() as Element).find((b) =>
				b.textContent?.trim().startsWith("Remove"),
			),
		);
		expect(api.remove.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli" }],
		]);
	});

	it.each(["Cancel", "Escape"])(
		"%s on the remove confirm removes nothing",
		async (way) => {
			await show();
			await press(button("Remove PrismaLens's copy"));
			expect(dialog()?.getAttribute("data-float")).toBe("dialog");
			if (way === "Cancel") await press(button("Cancel"));
			else {
				await act(async () => {
					(document.activeElement ?? document.body).dispatchEvent(
						new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
					);
				});
				await settle();
			}
			expect(dialog()).toBeNull();
			expect(api.remove).not.toHaveBeenCalled();
		},
	);

	it("every action is a native button the keyboard reaches", async () => {
		await show();
		const reached = [
			"Use mine",
			"Roll back to 1.19.5",
			"Repair",
			"Remove PrismaLens's copy",
		].map((name) => {
			const el = button(name);
			el?.focus();
			return [
				name,
				el?.tagName,
				el?.tabIndex,
				!!el && document.activeElement === el,
			];
		});
		expect(reached).toEqual([
			["Use mine", "BUTTON", 0, true],
			["Roll back to 1.19.5", "BUTTON", 0, true],
			["Repair", "BUTTON", 0, true],
			["Remove PrismaLens's copy", "BUTTON", 0, true],
		]);
	});

	it("on a paired device shows the source, asks the host nothing and offers no action", async () => {
		canEdit = false;
		readiness = { ...own(), fellBack: "managed-missing" };
		const { container } = await show();
		expect(plain(container.textContent)).toContain(
			`Your install 1.19.0 · ${PATH}`,
		);
		expect(api.program).not.toHaveBeenCalled();
		const offered = [
			"Use PrismaLens's copy",
			"Repair",
			"Remove PrismaLens's copy",
		].filter((name) => button(name));
		expect(offered).toEqual([]);
	});
});

describe("AgentDetail Program section updates", () => {
	const row = (extra: Record<string, unknown> = {}) => ({
		agent: "opencode",
		target: "cli",
		active: "1.19.6",
		update: { version: "1.20.0" },
		needsApp: null,
		rollback: { active: "1.19.6", previous: "1.19.5" },
		...extra,
	});
	const serve = (...rows: unknown[]) => api.updates.mockReturnValue({ rows });
	const texts = (selector: string) =>
		Array.from(document.body.querySelectorAll(selector), (node) =>
			plain(node.textContent),
		);
	const updateButtons = () =>
		buttons()
			.filter((b) => ["Update", "Retry"].includes(b.textContent ?? ""))
			.map((b) => [b.textContent, b.getAttribute("aria-label")]);
	const job = (extra: Record<string, unknown>) => ({
		agent: "opencode",
		target: "cli",
		version: "1.20.0",
		id: "run",
		...extra,
	});

	it("says which version is available and updates to exactly it", async () => {
		serve(row());
		await show();
		expect(texts('[role="status"]')).toEqual(["OpenCode 1.20.0 is available."]);
		expect(updateButtons()).toEqual([["Update", "Update OpenCode 1.20.0"]]);
		await press(button("Update"));
		expect(api.apply.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli", version: "1.20.0" }],
		]);
	});

	it("names a pair and sends both versions", async () => {
		serve(row({ update: { version: "1.20.0", pair: "2.1.0" } }));
		await show();
		expect(texts('[role="status"]')).toEqual([
			"OpenCode 1.20.0 with adapter 2.1.0 is available.",
		]);
		await press(button("Update"));
		expect(api.apply.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli", version: "1.20.0", pair: "2.1.0" }],
		]);
	});

	it("adds why support is limited", async () => {
		serve(row({ update: { version: "1.20.0", note: "No images." } }));
		await show();
		expect(texts('[role="status"]')).toEqual([
			"OpenCode 1.20.0 is available. It has limited support in PrismaLens: No images.",
		]);
	});

	it("says a release needs a newer PrismaLens, with no Update", async () => {
		serve(row({ update: null, needsApp: "1.20.0" }));
		const { container } = await show();
		expect(plain(container.textContent)).toContain(
			"OpenCode 1.20.0 needs a newer PrismaLens. Update PrismaLens first.",
		);
		expect(updateButtons()).toEqual([]);
	});

	it("says a waiting update installs when runs end, offers Cancel and no available line", async () => {
		serve(row());
		api.status.mockReturnValue({
			jobs: [job({ phase: "waiting" })],
			offer: null,
		});
		const { container } = await show();
		expect(plain(container.textContent)).toContain(
			"1.20.0 is ready. It installs when this agent's runs end.",
		);
		expect(plain(container.textContent)).not.toContain("is available");
		await press(button("Cancel"));
		expect(api.cancel.mock.calls).toEqual([[{ agent: "opencode", id: "run" }]]);
	});

	it("says once why Cancel was refused while the install goes on", async () => {
		program.cli.active = null;
		program.cli.previous = null;
		readiness = own();
		api.status.mockReturnValue({
			jobs: [
				{
					agent: "opencode",
					version: "1.20.0",
					id: "run",
					phase: "downloading",
					source: "",
					startedAt: "2026-12-14T12:00:00.000Z",
				},
			],
			offer: null,
		});
		api.cancel.mockImplementation(() => {
			throw new Error("It is already being put in place.");
		});
		const { container } = await show();
		await press(button("Cancel"));
		expect(api.cancel.mock.calls).toEqual([[{ agent: "opencode", id: "run" }]]);
		expect(
			plain(container.textContent).split("It is already being put in place.")
				.length - 1,
		).toBe(1);
		expect(plain(container.textContent)).toContain("Downloading");
		expect(button("Cancel")?.disabled).toBe(false);
	});

	it("shows a failed update's reason in an alert and retries it", async () => {
		serve(row());
		const reason = "This copy didn't pass verification.";
		const failed = job({ phase: "finished" });
		api.status.mockReturnValue({
			jobs: [
				{
					...failed,
					outcome: {
						...failed,
						phase: undefined,
						kind: "agent-install",
						destination: "agent-settings",
						occurredAt: "2026-01-01T00:00:00.000Z",
						result: "failed",
						reason,
					},
				},
			],
			offer: null,
		});
		await show();
		expect(texts('[role="alert"]')).toEqual([
			`Couldn't update to OpenCode 1.20.0: ${reason} Nothing was changed.`,
		]);
		expect(updateButtons()).toEqual([["Retry", "Retry OpenCode 1.20.0"]]);
		await press(button("Retry"));
		expect(api.apply.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli", version: "1.20.0" }],
		]);
	});

	it("rolls a pair back with both halves expected", async () => {
		const expected = {
			active: "1.19.6",
			previous: "1.19.5",
			pair: { active: "2.1.0", previous: "2.0.0" },
		};
		serve(row({ update: null, rollback: expected }));
		await show();
		await press(button("Roll back to 1.19.5 with adapter 2.0.0"));
		expect(api.rollback.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli", expected }],
		]);
	});

	const versionButtons = () =>
		buttons()
			.map((b) => b.textContent ?? "")
			.filter((words) => /^(Update|Retry|Roll back|Switch)/.test(words));
	/** As a rollback from 1.20.0 leaves the copy: the newer one is `previous`. */
	const rolledBack = () => {
		readiness = managed("1.19.0");
		program.cli = {
			active: "1.19.0",
			previous: "1.20.0",
			sizeOnDisk: 150_000_000,
		};
	};

	it("offers only Update when the previous copy is the version on offer", async () => {
		rolledBack();
		serve(row({ active: "1.19.0", rollback: null }));
		await show();
		expect(versionButtons()).toEqual(["Update"]);
	});

	it("reads Switch from switchTo, with its pair, and sends it", async () => {
		rolledBack();
		const switchTo = {
			active: "1.19.0",
			previous: "1.20.0",
			pair: { active: "2.0.0", previous: "2.1.0" },
		};
		serve(row({ active: "1.19.0", update: null, rollback: null, switchTo }));
		api.about.mockReturnValue(about({ checkForUpdates: false }));
		await show();
		expect(versionButtons()).toEqual(["Switch to 1.20.0 with adapter 2.1.0"]);
		await press(button("Switch to 1.20.0 with adapter 2.1.0"));
		expect(api.rollback.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli", expected: switchTo }],
		]);
	});

	it("names the built-in adapter as where a rollback goes", async () => {
		const expected = {
			active: "1.19.6",
			previous: "1.19.5",
			pair: { active: "2.1.0", previous: null },
		};
		serve(row({ update: null, rollback: expected }));
		await show();
		const words = "Roll back to 1.19.5 with the built-in adapter";
		expect(versionButtons()).toEqual([words]);
		await press(button(words));
		expect(api.rollback.mock.calls).toEqual([
			[{ agent: "opencode", target: "cli", expected }],
		]);
	});

	it("offers no rollback or switch when the loaded list has neither", async () => {
		serve();
		await show();
		expect(button("Repair")?.textContent).toBe("Repair");
		expect(versionButtons()).toEqual([]);
	});

	it("leaves the rollback to the server, without a pair, when the list failed", async () => {
		api.updates.mockImplementation(() => {
			throw new Error("offline");
		});
		await show();
		// Retry is the failed check's own button.
		expect(versionButtons()).toEqual(["Roll back to 1.19.5", "Retry"]);
		await press(button("Roll back to 1.19.5"));
		expect(api.rollback.mock.calls).toEqual([
			[
				{
					agent: "opencode",
					target: "cli",
					expected: { active: "1.19.6", previous: "1.19.5" },
				},
			],
		]);
	});

	const adapterCopy = () => {
		program.adapter = {
			active: "2.0.0",
			previous: null,
			sizeOnDisk: 1_000_000,
		};
		serve(
			row({
				target: "adapter",
				active: "2.0.0",
				update: { version: "2.1.0" },
				rollback: null,
			}),
		);
	};
	const adapterJob = (extra: Record<string, unknown>) =>
		job({ target: "adapter", version: "2.1.0", ...extra });
	const ended = (result: string, reason?: string) =>
		adapterJob({
			phase: "finished",
			outcome: {
				agent: "opencode",
				target: "adapter",
				version: "2.1.0",
				id: "run",
				kind: "agent-install",
				destination: "agent-settings",
				occurredAt: "2026-01-01T00:00:00.000Z",
				result,
				reason,
			},
		});

	it("shows a failed adapter update's reason and Retry", async () => {
		adapterCopy();
		const reason = "This copy didn't pass verification.";
		api.status.mockReturnValue({
			jobs: [ended("failed", reason)],
			offer: null,
		});
		await show();
		expect(texts('[role="alert"]')).toEqual([
			`Couldn't update to OpenCode adapter 2.1.0: ${reason} Nothing was changed.`,
		]);
		expect(updateButtons()).toEqual([
			["Retry", "Retry OpenCode adapter 2.1.0"],
		]);
	});

	it("reads the installed copies again when an adapter update finishes", async () => {
		adapterCopy();
		let done = false;
		api.status.mockImplementation(() => ({
			jobs: [done ? ended("installed") : adapterJob({ phase: "checking" })],
			offer: null,
		}));
		await show();
		program.adapter = {
			active: "2.1.0",
			previous: "2.0.0",
			sizeOnDisk: 2_000_000,
		};

		done = true;
		await vi.waitFor(() => expect(button("Cancel")).toBeUndefined(), {
			timeout: 4000,
		});
		await settle();

		const adapter = document.body.querySelector(
			'fieldset[aria-label="OpenCode adapter"]',
		) as Element;
		await press(
			buttons(adapter).find(
				(b) => plain(b.textContent) === "Remove PrismaLens's copy",
			),
		);
		expect(plain(dialog()?.textContent)).toContain(
			"Remove PrismaLens's copy of OpenCode adapter (2 MB)?",
		);
	});

	it("keeps Cancel when the status request after an accepted update fails", async () => {
		serve(row());
		api.apply.mockImplementation(() => {
			api.status.mockImplementation(() => {
				throw new Error("offline");
			});
			return { agent: "opencode", target: "cli", version: "1.20.0", id: "run" };
		});
		await show();

		await press(button("Update"));

		await press(button("Cancel"));
		expect(api.cancel.mock.calls).toEqual([[{ agent: "opencode", id: "run" }]]);
	});

	const SILENT =
		"Updates is set to Never check, so new versions don't show. Change it in About";
	const notice = () =>
		texts("p").filter((words) => words.includes("new versions don't show"));

	it("says Never check hides new versions, with a way to About", async () => {
		api.about.mockReturnValue(about({ checkForUpdates: false }));
		await show();
		expect(notice()).toEqual([SILENT]);
		expect(
			Array.from(document.body.querySelectorAll("a"))
				.filter((a) => a.textContent === "Change it in About")
				.map((a) => a.getAttribute("href")),
		).toEqual(["/settings?tab=about"]);
	});

	it.each([
		["Notify me", "off"],
		["Install when idle", "idle"],
	])("says nothing about checks under %s", async (_, autoInstall) => {
		api.about.mockReturnValue(about({ autoInstall }));
		await show();
		expect(api.about).toHaveBeenCalled();
		expect(notice()).toEqual([]);
	});
});
