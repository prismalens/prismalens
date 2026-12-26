// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAction } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { waitForUi } from "@/test/wait-for-ui";
import { AskActionCard } from "./AskActionCard";
import "@/components/thread/composer/decided.actions";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		search,
		children,
		...rest
	}: {
		to: string;
		params: { id: string };
		search: Record<string, string>;
		children: ReactNode;
	}) => (
		<a
			href={`${to.replace("$id", params.id)}?${new URLSearchParams(search)}`}
			{...rest}
		>
			{children}
		</a>
	),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

const all = (id: string) => [
	...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const q = (id: string) => all(id)[0] ?? null;

/** `action` is a partial fixture in places, so its shape is not checked here. */
async function draw(action: unknown, over: object = {}) {
	await act(async () =>
		root.render(
			<TooltipProvider>
				<AskActionCard
					action={action as AskAction}
					threadId="t1"
					wide={70}
					busy={false}
					keys={{ approve: "Y", decline: "N" }}
					onApprove={() => {}}
					onDecline={() => {}}
					testIds={{ approve: "yes", decline: "no" }}
					{...over}
				/>
			</TooltipProvider>,
		),
	);
}

/** Presses a fact and reads its popover, row by row, as `label|value`. */
async function opened(id: string, at = 0) {
	await act(async () => all(id)[at]?.click());
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	await waitForUi(() => expect(q("fact-card")).not.toBeNull());
	const rows = [
		...document.querySelectorAll(
			'[data-testid="fact-card"] > div[data-testid]',
		),
	].filter((r) => r.getAttribute("data-testid") !== "details-actions");
	const actions = q("details-actions");
	return {
		rows: rows.map((r) =>
			[...r.children]
				.slice(1)
				.map((c) => c.textContent)
				.join("|"),
		),
		actions: [...(actions?.querySelectorAll("a,button") ?? [])].map((a) =>
			[a.textContent, a.getAttribute("href")].filter(Boolean).join(" "),
		),
	};
}

const PR = {
	host: "github",
	repository: "acme/shop",
	repositoryUrl: "https://github.com/acme/shop",
	number: 7,
	url: "https://github.com/acme/shop/pull/7",
	title: "Round cart totals per line",
	head: "fix/cart-totals",
	base: "main",
	commits: 4,
	changes: {
		total: 3,
		additions: 42,
		deletions: 8,
		files: [
			{ path: "src/cart.ts", additions: 30, deletions: 6 },
			{ path: "src/totals.ts", additions: 8, deletions: 2 },
			{ path: "src/totals.test.ts", additions: 4, deletions: 0 },
		],
	},
} as const;
const { number: _number, url: _url, ...WORK } = PR;
const GREEN = { total: 12, failed: 0, running: 0, passed: 12, failing: [] };
const merge = (over: object = {}) => ({
	kind: "merge",
	method: "squash",
	...PR,
	checks: GREEN,
	...over,
});

describe("AskActionCard", () => {
	it("draws a merge: its title, number with passed checks, commits into one, lines and the button's own words", async () => {
		await draw(merge());
		expect(q("ask-action-title")?.textContent).toBe(
			"Round cart totals per line",
		);
		expect(q("ask-action-request")?.textContent).toBe("#712");
		expect(q("ask-action-request")?.getAttribute("aria-label")).toBe(
			"PR #7, checks passed",
		);
		expect(q("ask-action-request")?.className).toContain("text-ok");
		expect(q("ask-action-head")?.textContent).toBe("fix/cart-totals");
		expect(q("ask-action-flow")?.querySelector(".sr-only")?.textContent).toBe(
			"4 commits become 1",
		);
		expect(q("ask-action-base")?.textContent).toBe("main");
		expect(q("ask-action-changes")?.textContent).toBe("+42−8");
		expect(q("yes")?.textContent).toBe("Squash and merge Y");
		expect(q("yes")?.dataset.variant).toBe("primary");
		expect(q("no")?.textContent).toBe("Decline N");
	});

	it("opens the number to its state, checks, reviewers and files, with the way to the host and its link", async () => {
		await draw(
			merge({
				reviews: [
					{ login: "ana", state: "approved" },
					{ login: "bo", state: "requested" },
				],
			}),
		);
		expect(await opened("ask-action-request")).toEqual({
			rows: [
				"Open",
				"Checks|12 of 12",
				"Reviewed by|ana",
				"Waits for|bo",
				"3 files|+42−8",
			],
			actions: [
				"Open on GitHub https://github.com/acme/shop/pull/7",
				"Copy link",
			],
		});
	});

	it("opens each branch and the lines to what stands behind them", async () => {
		await draw(merge());
		expect(await opened("ask-action-head")).toEqual({
			rows: ["fix/cart-totals", "4 commits"],
			actions: ["Copy name"],
		});
		await draw(merge());
		await act(async () => q("ask-action-head")?.click());
		expect(await opened("ask-action-base")).toEqual({
			rows: ["main", "acme/shop"],
			actions: ["Open on GitHub https://github.com/acme/shop"],
		});
		await act(async () => q("ask-action-base")?.click());
		expect(await opened("ask-action-changes")).toEqual({
			rows: ["cart.ts|+30−6", "totals.ts|+8−2", "totals.test.ts|+4−0"],
			actions: ["View changes /threads/t1?panel=changes"],
		});
	});

	it("names the failed checks and draws merging past them as a danger", async () => {
		await draw(
			merge({
				checks: {
					total: 12,
					failed: 2,
					running: 0,
					passed: 10,
					failing: ["build", "unit tests"],
				},
			}),
		);
		expect(q("ask-action-request")?.textContent).toBe("#72");
		expect(q("ask-action-request")?.className).toContain("text-danger");
		expect(q("yes")?.dataset.variant).toBe("danger");
		expect((await opened("ask-action-request")).rows).toEqual([
			"Open",
			"build|Failed",
			"unit tests|Failed",
			"Other checks|10 passed",
			"3 files|+42−8",
		]);
	});

	it("shows how many checks finished while they run, in the host's own words", async () => {
		await draw(
			merge({
				kind: "auto_merge_on",
				host: "gitlab",
				checks: { total: 12, failed: 0, running: 3, failing: [] },
			}),
		);
		expect(q("ask-action-request")?.textContent).toBe("!79/12");
		expect(q("ask-action-request")?.getAttribute("aria-label")).toBe(
			"MR !7, jobs running, 9 of 12 done",
		);
		expect(q("yes")?.textContent).toBe("Squash and merge when ready Y");
		const pop = await opened("ask-action-request");
		expect(pop.rows).toEqual(["Open", "Jobs|9 of 12", "3 files|+42−8"]);
		expect(pop.actions[0]).toBe(
			"Open on GitLab https://github.com/acme/shop/pull/7",
		);
	});

	it("draws no fact the host left out, and tells no checks from checks not read", async () => {
		const bare = { ...merge({ checks: undefined }) } as Record<string, unknown>;
		for (const k of ["title", "head", "commits", "changes", "repositoryUrl"])
			delete bare[k];
		await draw(bare);
		expect(q("ask-action-title")?.textContent).toBe("Merge PR #7");
		expect(q("ask-action-request")?.textContent).toBe("#7");
		expect(q("ask-action-head")).toBeNull();
		expect(q("ask-action-flow")?.textContent).toBe("");
		expect(q("ask-action-changes")).toBeNull();
		expect((await opened("ask-action-request")).rows).toEqual(["Open"]);
		await act(async () => q("ask-action-request")?.click());
		await draw(
			merge({
				checks: { total: 0, failed: 0, running: 0, failing: [] },
				changes: undefined,
			}),
		);
		expect((await opened("ask-action-request")).rows).toEqual([
			"Open",
			"No checks",
		]);
	});

	it("draws opening a request from the branch it comes from, with no number yet", async () => {
		await draw({ kind: "open_pr", ...WORK });
		expect(q("ask-action-request")).toBeNull();
		expect(q("ask-action-head")?.textContent).toBe("fix/cart-totals");
		expect(q("ask-action-base")?.textContent).toBe("main");
		expect(q("yes")?.textContent).toBe("Open PR Y");
	});

	it("copies a branch's name and says so on its button", async () => {
		const write = vi
			.spyOn(navigator.clipboard, "writeText")
			.mockResolvedValue(undefined);
		await draw(merge());
		await opened("ask-action-head");
		const copy = q("details-actions")?.querySelector("button");
		await act(async () => copy?.click());
		await vi.waitFor(() => expect(copy?.textContent).toBe("Copied"));
		expect(write.mock.calls).toEqual([["fix/cart-totals"]]);
	});

	it("draws a push to another branch with the branch it lands on", async () => {
		await draw({ kind: "push", ...WORK });
		expect(q("ask-action-head")?.textContent).toBe("fix/cart-totals");
		expect(q("ask-action-base")?.textContent).toBe("main");
	});

	it("draws a push on its own branch, into no other", async () => {
		await draw({ kind: "push", ...WORK, base: undefined });
		expect(q("ask-action-title")?.textContent).toBe("Push 4 commits");
		expect(q("ask-action-head")?.textContent).toBe("fix/cart-totals");
		expect(q("ask-action-base")).toBeNull();
		expect(q("yes")?.textContent).toBe("Push Y");
	});

	it("keeps why it asked and the agent's exact input behind the action's mark", async () => {
		const input = '{"number":7,"method":"squash"}';
		await draw(
			{ kind: "merge", ...PR, method: "squash" },
			{ why: "Asked because this thread runs in Ask always.", input },
		);
		expect(q("ask-action")?.textContent).not.toContain(input);
		expect(q("ask-action-why")?.getAttribute("aria-label")).toBe(
			"Asked because this thread runs in Ask always.",
		);
		await opened("ask-action-why");
		expect(q("details-why")?.textContent).toBe(
			"Asked because this thread runs in Ask always.",
		);
		expect(q("ask-action-input")?.textContent).toBe(input);
	});

	it("says only why when the ask kept no input", async () => {
		await draw({ kind: "push", ...WORK }, { why: "Asked by rule." });
		await opened("ask-action-why");
		expect(q("details-why")?.textContent).toBe("Asked by rule.");
		expect(q("ask-action-input")).toBeNull();
	});

	it("marks a draft as one when it would be made ready", async () => {
		await draw({ kind: "mark_ready", ...PR });
		expect(q("yes")?.textContent).toBe("Mark ready Y");
		expect((await opened("ask-action-request")).rows).toEqual([
			"Draft",
			"3 files|+42−8",
		]);
	});

	it("names the few files an undo takes back, and counts them past three", async () => {
		const files = PR.changes.files.slice(0, 2);
		await draw({
			kind: "undo_turn",
			turn: 3,
			changes: { total: 2, files: [...files] },
		});
		expect(q("ask-action-title")?.textContent).toBe("Turn 3");
		expect(all("ask-action-file").map((f) => f.textContent)).toEqual([
			"cart.ts+30−6",
			"totals.ts+8−2",
		]);
		expect(q("yes")?.textContent).toBe("Undo 2 files Y");
		expect((await opened("ask-action-file")).rows).toEqual([
			"src/cart.ts",
			"Changed in turn 3",
		]);
		await draw({
			kind: "undo_turn",
			turn: 3,
			changes: {
				total: 60,
				additions: 90,
				deletions: 5,
				files: [...PR.changes.files],
			},
		});
		expect(all("ask-action-file")).toEqual([]);
		expect(q("ask-action-changes")?.textContent).toBe("+90−5");
		expect(q("yes")?.textContent).toBe("Undo 60 files Y");
		expect((await opened("ask-action-changes")).rows.slice(-2)).toEqual([
			"57 more files",
			"Changed in turn 3",
		]);
	});

	it("names the few files a commit takes in with their lines, and counts them past three", async () => {
		await draw({
			kind: "commit",
			host: "github",
			repository: "acme/shop",
			message: "Round cart totals",
			head: "fix/cart-totals",
			changes: { total: 2, files: PR.changes.files.slice(0, 2) },
		});
		expect(all("ask-action-file").map((f) => f.textContent)).toEqual([
			"cart.ts+30−6",
			"totals.ts+8−2",
		]);
		await draw({
			kind: "commit",
			host: "github",
			repository: "acme/shop",
			message: "Round cart totals",
			changes: {
				total: 12,
				additions: 90,
				deletions: 5,
				files: [...PR.changes.files],
			},
		});
		expect(all("ask-action-file")).toEqual([]);
		expect(q("ask-action-changes")?.textContent).toBe("12 files+90−5");
	});

	it("opens an undo's own turn in Changes, from a file and from the count", async () => {
		const undo = (total: number) => ({
			kind: "undo_turn",
			turn: 3,
			seq: 41,
			changes: {
				total,
				additions: 1,
				deletions: 0,
				files: [...PR.changes.files],
			},
		});
		const own = ["View changes /threads/t1?panel=changes&scope=turn&turn=41"];
		await draw(undo(3));
		expect((await opened("ask-action-file")).actions).toEqual(own);
		await draw(undo(60));
		expect((await opened("ask-action-changes")).actions).toEqual(own);
	});

	it("opens the files it holds past the first eight from their count", async () => {
		const files = Array.from({ length: 10 }, (_, i) => ({
			path: `src/f${i}.ts`,
			additions: 1,
			deletions: 0,
		}));
		await draw(
			merge({ changes: { total: 12, additions: 12, deletions: 0, files } }),
		);
		await opened("ask-action-changes");
		const names = () =>
			all("fact-card")
				.flatMap((c) => [...c.querySelectorAll("[data-testid^=details-file]")])
				.map((r) => r.children[1]?.textContent);
		const eight = files.slice(0, 8).map((f) => f.path.slice(4));
		expect(names()).toEqual([...eight, "4 more files"]);
		await act(async () => q("details-files-more")?.click());
		expect(names()).toEqual([...eight, "f8.ts", "f9.ts", "2 more files"]);
		expect(q("details-files-more")?.tagName).toBe("DIV");
	});

	it("keeps a count of zero, dimmed, and leaves out one the host never gave", async () => {
		await draw(merge({ changes: { ...PR.changes, deletions: 0 } }));
		const lines = () =>
			[...(q("ask-action-changes")?.querySelectorAll("span > span") ?? [])].map(
				(s) => [s.textContent, s.className],
			);
		expect(lines()).toEqual([
			["+42", "text-ok"],
			["−0", "text-text-3"],
		]);
		await draw(merge({ changes: { ...PR.changes, deletions: undefined } }));
		expect(lines()).toEqual([["+42", "text-ok"]]);
	});

	it.each([
		["all passed", { passed: 12 }, "checks passed", "12 of 12", "text-ok"],
		[
			"some skipped",
			{ passed: 9 },
			"9 of 12 checks passed",
			"9 of 12",
			"text-ok",
		],
		[
			"all skipped",
			{ passed: 0 },
			"no checks failed",
			"None failed",
			"text-text-2",
		],
		[
			"passes unknown",
			{ passed: undefined },
			"no checks failed",
			"None failed",
			"text-text-2",
		],
	])(
		"says of finished checks only what is known: %s",
		async (_name, over, says, value, tone) => {
			await draw(merge({ checks: { ...GREEN, ...over }, changes: undefined }));
			const ref = q("ask-action-request");
			expect(ref?.getAttribute("aria-label")).toBe(`PR #7, ${says}`);
			expect(ref?.classList.contains(tone)).toBe(true);
			expect((await opened("ask-action-request")).rows).toEqual([
				"Open",
				`Checks|${value}`,
			]);
		},
	);

	it("folds a long title behind Show all, on a phone or where the card is narrow, and draws a short one plain", async () => {
		const title = "Round cart totals per line ".repeat(8).trim();
		await draw(merge({ title }));
		expect(q("ask-fold")?.getAttribute("data-open")).toBe("false");
		expect(q("ask-fold")?.getAttribute("data-folds")).toBe("phone");
		expect(q("ask-action-title")?.textContent).toBe(title);
		const toggle = q("ask-fold")?.querySelector("button");
		expect(toggle?.textContent).toBe("Show all");
		await act(async () => toggle?.click());
		expect(q("ask-fold")?.getAttribute("data-open")).toBe("true");
		await draw(merge({ title }), { wide: 26 });
		expect(q("ask-fold")?.getAttribute("data-folds")).toBe("all");
		await draw(merge());
		expect(q("ask-fold")).toBeNull();
	});

	it("answers through its buttons, and takes no press while busy", async () => {
		const onApprove = vi.fn();
		const onDecline = vi.fn();
		await draw(merge(), { onApprove, onDecline });
		await act(async () => q("yes")?.click());
		expect(onApprove).toHaveBeenCalledTimes(1);
		await act(async () => q("no")?.click());
		expect(onDecline).toHaveBeenCalledTimes(1);
		await draw(merge(), { onApprove, onDecline, busy: true });
		expect((q("yes") as HTMLButtonElement).disabled).toBe(true);
		expect((q("no") as HTMLButtonElement).disabled).toBe(true);
	});
});
