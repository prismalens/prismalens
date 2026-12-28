// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { About } from "@prismalens/wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import { waitForUi } from "@/test/wait-for-ui";
import { AboutSettings, resetCommand } from "./AboutSettings";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => ({ hash: "" }),
	Link: ({
		children,
		search,
		...props
	}: {
		children?: React.ReactNode;
		search?: { tab?: string };
	}) => createElement("a", { ...props, "data-tab": search?.tab }, children),
}));

vi.mock("@/lib/api/orpc-client", async (original) => {
	const actual = await original<typeof import("@/lib/api/orpc-client")>();
	return {
		...actual,
		orpc: new Proxy(actual.orpc, {
			get(target, key, receiver) {
				if (key === "runWorkspaces")
					return {
						clean: {
							call: storage.clean,
							mutationOptions: (options: object = {}) => ({
								mutationFn: () => storage.clean(),
								...options,
							}),
						},
						orphans: {
							queryOptions: () => ({ queryKey: ["orphans"] }),
							queryKey: () => ["orphans"],
							key: () => ["orphans"],
						},
					};
				if (key !== "settings") return Reflect.get(target, key, receiver);
				return new Proxy(target.settings, {
					get(settings, name, settingsReceiver) {
						if (name !== "about")
							return Reflect.get(settings, name, settingsReceiver);
						return new Proxy(settings.about, {
							get(about, prop, aboutReceiver) {
								return prop === "openFolder"
									? { call: async () => ({ opened: false }) }
									: Reflect.get(about, prop, aboutReceiver);
							},
						});
					},
				});
			},
		}),
	};
});

const storage = vi.hoisted(() => ({
	clean: vi.fn<() => Promise<unknown>>(),
	invalidate: vi.fn<(filters: unknown) => Promise<void>>(),
	preview: { bytes: 0 },
}));
const SKIPPED = {
	path: "/data/worktrees/orphan-7",
	command: "git -C /data/worktrees/orphan-7 status --short",
};

const about: { current: Record<string, unknown> } = { current: {} };
const baseAbout = {
	workspaceDir: "/data/workspace",
	version: "0.5.2",
	channel: "npm",
	latestBackup: null,
	update: { available: false, latest: null },
};

const owner = { current: true };
const toast = vi.fn();

const mutation: { error: Error | null } = { error: null };

const queries = vi.hoisted(() => ({
	clear: () => {},
	refreshDesktop: async () => {},
}));

vi.mock("@tanstack/react-query", async (original) => {
	const actual = await original<typeof import("@tanstack/react-query")>();
	const client = new actual.QueryClient();
	queries.clear = () => client.clear();
	queries.refreshDesktop = () =>
		client.refetchQueries({ queryKey: ["desktop-update"] });
	const { useQuery: runQuery } = actual;
	return {
		...actual,
		useQuery: (options?: { queryKey?: unknown[]; enabled?: boolean }) => {
			const head = options?.queryKey?.[0];
			if (typeof head === "string" && head !== "orphans")
				return runQuery(
					options as Parameters<typeof actual.useQuery>[0],
					client,
				);
			return {
				data:
					head !== "orphans"
						? about.current
						: options?.enabled === false
							? undefined
							: { bytes: storage.preview.bytes, skipped: [SKIPPED] },
				isError: false,
				refetch: vi.fn(),
			};
		},
		// A real mutation, so pending, success and failure follow the call.
		useMutation: (
			options: Parameters<typeof actual.useMutation>[0],
		): unknown => {
			const real = actual.useMutation(options, client);
			const isPrefs = JSON.stringify(options.mutationKey)?.includes("prefs");
			return isPrefs ? { ...real, error: mutation.error } : real;
		},
		useQueryClient: () => ({
			setQueryData: (key: readonly unknown[], value: unknown) =>
				client.setQueryData(key, value),
			cancelQueries: vi.fn(async () => {}),
			invalidateQueries: storage.invalidate,
		}),
	};
});

vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadFeed: () => ({ data: undefined }),
}));

const managed = vi.hoisted(() => ({
	rows: [] as unknown[],
	failed: false,
	refetch: vi.fn(),
}));
vi.mock("@/lib/api/hooks/use-managed-agents", () => ({
	useAgentUpdates: () =>
		managed.failed
			? { isError: true, refetch: managed.refetch }
			: { data: { rows: managed.rows } },
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: owner.current }),
}));

vi.mock("@/lib/api/hooks", () => ({
	useResetData: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
	useFactoryReset: () => ({
		mutateAsync: vi.fn(),
		isPending: false,
		error: null,
	}),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	about.current = baseAbout;
	owner.current = true;
	toast.mockClear();
	mutation.error = null;
	storage.clean.mockReset();
	storage.invalidate.mockReset();
	storage.preview.bytes = 0;
	queries.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

beforeEach(() =>
	sendFeedbackTo(({ onOpenChange: _, ...t }) => {
		toast(t);
		return { id: "t", dismiss: () => {}, update: () => {} };
	}),
);

describe("AboutSettings (case 1)", () => {
	it("shows the runtime, and that no backup exists yet, on their rows and not in a hint", async () => {
		about.current = {
			...baseAbout,
			runtime: { node: "24.1.0", os: "linux", arch: "x64" },
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-runtime"]')?.textContent,
		).toBe("RuntimeNode 24.1.0, linux x64");
		expect(container.textContent).toContain("Last database backupNone yet");
	});

	it("renders Danger zone inside About", async () => {
		await act(async () => root.render(createElement(AboutSettings)));
		const dangerZone = container.querySelector('[data-testid="danger-zone"]');
		expect(dangerZone).not.toBeNull();
	});
});

const BLOCKED_TEXT =
	"The install script follows stable only for now. To follow nightly, install PrismaLens with npm (npm install -g prismalens) or the desktop app's installer.";

const blockedAbout = (over: Record<string, unknown> = {}) => ({
	...baseAbout,
	channel: "installer",
	updateChannel: {
		current: "stable",
		fromEnv: false,
		nightlyBlockedBy: "no_nightly_package",
		nightlyBlockedText: BLOCKED_TEXT,
		leavingNightly: null,
		...over,
	},
});

const channelRow = (): Element => {
	const row = container.querySelector("#setting-release-channel");
	if (!row) throw new Error("no Release channel row");
	return row;
};
/** The row's visible words; a hint's sentence is an attribute, so it is not among them. */
const rowText = () => channelRow().textContent;
const channelHint = () =>
	channelRow()
		.querySelector('[data-testid="setting-about"]')
		?.getAttribute("aria-description");
const allHints = () =>
	Array.from(container.querySelectorAll("[aria-description]"), (e) =>
		e.getAttribute("aria-description"),
	).join("\n");

describe("AboutSettings agent updates line", () => {
	const offered = { update: { version: "1.3.0" } };
	const backOnly = {
		update: null,
		rollback: { active: "1.2.0", previous: "1.1.0" },
	};
	const line = () =>
		container.querySelector('[data-testid="about-agent-updates"]');
	afterEach(() => {
		managed.rows = [];
		managed.failed = false;
	});

	it("says the check failed, with a Retry that reads the list again", async () => {
		managed.failed = true;
		managed.refetch.mockReset();
		await act(async () => root.render(createElement(AboutSettings)));
		expect(line()?.textContent).toBe("Couldn't check for agent updatesRetry");
		const retry = line()?.querySelector("button");
		expect(retry?.textContent).toBe("Retry");
		await act(async () => retry?.click());
		expect(managed.refetch.mock.calls).toEqual([[]]);
	});

	it.each([
		[[offered], "1 agent update available"],
		[[offered, backOnly, offered], "2 agent updates available"],
	])(
		"counts the rows with an update and links to Agents",
		async (rows, words) => {
			managed.rows = rows;
			await act(async () => root.render(createElement(AboutSettings)));
			expect(line()?.textContent).toBe(`${words}Open Agents`);
			const link = line()?.querySelector("a");
			expect([
				link?.getAttribute("to"),
				link?.getAttribute("data-tab"),
			]).toEqual(["/settings", "agent"]);
		},
	);

	it.each([
		["no rows", []],
		["rollback-only rows", [backOnly]],
	])("is absent with %s", async (_, rows) => {
		managed.rows = rows;
		await act(async () => root.render(createElement(AboutSettings)));
		expect(line()).toBeNull();
	});
});

describe("AboutSettings release channel", () => {
	it("shows no Release channel row when the API sends no channel", async () => {
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-release-channel"]'),
		).toBe(null);
	});

	// A blocked channel is a live state of this copy, so it is not behind a hint (#1239).
	it("shows why an installer copy can't follow nightly on the row, not in a hint", async () => {
		about.current = blockedAbout();
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-release-channel"]')
				?.textContent,
		).toBe("Stable");
		expect(rowText()).toContain(BLOCKED_TEXT);
		expect(channelRow().querySelector('[data-testid="setting-about"]')).toBe(
			null,
		);
		expect(allHints()).not.toContain(BLOCKED_TEXT);
	});

	it("shows why Nightly is off on a phone's row too, with no ? popover", async () => {
		vi.stubGlobal("matchMedia", (query: string) => ({
			matches: query === "(max-width: 767px)",
			media: query,
			addEventListener: () => {},
			removeEventListener: () => {},
		}));
		about.current = blockedAbout();
		await act(async () => root.render(createElement(AboutSettings)));
		expect(rowText()).toContain(BLOCKED_TEXT);
		expect(channelRow().querySelector('[data-testid="help"]')).toBe(null);
	});

	it("names the installer in the row's line when the API sends no blocked text", async () => {
		about.current = {
			...baseAbout,
			channel: "homebrew",
			updateChannel: {
				current: "stable",
				fromEnv: false,
				nightlyBlockedBy: "no_nightly_package",
				leavingNightly: null,
			},
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(rowText()).toContain(
			"This copy, installed with Homebrew, follows stable",
		);
		expect(channelRow().querySelector('[data-testid="setting-about"]')).toBe(
			null,
		);
	});

	it("keeps a save error as the hint instead of the blocked line", async () => {
		mutation.error = new Error("The channel did not save.");
		about.current = blockedAbout();
		await act(async () => root.render(createElement(AboutSettings)));
		expect(channelHint()).toBe("The channel did not save.");
		expect(rowText()).not.toContain(BLOCKED_TEXT);
	});

	it("keeps the environment's sentence as the hint when a blocked copy is set by it", async () => {
		about.current = blockedAbout({ fromEnv: true });
		await act(async () => root.render(createElement(AboutSettings)));
		expect(channelHint()).toBe(
			"PRISMALENS_UPDATE_CHANNEL sets it; unset it to choose here",
		);
		expect(rowText()).not.toContain(BLOCKED_TEXT);
	});

	it.each([
		[
			"stable",
			"npm",
			"Tested releases. Nightly gets a build of main each night its checks pass",
		],
		["nightly", "npm", "A build of main each night its checks pass"],
		["nightly", "electron", "A build of main each night its checks pass"],
	])(
		"explains the %s channel on an unblocked %s copy in the hint",
		async (current, installedWith, hint) => {
			about.current = {
				...baseAbout,
				channel: installedWith,
				updateChannel: {
					current,
					fromEnv: false,
					nightlyBlockedBy: null,
					leavingNightly: null,
				},
			};
			await act(async () => root.render(createElement(AboutSettings)));
			expect(channelHint()).toBe(hint);
			expect(rowText()).not.toContain(hint);
		},
	);

	it.each([
		["nightly", "This copy follows stable"],
		["stable", null],
	])(
		"beside an update on a blocked copy set to %s, the Updates panel's blocked line is %s",
		async (current, line) => {
			about.current = {
				...blockedAbout({ current }),
				update: {
					available: true,
					latest: "0.5.3",
					install: { available: true },
				},
			};
			await act(async () => root.render(createElement(AboutSettings)));
			expect(
				container.querySelector('[data-testid="about-update-available"]'),
			).not.toBe(null);
			expect(
				container.querySelector('[data-testid="about-install-blocked"]')
					?.textContent ?? null,
			).toBe(line);
		},
	);

	it("shows why a nightly install set to stable waits", async () => {
		const note =
			"You're on nightly 0.5.3-nightly.20261111.7. A nightly may have migrated your workspace past an older release, so this install stays on 0.5.3-nightly.20261111.7 and moves to stable when 0.5.3 or later ships.";
		about.current = {
			...baseAbout,
			version: "0.5.3-nightly.20261111.7",
			updateChannel: {
				current: "stable",
				fromEnv: false,
				nightlyBlockedBy: null,
				leavingNightly: note,
			},
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(container.textContent).toContain(note);
	});
});

describe("AboutSettings release channel set by the environment", () => {
	// 2ef62511e moves setting explanations behind Help (?) popovers.
	it("locks the select and names the variable when PRISMALENS_UPDATE_CHANNEL decides", async () => {
		about.current = {
			...baseAbout,
			updateChannel: {
				current: "nightly",
				fromEnv: true,
				nightlyBlockedBy: null,
				leavingNightly: null,
			},
		};
		await act(async () => root.render(createElement(AboutSettings)));
		const select = container.querySelector(
			'[data-testid="about-release-channel"]',
		);
		expect(select?.textContent).toBe("Nightly");
		expect(select?.hasAttribute("disabled")).toBe(true);
		// 729edb0d1: a setting's sentence is its label's hint, not a ? button.
		expect(
			Array.from(
				container.querySelectorAll('[data-testid="setting-about"]'),
				(e) => e.getAttribute("aria-description"),
			).join("\n"),
		).toContain("PRISMALENS_UPDATE_CHANNEL sets it; unset it to choose here");
	});
});

describe("AboutSettings names the channel and the build", () => {
	const channel = (over: Record<string, unknown>) => ({
		current: "stable",
		fromEnv: false,
		nightlyBlockedBy: null,
		leavingNightly: null,
		nightlyBuild: false,
		...over,
	});

	it("shows the owner and current channel directly on their rows", async () => {
		about.current = {
			...baseAbout,
			ownerLabel: "portable ZIP",
			updateChannel: channel({}),
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector("#setting-installed-with")?.textContent,
		).toBe("Installed withportable ZIP");
		expect(
			container.querySelector('[data-testid="about-channel"]')?.textContent,
		).toBe("ChannelStable");
	});

	it("says to retry when the check fails and shows no up-to-date status", async () => {
		about.current = {
			...baseAbout,
			update: { ...baseAbout.update, check: "failed" },
			updateChannel: channel({}),
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(container.textContent).toContain("Update check failed");
		expect(container.textContent).toContain(
			"Check your connection and try again.",
		);
		expect(container.textContent).not.toContain("Up to date on stable");
	});

	it("says which channel is up to date and shows no Nightly badge on a stable build", async () => {
		about.current = {
			...baseAbout,
			update: {
				...baseAbout.update,
				check: "checked",
				latest: baseAbout.version,
			},
			updateChannel: channel({}),
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(container.textContent).toContain("Up to date on stable");
		expect(container.querySelector('[data-testid="about-nightly-build"]')).toBe(
			null,
		);
	});

	it("marks a nightly build beside its version and names the nightly channel", async () => {
		about.current = {
			...baseAbout,
			update: {
				...baseAbout.update,
				check: "checked",
				latest: baseAbout.version,
			},
			version: "0.5.6-nightly.20261111.1",
			updateChannel: channel({ current: "nightly", nightlyBuild: true }),
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(container.textContent).toContain("Up to date on nightly");
		expect(
			container.querySelector('[data-testid="about-nightly-build"]')
				?.textContent,
		).toBe("Nightly");
	});

	it("says it waits for the next stable when a nightly build is set back to stable", async () => {
		about.current = {
			...baseAbout,
			update: {
				...baseAbout.update,
				check: "checked",
				latest: baseAbout.version,
			},
			version: "0.5.6-nightly.20261111.1",
			updateChannel: channel({
				leavingNightly: "You're on nightly 0.5.6-nightly.20261111.1.",
				nightlyBuild: true,
			}),
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(container.textContent).toContain("Waiting for the next stable");
		expect(container.textContent).not.toContain("Up to date on stable");
	});
});

describe("About workspace", () => {
	it("quotes a Windows workspace with a dollar sign and apostrophe for PowerShell", () => {
		expect(
			resetCommand({
				workspaceDir: "C:\\a$HOME\\it's",
				runtime: { platform: "win32" },
			} as About),
		).toBe("pl reset --home 'C:\\a$HOME\\it''s'");
	});

	it("quotes a Windows workspace with a backtick for PowerShell", () => {
		expect(
			resetCommand({
				workspaceDir: "C:\\work`dir",
				runtime: { platform: "win32" },
			} as About),
		).toBe("pl reset --home 'C:\\work`dir'");
	});

	it("quotes the workspace home for Windows and POSIX reset commands", () => {
		expect(
			resetCommand({
				workspaceDir: "C:\\Users\\A B",
				runtime: { platform: "win32" },
			} as About),
		).toBe('pl reset --home "C:\\Users\\A B"');
		expect(
			resetCommand({
				workspaceDir: "/home/o'brien",
				runtime: { platform: "linux" },
			} as About),
		).toBe("pl reset --home '/home/o'\\''brien'");
	});

	it("keeps folder ownership independent of the reset channel", async () => {
		about.current = {
			...baseAbout,
			channel: "electron",
			workspaceDir: "/data/workspace",
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-open-folder"]')?.textContent,
		).toBe("Open folder");
		expect(container.querySelector('[data-testid="about-reset"]')).toBeNull();
		owner.current = false;
		about.current = { ...baseAbout, workspaceDir: "/data/workspace" };
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-open-folder"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="about-reset"]')?.textContent,
		).toContain("pl reset --home '/data/workspace'");
	});
	it("shows the path and Start over for npm, but hides reset on electron and open on paired devices", async () => {
		about.current = { ...baseAbout, workspaceDir: "/data/workspace" };
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-workspace"]')?.textContent,
		).toContain("/data/workspace");
		expect(
			container.querySelector('[data-testid="about-open-folder"]')?.textContent,
		).toBe("Open folder");
		expect(
			container.querySelector('[data-testid="about-reset"]')?.textContent,
		).toContain("Start over");
		expect(
			container.querySelector('[data-testid="about-reset"]')?.textContent,
		).toContain("pl reset");
		owner.current = false;
		about.current = {
			...baseAbout,
			channel: "electron",
			workspaceDir: "/data/workspace",
		};
		await act(async () => root.render(createElement(AboutSettings)));
		expect(
			container.querySelector('[data-testid="about-open-folder"]'),
		).toBeNull();
		expect(container.querySelector('[data-testid="about-reset"]')).toBeNull();
	});

	it("has a Finished run workspaces row that links to Runs", async () => {
		await act(async () => root.render(createElement(AboutSettings)));
		const row = container.querySelector(
			'[data-testid="about-workspace-sweep"]',
		);
		expect(row?.textContent).toBe(
			"Finished run workspacesRemoved when PrismaLens starts, as Runs says",
		);
		const link = row?.querySelector("a");
		expect([
			link?.textContent,
			link?.getAttribute("to"),
			link?.getAttribute("data-tab"),
		]).toEqual(["Runs", "/settings", "runs"]);
	});

	it("toasts when opening the workspace fails", async () => {
		about.current = { ...baseAbout, workspaceDir: "/data/workspace" };
		await act(async () => root.render(createElement(AboutSettings)));
		await act(async () =>
			(
				container.querySelector(
					'[data-testid="about-open-folder"]',
				) as HTMLButtonElement
			).click(),
		);
		expect(toast.mock.calls.map(([t]) => [t.title, t.variant])).toEqual([
			["The folder did not open", "destructive"],
		]);
	});
});

it("shows the configured update feed and hides it when unset", async () => {
	about.current = {
		...baseAbout,
		update: { ...baseAbout.update, feed: "https://example.test/feed" },
	};
	await act(async () => root.render(createElement(AboutSettings)));
	const row = container.querySelector('[data-testid="about-update-feed"]');
	expect(row?.textContent).toContain("Update feed");
	expect(
		row?.querySelector("[aria-description]")?.getAttribute("aria-description"),
	).toBe("PRISMALENS_UPDATE_FEED");
	expect(row?.textContent).toContain("https://example.test/feed");
	about.current = { ...baseAbout, update: { ...baseAbout.update, feed: null } };
	await act(async () => root.render(createElement(AboutSettings)));
	expect(container.querySelector('[data-testid="about-update-feed"]')).toBe(
		null,
	);
});

describe("AboutSettings storage", () => {
	const render = () =>
		act(async () => root.render(createElement(AboutSettings)));
	const clearButton = () => {
		const button = container.querySelector<HTMLButtonElement>(
			'[data-testid="about-clear-caches"]',
		);
		if (!button) throw new Error("no Clear caches button");
		return button;
	};
	const click = () => act(async () => clearButton().click());
	const settles = (text: string) =>
		waitForUi(() => expect(container.textContent).toContain(text));

	it("offers the owner a Clear caches button that cleans nothing until clicked", async () => {
		await render();
		expect(clearButton().textContent).toBe("Clear caches");
		expect(clearButton().disabled).toBe(false);
		expect(storage.clean).toHaveBeenCalledTimes(0);
	});

	it("cleans once and disables the button while pending", async () => {
		const pending = Promise.withResolvers<unknown>();
		storage.clean.mockReturnValue(pending.promise);
		await render();
		await click();
		await waitForUi(() => expect(clearButton().disabled).toBe(true));
		await click();
		expect(storage.clean.mock.calls).toEqual([[]]);
		// An unsettled action keeps the workspace's pending admission for later tests.
		await act(async () => pending.resolve({ bytes: 0, skipped: [] }));
		await waitForUi(() => expect(clearButton().disabled).toBe(false));
	});

	const storageRow = (): Element => {
		const row = container.querySelector("#setting-storage");
		if (!row) throw new Error("no Storage row");
		return row;
	};
	const leafTexts = () =>
		Array.from(storageRow().querySelectorAll("*"), (e) => e.textContent);

	it("shows the dry run's size on open, before any click", async () => {
		storage.preview.bytes = 1_200_000_000;
		await render();
		expect(leafTexts()).toContain("Can be freed: 1.2 GB");
		expect(storage.clean).toHaveBeenCalledTimes(0);
	});

	it("shows what Clear caches removes and keeps as visible text", async () => {
		await render();
		expect(storageRow().textContent).toContain(
			"Remove caches, stale temporary files, excess backups and unused clean worktrees. Keep threads and local changes.",
		);
	});

	it.each([
		[65, "Freed 65 B"],
		[1_200_000_000, "Freed 1.2 GB"],
		[0, "Nothing to clear."],
	])("after cleaning %i bytes the status is %s", async (bytes, line) => {
		storage.clean.mockResolvedValue({ bytes, skipped: [] });
		await render();
		await click();
		await waitForUi(() =>
			expect(storageRow().querySelector('[role="status"]')?.textContent).toBe(
				line,
			),
		);
		expect(storage.clean.mock.calls).toEqual([[]]);
		expect(container.textContent).not.toContain("Could not clear caches");
	});

	it("says when the caches could not be cleared", async () => {
		const failure = new Error("EACCES");
		storage.clean.mockRejectedValue(failure);
		// happy-dom has no reportError, which the action path calls on a failure.
		const reported = vi.fn();
		vi.stubGlobal("reportError", reported);
		await render();
		expect(container.textContent).not.toContain("Could not clear caches");
		await click();
		await settles("Could not clear caches");
		expect(storage.clean.mock.calls).toEqual([[]]);
		expect(reported.mock.calls).toEqual([[failure]]);
		expect(container.textContent).not.toContain("Freed");
	});

	it("shows each skipped orphan's path and command to the owner", async () => {
		await render();
		expect(container.textContent).toContain(SKIPPED.path);
		expect(container.textContent).toContain(SKIPPED.command);
	});

	it("shows a non-owner no storage controls or orphan details", async () => {
		owner.current = false;
		await render();
		expect(
			container.querySelector('[data-testid="about-clear-caches"]'),
		).toBeNull();
		expect(container.textContent).not.toContain("Clear caches");
		expect(container.textContent).not.toContain("Can be freed");
		expect(container.textContent).not.toContain(SKIPPED.path);
		expect(container.textContent).not.toContain(SKIPPED.command);
		expect(storage.clean).toHaveBeenCalledTimes(0);
	});
});

describe("AboutSettings desktop update", () => {
	type DesktopState = {
		phase: "idle" | "checking" | "downloading" | "ready" | "failed" | "current";
		channel: "stable" | "nightly";
		version?: string;
		reason?: string;
	};

	const RELEASE =
		"https://github.com/prismalens/prismalens/releases/tag/v0.6.0";
	const HIGHLIGHTS = [
		"Verified update feeds before downloading",
		"Bounded service logs",
		"Restored window bounds",
		"Shared storage cleanup",
		"Windows notifications keep shortcuts",
		"Sixth highlight stays on the release page",
	];
	const NOTES = `## Highlights\n\n${HIGHLIGHTS.map((h) => `- ${h}`).join("\n")}\n`;

	const desktopAbout = {
		...baseAbout,
		version: "0.5.11",
		channel: "electron",
		build: null,
		updateAction: {
			kind: "download",
			label: "Download PrismaLens 0.6.0",
			url: RELEASE,
		},
		update: {
			check: "checked",
			available: true,
			latest: "0.6.0",
			checkedAt: "2026-12-14T12:00:00.000Z",
			disabledBy: null,
			releaseNotesUrl: RELEASE,
			notes: NOTES,
			publishedAt: "2026-12-14T09:00:00.000Z",
		},
		updateChannel: {
			current: "stable",
			fromEnv: false,
			nightlyBlockedBy: null,
			leavingNightly: null,
		},
		upgradeCommand: "",
		uninstallCommand: "",
		runtime: { node: "24.14.0", os: "Windows", platform: "win32", arch: "x64" },
	};

	const update =
		vi.fn<
			(action: "status" | "check" | "restart") => Promise<DesktopState | null>
		>();
	const answer = (
		status: DesktopState | null,
		after: DesktopState | null = status,
	) =>
		update.mockImplementation(async (action) =>
			action === "status" ? status : after,
		);

	beforeEach(() => {
		update.mockReset();
		about.current = desktopAbout;
		vi.stubGlobal("prismalensDesktop", { update });
	});

	const render = () =>
		act(async () => root.render(createElement(AboutSettings)));
	const buttons = (label: string) =>
		Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent?.trim() === label,
		);
	const shows = (text: string) =>
		waitForUi(() => expect(container.textContent).toContain(text));
	const press = async (label: string) => {
		await waitForUi(() => expect(buttons(label)).toHaveLength(1));
		await act(async () => buttons(label)[0]?.click());
	};
	const shownHighlights = () =>
		Array.from(container.querySelectorAll("li"), (e) =>
			e.textContent?.trim(),
		).filter((text) => HIGHLIGHTS.includes(text ?? ""));

	it("asks for status on mount and Download update sends check, then shows the download", async () => {
		answer(
			{ phase: "idle", channel: "stable" },
			{ phase: "downloading", channel: "stable", version: "0.6.0" },
		);
		await render();
		await waitForUi(() => expect(buttons("Download update")).toHaveLength(1));
		expect(update.mock.calls).toEqual([["status"]]);
		await press("Download update");
		await shows("Downloading PrismaLens 0.6.0");
		expect(update.mock.calls).toEqual([["status"], ["check"]]);
		expect(buttons("Download update")).toHaveLength(0);
	});

	it("shows the version of a download already running on mount", async () => {
		answer({ phase: "downloading", channel: "stable", version: "0.6.1" });
		await render();
		await shows("Downloading PrismaLens 0.6.1");
		expect(update.mock.calls).toEqual([["status"]]);
		expect(buttons("Download update")).toHaveLength(0);
	});

	it("Restart to update sends restart", async () => {
		answer({ phase: "ready", channel: "stable", version: "0.6.0" });
		await render();
		await press("Restart to update");
		expect(update.mock.calls).toEqual([["status"], ["restart"]]);
	});

	it("shows why the update failed and Retry sends check", async () => {
		const reason = "The update feed signature is invalid.";
		answer(
			{ phase: "failed", channel: "stable", reason },
			{ phase: "downloading", channel: "stable", version: "0.6.0" },
		);
		await render();
		await shows(reason);
		await press("Retry");
		await shows("Downloading PrismaLens 0.6.0");
		expect(update.mock.calls).toEqual([["status"], ["check"]]);
		expect(container.textContent).not.toContain(reason);
	});

	it("says why the desktop app refused the check", async () => {
		vi.stubGlobal("reportError", vi.fn());
		update.mockImplementation(async (action) => {
			if (action === "status") return { phase: "idle", channel: "stable" };
			throw new Error("The updater is locked by another copy.");
		});
		await render();
		await press("Download update");
		await shows("The updater is locked by another copy.");
		expect(container.textContent).not.toContain("Check your connection");
	});

	it("shows a cached check failure only until the bridge finds a release", async () => {
		about.current = {
			...desktopAbout,
			update: { ...desktopAbout.update, check: "failed", available: false },
		};
		answer(
			{ phase: "idle", channel: "stable" },
			{ phase: "idle", channel: "stable", version: "0.6.1" },
		);
		await render();
		await press("Retry");
		await shows("PrismaLens 0.6.1 is available");
		expect(buttons("Retry")).toHaveLength(0);
	});

	it("ignores cached availability when the bridge reports current", async () => {
		answer(
			{ phase: "idle", channel: "stable" },
			{ phase: "current", channel: "stable" },
		);
		await render();
		await press("Download update");
		await shows("Up to date on stable");
		expect(buttons("Download update")).toHaveLength(0);
		expect(shownHighlights()).toEqual([]);
	});

	it("clears a failed manual check when a scheduled status refresh reports current", async () => {
		answer(
			{ phase: "idle", channel: "stable" },
			{ phase: "failed", channel: "stable", reason: "Offline" },
		);
		await render();
		await press("Download update");
		await shows("Offline");
		answer({ phase: "current", channel: "stable" });
		await act(queries.refreshDesktop);
		await shows("Up to date on stable");
		expect(buttons("Retry")).toHaveLength(0);
		expect(container.textContent).not.toContain("Offline");
	});

	it("keeps the download link and offers no update button when unsupported", async () => {
		answer(null);
		await render();
		await waitForUi(() => expect(update.mock.calls).toEqual([["status"]]));
		const link = Array.from(container.querySelectorAll("a")).find(
			(anchor) => anchor.textContent?.trim() === "Open download page",
		);
		expect(link?.getAttribute("href")).toBe(RELEASE);
		expect(
			["Download update", "Restart to update", "Retry"].filter(
				(label) => buttons(label).length > 0,
			),
		).toEqual([]);
	});

	it("lists the first five of six release note bullets for the matching version", async () => {
		answer({ phase: "ready", channel: "stable", version: "0.6.0" });
		await render();
		await shows("Restart to update");
		expect(shownHighlights()).toEqual(HIGHLIGHTS.slice(0, 5));
		expect(container.textContent).not.toContain(HIGHLIGHTS[5]);
	});

	it("shows no release note bullets when the downloaded version is not the notes' version", async () => {
		answer({ phase: "ready", channel: "stable", version: "0.6.1" });
		await render();
		await shows("Restart to update");
		expect(
			HIGHLIGHTS.filter((h) => container.textContent?.includes(h)),
		).toEqual([]);
	});
});

describe("AboutSettings Updates row with Install when idle", () => {
	it("says PrismaLens installs when no turn runs and each agent it installed when no turn uses it", async () => {
		about.current = {
			...baseAbout,
			autoInstall: "idle",
			checkForUpdates: true,
		} as typeof baseAbout;
		await act(async () => root.render(createElement(AboutSettings)));
		const row = container.querySelector('[data-testid="about-updates-row"]');
		expect(
			row
				?.querySelector("[aria-description]")
				?.getAttribute("aria-description"),
		).toBe(
			"PrismaLens installs when no turn is running; each agent it installed, when no turn uses it.",
		);
	});
});
