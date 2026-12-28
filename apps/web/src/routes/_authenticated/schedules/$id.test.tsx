// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Route } from "./$id";

const h = vi.hoisted(() => ({ id: "s1", navigate: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useParams: () => ({ id: h.id }),
	}),
	useNavigate: () => h.navigate,
	useRouter: () => ({
		state: { location: { href: "/", pathname: "/" } },
		subscribe: () => () => {},
		navigate: () => Promise.resolve(),
	}),
	Link: ({
		to,
		params,
		search,
		children,
		...props
	}: {
		to: string;
		params?: { id: string };
		search?: { tab: string };
		children?: ReactNode;
	}) => (
		<a
			href={`${to.replace("$id", params?.id ?? "")}${search ? `?tab=${search.tab}` : ""}`}
			{...props}
		>
			{children}
		</a>
	),
}));
vi.mock("@/components/schedules/ScheduleForm", () => ({
	ScheduleForm: ({
		editing,
		editingThread,
		copyOf,
		onMoved,
	}: {
		editing?: { id: string };
		editingThread?: { job: { id: string } };
		copyOf?: { id: string };
		onMoved?: (id: string) => void;
	}) => (
		<div data-testid="form">
			{editing && `edit new-thread ${editing.id}`}
			{editingThread && `edit in-thread ${editingThread.job.id}`}
			{copyOf && `copy ${copyOf.id}`}
			<button type="button" onClick={() => onMoved?.("moved-1")}>
				Moved
			</button>
		</div>
	),
}));

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
	h.id = "s1";
	h.navigate.mockReset();
});

const AT = new Date(2026, 0, 5, 9, 0).toISOString();
const NEXT = new Date(2027, 2, 3, 9, 0).toISOString();
const daily = { type: "cron", expr: "0 9 * * *", timezone: "UTC" };
const once = { type: "once", at: NEXT };

const fresh = (over: object = {}) => ({
	id: "s1",
	name: "Report",
	brief: "Report message",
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
	model: "m1",
	effort: "high",
	accessLevel: "supervised",
	...over,
});
const inThread = (job: object = {}, over: object = {}) => ({
	job: {
		id: "j1",
		name: "Nudge",
		prompt: "Nudge message",
		recurrence: daily,
		recurring: true,
		paused: null,
		next: NEXT,
		pending: false,
		lastFiredAt: null,
		...job,
	},
	description: "Every day at 09:00",
	threadId: "t1",
	title: "Cache work",
	repositoryId: "p1",
	repositoryName: "acme/web",
	...over,
});

const ROUTES = [
	"schedules.runNow",
	"schedules.setEnabled",
	"threads.runCron",
	"threads.updateCron",
	"threads.deleteCron",
];

interface Listed {
	schedules?: object[];
	inThreads?: object[];
	canEdit?: boolean;
}

async function mount(api: ApiMap) {
	const Page = Route.options.component as () => ReactNode;
	return renderWithApp(<Page />, { api });
}

async function draw(
	id: string,
	{ schedules = [], inThreads = [], canEdit = true }: Listed,
) {
	h.id = id;
	const sent: [string, object][] = [];
	const writes = Object.fromEntries(
		ROUTES.map((route) => [
			route,
			({ params, query, body }: ApiRequest) => {
				sent.push([route, { ...params, ...query, ...(body as object) }]);
				return {};
			},
		]),
	);
	const app = await mount({
		...writes,
		"schedules.remove": ({ params }: ApiRequest) => {
			sent.push(["schedules.remove", { ...params }]);
			return { ok: true, undo: "undo-1" };
		},
		"schedules.list": { canEdit, schedules, inThreads },
		"schedules.messages": { messages: [], nextCursor: null },
		"threads.cronMessages": { messages: [], nextCursor: null },
		"settings.harnesses.getHarnesses": {
			harnesses: [
				{
					id: "opencode",
					label: "OpenCode",
					models: { entries: [{ id: "m1", name: "Model One" }] },
				},
			],
			instances: [],
			selection: { harness: "opencode" },
		},
		"repositories.list": { data: [], total: 0, meta: { total: 0 } },
		"sources.hostImages": { enabled: false },
	});
	await waitForUi(() =>
		expect(
			document.querySelector('[data-testid="schedule-sent-none"]'),
		).not.toBeNull(),
	);
	return { ...app, sent };
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const facts = () =>
	Array.from(
		document.querySelectorAll('[data-testid="schedule-facts"] > div'),
		(row) => [
			row.querySelector("dt")?.textContent,
			row.querySelector("dd")?.textContent,
		],
	);
const linkIn = (term: string) =>
	Array.from(document.querySelectorAll('[data-testid="schedule-facts"] > div'))
		.find((row) => row.querySelector("dt")?.textContent === term)
		?.querySelector("a")
		?.getAttribute("href");
const buttons = (words: string) =>
	Array.from(document.querySelectorAll("button")).filter(
		(b) => b.textContent?.trim() === words,
	);
const switches = () =>
	Array.from(document.querySelectorAll<HTMLElement>('[role="switch"]'));
const click = async (el: Element | null | undefined) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => (el as HTMLElement).click());
};
const openMenu = async () => {
	await act(async () => {
		q("schedule.header-more")?.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				ctrlKey: false,
				pointerType: "mouse",
			}),
		);
	});
	await waitForUi(() =>
		expect(document.querySelector('[role="menuitem"]')).not.toBeNull(),
	);
};
const items = () =>
	Array.from(
		document.querySelectorAll('[role="menuitem"]'),
		(i) => i.textContent,
	);
const item = (words: string) =>
	Array.from(document.querySelectorAll('[role="menuitem"]')).find(
		(i) => i.textContent === words,
	);

describe("a schedule's page by its address", () => {
	it.each([
		["a schedule that starts new threads", "s1", "Report"],
		["a thread's own schedule, by its job's id", "j1", "Nudge"],
	])("shows %s", async (_, id, name) => {
		const app = await draw(id, {
			schedules: [fresh()],
			inThreads: [inThread()],
		});
		expect(document.querySelector("h1")?.textContent).toBe(name);
		expect(app.calls).not.toContain("schedules.get");
	});

	it("says a schedule deleted elsewhere no longer exists", async () => {
		const app = await draw("s1", { schedules: [fresh()] });
		app.queryClient.setQueriesData<{ schedules: object[] }>(
			{ predicate: (query) => !!(query.state.data as Listed)?.schedules },
			(list) => list && { ...list, schedules: [] },
		);
		await waitForUi(() =>
			expect(q("state-not-found")?.textContent).toContain(
				"This schedule no longer exists.",
			),
		);
	});

	it("keeps an open Edit when the schedule is deleted elsewhere", async () => {
		const app = await draw("s1", { schedules: [fresh()] });
		await click(buttons("Edit")[0]);
		await act(async () => {
			app.queryClient.setQueriesData<{ schedules: object[] }>(
				{ predicate: (query) => !!(query.state.data as Listed)?.schedules },
				(list) => list && { ...list, schedules: [] },
			);
		});
		expect(q("form")?.textContent).toContain("edit new-thread s1");
		expect(q("state-not-found")).toBeNull();
	});

	it("says an unknown schedule no longer exists and links back to Schedules", async () => {
		h.id = "gone";
		await mount({
			"schedules.list": {
				canEdit: true,
				schedules: [fresh()],
				inThreads: [inThread()],
			},
		});
		await waitForUi(() => expect(q("state-not-found")).not.toBeNull());
		expect(q("state-not-found")?.querySelector("p")?.textContent).toBe(
			"This schedule no longer exists.",
		);
		const back = q("state-not-found")?.querySelector("a");
		expect([back?.textContent, back?.getAttribute("href")]).toEqual([
			"Schedules",
			"/settings?tab=triggers",
		]);
	});

	it("shows loading until the list is read", async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => {
			release = r;
		});
		await mount({
			"schedules.list": async () => {
				await held;
				return { canEdit: true, schedules: [], inThreads: [] };
			},
		});
		expect(q("state-loading")).not.toBeNull();
		expect(q("state-not-found")).toBeNull();
		await act(async () => release());
		await waitForUi(() => expect(q("state-not-found")).not.toBeNull());
	});

	it("shows a failed read with Retry, which reads again", async () => {
		let reads = 0;
		await mount({
			"schedules.list": () => {
				reads++;
				if (reads === 1) throw new Error("The host said no.");
				return { canEdit: true, schedules: [], inThreads: [] };
			},
		});
		await waitForUi(() => expect(q("state-problem")).not.toBeNull());
		expect(q("state-problem")?.textContent).toBe("The host said no.Retry");
		expect(q("state-not-found")).toBeNull();
		await click(buttons("Retry")[0]);
		await waitForUi(() => expect(q("state-not-found")).not.toBeNull());
		expect(reads).toBe(2);
	});
});

describe("a schedule's facts", () => {
	it("of one that starts new threads name its message, no project, what it runs with, how often and next", async () => {
		await draw("s1", { schedules: [fresh()] });
		await waitForUi(() =>
			expect(facts()).toEqual([
				["Message", "Report message"],
				["Project", "No project"],
				["Runs with", "OpenCode, Model One, high effort, Ask always access"],
				["Repeats", "Every day at 09:00 UTC"],
				["Next", "Wed 3 Mar, 09:00"],
			]),
		);
	});

	it("leave out a model and effort that are not set", async () => {
		await draw("s1", {
			schedules: [fresh({ model: null, effort: null, accessLevel: null })],
		});
		await waitForUi(() =>
			expect(facts()[2]).toEqual([
				"Runs with",
				"OpenCode, Your default access",
			]),
		);
	});

	it("of a thread's own name its project and thread, with a link, and no Runs with", async () => {
		await draw("j1", { inThreads: [inThread()] });
		expect(facts()).toEqual([
			["Message", "Nudge message"],
			// The project's monogram, then its name without the owner.
			["Project", "Wweb"],
			["Thread", "Cache work"],
			["Repeats", "Every day at 09:00 UTC"],
			["Next", "Wed 3 Mar, 09:00"],
		]);
		expect(linkIn("Thread")).toBe("/threads/t1");
	});

	it.each([
		["a new thread", "s1", { schedules: [fresh({ recurrence: once })] }],
		[
			"its thread",
			"j1",
			{ inThreads: [inThread({ recurrence: once, recurring: false })] },
		],
	])(
		"of a one-time schedule to %s say Once with its time, not Repeats or Next",
		async (_, id, listed) => {
			await draw(id, listed);
			expect(facts().at(-1)).toEqual(["Once", "Wed 3 Mar, 09:00"]);
			const terms = facts().map((f) => f[0]);
			expect(terms).not.toContain("Repeats");
			expect(terms).not.toContain("Next");
		},
	);

	it.each([
		[
			"a new thread",
			"s1",
			{
				schedules: [
					fresh({
						recurrence: { type: "once", at: AT },
						nextRunAt: null,
						lastTick: { decidedAt: AT, run: { id: "run-1" } },
					}),
				],
			},
			"/threads/run-1",
		],
		[
			"its thread",
			"j1",
			{
				inThreads: [
					inThread({
						recurrence: { type: "once", at: AT },
						recurring: false,
						next: null,
						lastFiredAt: AT,
					}),
				],
			},
			"/threads/t1",
		],
	])(
		"of a one-time schedule sent to %s say when, link there and have no switch",
		async (_, id, listed, href) => {
			await draw(id, listed);
			expect(facts().at(-1)).toEqual(["Once", "sent Mon 5 Jan, 09:00"]);
			expect(linkIn("Once")).toBe(href);
			expect(switches()).toHaveLength(0);
			expect(buttons("Run now")).toHaveLength(2);
		},
	);
});

const KINDS = [
	{
		kind: "a schedule that starts new threads",
		id: "s1",
		listed: { schedules: [fresh()] },
		run: ["schedules.runNow", { id: "s1" }],
		off: ["schedules.setEnabled", { id: "s1", enabled: false }],
		edit: "edit new-thread s1",
		menu: ["Duplicate", "Copy link", "Delete schedule"],
	},
	{
		kind: "a thread's own schedule",
		id: "j1",
		listed: { inThreads: [inThread()] },
		run: ["threads.runCron", { id: "t1", jobId: "j1" }],
		off: ["threads.updateCron", { id: "t1", jobId: "j1", paused: true }],
		edit: "edit in-thread j1",
		menu: ["Copy link", "Delete schedule"],
	},
];

describe.each(KINDS)("the actions of $kind", (k) => {
	it("Run now, on the title's line and on the phone's, runs it through its endpoint", async () => {
		const app = await draw(k.id, k.listed);
		expect(buttons("Run now")).toHaveLength(2);
		await click(buttons("Run now")[0]);
		await waitForUi(() => expect(app.sent).toEqual([k.run]));
		await waitForUi(() => expect(buttons("Run now")[1]?.disabled).toBe(false));
		await click(buttons("Run now")[1]);
		await waitForUi(() => expect(app.sent).toEqual([k.run, k.run]));
	});

	it("the switch turns it off through its endpoint", async () => {
		const app = await draw(k.id, k.listed);
		expect(switches()[0]?.getAttribute("aria-checked")).toBe("true");
		await click(switches()[0]);
		await waitForUi(() => expect(app.sent).toEqual([k.off]));
	});

	it("Edit opens the form on it", async () => {
		await draw(k.id, k.listed);
		await click(buttons("Edit")[0]);
		expect(q("form")?.firstChild?.textContent).toBe(k.edit);
	});

	it("has its own menu", async () => {
		await draw(k.id, k.listed);
		await openMenu();
		expect(items()).toEqual(k.menu);
	});

	it("Copy link copies this page's address", async () => {
		const copy = vi
			.spyOn(navigator.clipboard, "writeText")
			.mockResolvedValue(undefined);
		await draw(k.id, k.listed);
		await openMenu();
		await click(item("Copy link"));
		await waitForUi(() =>
			expect(copy.mock.calls).toEqual([
				[`${window.location.origin}/schedules/${k.id}`],
			]),
		);
		copy.mockRestore();
	});

	it("an edit that moved it goes to the new schedule's page", async () => {
		await draw(k.id, k.listed);
		await click(buttons("Edit")[0]);
		expect(h.navigate).not.toHaveBeenCalled();
		await click(buttons("Moved")[0]);
		expect(h.navigate.mock.calls).toEqual([
			[{ to: "/schedules/$id", params: { id: "moved-1" }, replace: true }],
		]);
	});
});

describe("Delete", () => {
	it("removes a schedule that starts new threads at once and goes to Schedules", async () => {
		const app = await draw("s1", { schedules: [fresh()] });
		await openMenu();
		await click(item("Delete schedule"));
		await waitForUi(() =>
			expect(h.navigate.mock.calls).toEqual([[{ to: "/schedules" }]]),
		);
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		expect(app.sent).toEqual([["schedules.remove", { id: "s1" }]]);
	});

	it("asks first for a thread's own schedule, then removes it and goes to Schedules", async () => {
		const app = await draw("j1", { inThreads: [inThread()] });
		await openMenu();
		await click(item("Delete schedule"));
		const asked = () => document.querySelector('[role="alertdialog"]');
		await waitForUi(() => expect(asked()).not.toBeNull());
		expect(app.sent).toEqual([]);
		expect(h.navigate).not.toHaveBeenCalled();
		await click(
			Array.from(asked()?.querySelectorAll("button") ?? []).find(
				(b) => b.textContent === "Delete",
			),
		);
		await waitForUi(() =>
			expect(h.navigate.mock.calls).toEqual([[{ to: "/schedules" }]]),
		);
		expect(app.sent).toEqual([
			["threads.deleteCron", { id: "t1", jobId: "j1" }],
		]);
	});
});

describe("Duplicate", () => {
	it("opens the form on a copy of a schedule that starts new threads", async () => {
		await draw("s1", { schedules: [fresh()] });
		await openMenu();
		await click(item("Duplicate"));
		await waitForUi(() =>
			expect(q("form")?.firstChild?.textContent).toBe("copy s1"),
		);
	});
});

describe("a schedule's page note", () => {
	it("says why it can't send, with Edit, and holds Run now and the switch", async () => {
		await draw("s1", {
			schedules: [
				fresh({ enabled: false, pausedReason: "The agent is gone." }),
			],
		});
		expect(document.body.textContent).toContain(
			"Can't send. The agent is gone. Edit",
		);
		expect(buttons("Run now").map((b) => b.disabled)).toEqual([true, true]);
		expect(switches().map((s) => s.hasAttribute("disabled"))).toEqual([
			true,
			true,
		]);
		const fix = buttons("Edit").at(-1);
		expect(fix?.closest("p")?.textContent).toContain("Can't send.");
		await click(fix);
		expect(q("form")?.firstChild?.textContent).toBe("edit new-thread s1");
	});

	it("says a Stop holds it, and Resume switches it on", async () => {
		const app = await draw("j1", {
			inThreads: [inThread({ paused: "stopped", next: null })],
		});
		expect(document.body.textContent).toContain(
			"Off since you stopped the thread. Resume",
		);
		await click(buttons("Resume")[0]);
		await waitForUi(() =>
			expect(app.sent).toEqual([
				["threads.updateCron", { id: "t1", jobId: "j1", paused: false }],
			]),
		);
	});

	it("names a failed last thread with a link to it", async () => {
		await draw("s1", {
			schedules: [
				fresh({
					waitsFor: { threadId: "t9", title: "Broke here", failed: true },
				}),
			],
		});
		const note = Array.from(document.querySelectorAll("p")).find((p) =>
			p.textContent?.startsWith("Waits:"),
		);
		expect(note?.textContent).toBe("Waits: its last thread failed. Broke here");
		expect(note?.querySelector("a")?.getAttribute("href")).toBe("/threads/t9");
	});
});

describe("a schedule's page on a device that can view and not change", () => {
	it.each([
		["a schedule that starts new threads", "s1", { schedules: [fresh()] }],
		[
			"a held thread schedule",
			"j1",
			{ inThreads: [inThread({ paused: "stopped", next: null })] },
		],
		[
			"a schedule that can't send",
			"s1",
			{ schedules: [fresh({ enabled: false, pausedReason: "Gone." })] },
		],
	])(
		"keeps the view-only note and offers no change to %s",
		async (_, id, listed) => {
			await draw(id, { ...listed, canEdit: false });
			expect(q("host-only-note")?.textContent).toBe(
				"This device can view schedules, not change them.",
			);
			expect(
				["Run now", "Edit", "Resume"].map((words) => buttons(words).length),
			).toEqual([0, 0, 0]);
			expect(switches()).toHaveLength(0);
			await openMenu();
			expect(items()).toEqual(["Copy link"]);
		},
	);
});
