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
} from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyPersonSettings } from "@/lib/person-settings";
import { type RenderedApp, renderWithApp } from "@/test/render";
import "../panel/details.actions";
import "./details.surface";
import { useDetailsCard } from "../panel/use-details-card";
import { SendTurn } from "../send-turn";
import { BOX_BLOCKS } from "./box-blocks";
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
	useNavigate: () => opened.navigate,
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

const opened = vi.hoisted(() => ({
	navigate: vi.fn(),
	diff: vi.fn(),
	pr: vi.fn(),
	subagent: vi.fn(),
	subagents: vi.fn(),
}));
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
			project={{ id: "p1", name: "acme/orders" }}
			agent="claude-code"
			usage={undefined}
			first={false}
			terminal={null}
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
		cron?: unknown;
		/** What this device was paired to do. */
		scopes?: string[];
		props?: Partial<DetailsBoxProps>;
		running?: boolean;
		send?: (text: string) => Promise<unknown>;
	} = {},
): Promise<RenderedApp> {
	const app = await renderWithApp(
		<SendTurn.Provider value={o.send ?? null}>
			<Box context={context} running={!!o.running} {...o.props} />
		</SendTurn.Provider>,
		{
			api: {
				"settings.person.update": {},
				"threadTree.links": o.links ?? linksOf(),
				"sources.hostImages": { enabled: true },
				"threads.pullRequests": { pullRequests: [], statusEnabled: true },
				"threads.watchPullRequest": writes("threads.watchPullRequest", {}),
				"threads.unwatchPullRequest": writes("threads.unwatchPullRequest", {}),
				"threads.cron": o.cron ?? { jobs: [] },
				"threads.updateCron": writes("threads.updateCron", {}),
				"threads.resumeScheduled": writes("threads.resumeScheduled", {
					resumed: 1,
				}),
				"operator.whoami": {
					via: "token",
					scopes: o.scopes ?? ["threads:read", "threads:operate"],
					reason: null,
				},
				"threads.deleteCron": writes("threads.deleteCron", { removed: true }),
				"settings.editors.list": { editors: [] },
				"settings.threadContext.get": { prStatus: true, editor: "system" },
			},
		},
	);
	await settle();
	return app;
}
/** What is on its way out is drawn for its fade, out of reach. */
const stays = (el: Element) => !el.closest("[inert]");
const row = (app: RenderedApp, id: string) =>
	[
		...app.container.querySelectorAll<HTMLElement>(
			`[data-testid="details-${id}"]`,
		),
	].find(stays) ?? null;
const text = (app: RenderedApp, id: string) => row(app, id)?.textContent;
/** What a screen reader hears of it. */
const heard = (el: Element | null) => {
	const copy = el?.cloneNode(true) as Element | undefined;
	for (const gone of copy?.querySelectorAll("[aria-hidden]") ?? [])
		gone.remove();
	return copy?.textContent;
};
/** The rows drawn, top to bottom. */
const rows = (app: RenderedApp) =>
	[
		...app.container.querySelectorAll<HTMLElement>(
			"[data-block] [data-testid^=details-]",
		),
	]
		.filter(stays)
		.map((r) => r.dataset.testid?.replace("details-", ""))
		.filter((id) => ROWS.has(id ?? ""));
const ROWS = new Set([
	"place",
	"branch",
	"changes",
	"pr",
	"context",
	"schedule",
	"subagent",
	"subagents-more",
]);
/** A branch pushed whole, with nothing changed in its folder. */
const CLEAN = {
	additions: 0,
	deletions: 0,
	ahead: 0,
	behind: 0,
	dirty: false,
} as const;
const blocks = (app: RenderedApp) =>
	[...app.container.querySelectorAll<HTMLElement>("[data-block]")]
		.filter(stays)
		.map((b) => b.dataset.block);
const press = (el: Element | null | undefined) =>
	act(async () => (el as HTMLElement).click());

beforeEach(() => {
	applyPersonSettings({ "pl.detailsBox": "" });
	written.length = 0;
	for (const f of Object.values(opened)) f.mockReset();
});

/** One word of a menu, wherever the page drew it. */
const items = () => [
	...document.body.querySelectorAll<HTMLElement>(
		'[role="menuitemcheckbox"], [role="menuitem"]',
	),
];
const item = (name: string) => items().find((i) => i.textContent === name);
const menuOf = async (el: Element | null) => {
	await act(async () => {
		el?.dispatchEvent(
			new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
		);
	});
	await settle();
};
const usage = (used: number) => ({
	context: { used, size: 200_000, at: "2026-11-05T11:58:00Z" },
	turns: 4,
	tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 },
	costs: [],
	unpricedTurns: 4,
});

describe("an absent fact", () => {
	it("has no row, and a section with no rows has no heading", async () => {
		const app = await show(contextOf([repo(CLEAN)]));
		expect(rows(app)).toEqual(["place", "branch"]);
		expect(blocks(app)).toEqual(["project"]);
		expect(app.container.querySelectorAll("h3")).toHaveLength(0);
	});

	it("is never claimed while a row's first read is out: the project's name stands for the box", async () => {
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
		expect(card()?.textContent).toBe("Oorders");
		await act(async () => answer({ jobs: [] }));
		await settle();
		expect(card()?.getAttribute("aria-busy")).toBeNull();
		expect(rows(app)).toEqual(["place", "changes", "branch"]);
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

describe("the project line", () => {
	it("names the project by its last word, and says No project without one", async () => {
		const app = await show(contextOf([repo()]));
		expect(text(app, "place")).toBe("Oorders");
		const none = await show(contextOf(null), { props: { project: null } });
		expect(text(none, "place")).toBe("No project");
	});

	it("draws the sign chosen for the project", async () => {
		const app = await show(contextOf([repo()]), {
			props: {
				project: {
					id: "p1",
					name: "acme/orders",
					sign: { kind: "emoji", tone: 2, emoji: "🚀" },
				},
			},
		});
		expect(text(app, "place")).toBe("🚀orders");
	});

	it("on a device that isn't the host names the computer, with no opener and no Git step", async () => {
		const app = await show({
			...contextOf([repo()]),
			machine: { hostName: "box", os: "linux", isHost: false, isOwner: false },
		} as ThreadContext);
		expect(row(app, "elsewhere")?.getAttribute("aria-label")).toBe(
			"On another computer: box · Linux",
		);
		expect(row(app, "open-folder")).toBeNull();
		expect(row(app, "open-with")).toBeNull();
		expect(row(app, "git")).toBeNull();
	});

	it("opens the project from its menu", async () => {
		const app = await show(contextOf([repo()]));
		await menuOf(row(app, "place"));
		await press(item("Open project"));
		expect(opened.navigate.mock.calls).toEqual([
			[{ to: "/projects/$id", params: { id: "p1" } }],
		]);
	});
});

describe("a repository", () => {
	it("says its branch and its changed lines, which open the diff", async () => {
		const app = await show(contextOf([repo()]));
		expect(text(app, "branch")).toBe("fix/orders");
		expect(text(app, "changes")).toBe("+49−4");
		await press(row(app, "changes"));
		expect(opened.diff).toHaveBeenCalledTimes(1);
	});

	it.each([
		["as its host knows it", repo(), "acme/orders", 1],
		[
			"as its project is, on no code host",
			repo({ gitHost: null, gitRepo: undefined }),
			"shop",
			0,
		],
	])(
		"alone is called %s, with that host's own mark",
		async (_, r, says, marks) => {
			const app = await show(
				contextOf([r], {
					kind: "project",
					project: { id: "p1", name: "acme/shop" },
					scripts: [],
				}),
			);
			expect(heard(row(app, "repo-name"))).toBe(says);
			expect(
				row(app, "repo-name")?.querySelectorAll('[data-brand="github"]'),
			).toHaveLength(marks);
		},
	);

	it("has its room while its folder is made for the first message, which a plain folder has no need of", async () => {
		const at = async (project: object, props: Partial<DetailsBoxProps>) => {
			const app = await show(
				contextOf(null, { kind: "project", project, scripts: [] }),
				{ props: { ...props, project: project as never } },
			);
			return row(app, "card")?.querySelectorAll('[data-is="making"]').length;
		};
		const git = { id: "p1", name: "acme/shop", plain: false };
		expect(await at(git, { live: true, first: true })).toBe(1);
		expect(await at({ ...git, plain: true }, { live: true, first: true })).toBe(
			0,
		);
		expect(await at(git, {})).toBe(0);
	});

	it("keeps its name when a second one arrives", async () => {
		const one = await show(contextOf([repo()]));
		const two = await show(
			contextOf([repo(), repo({ name: "web", gitRepo: "acme/web" })]),
		);
		expect(heard(row(one, "repo-name"))).toBe("acme/orders");
		expect(heard(row(two, "repo-name"))).toBe("acme/orders");
	});

	it("leaves out the side of its changes that has none", async () => {
		const app = await show(contextOf([repo({ deletions: 0 })]));
		expect(text(app, "changes")).toBe("+49");
	});

	const place = (app: RenderedApp) =>
		row(app, "branch")?.getAttribute("aria-label")?.split(". ").at(-1);
	it.each([
		["single", "Its own worktree"],
		["multi", "Its own worktree"],
		["in_place", "Your own folder"],
		["folder", "Your own folder"],
	])("in a %s place says: %s", async (layout, says) => {
		const app = await show(
			contextOf([repo()], {
				workspace: { layout, cwd: "/work/orders", kept: [], repos: [repo()] },
			}),
		);
		expect(place(app)).toBe(says);
	});

	it("with its folder removed says so, keeps the branch and offers no Git step", async () => {
		const app = await show(
			contextOf([
				repo({ missing: true, additions: null, deletions: null, dirty: false }),
			]),
		);
		expect(place(app)).toBe("The folder was removed");
		expect(text(app, "branch")).toBe("fix/orders");
		expect(row(app, "changes")).toBeNull();
		expect(row(app, "git")).toBeNull();
		expect(row(app, "open-folder")).toBeNull();
	});

	it("reads its changes again where they couldn't be read", async () => {
		const onRetry = vi.fn();
		const app = await show(
			contextOf([repo({ additions: null, deletions: null })]),
			{ props: { onRetry } },
		);
		expect(row(app, "changes")?.getAttribute("aria-label")).toBe(
			"Changes didn't load. Read again",
		);
		await press(row(app, "changes"));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("on no branch names its commit", async () => {
		const app = await show(
			contextOf([
				repo({ branch: null, detached: true, from: "main", tip: "9f3c2ab1" }),
			]),
		);
		expect(text(app, "branch")).toBe("at 9f3c2ab");
	});

	it("on no branch, with no known origin, names no branch and its commit only", async () => {
		const app = await show(
			contextOf([repo({ branch: null, detached: true, tip: "9f3c2ab1" })]),
		);
		expect(row(app, "branch")?.getAttribute("aria-label")).toBe(
			"On no branch, at 9f3c2ab. Its own worktree",
		);
	});

	it("beside others has a line with its name, and past five the rest wait behind a count", async () => {
		const many = [1, 2, 3, 4, 5, 6, 7].map((n) =>
			repo({ name: `repo-${n}`, gitRepo: `acme/repo-${n}` }),
		);
		const app = await show(contextOf(many));
		const names = () =>
			[
				...app.container.querySelectorAll('[data-testid="details-repo-name"]'),
			].map(heard);
		expect(names()).toEqual([1, 2, 3, 4, 5].map((n) => `acme/repo-${n}`));
		expect(text(app, "repos-more")).toBe("2 more");
		await press(row(app, "repos-more"));
		expect(names()).toHaveLength(7);
	});
});

describe("a pull request", () => {
	const failing = pr(8, {
		tone: "failing",
		headRef: "fix/orders",
		checks: { state: "failing", total: 3, failed: 1, pending: 0 },
		checkRuns: [
			{ name: "unit tests", state: "failing", appName: "CI" },
			{ name: "build", state: "passing", appName: "CI" },
		],
	});
	const chip = (app: RenderedApp) => row(app, "pr")?.querySelector("button");

	it("is a number in its state's colour that names the failing check, and opens from its card", async () => {
		const app = await show(
			contextOf([repo({ dirty: false })], {
				pullRequests: [failing],
				ownPrIds: ["pr-8"],
			}),
		);
		expect(chip(app)?.textContent).toBe("#8");
		expect(row(app, "pr")?.dataset.tone).toBe("danger");
		expect(chip(app)?.getAttribute("aria-label")).toBe(
			"PR #8, unit tests failed",
		);
		await press(chip(app));
		await settle();
		await press(document.querySelector('[data-testid="details-pr-open"]'));
		expect(opened.pr.mock.calls).toEqual([["pr-8"]]);
	});

	/** The words of the card a press on the chip opens: the title, then the facts. */
	const card = async (app: RenderedApp) => {
		await press(chip(app));
		await settle();
		return [
			...document.querySelectorAll(
				'[role="dialog"][aria-label^="Pull request"] [data-behaviour="text-fit"]',
			),
		].map((line) => line.textContent);
	};

	it("says its title, and under it its number, failing check and check tally", async () => {
		const app = await show(
			contextOf([repo({ dirty: false })], { pullRequests: [failing] }),
		);
		expect(await card(app)).toEqual([
			"Change 8",
			"PR #8 · unit tests failed · 2 of 3 checks passing · 1 failing",
		]);
	});

	it("that a reviewer sent back says Changes requested", async () => {
		const app = await show(
			contextOf([repo({ dirty: false })], {
				pullRequests: [
					pr(7, { tone: "attention", review: "changes_requested" }),
				],
			}),
		);
		expect(chip(app)?.getAttribute("aria-label")).toBe(
			"PR #7, Changes requested",
		);
		expect(await card(app)).toEqual(["Change 7", "PR #7 · Changes requested"]);
	});

	it("leads with the newest open one and counts the others of its repository", async () => {
		const app = await show(
			contextOf([repo()], { pullRequests: [failing, pr(9), pr(10)] }),
		);
		expect(chip(app)?.textContent).toBe("#10+2");
	});

	it("stands on its own repository's line, and on a line of its own when the thread has no folder of it", async () => {
		const app = await show(
			contextOf(
				[
					repo({ name: "api", gitRepo: "acme/api" }),
					repo({ name: "web", gitRepo: "acme/web" }),
				],
				{
					pullRequests: [
						pr(4, { repo: "acme/web" }),
						pr(5, { repo: "acme/docs" }),
					],
				},
			),
		);
		expect(
			[...app.container.querySelectorAll('[data-testid="details-repo"]')].map(
				(r) => r.querySelector('[data-testid="details-pr"]')?.textContent ?? "",
			),
		).toEqual(["", "#4"]);
		expect(heard(row(app, "repo-linked"))).toBe("acme/docs");
	});

	const watch = {
		state: "watching",
		reason: null,
		since: "2026-11-05T11:00:00Z",
		until: null,
	} as PullRequest["watch"];
	it("watched shows it, and a press stops it; not watched, the press starts it", async () => {
		const on = await show(
			contextOf([repo()], { pullRequests: [pr(9, { watch })] }),
		);
		expect(row(on, "watch")?.getAttribute("aria-pressed")).toBe("true");
		await press(row(on, "watch"));
		await settle();
		expect(written.splice(0)).toEqual([
			["threads.unwatchPullRequest", { id: "t1", prId: "pr-9" }],
		]);
		const off = await show(contextOf([repo()], { pullRequests: [pr(9)] }));
		expect(row(off, "watch")?.getAttribute("aria-pressed")).toBe("false");
		await press(row(off, "watch"));
		await settle();
		expect(written).toEqual([
			["threads.watchPullRequest", { id: "t1", prId: "pr-9" }],
		]);
	});

	it("that ended has nothing to watch", async () => {
		const app = await show(
			contextOf([repo()], {
				pullRequests: [pr(9, { state: "merged", tone: "merged", watch })],
			}),
		);
		expect(row(app, "watch")).toBeNull();
	});
});

describe("the context", () => {
	it("says how full it is, in amber near where the agent compacts and red at it, and opens Usage", async () => {
		const at = async (used: number) => {
			const app = await show(contextOf([repo()], { usage: usage(used) }), {
				props: { autoAt: 83 },
			});
			return [text(app, "context"), row(app, "context")?.dataset.is];
		};
		expect(await at(48_000)).toEqual(["Context24%", "normal"]);
		expect(await at(150_000)).toEqual(["Context75%", "warn"]);
		expect(await at(190_000)).toEqual(["Context95%", "danger"]);
		const app = await show(contextOf([repo()], { usage: usage(48_000) }));
		expect(row(app, "context")?.getAttribute("href")).toBe("/settings");
	});

	const at = (app: RenderedApp) => row(app, "context")?.dataset.is;
	const next = async (
		app: RenderedApp,
		props: Partial<DetailsBoxProps>,
		used?: number,
	) => {
		await app.rerender(
			<SendTurn.Provider value={null}>
				<Box
					context={contextOf([repo()], used ? { usage: usage(used) } : {})}
					{...props}
				/>
			</SendTurn.Provider>,
		);
		await settle();
	};

	it("has its place from the first turn on, before any number, and leaves it when the turn ends with none", async () => {
		const app = await show(contextOf([repo()]), {
			props: { live: true, first: true },
		});
		expect(at(app)).toBe("loading");
		await next(app, { live: true, first: true }, 48_000);
		expect(at(app)).toBe("normal");
		const never = await show(contextOf([repo()]), {
			props: { live: true, first: true },
		});
		expect(at(never)).toBe("loading");
		await next(never, { live: false, first: false });
		expect(at(never)).toBeUndefined();
	});

	it.each([
		["that never reports one", "cursor"],
		["a person added, of which nothing is known", "local"],
	])("is not there in the first turn of an agent %s", async (_, agent) => {
		const app = await show(contextOf([repo()]), {
			props: { live: true, first: true, agent },
		});
		expect(at(app)).toBeUndefined();
	});

	it("whose first number comes during a later turn waits for the next message", async () => {
		const app = await show(contextOf([repo()]), { props: { live: true } });
		await next(app, { live: true }, 48_000);
		expect(at(app)).toBeUndefined();
		await next(app, { live: false }, 48_000);
		expect(at(app)).toBeUndefined();
		await next(app, { live: true }, 48_000);
		expect(at(app)).toBe("normal");
	});
});

it("says a long branch name whole to a screen reader, with whose folder it is", async () => {
	const name = "fix/orders-payments-retry-with-backoff";
	const app = await show(contextOf([repo({ branch: name })]));
	expect(text(app, "branch")).toBe(name);
	expect(row(app, "branch")?.getAttribute("aria-label")).toBe(
		`${name}. Its own worktree`,
	);
	expect(
		[...(row(app, "branch")?.children ?? [])].map((c) =>
			c.getAttribute("aria-hidden"),
		),
	).toEqual(["true", "true"]);
});

describe("sub-agents", () => {
	const listed = (app: RenderedApp) =>
		[...app.container.querySelectorAll<HTMLElement>("[data-subagent]")].map(
			(l) => [l.querySelector("[dir=auto]")?.textContent, l.dataset.subagent],
		);

	it("stand oldest first, each with its state, and open on a press", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: [
					agent(3, "failed"),
					agent(1, "completed"),
					agent(2, "running"),
				],
			}),
		});
		expect(listed(app)).toEqual([
			["Agent 1", "completed"],
			["Agent 2", "running"],
			["Agent 3", "failed"],
		]);
		await press(
			app.container.querySelector(
				'[data-subagent="failed"] [data-testid="details-subagent"]',
			),
		);
		expect(opened.subagent.mock.calls).toEqual([["s3"]]);
	});

	it("that ended leave at the person's next message; one still running stays", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: [
					agent(1, "completed"),
					agent(2, "running"),
					agent(3, "failed"),
				],
			}),
			props: { lastMessageAt: "2026-11-05T11:55:00Z" },
		});
		expect(listed(app)).toEqual([["Agent 2", "running"]]);
	});

	it("that failed can be handed back to the agent from the menu, and no other can", async () => {
		const sent: string[] = [];
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: [agent(1, "completed"), agent(2, "failed")],
			}),
			send: async (text) => sent.push(text),
		});
		const of = (state: string) =>
			app.container.querySelector(
				`[data-subagent="${state}"] [data-testid="details-subagent"]`,
			);
		await menuOf(of("completed"));
		expect(items().map((i) => i.textContent)).toEqual(["Open", "Copy title"]);
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		await settle();
		expect(items()).toHaveLength(0);
		await menuOf(of("failed"));
		await press(item("Ask the agent to retry"));
		expect(sent).toEqual([
			'The sub-agent "Agent 2" failed. Find out why and try it again.',
		]);
	});

	it("have no section while the panel lists them", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({ subagents: [agent(2, "running")] }),
			props: { subagentsListed: true },
		});
		expect(blocks(app)).toEqual(["project"]);
	});

	it("take seven rows at most, the rest behind a count that shows a failure and opens them all", async () => {
		const app = await show(contextOf([repo()]), {
			links: linksOf({
				subagents: Array.from({ length: 20 }, (_, i) =>
					agent(i + 1, i === 19 ? "failed" : "running"),
				),
			}),
		});
		expect(listed(app)).toHaveLength(6);
		expect(row(app, "subagents-more")?.getAttribute("aria-label")).toBe(
			"14 more sub-agents",
		);
		expect(
			row(app, "subagents-more")?.querySelectorAll('[data-status="failed"]'),
		).toHaveLength(1);
		await press(row(app, "subagents-more"));
		expect(opened.subagents).toHaveBeenCalledTimes(1);
	});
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

it("says a linked cron schedule's repeat in words", async () => {
	const app = await show(
		contextOf([repo()], {
			kind: "schedule",
			schedule: {
				id: "sch-1",
				name: "Morning check",
				recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
				nextRunAt: null,
				lastRuns: [],
			},
		}),
	);
	await settle();
	expect(text(app, "schedule")).toBe(
		"Morning check· At 09:00 AM, Monday through Fridayno next run",
	);
});

it("says when a timer runs next, or that no run is planned", async () => {
	const timer = {
		schedule: "*/30 * * * *",
		recurrence: { type: "cron", expr: "*/30 * * * *", timezone: "UTC" },
		missedPolicy: "run_once",
		prompt: "Read the error rate",
		recurring: true,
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
				{ ...timer, id: "j1", name: "Error rate" },
				{
					...timer,
					id: "j2",
					name: "Queue depth",
					next: "2099-11-05T09:00:00Z",
				},
			],
		},
	});
	const lines = [
		...app.container.querySelectorAll('[data-testid="details-schedule"]'),
	].map((l) => l.textContent);
	expect(lines).toHaveLength(2);
	expect(lines[0]).toMatch(/^Error rateno next run$/);
	expect(lines[1]).toMatch(/^Queue depthnext .*Nov/);
});

describe("a timed job on the thread", () => {
	const job = (p: Record<string, unknown> = {}) => ({
		id: "j1",
		name: "Error rate",
		schedule: "*/30 * * * *",
		recurrence: { type: "cron", expr: "*/30 * * * *", timezone: "UTC" },
		missedPolicy: "run_once",
		prompt: "Read the error rate and say if it rose",
		recurring: true,
		next: "2099-11-05T09:00:00Z",
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-11-04T09:00:00Z",
		...p,
	});
	it.each([
		[
			"the person paused says so and comes back alone",
			"paused",
			"Resume Error rate",
			["threads.updateCron", { id: "t1", jobId: "j1", paused: false }],
		],
		[
			"a Stop holds says so and comes back with all it paused",
			"stopped",
			"Resume the schedules the stop paused on this thread",
			["threads.resumeScheduled", { id: "t1" }],
		],
	])("that %s", async (_case, paused, hint, sent) => {
		const app = await show(contextOf([repo()]), {
			cron: { jobs: [job({ paused, next: null })] },
		});
		expect(text(app, "schedule")).toBe("Error ratePaused");
		expect(row(app, "schedule")?.dataset.is).toBe("paused");
		expect(text(app, "job-resume")).toBe("Resume");
		expect(row(app, "job-resume")?.getAttribute("aria-label")).toBe(hint);
		await press(row(app, "job-resume"));
		await settle();
		expect(written).toEqual([sent]);
	});

	it("that is paused offers no Resume to a device that may only view", async () => {
		const app = await show(contextOf([repo()]), {
			cron: { jobs: [job({ paused: "paused", next: null })] },
			scopes: ["threads:read"],
		});
		expect(text(app, "schedule")).toBe("Error ratePaused");
		expect(row(app, "job-resume")).toBeNull();
	});

	it("that is not paused offers no Resume", async () => {
		const app = await show(contextOf([repo()]), { cron: { jobs: [job()] } });
		expect(text(app, "schedule")).toMatch(/^Error ratenext /);
		expect(row(app, "job-resume")).toBeNull();
	});

	it("opened, says what it tells the agent, and is deleted only once confirmed", async () => {
		const app = await show(contextOf([repo()]), { cron: { jobs: [job()] } });
		expect(row(app, "job-more")).toBeNull();
		await press(row(app, "schedule"));
		expect(
			[...(row(app, "job-more")?.querySelectorAll("p") ?? [])].map(
				(p) => p.textContent,
			),
		).toEqual(["Every 30 minutes", "Read the error rate and say if it rose"]);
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
	expect(blocks(app)).toEqual(["project"]);
	expect(app.container.textContent).not.toContain("Check the cache path");
	await menuOf(app.container.querySelector("[data-block]"));
	const names = items().map((i) => i.textContent);
	expect(names).toContain("Sub-agents");
	expect(names).not.toContain("Threads started");
});

describe("while a turn runs", () => {
	const job = {
		id: "j1",
		name: "Error rate",
		schedule: "*/30 * * * *",
		recurrence: { type: "cron", expr: "*/30 * * * *", timezone: "UTC" },
		missedPolicy: "run_once",
		prompt: "Read the error rate",
		recurring: true,
		next: "2099-11-05T09:00:00Z",
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-11-04T09:00:00Z",
	};
	/** One thread through its states: each `go` is a fresh read of everything the box shows. */
	async function thread() {
		let now = {
			context: contextOf([repo(CLEAN)]),
			live: true,
			links: linksOf(),
			jobs: [] as unknown[],
		};
		const app = await show(now.context, {
			links: (() => now.links) as never,
			cron: () => ({ jobs: now.jobs }),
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
			}),
		).toEqual(["place", "changes", "branch", "schedule", "subagent"]);
		const full = await go({
			context: contextOf([repo(CLEAN)], { pullRequests: [pr(9)] }),
			links: linksOf({ subagents: [agent(1, "completed")] }),
			jobs: [],
		});
		const all = ["place", "branch", "pr", "schedule", "subagent"];
		expect(full).toEqual(all);
		expect(text(app, "schedule")).toBe("Error rateEnded");
		expect(await go({ live: false })).toEqual(all);
		expect(await go({ live: true })).toEqual([
			"place",
			"branch",
			"pr",
			"subagent",
		]);
	});

	it("the Git button names no step, since none can run, and its menu stays", async () => {
		const app = await show(contextOf([repo()]), {
			props: { live: true },
			running: true,
		});
		expect(text(app, "git")).toBe("Git");
	});
});

describe("a person's layout", () => {
	/** A thread with something to say in every section that moves. */
	const EVERY = {
		links: linksOf({ subagents: [agent(1, "running")] }),
		cron: {
			jobs: [
				{
					id: "j1",
					name: "Error rate",
					schedule: "*/30 * * * *",
					recurrence: { type: "cron", expr: "*/30 * * * *", timezone: "UTC" },
					missedPolicy: "run_once",
					prompt: "Read the error rate",
					recurring: true,
					next: "2099-11-05T09:00:00Z",
					expires: null,
					pending: false,
					lastFiredAt: null,
					skipped: 0,
					createdAt: "2026-11-04T09:00:00Z",
				},
			],
		},
	};
	const full = () => contextOf([repo()], { usage: usage(48_000) });
	const section = (app: RenderedApp, id: string) =>
		app.container.querySelector(`[data-block="${id}"]`);

	it("moves a section from its menu and keeps the order on the next visit", async () => {
		const app = await show(full(), EVERY);
		expect(blocks(app)).toEqual([
			"project",
			"context",
			"schedules",
			"subagents",
		]);
		await menuOf(section(app, "schedules"));
		await press(item("Move up"));
		const moved = ["project", "schedules", "context", "subagents"];
		expect(blocks(app)).toEqual(moved);
		await app.unmount();
		expect(blocks(await show(full(), EVERY))).toEqual(moved);
	});

	it("keeps Sub-agents last, so a new one pushes nothing", async () => {
		const app = await show(full(), EVERY);
		await menuOf(section(app, "subagents"));
		const up = items().find((i) => i.textContent?.startsWith("Move up"));
		expect(up?.hasAttribute("data-disabled")).toBe(true);
	});

	it("hides a section, keeps the menu open, and Reset brings it back", async () => {
		const app = await show(full(), EVERY);
		await menuOf(section(app, "schedules"));
		await press(item("Context"));
		expect(blocks(app)).toEqual(["project", "schedules", "subagents"]);
		await press(item("Reset to default"));
		expect(blocks(app)).toEqual([
			"project",
			"context",
			"schedules",
			"subagents",
		]);
	});

	it("with every section hidden offers to choose what shows", async () => {
		applyPersonSettings({
			"pl.detailsBox": JSON.stringify({
				order: [],
				hidden: BOX_BLOCKS,
			}),
		});
		const app = await show(full(), EVERY);
		expect(blocks(app)).toEqual([]);
		expect(text(app, "choose")).toBe("Choose what shows");
	});

	it("ignores what this version doesn't know and shows every known section", async () => {
		applyPersonSettings({
			"pl.detailsBox": JSON.stringify({
				order: ["agents", "context", "gone"],
				flipped: ["later"],
				hidden: ["later"],
			}),
		});
		const app = await show(full(), EVERY);
		expect(blocks(app)).toEqual([
			"context",
			"project",
			"schedules",
			"subagents",
		]);
	});

	it("fits the server's limit with every section moved and hidden", () => {
		const most = JSON.stringify({
			order: [...BOX_BLOCKS].reverse(),
			hidden: BOX_BLOCKS,
		});
		expect(
			PersonSettingsSchema.safeParse({ values: { "pl.detailsBox": most } })
				.success,
		).toBe(true);
	});
});
