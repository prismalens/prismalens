// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	NO_CHECKS,
	PersonSettingsSchema,
	type PullRequest,
	type SubagentSummary,
	type ThreadContext,
	type ThreadLinks,
} from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyPersonSettings } from "@/lib/person-settings";
import { boxBlocks, boxItems } from "@/registry/closed/box-item";
import { type RenderedApp, renderWithApp } from "@/test/render";
import "../panel/details.actions";
import "../panel/details.surface";
import { useDetailsCard } from "../panel/use-details-card";
import { DetailsBox, type DetailsBoxProps } from "./DetailsBox";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
		search: _search,
		...props
	}: {
		children: ReactNode;
		to: string;
		params?: Record<string, string>;
		search?: unknown;
	}) => (
		<a href={to.replace("$id", params?.id ?? "")} {...props}>
			{children}
		</a>
	),
}));

type Repo = NonNullable<ThreadContext["workspace"]>["repos"][number];
const repo = (p: Partial<Repo> = {}): Repo => ({
	name: "repo",
	branch: "fix/orders",
	head: "aaa",
	tip: "aaa",
	additions: 49,
	deletions: 4,
	ahead: 2,
	behind: 1,
	dirty: true,
	gitHost: "github",
	gitRepo: "acme/orders",
	...p,
});
const contextOf = (
	repos: Repo[] | null,
	p: Record<string, unknown> = {},
): ThreadContext =>
	({
		kind: "none",
		threadId: "t1",
		title: "Fix the orders query",
		helperPlace: null,
		machine: { hostName: "box", os: "linux", isHost: true, isOwner: true },
		agent: { harness: "claude-code", model: "opus", effort: "high" },
		workspace: repos && {
			layout: "single",
			cwd: "/work/orders",
			kept: [],
			repos,
		},
		lineage: [],
		plan: null,
		pullRequests: [],
		...p,
	}) as ThreadContext;

const pr = (n: number, p: Partial<PullRequest> = {}): PullRequest => ({
	id: `pr-${n}`,
	url: `https://example.com/acme/orders/pull/${n}`,
	host: "github",
	repo: "acme/orders",
	number: n,
	title: `Change ${n}`,
	state: "open",
	review: "none",
	checks: NO_CHECKS,
	conflicts: false,
	tone: "open",
	source: "agent",
	fetchedAt: "2026-11-05T12:00:00Z",
	...p,
});
const agent = (
	n: number,
	state: SubagentSummary["state"],
	title = `Agent ${n}`,
): SubagentSummary => ({
	sessionId: `s${n}`,
	parentSessionId: null,
	title,
	state,
	startedAt: `2026-11-05T11:${String(n).padStart(2, "0")}:00Z`,
	endedAt: state === "running" ? null : "2026-11-05T11:50:00Z",
});
const linksOf = (p: Partial<ThreadLinks> = {}): ThreadLinks => ({
	startedBy: null,
	started: [],
	subagents: [],
	allowance: null,
	chainId: "t1",
	limits: {
		agentsStartThreads: "ask",
		perStarter: 4,
		total: 10,
		turnsPerDay: 200,
		pairPerDay: 20,
	},
	...p,
});

const opened = {
	diff: vi.fn(),
	pr: vi.fn(),
	subagent: vi.fn(),
	subagents: vi.fn(),
};
function Box({
	context,
	running = false,
	...p
}: {
	context: ThreadContext | undefined;
	running?: boolean;
} & Partial<DetailsBoxProps>) {
	const card = useDetailsCard({
		running,
		threadId: "t1",
		context,
		workspace: null,
		pulls: context && {
			pullRequests: context.pullRequests,
			statusEnabled: true,
		},
		terminal: false,
		openPr: vi.fn(),
		openTerminal: vi.fn(),
	});
	return (
		<DetailsBox
			threadId="t1"
			live={false}
			context={context}
			failed={false}
			onRetry={vi.fn()}
			card={card}
			agent="claude-code"
			usage={undefined}
			meter={false}
			onOpenDiff={opened.diff}
			onOpenPr={opened.pr}
			onOpenSubagent={opened.subagent}
			onOpenSubagents={opened.subagents}
			{...p}
		/>
	);
}

const settle = () =>
	act(async () => {
		await vi.dynamicImportSettled();
		await new Promise((r) => setTimeout(r, 0));
	});
/** What the box wrote, in order. */
const written: [route: string, input: unknown][] = [];
const writes =
	(route: string, answer: unknown) =>
	(req: { params: Record<string, string>; body: unknown }) => {
		written.push([route, { ...req.params, ...(req.body as object) }]);
		return answer;
	};
async function show(
	context: ThreadContext | undefined,
	o: {
		links?: ThreadLinks;
		limits?: unknown;
		cron?: unknown;
		commands?: unknown;
		props?: Partial<DetailsBoxProps>;
		running?: boolean;
	} = {},
): Promise<RenderedApp> {
	const app = await renderWithApp(
		<Box context={context} running={!!o.running} {...o.props} />,
		{
			api: {
				"settings.person.update": {},
				"threadTree.links": o.links ?? linksOf(),
				"usage.limits": o.limits ?? { agents: [] },
				"threads.cron": o.cron ?? { jobs: [] },
				"threads.commands": o.commands ?? { commands: [] },
				"threads.updateCron": writes("threads.updateCron", {}),
				"threads.runCron": writes("threads.runCron", {}),
				"threads.deleteCron": writes("threads.deleteCron", { removed: true }),
				"threads.resumeScheduled": writes("threads.resumeScheduled", {
					resumed: 1,
				}),
				"threads.stopCommand": writes("threads.stopCommand", { stopped: true }),
				"settings.editors.list": { editors: [] },
				"settings.threadContext.get": { prStatus: true, editor: "system" },
			},
		},
	);
	await settle();
	return app;
}
const row = (app: RenderedApp, id: string) =>
	app.container.querySelector<HTMLElement>(`[data-testid="details-${id}"]`);
const text = (app: RenderedApp, id: string) => row(app, id)?.textContent;
/** The rows drawn, top to bottom. */
const rows = (app: RenderedApp) =>
	[
		...app.container.querySelectorAll<HTMLElement>(
			"[data-block] .contents [data-testid^=details-]",
		),
	]
		.map((r) => r.dataset.testid?.replace("details-", ""))
		.filter((id) => ROWS.has(id ?? ""));
const ROWS = new Set([
	...boxItems.members,
	"command",
	"subagent",
	"subagents-more",
	"tools",
] as string[]);
/** A branch pushed whole, with nothing changed in its folder. */
const CLEAN = {
	additions: 0,
	deletions: 0,
	ahead: 0,
	behind: 0,
	dirty: false,
} as const;
const blocks = (app: RenderedApp) =>
	[...app.container.querySelectorAll<HTMLElement>("[data-block]")].map(
		(b) => b.dataset.block,
	);
const press = (el: Element | null | undefined) =>
	act(async () => (el as HTMLElement).click());

beforeEach(() => {
	applyPersonSettings({ "pl.detailsBox": "" });
	written.length = 0;
	for (const f of Object.values(opened)) f.mockReset();
});

describe("an absent fact", () => {
	it("has no row, and a section with no rows has no label", async () => {
		const app = await show(contextOf([repo(CLEAN)]));
		expect(rows(app)).toEqual(["place", "branch"]);
		expect(blocks(app)).toEqual(["workspace", "code"]);
	});

	it("leaves no box at all when nothing is known yet", async () => {
		const app = await show(contextOf(null), { props: { agent: null } });
		expect(
			app.container.querySelector('[data-testid="details-card"]'),
		).toBeNull();
	});

	it("is never claimed while a row's first read is out: one line stands for the box", async () => {
		let answer: (v: unknown) => void = () => {};
		const app = await show(contextOf([repo()]), {
			cron: () =>
				new Promise((r) => {
					answer = r;
				}),
		});
		const card = () =>
			app.container.querySelector('[data-testid="details-card"]');
		expect(card()?.getAttribute("aria-busy")).toBe("true");
		expect(card()?.textContent).toBe("Workspace");
		await act(async () => answer({ jobs: [] }));
		await settle();
		expect(card()?.getAttribute("aria-busy")).toBeNull();
		expect(rows(app)).toEqual(["place", "branch", "changes"]);
	});

	it("is not claimed when its own read failed: the row says so and reads again", async () => {
		let answers = 0;
		const app = await show(contextOf([repo()]), {
			cron: () => {
				answers++;
				if (answers === 1) throw new Error("down");
				return { jobs: [] };
			},
		});
		expect(text(app, "schedule-unread")).toBe("Schedules didn't load");
		const retry = [...app.container.querySelectorAll("button")].find(
			(b) => b.textContent === "Retry",
		);
		await press(retry);
		await settle();
		expect(row(app, "schedule-unread")).toBeNull();
		expect(row(app, "schedule")).toBeNull();
	});
});

it("offers Retry in place of the rows when the context read failed", async () => {
	const onRetry = vi.fn();
	const app = await show(undefined, { props: { failed: true, onRetry } });
	expect(row(app, "failed")?.textContent).toContain("Details didn't load");
	expect(blocks(app)).toEqual([]);
	await press(row(app, "failed")?.querySelector("button"));
	expect(onRetry).toHaveBeenCalledTimes(1);
});

describe("the code rows", () => {
	it("say the branch with its commits to push and pull, and the changed lines", async () => {
		const app = await show(contextOf([repo()]));
		expect(text(app, "branch")).toBe("fix/orders↑2↓12 to push, 1 to pull");
		expect(text(app, "changes")).toBe("Changes+49 −4");
		await press(row(app, "changes"));
		expect(opened.diff).toHaveBeenCalledTimes(1);
	});

	it("say the folder was removed, keep the branch name and offer no Git step", async () => {
		const app = await show(
			contextOf([
				repo({ missing: true, additions: null, deletions: null, dirty: false }),
			]),
		);
		expect(text(app, "place")).toBe("WorktreeFolder removed");
		expect(row(app, "changes")).toBeNull();
		expect(text(app, "branch")).toContain("fix/orders");
		expect(
			app.container.querySelectorAll('[data-testid="details-git-action"]'),
		).toHaveLength(0);
		expect(row(app, "more-git")).toBeNull();
		expect(row(app, "open-folder")).toBeNull();
	});

	it("offer Commit on work with no lines to count, and only between turns", async () => {
		const empty = contextOf([repo({ ...CLEAN, dirty: true })]);
		const app = await show(empty);
		expect(text(app, "changes")).toBe("Changes");
		expect(
			app.container.querySelector('[data-action="commit"]')?.textContent,
		).toBe("Commit");
		const busy = await show(empty, { props: { live: true }, running: true });
		expect(row(busy, "changes")).toBeNull();
	});

	it("never call changes that couldn't be read none", async () => {
		const app = await show(
			contextOf([repo({ additions: null, deletions: null })]),
		);
		expect(text(app, "changes")).toBe("Changes unknown");
	});

	it("name the commit of a run copy on no branch", async () => {
		const app = await show(
			contextOf([
				repo({ branch: null, detached: true, from: "main", tip: "9f3c2ab1" }),
			]),
		);
		expect(text(app, "detached")).toBe("Run copy of main at 9f3c2ab");
	});
});

it("names the folder on a device that isn't the host, with no opener and no Git step", async () => {
	const app = await show({
		...contextOf([repo()]),
		workspace: {
			layout: "folder",
			cwd: "/home/user/release-notes",
			kept: [],
			repos: [repo()],
		},
		machine: { hostName: "box", os: "linux", isHost: false, isOwner: false },
	} as ThreadContext);
	expect(text(app, "place-name")).toBe("release-notes");
	expect(row(app, "open-folder")).toBeNull();
	expect(row(app, "open-with")).toBeNull();
	expect(row(app, "git-action")).toBeNull();
	expect(row(app, "more-git")).toBeNull();
});

describe("pull requests", () => {
	const failing = pr(8, {
		tone: "failing",
		headRef: "fix/orders",
		checks: { state: "failing", total: 3, failed: 1, pending: 0 },
		checkRuns: [
			{ name: "unit tests", state: "failing", appName: "CI" },
			{ name: "build", state: "passing", appName: "CI" },
		],
	});

	it("name the failing check in red and open the pull request", async () => {
		const app = await show(
			contextOf([repo({ dirty: false })], {
				pullRequests: [failing],
				ownPrIds: ["pr-8"],
			}),
		);
		expect(text(app, "pr")).toBe("PR #8 unit tests failed");
		expect(row(app, "pr")?.dataset.tone).toBe("danger");
		await press(row(app, "pr"));
		expect(opened.pr.mock.calls).toEqual([["pr-8"]]);
	});

	it("fold behind the leading one, saying that a hidden one fails", async () => {
		const app = await show(
			contextOf([repo()], { pullRequests: [failing, pr(9), pr(10)] }),
		);
		expect(text(app, "pr")).toBe("PR #10 Open");
		expect(text(app, "pr-more")).toBe("2 more· one failing");
		await press(row(app, "pr-more"));
		expect(text(app, "pr-9")).toBe("PR #9 Open");
		expect(text(app, "pr-8")).toBe("PR #8 unit tests failed");
		expect(text(app, "pr-more")).toBe("Show fewer");
	});
});

describe("sub-agents", () => {
	it("are counted by state, with the failed first and then the running listed", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: [
					agent(1, "completed"),
					agent(2, "running"),
					agent(3, "failed"),
				],
				subagentsTotal: 12,
			}),
		});
		const counts = Object.fromEntries(
			[
				...(row(app, "subagents")?.querySelectorAll<HTMLElement>(
					"[data-count]",
				) ?? []),
			].map((c) => [c.dataset.count, c.textContent?.replace(/\D/g, "")]),
		);
		expect(counts).toEqual({ running: "1", failed: "1", completed: "10" });
		const listed = [
			...app.container.querySelectorAll<HTMLElement>("[data-subagent]"),
		];
		expect(listed.map((l) => l.dataset.subagent)).toEqual([
			"failed",
			"running",
		]);
		await press(listed[0]?.querySelector('[data-testid="details-subagent"]'));
		expect(opened.subagent.mock.calls).toEqual([["s3"]]);
	});

	it("are only a link, marked when one failed, while the panel lists them", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: [agent(2, "running"), agent(3, "failed")],
			}),
			props: { subagentsListed: true },
		});
		expect(app.container.querySelectorAll("[data-subagent]")).toHaveLength(0);
		expect(
			row(app, "subagents")?.querySelectorAll("[data-count]"),
		).toHaveLength(0);
		expect(
			row(app, "subagents")?.querySelector('[data-status="failed"]'),
		).not.toBeNull();
	});

	it("take seven rows at most, the rest behind a count that opens them all", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: Array.from({ length: 20 }, (_, i) =>
					agent(i + 1, "running"),
				),
			}),
		});
		expect(app.container.querySelectorAll("[data-subagent]")).toHaveLength(6);
		expect(text(app, "subagents-more")).toBe("14 more");
		await press(row(app, "subagents-more"));
		expect(opened.subagents).toHaveBeenCalledTimes(1);
	});
});

describe("usage", () => {
	const usage = {
		context: { used: 170_000, size: 200_000, at: "2026-11-05T11:58:00Z" },
		turns: 4,
		tokens: {
			input: 12_000,
			output: 3_000,
			cacheRead: 80_000,
			cacheWrite: 5_000,
			total: 100_000,
		},
		costs: [{ amount: 3.42, currency: "USD" }],
		unpricedTurns: 1,
	};

	it("says tokens and an estimated cost on its row, and input, output and cache once opened", async () => {
		const app = await show(contextOf([repo()], { usage }));
		expect(text(app, "usage")).toBe("Usage100k · ≈ $3.42");
		expect(row(app, "usage-parts")).toBeNull();
		await press(row(app, "usage"));
		const parts = [
			...(row(app, "usage-parts")?.querySelectorAll("dt") ?? []),
		].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
		expect(parts).toEqual([
			["Input", "12k"],
			["Output", "3k"],
			["Cache read", "80k"],
			["Cache write", "5k"],
			["Turns", "4"],
			["Turns with no cost", "1"],
		]);
	});

	it("leaves out a cost and a count the agent never reported", async () => {
		const app = await show(
			contextOf([repo()], {
				usage: {
					...usage,
					tokens: { ...usage.tokens, cacheRead: 0, cacheWrite: 0 },
					costs: [],
					unpricedTurns: 4,
				},
			}),
		);
		expect(text(app, "usage")).toBe("Usage100k");
		await press(row(app, "usage"));
		expect(
			[...(row(app, "usage-parts")?.querySelectorAll("dt") ?? [])].map(
				(dt) => dt.textContent,
			),
		).toEqual(["Input", "Output", "Turns"]);
	});

	it("has no row when turns ran and the agent reported nothing", async () => {
		const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		const app = await show(
			contextOf([repo()], {
				usage: { ...usage, tokens: none, costs: [], unpricedTurns: 4 },
			}),
		);
		expect(row(app, "usage")).toBeNull();
	});
});

it("shows the plan window with the least left", async () => {
	const window = (type: string, usedPercent: number) => ({
		window: type === "five_hour" ? "session" : "weekly",
		type,
		usedPercent,
		resetsAt: "2099-01-01T00:00:00Z",
		status: "allowed",
		at: "2026-11-05T11:58:00Z",
	});
	const app = await show(contextOf([repo()]), {
		limits: {
			agents: [
				{
					agent: "claude-code",
					windows: [window("five_hour", 20), window("seven_day", 100)],
				},
			],
		},
	});
	expect(text(app, "limits")).toContain("0% left");
	expect(row(app, "limits")?.dataset.tone).toBe("danger");
	expect(row(app, "limits")?.getAttribute("href")).toBe("/settings");
});

it("gives a linked schedule one row that opens the schedule, and lists no runs", async () => {
	const app = await show(
		contextOf([repo()], {
			kind: "schedule",
			schedule: {
				id: "sch-1",
				name: "Morning check",
				recurrence: { type: "interval", everyMinutes: 1440 },
				nextRunAt: null,
				lastRuns: [{ id: "r1", status: "failed", at: "2026-11-04T09:00:00Z" }],
			},
		}),
	);
	expect(
		app.container.querySelectorAll('[data-testid="details-schedule"]'),
	).toHaveLength(1);
	expect(text(app, "schedule")).toBe("Morning check· Every dayno next run");
	expect(row(app, "schedule")?.getAttribute("href")).toBe("/schedules/sch-1");
});

it("says a timer the person or a Stop paused is paused, not when it would run", async () => {
	const timer = {
		schedule: "*/30 * * * *",
		prompt: "Read the error rate",
		recurring: true,
		createdBy: "agent",
		skipIfBusy: false,
		next: null,
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-11-04T09:00:00Z",
	};
	const app = await show(contextOf([repo()]), {
		cron: {
			jobs: [
				{ ...timer, id: "j1", name: "Error rate", paused: "stopped" },
				{ ...timer, id: "j2", name: "Queue depth", paused: null },
			],
		},
	});
	const lines = [
		...app.container.querySelectorAll('[data-testid="details-schedule"]'),
	].map((l) => l.textContent);
	expect(lines).toHaveLength(2);
	expect(lines[0]).toMatch(/^Error ratePaused$/);
	expect(lines[1]).toMatch(/^Queue depthno next run$/);
});

describe("a timed job on the thread", () => {
	const job = (p: Record<string, unknown> = {}) => ({
		id: "j1",
		name: "Error rate",
		schedule: "*/30 * * * *",
		prompt: "Read the error rate and say if it rose",
		recurring: true,
		createdBy: "agent",
		skipIfBusy: false,
		paused: null,
		next: "2099-11-05T09:00:00Z",
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-11-04T09:00:00Z",
		...p,
	});
	it("is paused from its row", async () => {
		const app = await show(contextOf([repo()]), { cron: { jobs: [job()] } });
		expect(text(app, "job-pause")).toBe("Pause");
		await press(row(app, "job-pause"));
		await settle();
		expect(written).toEqual([
			["threads.updateCron", { id: "t1", jobId: "j1", paused: true }],
		]);
	});

	it("the person paused comes back alone, and one a Stop paused with the rest", async () => {
		const own = await show(contextOf([repo()]), {
			cron: { jobs: [job({ paused: "paused", next: null })] },
		});
		expect(text(own, "job-pause")).toBe("Resume");
		await press(row(own, "job-pause"));
		await settle();
		expect(written.splice(0)).toEqual([
			["threads.updateCron", { id: "t1", jobId: "j1", paused: false }],
		]);

		const stopped = await show(contextOf([repo()]), {
			cron: { jobs: [job({ paused: "stopped", next: null })] },
		});
		await press(row(stopped, "job-pause"));
		await settle();
		expect(written).toEqual([["threads.resumeScheduled", { id: "t1" }]]);
	});

	it("opened, says what it tells the agent, runs now, and is deleted only once confirmed", async () => {
		const app = await show(contextOf([repo()]), { cron: { jobs: [job()] } });
		expect(row(app, "job-more")).toBeNull();
		await press(row(app, "schedule"));
		expect(
			[...(row(app, "job-more")?.querySelectorAll("p") ?? [])].map(
				(p) => p.textContent,
			),
		).toEqual(["Every 30 minutes", "Read the error rate and say if it rose"]);
		await press(row(app, "job-run"));
		await settle();
		expect(written.splice(0)).toEqual([
			["threads.runCron", { id: "t1", jobId: "j1" }],
		]);

		await press(row(app, "job-delete"));
		await settle();
		const dialog = document.querySelector('[role="alertdialog"]');
		expect(dialog?.querySelector("h2")?.textContent).toBe(
			'Delete "Error rate"?',
		);
		expect(written).toEqual([]);
		await press(
			[...(dialog?.querySelectorAll("button") ?? [])].find(
				(b) => b.textContent === "Delete job",
			),
		);
		await settle();
		expect(written).toEqual([
			["threads.deleteCron", { id: "t1", jobId: "j1" }],
		]);
	});
});

describe("a command the agent left running", () => {
	const command = {
		id: "c1",
		command: "pnpm test --watch",
		reason: "Watch the suite",
		startedAt: "2026-11-05T11:00:00Z",
	};

	it("has its own row, and Stop ends it once confirmed", async () => {
		const app = await show(contextOf([repo()]), {
			commands: { commands: [command] },
		});
		expect(row(app, "command")?.querySelector(".font-mono")?.textContent).toBe(
			"pnpm test --watch",
		);
		await press(row(app, "command-stop"));
		await settle();
		expect(written).toEqual([]);
		await press(
			[
				...document.querySelectorAll<HTMLElement>(
					'[role="alertdialog"] button',
				),
			].find((b) => b.textContent === "Stop command"),
		);
		await settle();
		expect(written).toEqual([
			["threads.stopCommand", { id: "t1", commandId: "c1" }],
		]);
	});

	it("leaves no row when none runs", async () => {
		const app = await show(contextOf([repo()]));
		expect(row(app, "command")).toBeNull();
	});
});

it("leaves out the threads its agent started, and their entry in the list of rows", async () => {
	const app = await show(contextOf([repo()]), {
		links: linksOf({
			started: [
				{
					id: "t2",
					title: "Check the cache path",
					link: "/threads/t2",
					state: "failed",
					unread: 0,
					via: "agent",
				},
			],
		}),
	});
	expect(row(app, "subagents")).toBeNull();
	expect(app.container.textContent).not.toContain("Check the cache path");
	await press(row(app, "choose"));
	await settle();
	const names = [
		...document.body.querySelectorAll(
			'[role="menuitemcheckbox"], [role="menuitem"]',
		),
	].map((i) => i.textContent);
	expect(names).toContain("Sub-agents");
	expect(names).not.toContain("Threads started");
});

describe("a warning", () => {
	it("says the agent's tools never connected, whatever rows are hidden", async () => {
		applyPersonSettings({
			"pl.detailsBox": JSON.stringify({
				order: [],
				flipped: [
					"context",
					"usage",
					"limits",
					"schedule",
					"subagents",
					"plan",
				],
			}),
		});
		const app = await show(contextOf([repo()]), {
			props: { toolConnections: { first: false } },
		});
		expect(row(app, "context")).toBeNull();
		expect(text(app, "tools")).toBe("Tools not connected");
	});

	it("is absent while one tool connection reached the agent", async () => {
		const app = await show(contextOf([repo()]), {
			props: { toolConnections: { first: false, "follow-up": true } },
		});
		expect(row(app, "tools")).toBeNull();
	});
});

describe("while a turn runs", () => {
	const job = {
		id: "j1",
		name: "Error rate",
		schedule: "*/30 * * * *",
		prompt: "Read the error rate",
		recurring: true,
		createdBy: "agent",
		skipIfBusy: false,
		paused: null,
		next: "2099-11-05T09:00:00Z",
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-11-04T09:00:00Z",
	};
	const command = {
		id: "c1",
		command: "pnpm test --watch",
		reason: "Watch the suite",
		startedAt: "2026-11-05T11:00:00Z",
	};
	/** One thread through its states: each `go` is a fresh read of everything the box shows. */
	async function thread() {
		let now = {
			context: contextOf([repo(CLEAN)]),
			live: true,
			links: linksOf(),
			jobs: [] as unknown[],
			commands: [] as unknown[],
		};
		const app = await show(now.context, {
			links: (() => now.links) as never,
			cron: () => ({ jobs: now.jobs }),
			commands: () => ({ commands: now.commands }),
			props: { live: true },
		});
		return {
			app,
			go: async (next: Partial<typeof now>) => {
				now = { ...now, ...next };
				await app.rerender(<Box context={now.context} live={now.live} />);
				await act(() => app.queryClient.refetchQueries());
				await settle();
				return rows(app);
			},
		};
	}

	it("rows arrive in the box's own order, and none leaves until another turn begins", async () => {
		const { app, go } = await thread();
		expect(rows(app)).toEqual(["place", "branch"]);
		expect(
			await go({
				context: contextOf([repo()]),
				links: linksOf({ subagents: [agent(1, "running")] }),
				jobs: [job],
				commands: [command],
			}),
		).toEqual([
			"place",
			"branch",
			"changes",
			"schedule",
			"subagents",
			"subagent",
			"command",
		]);
		const full = await go({
			context: contextOf([repo(CLEAN)], { pullRequests: [pr(9)] }),
			links: linksOf({ subagents: [agent(1, "completed")] }),
			jobs: [],
			commands: [],
		});
		const all = [
			"place",
			"branch",
			"changes",
			"pr",
			"schedule",
			"subagents",
			"subagent",
			"command",
		];
		expect(full).toEqual(all);
		expect(text(app, "changes")).toBe("Changes+0 −0");
		expect(text(app, "schedule")).toBe("Error rateEnded");
		expect(text(app, "command")).toBe("pnpm test --watchEnded");
		expect(await go({ live: false })).toEqual(all);
		expect(await go({ live: true })).toEqual([
			"place",
			"branch",
			"pr",
			"subagents",
		]);
	});

	it("a sub-agent keeps its line as others start and it finishes", async () => {
		const { app, go } = await thread();
		const listed = () =>
			[
				...app.container.querySelectorAll('[data-testid="details-subagent"]'),
			].map((l) => l.querySelector("[dir=auto]")?.textContent);
		await go({ links: linksOf({ subagents: [agent(1, "running")] }) });
		await go({
			links: linksOf({ subagents: [agent(1, "running"), agent(2, "running")] }),
		});
		expect(listed()).toEqual(["Agent 1", "Agent 2"]);
		await go({
			links: linksOf({
				subagents: [agent(1, "completed"), agent(2, "failed")],
			}),
		});
		expect(listed()).toEqual(["Agent 1", "Agent 2"]);
	});

	it("shows no Git step on a row, since none can run", async () => {
		const app = await show(contextOf([repo()]), {
			props: { live: true },
			running: true,
		});
		expect(row(app, "git-action")).toBeNull();
		expect(row(app, "more-git")).not.toBeNull();
	});
});

describe("a person's layout", () => {
	/** A thread with something to say in every section. */
	const EVERY = { links: linksOf({ subagents: [agent(1, "running")] }) };
	const key = (el: Element | null, k: string) =>
		act(async () => {
			el?.dispatchEvent(
				new KeyboardEvent("keydown", { key: k, bubbles: true }),
			);
		});

	it("moves a block with the arrow keys on its grip and keeps the order on the next visit", async () => {
		const app = await show(contextOf([repo()]), EVERY);
		await key(row(app, "grip-agents"), "ArrowUp");
		expect(blocks(app)).toEqual(["workspace", "agents", "code"]);
		await app.unmount();
		const again = await show(contextOf([repo()]), EVERY);
		expect(blocks(again)).toEqual(["workspace", "agents", "code"]);
	});

	it("hides a row from the list, brings it back with Undo, and keeps the list open", async () => {
		const app = await show(contextOf([repo()]), EVERY);
		await press(row(app, "choose"));
		await settle();
		const item = (name: string) =>
			[
				...document.body.querySelectorAll<HTMLElement>(
					'[role="menuitemcheckbox"], [role="menuitem"]',
				),
			].find((i) => i.textContent === name);
		const ticked = (name: string) =>
			!!item(name)?.querySelector('[aria-label="On"]');
		expect(ticked("Branch")).toBe(true);
		await press(item("Branch"));
		expect(row(app, "branch")).toBeNull();
		expect(ticked("Branch")).toBe(false);
		await press(item("Undo"));
		expect(text(app, "branch")).toContain("fix/orders");
	});

	it("ignores what this version doesn't know and shows every known row", async () => {
		applyPersonSettings({
			"pl.detailsBox": JSON.stringify({
				order: ["agents", "gone"],
				flipped: ["later"],
			}),
		});
		const app = await show(contextOf([repo()]), EVERY);
		expect(blocks(app)).toEqual(["agents", "workspace", "code"]);
		expect(text(app, "branch")).toContain("fix/orders");
	});

	it("fits the server's limit with every section moved and every row turned over", () => {
		const most = JSON.stringify({
			order: [...boxBlocks.members].reverse(),
			flipped: boxItems.members,
		});
		expect(
			PersonSettingsSchema.safeParse({ values: { "pl.detailsBox": most } })
				.success,
		).toBe(true);
	});
});
