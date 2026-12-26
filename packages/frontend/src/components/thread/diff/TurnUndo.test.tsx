// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	RevertChangesResult,
	WorktreeChanges,
} from "@prismalens/contracts";
import { act, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import { feedbackScreen } from "@/test/feedback-screen";
import { renderWithApp } from "@/test/render";
import { TurnUndo } from "./TurnUndo";

type Shown = {
	title: string;
	description?: string;
	variant?: string;
	action?: ReactElement<{ altText: string }>;
};
const shown = vi.hoisted(() => [] as Shown[]);

const SHA = "a".repeat(40);
const changes: WorktreeChanges = {
	repos: [
		{
			state: "ok",
			repo: "repo",
			base: SHA,
			branch: null,
			files: [
				{ path: "a.txt", status: "modified", additions: 1, deletions: 1 },
				{ path: "f.txt", status: "modified", additions: 1, deletions: 1 },
			],
			additions: 2,
			deletions: 2,
			patch: null,
			omitted: "per-file",
			truncated: false,
			scoped: {
				scope: "turn",
				from: SHA,
				to: SHA,
				turn: 4,
				live: false,
				states: {},
				outside: [],
				skipped: [],
				turns: [{ seq: 4, ended: true }],
				revert: null,
				interrupted: [],
			},
		},
	],
};

const undoTurn = async (answer: RevertChangesResult) => {
	const app = await renderWithApp(<TurnUndo runId="run-1" turnId={4} />, {
		api: {
			"investigations.getChanges": changes,
			"investigations.revertChanges": answer,
		},
	});
	await vi.waitFor(() =>
		expect(
			app.container.querySelector('[data-testid="turn-undo"]'),
		).not.toBeNull(),
	);
	await act(async () =>
		app.container
			.querySelector<HTMLButtonElement>('[data-testid="turn-undo"]')
			?.click(),
	);
	await vi.waitFor(() => expect(shown).toHaveLength(1));
	return shown[0] as Shown;
};

beforeEach(() => {
	shown.length = 0;
});

beforeEach(() =>
	sendFeedbackTo(({ onOpenChange: _, ...t }) => {
		shown.push(t as Shown);
		return { id: "t", dismiss: () => {}, update: () => {} };
	}),
);

describe("TurnUndo's answer (#1193)", () => {
	it("an undo that wrote nothing says the turn was not undone, names each kept path with its reason, and offers no Redo", async () => {
		const t = await undoTurn({
			state: "done",
			revertId: "r1",
			paths: [],
			kept: [{ path: "f.txt", why: "filtered" }],
		});

		expect(t).toEqual({
			title: "Turn not undone",
			description:
				"Left as you saved them: f.txt (its git attributes run a filter).",
			variant: "destructive",
			duration: Number.POSITIVE_INFINITY,
		});
	});

	it("an undo that wrote some files says how many, names the kept ones, and offers Redo", async () => {
		const t = await undoTurn({
			state: "done",
			revertId: "r1",
			paths: ["a.txt"],
			kept: [{ path: "f.txt", why: "changed-while-rewinding" }],
		});

		expect({ ...t, action: t.action?.props.altText }).toEqual({
			title: "Undid the turn's 1 file",
			description:
				"Left as you saved them: f.txt (it changed while being written).",
			action: "Redo the turn's changes",
		});
	});

	it("an answer from a server that sends no kept list reads as none kept", async () => {
		const t = await undoTurn({
			state: "done",
			revertId: "r1",
			paths: ["a.txt"],
		} as RevertChangesResult);

		expect({ ...t, action: t.action?.props.altText }).toEqual({
			title: "Undid the turn's 1 file",
			action: "Redo the turn's changes",
		});
	});
});

it.each([
	{ after: "no answer", first: null, said: "Turn not undone: Offline." },
	{
		after: "a refusal",
		first: { state: "refused", reason: "unavailable", paths: [] },
		said: "Turn not undone: The worktree is not available.",
	},
])(
	"an undo that failed with $after leaves no failure behind once a retry writes the files",
	async ({ first, said }) => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const screen = feedbackScreen();
		let calls = 0;
		const app = await renderWithApp(<TurnUndo runId="run-1" turnId={4} />, {
			api: {
				"investigations.getChanges": changes,
				"investigations.revertChanges": () => {
					calls += 1;
					if (calls > 1)
						return { state: "done", revertId: "r1", paths: ["a.txt"] };
					if (!first) throw new Error("Offline.");
					return first;
				},
			},
		});
		const press = () =>
			act(async () =>
				app.container
					.querySelector<HTMLButtonElement>('[data-testid="turn-undo"]')
					?.click(),
			);
		await vi.waitFor(() =>
			expect(
				app.container.querySelector('[data-testid="turn-undo"]'),
			).not.toBeNull(),
		);
		await press();
		await vi.waitFor(() => expect(screen.shown()).toBe(said));
		await press();
		await vi.waitFor(() =>
			expect(screen.shown()).toBe("Undid the turn's 1 file"),
		);
		expect(screen.standing()).toBeNull();
	},
);

describe("TurnUndo with no end snapshot", () => {
	it("says the end of the turn was not saved and offers no undo", async () => {
		const app = await renderWithApp(<TurnUndo runId="run-1" turnId={4} />, {
			api: {
				"investigations.getChanges": {
					repos: [
						{ state: "unavailable", repo: "repo", reason: "no-snapshot" },
					],
				} satisfies WorktreeChanges,
			},
		});
		await vi.waitFor(() =>
			expect(app.container.textContent).toContain(
				"Can't undo: the end of this turn was not saved",
			),
		);
		expect(app.container.querySelector("button")).toBeNull();
	});

	it("with Alpha selected, says the end was not saved when only Beta's snapshot is missing", async () => {
		const [ok] = changes.repos;
		const app = await renderWithApp(
			<TurnUndo runId="run-1" turnId={4} repo="alpha" />,
			{
				api: {
					"investigations.getChanges": {
						repos: [
							{ ...ok, repo: "alpha" },
							{ state: "unavailable", repo: "beta", reason: "no-snapshot" },
						],
					} as WorktreeChanges,
				},
			},
		);
		await vi.waitFor(() =>
			expect(app.container.textContent).toContain(
				"Can't undo: the end of this turn was not saved",
			),
		);
		expect(app.container.querySelector("button")).toBeNull();
	});
});

describe("TurnUndo on a turn that was undone", () => {
	const undone = (by: string): WorktreeChanges => {
		const [ok] = changes.repos;
		if (ok?.state !== "ok" || !ok.scoped) throw new Error("no scoped repo");
		return { repos: [{ ...ok, scoped: { ...ok.scoped, undone: by } }] };
	};

	it("says so after a reload, and Redo in place of Undo brings its changes back", async () => {
		const sent: unknown[] = [];
		const app = await renderWithApp(<TurnUndo runId="run-1" turnId={4} />, {
			api: {
				"investigations.getChanges": () =>
					sent.length ? changes : undone("77"),
				"investigations.revertChanges": ({ body }: { body: unknown }) => {
					sent.push(body);
					return {
						state: "done",
						revertId: "78",
						paths: ["a.txt", "f.txt"],
					} satisfies RevertChangesResult;
				},
			},
		});
		const button = (id: string) =>
			app.container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
		await vi.waitFor(() => expect(button("turn-redo")).not.toBeNull());
		expect(app.container.textContent).toBe("Undid the turn's 2 filesRedo");
		expect(button("turn-undo")).toBeNull();

		await act(async () => button("turn-redo")?.click());
		await vi.waitFor(() => expect(button("turn-undo")).not.toBeNull());
		expect(sent).toEqual([
			{
				repo: "repo",
				scope: "turn",
				turn: 4,
				from: SHA,
				target: { kind: "undo", revertId: "77" },
				expect: {},
			},
		]);
		expect(shown).toEqual([{ title: "Turn's changes back" }]);
		expect(button("turn-redo")).toBeNull();
	});

	it("reads the undo from the run's first repository while another one's diff is open", async () => {
		const [first] = undone("turn-77").repos;
		const [other] = changes.repos;
		const app = await renderWithApp(
			<TurnUndo runId="run-1" turnId={4} repo="beta" />,
			{
				api: {
					"investigations.getChanges": {
						repos: [
							{ ...first, repo: "alpha" },
							{ ...other, repo: "beta" },
						],
					} as WorktreeChanges,
				},
			},
		);
		await vi.waitFor(() =>
			expect(app.container.textContent).toBe("Undid the turn's 4 filesRedo"),
		);
	});
});
