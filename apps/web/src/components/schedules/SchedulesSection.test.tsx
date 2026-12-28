// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForUi } from "@/test/wait-for-ui";
import { SchedulesSection } from "./SchedulesSection";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
	list: {} as unknown,
	call: vi.fn<(endpoint: string, input: unknown) => Promise<unknown>>(),
	notice: vi.fn(),
	confirmed:
		vi.fn<
			(c: {
				what: string;
				action: { label: string; onClick: () => void };
			}) => void
		>(),
	navigate: vi.fn(),
	copy: vi.fn(),
}));

vi.mock("@/lib/api/orpc-client", () => {
	const mutation = (endpoint: string) => ({
		mutationOptions: () => ({
			mutationFn: (input: unknown) => h.call(endpoint, input),
		}),
	});
	return {
		orpc: {
			schedules: {
				key: () => ["schedules"],
				list: {
					queryOptions: () => ({
						queryKey: ["schedules", "list"],
						queryFn: async () => h.list,
					}),
				},
				setEnabled: mutation("schedules.setEnabled"),
				moveThreadSchedule: mutation("schedules.moveThreadSchedule"),
				updateThreadSchedule: mutation("schedules.updateThreadSchedule"),
				removeThreadSchedule: mutation("schedules.removeThreadSchedule"),
				runNow: mutation("schedules.runNow"),
				remove: mutation("schedules.remove"),
				restore: mutation("schedules.restore"),
			},
			threads: {
				key: () => ["threads"],
				createCron: mutation("threads.createCron"),
				updateCron: mutation("threads.updateCron"),
				runCron: mutation("threads.runCron"),
				deleteCron: mutation("threads.deleteCron"),
			},
		},
	};
});
// The list reads no live stream; the real module keys queries this mock leaves out.
vi.mock("@/lib/api/live-refresh", () => ({
	useLiveRefreshInterval: () => false,
}));
vi.mock("@/lib/feedback", async (original) => ({
	...(await original<typeof import("@/lib/feedback")>()),
	notice: h.notice,
	confirmed: h.confirmed,
}));
vi.mock("@/lib/api/hooks", () => ({
	useAllRepositories: () => ({ data: { data: [] } }),
}));
vi.mock("@/lib/api/hooks/use-settings-orpc", () => ({
	useHarnesses: () => ({ data: { harnesses: [] } }),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/shared/ProjectMark", () => ({
	ProjectMark: () => null,
}));
vi.mock("@/components/thread/HelperThread", () => ({
	HelperThread: () => <div data-testid="helper-thread" />,
}));
vi.mock("@/components/projects/ProjectList", () => ({
	FindFolder: ({ id, name }: { id: string; name: string }) => (
		<button type="button" data-testid="find-folder" data-project={id}>
			Find folder: {name}
		</button>
	),
}));
vi.mock("@/components/schedules/ThreadPick", () => ({
	ThreadPick: ({ onPick }: { onPick: (t: { id: string }) => void }) => (
		<button type="button" onClick={() => onPick({ id: "t9" })}>
			Pick a thread
		</button>
	),
}));
vi.mock("@/components/schedules/schedule-templates", () => ({
	ScheduleTemplates: () => <div data-testid="schedule-templates" />,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		children,
		...props
	}: {
		to: string;
		params: { id: string };
		children?: ReactNode;
	}) => (
		<a href={to.replace("$id", params.id)} {...props}>
			{children}
		</a>
	),
	useNavigate: () => h.navigate,
}));
vi.mock("@/components/schedules/ScheduleForm", () => ({
	ScheduleForm: ({
		open,
		editing,
		editingThread,
	}: {
		open: boolean;
		editing?: { id: string };
		editingThread?: { job: { id: string } };
	}) =>
		open ? (
			<div data-testid="form">
				{editing ? `new:${editing.id}` : `thread:${editingThread?.job.id}`}
			</div>
		) : null,
}));

const AT = new Date(2026, 0, 5, 9, 0).toISOString();
const NEXT = new Date(2027, 2, 3, 9, 0).toISOString();
const daily = { type: "cron", expr: "0 9 * * *", timezone: "UTC" };

const schedule = (id: string, name: string, over: object = {}) => ({
	id,
	name,
	brief: `${name} message`,
	repositoryId: null,
	repositoryName: null,
	recurrence: daily,
	description: "Every day at 09:00",
	enabled: true,
	pausedReason: null,
	nextRunAt: NEXT,
	lastTick: null,
	waitsFor: null,
	harness: "opencode",
	model: null,
	...over,
});

const inThread = (
	id: string,
	name: string,
	job: object = {},
	over: object = {},
) => ({
	job: {
		id,
		name,
		prompt: `${name} message`,
		recurrence: daily,
		recurring: true,
		paused: null,
		next: NEXT,
		pending: false,
		lastFiredAt: null,
		...job,
	},
	description: "Every day at 09:00",
	threadId: `thread-of-${id}`,
	title: "Cache work",
	repositoryId: null,
	repositoryName: null,
	...over,
});

const web = { repositoryId: "p1", repositoryName: "acme/web" };

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
	h.call.mockReset().mockResolvedValue({});
	h.notice.mockReset();
	h.confirmed.mockReset();
	h.navigate.mockReset();
	h.copy.mockReset().mockResolvedValue(undefined);
	vi.spyOn(navigator.clipboard, "writeText").mockImplementation(h.copy);
	client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	client.clear();
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});

const draw = async (
	schedules: object[] = [],
	inThreads: object[] = [],
	canEdit = true,
) => {
	h.list = { canEdit, schedules, inThreads };
	await act(async () =>
		root.render(
			<QueryClientProvider client={client}>
				<SchedulesSection />
			</QueryClientProvider>,
		),
	);
	await waitForUi(() => expect(host.children.length).toBeGreaterThan(0));
	await waitForUi(() =>
		expect(
			host.querySelector(
				'[data-testid="schedule-list"], [data-testid="schedules-empty"]',
			),
		).not.toBeNull(),
	);
};

const one = <T extends Element = HTMLElement>(
	selector: string,
	within: ParentNode = document,
) => {
	const all = within.querySelectorAll<T & Element>(selector);
	if (all.length !== 1) throw new Error(`${all.length} of ${selector}`);
	return all[0] as T;
};
const labelled = (label: string) => one(`[aria-label="${label}"]`);
const none = (selector: string) => document.querySelector(selector) === null;
const press = (el: HTMLElement) => act(async () => el.click());
const button = (words: string, within: ParentNode = document) => {
	const all = Array.from(within.querySelectorAll("button")).filter(
		(b) => b.textContent?.trim() === words,
	);
	if (all.length !== 1) throw new Error(`${all.length} buttons "${words}"`);
	return all[0] as HTMLButtonElement;
};
const rowOf = (name: string) => {
	const row = Array.from(
		document.querySelectorAll<HTMLElement>('[data-testid="schedule-row"]'),
	).find((r) => r.firstElementChild?.textContent === name);
	if (!row) throw new Error(`no row ${name}`);
	return row;
};
const namesIn = (within: ParentNode = document) =>
	Array.from(
		within.querySelectorAll('[data-testid="schedule-row"]'),
		(r) => r.firstElementChild?.textContent,
	);
const type = async (text: string) => {
	const input = one<HTMLInputElement>('input[type="search"]');
	const set = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		set?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
};
const items = () =>
	Array.from(
		document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
		(i) => i.textContent,
	);
const item = (words: string) => {
	const found = Array.from(
		document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
	).find((i) => i.textContent === words);
	if (!found) throw new Error(`no menu item ${words}`);
	return found;
};
const menuShown = () =>
	waitForUi(() =>
		expect(document.querySelector('[role="menuitem"]')).not.toBeNull(),
	);
const rightClick = async (name: string) => {
	await act(async () => {
		rowOf(name).dispatchEvent(
			new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
		);
	});
	await menuShown();
};
const shiftF10 = async (name: string) => {
	const target = rowOf(name).firstElementChild as HTMLElement;
	await act(async () => {
		target.focus();
		target.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "F10",
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
	});
	await menuShown();
};
const called = async (...calls: [string, object][]) => {
	await waitForUi(() => expect(h.call.mock.calls).toEqual(calls));
};

describe("one list of both kinds", () => {
	const both = () =>
		draw(
			[schedule("s1", "Loose"), schedule("s2", "Report", web)],
			[inThread("j1", "Nudge", {}, web)],
		);

	it("groups both kinds by project, with No project last and no Built in part", async () => {
		await both();
		expect(
			Array.from(host.querySelectorAll("h2"), (e) => e.textContent),
		).toEqual(["web", "No project"]);
		expect(namesIn(one('section[aria-label="acme/web"]'))).toEqual([
			"Nudge",
			"Report",
		]);
		expect(namesIn(one('section[aria-label="No project"]'))).toEqual(["Loose"]);
		expect(host.textContent).not.toContain("Built in");
	});

	it("folds and unfolds a project's rows from its heading", async () => {
		await both();
		const heading = () => one('section[aria-label="acme/web"] h2 button');
		expect(heading().getAttribute("aria-expanded")).toBe("true");
		await press(heading());
		expect(heading().getAttribute("aria-expanded")).toBe("false");
		expect(namesIn()).toEqual(["Loose"]);
		await press(heading());
		expect(heading().getAttribute("aria-expanded")).toBe("true");
		expect(namesIn()).toEqual(["Nudge", "Report", "Loose"]);
	});

	it("links each name to its schedule's page and a thread's title to the thread", async () => {
		await both();
		expect(rowOf("Report").firstElementChild?.getAttribute("href")).toBe(
			"/schedules/s2",
		);
		const links = Array.from(rowOf("Nudge").querySelectorAll("a"), (a) => [
			a.textContent,
			a.getAttribute("href"),
		]);
		expect(links).toEqual([
			["Nudge", "/schedules/j1"],
			["Cache work", "/threads/thread-of-j1"],
		]);
		expect(rowOf("Nudge").textContent).toContain("Nudge message");
		expect(rowOf("Nudge").textContent).toContain("Every day at 09:00");
		expect(rowOf("Report").textContent).toContain("opencode");
	});

	it("opens the edit form for each kind from Edit", async () => {
		await both();
		await press(labelled("Edit Report"));
		expect(one('[data-testid="form"]').textContent).toBe("new:s2");
		await press(labelled("Edit Nudge"));
		expect(one('[data-testid="form"]').textContent).toBe("thread:j1");
	});
});

describe("a schedule that can't send", () => {
	it("leads the page outside its project, says why, offers Edit, and stays when the project folds", async () => {
		await draw(
			[
				schedule("s1", "Broken", {
					...web,
					enabled: false,
					pausedReason: "The agent is gone.",
				}),
				schedule("s2", "Report", web),
			],
			[inThread("j1", "Unreadable", { recurrence: null }, web)],
		);
		const lead = labelled("Can't send");
		expect(namesIn(lead)).toEqual(["Broken", "Unreadable"]);
		expect(namesIn()).toEqual(["Broken", "Unreadable", "Report"]);
		expect(rowOf("Broken").textContent).toContain(
			"Can't send. The agent is gone. Edit",
		);
		expect(rowOf("Unreadable").textContent).toContain(
			"Can't send. Its saved times can't be read. Edit",
		);
		for (const name of ["Broken", "Unreadable"]) {
			const sw = labelled(`${name} on`);
			expect([
				sw.getAttribute("aria-checked"),
				sw.hasAttribute("disabled"),
				labelled(`Run ${name} now`).hasAttribute("disabled"),
			]).toEqual(["false", true, true]);
		}
		await press(one('section[aria-label="acme/web"] h2 button'));
		expect(namesIn()).toEqual(["Broken", "Unreadable"]);
		await press(button("Edit", rowOf("Unreadable")));
		expect(one('[data-testid="form"]').textContent).toBe("thread:j1");
	});
});

describe("a schedule whose project folder is gone", () => {
	it.each([
		["on", true],
		["off", false],
	])(
		"says so, offers Find folder for that project, and can't be switched though %s",
		async (_, enabled) => {
			await draw([
				schedule("s1", "Nightly", {
					...web,
					enabled,
					fault: { kind: "folder_missing" },
				}),
			]);
			const find = document.querySelector('[data-testid="find-folder"]');
			expect(find?.parentElement?.textContent).toBe(
				"Can't send: its project folder is gone. Find folder: web",
			);
			expect(find?.getAttribute("data-project")).toBe("p1");
			const toggle = labelled("Nightly on");
			expect(toggle?.getAttribute("aria-checked")).toBe("false");
			expect((toggle as HTMLButtonElement).disabled).toBe(true);
			expect(h.call).not.toHaveBeenCalled();
		},
	);
});

describe("a schedule whose thread was deleted", () => {
	const gone = (job: object = {}) =>
		inThread("j1", "Watch", job, {
			threadId: null,
			title: null,
			fault: { kind: "thread_gone" },
		});

	it("says so, can't be run or switched, and goes on the picked thread", async () => {
		await draw([], [gone()]);
		const pick = button("Pick a thread");
		expect(pick.closest("p")?.textContent).toBe(
			"Can't send: its thread was deleted. Pick a thread",
		);
		const toggle = labelled("Watch on");
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		expect((toggle as HTMLButtonElement).disabled).toBe(true);
		expect((labelled("Run Watch now") as HTMLButtonElement).disabled).toBe(
			true,
		);
		await press(pick);
		expect(h.call.mock.calls).toEqual([
			["schedules.moveThreadSchedule", { jobId: "j1", threadId: "t9" }],
		]);
	});

	it("offers Edit instead once its one time has passed", async () => {
		await draw(
			[],
			[
				gone({
					recurring: false,
					recurrence: { type: "once", at: AT },
					next: null,
				}),
			],
		);
		const edit = button("Edit");
		expect(edit.closest("p")?.textContent).toBe(
			"Can't send: its thread was deleted. Edit",
		);
		await press(edit);
		expect(one('[data-testid="form"]').textContent).toBe("thread:j1");
	});
});

describe("finished one-time schedules", () => {
	const once = { type: "once", at: AT };

	it("hide behind Show finished, then have no switch and say when they were sent", async () => {
		await draw(
			[
				schedule("s1", "Done new", {
					recurrence: once,
					nextRunAt: null,
					lastTick: { decidedAt: AT, run: { id: "run-1" } },
				}),
				schedule("s2", "Running", {}),
			],
			[
				inThread("j1", "Done thread", {
					recurrence: once,
					recurring: false,
					next: null,
					lastFiredAt: AT,
				}),
			],
		);
		expect(namesIn()).toEqual(["Running"]);
		await press(button("Show finished"));
		expect(namesIn()).toEqual(["Running", "Done new", "Done thread"]);
		for (const [name, thread] of [
			["Done new", "run-1"],
			["Done thread", "thread-of-j1"],
		]) {
			const row = rowOf(name as string);
			expect(row.querySelector('[role="switch"]')).toBeNull();
			const sent = Array.from(row.querySelectorAll("a")).find((a) =>
				a.textContent?.startsWith("sent "),
			);
			expect([sent?.textContent, sent?.getAttribute("href")]).toEqual([
				"sent Mon 5 Jan, 09:00",
				`/threads/${thread}`,
			]);
		}
	});
});

describe("Run now and the switch", () => {
	const both = () =>
		draw([schedule("s1", "Report")], [inThread("j1", "Nudge")]);

	it("Run now starts each kind through its own endpoint", async () => {
		await both();
		await press(labelled("Run Report now"));
		await called(["schedules.runNow", { id: "s1" }]);
		h.call.mockClear();
		await press(labelled("Run Nudge now"));
		await called(["threads.runCron", { id: "thread-of-j1", jobId: "j1" }]);
	});

	it("switching off calls each kind's endpoint", async () => {
		await both();
		await press(labelled("Report on"));
		await called(["schedules.setEnabled", { id: "s1", enabled: false }]);
		h.call.mockClear();
		await press(labelled("Nudge on"));
		await called([
			"threads.updateCron",
			{ id: "thread-of-j1", jobId: "j1", paused: true },
		]);
	});

	it("switching on calls each kind's endpoint", async () => {
		await draw(
			[schedule("s1", "Report", { enabled: false })],
			[inThread("j1", "Nudge", { paused: "paused", next: null })],
		);
		await press(labelled("Report on"));
		await called(["schedules.setEnabled", { id: "s1", enabled: true }]);
		h.call.mockClear();
		await press(labelled("Nudge on"));
		await called([
			"threads.updateCron",
			{ id: "thread-of-j1", jobId: "j1", paused: false },
		]);
	});

	it.each([
		["Run Report now", "Run not started: Report"],
		["Run Nudge now", "Run not started: Nudge"],
		["Report on", "Schedule not updated: Report"],
		["Nudge on", "Schedule not updated: Nudge"],
	])("a failure of %s shows the notice %s", async (control, title) => {
		h.call.mockRejectedValue(new Error("The host said no."));
		await both();
		await press(labelled(control));
		await waitForUi(() =>
			expect(
				h.notice.mock.calls.map(([n]) => [n.title, n.description, n.variant]),
			).toEqual([[title, "The host said no.", "destructive"]]),
		);
	});
});

describe("what holds a schedule", () => {
	it("a Stop switches it off and Resume switches on that schedule", async () => {
		await draw(
			[],
			[
				inThread("j1", "Held", { paused: "stopped", next: null }),
				inThread("j2", "Running"),
			],
		);
		const row = rowOf("Held");
		expect(row.textContent).toContain(
			"Off since you stopped the thread. Resume",
		);
		expect(labelled("Held on").getAttribute("aria-checked")).toBe("false");
		await press(button("Resume", row));
		await called([
			"threads.updateCron",
			{ id: "thread-of-j1", jobId: "j1", paused: false },
		]);
	});

	it("a failed last thread is named with a link to it", async () => {
		await draw([
			schedule("s1", "Report", {
				waitsFor: { threadId: "t9", title: "Broke here", failed: true },
			}),
		]);
		const row = rowOf("Report");
		expect(row.textContent).toContain(
			"Waits: its last thread failed. Broke here",
		);
		expect(one('a[href="/threads/t9"]', row).textContent).toBe("Broke here");
	});
});

describe("a row's menu", () => {
	const both = () =>
		draw([schedule("s1", "Report")], [inThread("j1", "Nudge")]);
	const all = [
		"Open",
		"Run now",
		"Edit",
		"Pause",
		"Copy link",
		"Delete schedule",
	];

	it("opens on right-click", async () => {
		await both();
		await rightClick("Report");
		expect(items()).toEqual(all);
	});

	it("opens on Shift+F10", async () => {
		await both();
		await shiftF10("Nudge");
		expect(items()).toEqual(all);
	});

	const once = { recurrence: { type: "once", at: AT } };
	it.each([
		[
			"starts a new thread",
			[schedule("n1", "Remind", { ...once, nextRunAt: null })],
			[],
		],
		[
			"messages a thread",
			[],
			[
				inThread("j1", "Remind", {
					...once,
					recurring: false,
					next: null,
					lastFiredAt: AT,
				}),
			],
		],
	])(
		"a finished one that %s has nothing to pause or resume",
		async (_, fresh, inThreads) => {
			await draw(fresh, inThreads);
			await press(button("Show finished"));
			await rightClick("Remind");
			expect(items()).toEqual([
				"Open",
				"Run now",
				"Edit",
				"Copy link",
				"Delete schedule",
			]);
		},
	);

	it("says Resume for a schedule that is off", async () => {
		await draw([schedule("s1", "Report", { enabled: false })]);
		await rightClick("Report");
		expect(items()).toEqual([
			"Open",
			"Run now",
			"Edit",
			"Resume",
			"Copy link",
			"Delete schedule",
		]);
		await press(item("Resume"));
		await called(["schedules.setEnabled", { id: "s1", enabled: true }]);
	});

	it.each([
		["Report", "s1"],
		["Nudge", "j1"],
	])("Open goes to the page of %s", async (name, id) => {
		await both();
		await rightClick(name);
		await press(item("Open"));
		await waitForUi(() =>
			expect(h.navigate.mock.calls).toEqual([
				[{ to: "/schedules/$id", params: { id } }],
			]),
		);
	});

	it.each([
		["Report", "/schedules/s1"],
		["Nudge", "/schedules/j1"],
	])("Copy link copies the address of %s", async (name, path) => {
		await both();
		await rightClick(name);
		await press(item("Copy link"));
		await waitForUi(() =>
			expect(h.copy.mock.calls).toEqual([[`${window.location.origin}${path}`]]),
		);
	});

	it("deletes a schedule that starts new threads at once, and Undo puts it back", async () => {
		await both();
		h.call.mockResolvedValue({ ok: true, undo: "undo-1" });
		await rightClick("Report");
		await press(item("Delete schedule"));
		await called(["schedules.remove", { id: "s1" }]);
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		await waitForUi(() => expect(h.confirmed).toHaveBeenCalledTimes(1));
		const [said] = h.confirmed.mock.calls[0] ?? [];
		expect([said?.what, said?.action.label]).toEqual([
			"Removed Report",
			"Undo",
		]);
		await act(async () => said?.action.onClick());
		await called(
			["schedules.remove", { id: "s1" }],
			["schedules.restore", { undo: "undo-1" }],
		);
	});

	it("deletes a thread's own schedule only after asking", async () => {
		await both();
		await rightClick("Nudge");
		await press(item("Delete schedule"));
		const asked = () => one('[role="alertdialog"]');
		expect(asked().textContent).toContain("Delete Nudge?");
		expect(h.call).toHaveBeenCalledTimes(0);
		await press(button("Delete", asked()));
		await called(["threads.deleteCron", { id: "thread-of-j1", jobId: "j1" }]);
	});

	it("deletes one whose thread is gone by its own id, only after asking", async () => {
		const gone = {
			threadId: null,
			title: null,
			fault: { kind: "thread_gone" },
		};
		await draw([], [inThread("j1", "Watch", {}, gone)]);
		await rightClick("Watch");
		await press(item("Delete schedule"));
		const asked = one('[role="alertdialog"]');
		expect(asked.textContent).toContain("It sends no more.");
		expect(asked.textContent).not.toContain("stay in the thread");
		expect(h.call).toHaveBeenCalledTimes(0);
		await press(button("Delete", asked));
		await called(["schedules.removeThreadSchedule", { jobId: "j1" }]);
	});
});

describe("a device that can view and not change", () => {
	it("has the note, no Run now or Edit, and disabled switches", async () => {
		await draw(
			[
				schedule("s1", "Report"),
				schedule("s2", "Broken", { enabled: false, pausedReason: "Gone." }),
			],
			[inThread("j1", "Held", { paused: "stopped", next: null })],
			false,
		);
		expect(one('[data-testid="host-only-note"]').textContent).toBe(
			"This device can view schedules, not change them.",
		);
		expect(
			Array.from(host.querySelectorAll('button:not([role="switch"])'), (b) =>
				b.textContent?.trim(),
			),
		).toEqual(["No project"]);
		expect(
			Array.from(host.querySelectorAll('[role="switch"]'), (s) =>
				s.hasAttribute("disabled"),
			),
		).toEqual([true, true, true]);
		await rightClick("Report");
		expect(items()).toEqual(["Open", "Copy link"]);
	});
});

describe("search", () => {
	const many = (n: number) =>
		Array.from({ length: n }, (_, i) => schedule(`s${i}`, `Check ${i}`));

	it("is there from 10 schedules of both kinds, and not at 9", async () => {
		await draw(many(8), [inThread("j1", "Nudge")]);
		expect(none('input[type="search"]')).toBe(true);
		await act(async () => root.unmount());
		client.clear();
		root = createRoot(host);
		await draw(many(9), [inThread("j1", "Nudge")]);
		expect(one('input[type="search"]').getAttribute("aria-label")).toBe(
			"Search schedules",
		);
	});

	it("needs every word, opens folded groups and shows finished ones", async () => {
		await draw(
			[
				...many(8),
				schedule("s8", "Old report", {
					...web,
					recurrence: { type: "once", at: AT },
					nextRunAt: null,
				}),
				schedule("s9", "New report", web),
			],
			[inThread("j1", "Nudge", {}, web)],
		);
		await press(one('section[aria-label="acme/web"] h2 button'));
		await type("web report");
		expect(namesIn()).toEqual(["New report", "Old report"]);
		expect(
			one('section[aria-label="acme/web"] h2 button').getAttribute(
				"aria-expanded",
			),
		).toBe("true");
		await type("cache");
		expect(namesIn()).toEqual(["Nudge"]);
		await type("web nothing");
		expect(namesIn()).toEqual([]);
		expect(one('[data-testid="schedules-none-found"]').textContent).toBe(
			"No schedule matches",
		);
	});
});

describe("an empty Schedules page", () => {
	it("offers the host templates and no ask-how box", async () => {
		await draw();
		expect(one('[data-testid="schedules-empty"]').textContent).toBe(
			"No schedules yet",
		);
		expect(none('[data-testid="schedule-templates"]')).toBe(false);
		expect(none('[data-testid="helper-thread"]')).toBe(true);
	});

	it("offers the ask-how box too to a device that can't save schedules", async () => {
		await draw([], [], false);
		expect(none('[data-testid="schedule-templates"]')).toBe(false);
		expect(none('[data-testid="helper-thread"]')).toBe(false);
	});
});

describe("a schedule row's cadence says how often it really runs", () => {
	const listed = async (recurrence: object, description: string) => {
		await draw([schedule("s1", "Check", { recurrence, description })]);
		return rowOf("Check").textContent;
	};
	const every = (everyMinutes: number) => ({
		type: "interval",
		everyMinutes,
		anchorAt: "2026-11-05T00:00:00.000Z",
	});

	it.each([
		[15, "Every 15 minutes"],
		[90, "Every 90 minutes"],
		[360, "Every 6 hours"],
	])("an interval of %i minutes reads %s", async (m, words) => {
		const text = await listed(every(m), "ignored");
		expect(text).toContain(words);
		expect(text).not.toContain("Every 1 hour");
	});

	it("a custom cron reads the server's description, not Custom", async () => {
		const text = await listed(
			{ type: "cron", expr: "*/5 * * * *", timezone: "UTC" },
			"Every 5 minutes",
		);
		expect(text).toContain("Every 5 minutes");
		expect(text).not.toContain("Custom");
	});
});
