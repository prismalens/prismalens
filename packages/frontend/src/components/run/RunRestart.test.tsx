// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	InvestigationWithRelations,
} from "@prismalens/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Transcript } from "@/components/investigation/Transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatClock, formatDayClock } from "@/lib/format-time";
import { deriveTranscript } from "@/lib/investigation-events";
import { resumeFailed } from "@/lib/restart";
import { endReasonStatus, stripKind, stripWords } from "./RunPage";
import { RunStrip } from "./RunStrip";

/** The header's run reads its hints through the app's tooltip provider. */
const renderIn = (node: ReactNode) =>
	root.render(<TooltipProvider>{node}</TooltipProvider>);

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	useLocation: () => ({ hash: "" }),
	useSearch: () => ({}),
}));
vi.mock("./RunsMenu", () => ({ RunsMenu: () => null }));
vi.mock("@/components/incidents/RunTree", () => ({ RunDot: () => null }));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const RUN_ID = "00000000-0000-0000-0000-000000000001";
const NOW = new Date("2026-10-28T10:00:00").getTime();
const STOPPED = new Date("2026-10-28T08:52:00").toISOString();
const RESUMED = new Date("2026-10-28T09:14:00").toISOString();
const MONDAY = new Date("2026-10-26T18:41:00").toISOString();
const NOT_RESUMED =
	"Not resumed: Codex isn't signed in on studio-mac. Sign in there, then resume.";

function restartMessage(
	by: "auto" | "operator",
	stoppedAt = STOPPED,
	resumedAt = RESUMED,
): CanonicalEvent {
	return {
		kind: "operator_message",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq: 2,
		label: null,
		text: "PrismaLens stopped and started again. Continue the investigation.",
		delivered: true,
		mode: "queue",
		ts: resumedAt,
		via: { harness: "claude-code", restart: { stoppedAt, resumedAt, by } },
	} as unknown as CanonicalEvent;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.useRealTimers();
});

async function renderTranscript(
	events: CanonicalEvent[],
	extra: Partial<React.ComponentProps<typeof Transcript>> = {},
	run?: NonNullable<Parameters<typeof deriveTranscript>[1]>["run"],
) {
	const items = deriveTranscript(events, { run });
	await act(async () => {
		renderIn(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				{...extra}
			/>,
		);
	});
}

const operatorMessage = () =>
	container.querySelector('[data-testid="transcript-operator"]');

describe("a message PrismaLens wrote after a restart (#981)", () => {
	// The restart is one quiet line; the note sent to the agent folds behind it (cp6 follow-up, #1101 cat 23).
	const restartLine = () =>
		container.querySelector('[data-testid="transcript-restart-label"]');
	const restartRow = () =>
		container.querySelector('[data-testid="transcript-restart"]');

	it("is one line with the gap, labelled PrismaLens, never You, its note folded", async () => {
		await renderTranscript([restartMessage("auto")]);
		expect(restartLine()?.textContent).toBe(
			`Stopped at ${formatClock(STOPPED)}, resumed at ${formatClock(RESUMED)}`,
		);
		expect(restartLine()?.getAttribute("title")).toBe(
			`PrismaLens, sent automatically at ${formatClock(RESUMED)}`,
		);
		expect(restartLine()?.getAttribute("aria-expanded")).toBe("false");
		// Folded means not built: the note's words are not in the page until opened.
		expect(container.textContent).not.toContain("Continue the investigation");
		expect(container.querySelector('[role="separator"]')).toBeNull();
		expect(operatorMessage()).toBeNull();
		expect(restartRow()?.textContent).not.toContain("You");
	});

	it("reads as sent when you pressed Resume when you did", async () => {
		await renderTranscript([restartMessage("operator")]);
		expect(restartLine()?.getAttribute("title")).toBe(
			"PrismaLens, sent when you pressed Resume",
		);
		expect(restartRow()?.textContent).not.toContain("You");
	});

	it("prefixes the day on a time that is not today", async () => {
		await renderTranscript([restartMessage("auto", MONDAY, RESUMED)]);
		const text = restartLine()?.textContent;
		expect(text).toBe(
			`Stopped at ${formatDayClock(MONDAY, NOW)}, resumed at ${formatClock(RESUMED)}`,
		);
		expect(text).toMatch(/^Stopped at \S+ \d\d:\d\d, resumed at \d\d:\d\d$/);
	});

	it("leaves an operator's own message labelled You", async () => {
		const own = {
			...restartMessage("auto"),
			via: undefined,
		} as unknown as CanonicalEvent;
		await renderTranscript([own]);
		expect(container.querySelector('[role="separator"]')).toBeNull();
		expect(operatorMessage()?.textContent).toContain("You,");
	});
});

const interrupted = {
	status: "failed",
	live: false,
	endReason: "interrupted",
	error: NOT_RESUMED,
	completedAt: MONDAY,
	continuable: true,
	id: RUN_ID,
};

describe("an interrupted run's ended card (#981)", () => {
	// adab5e11c: the dock says it once with its reason; the transcript keeps only the time.
	it("keeps only the stop time, with no card, no restart line and no Resume (#1010)", async () => {
		await renderTranscript([], {}, interrupted);
		expect(
			container.querySelector('[data-testid="transcript-interrupted"]'),
		).toBeNull();
		expect(container.textContent).not.toContain("Interrupted by restart");
		expect(container.textContent).not.toContain(NOT_RESUMED);
		expect(container.querySelector('[role="separator"]')?.textContent).toBe(
			`PrismaLens stopped at ${formatDayClock(MONDAY, NOW)}`,
		);
		expect(
			container.querySelector('[data-testid="transcript-resume"]'),
		).toBeNull();
	});

	it("says the agent exited, not that PrismaLens stopped, when an agent exit cut the run (#1334 L3)", async () => {
		const exit = {
			kind: "run_interrupted",
			runId: RUN_ID,
			branchId: "run",
			path: [],
			seq: 1,
			label: null,
			ts: MONDAY,
			reason: "agent_exit",
		} as unknown as CanonicalEvent;
		await renderTranscript([exit], {}, interrupted);
		expect(container.querySelector('[role="separator"]')?.textContent).toBe(
			`The agent exited at ${formatDayClock(MONDAY, NOW)}`,
		);
		expect(container.textContent).not.toContain("PrismaLens stopped");
	});

	it("keeps an earlier turn's failure and dates the exit by the later turn it cut (#1334 L3)", async () => {
		const FAILED_AT = new Date("2026-10-26T18:41:00").toISOString();
		const ASKED_AT = new Date("2026-10-28T09:00:00").toISOString();
		const EXITED_AT = new Date("2026-10-28T09:05:00").toISOString();
		const base = { runId: RUN_ID, branchId: "main", path: [], label: null };
		const events = [
			{
				...base,
				kind: "error",
				seq: 1,
				ts: FAILED_AT,
				message: "The model refused the request.",
			},
			{
				...base,
				kind: "operator_message",
				seq: 2,
				ts: ASKED_AT,
				text: "Why did it fail?",
				mode: "queue",
				delivered: true,
			},
			{
				...base,
				branchId: "run",
				kind: "run_interrupted",
				seq: 3,
				ts: EXITED_AT,
				reason: "agent_exit",
				turnId: "t-2",
			},
		] as unknown as CanonicalEvent[];
		await renderTranscript(events, {}, {
			...interrupted,
			error:
				"Not resumed: Claude Code exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
			completedAt: EXITED_AT,
			cut: { turnId: "t-2", cause: "agent_exit" },
		} as never);
		expect(container.textContent).toContain("The model refused the request.");
		expect(
			[...container.querySelectorAll('[role="separator"]')].map(
				(e) => e.textContent,
			),
		).toContain(`The agent exited at ${formatDayClock(EXITED_AT, NOW)}`);
		expect(container.textContent).not.toContain(
			`The agent exited at ${formatDayClock(FAILED_AT, NOW)}`,
		);
	});

	it("uses the persisted sign-in cut when the interruption marker is missing", async () => {
		await renderTranscript([], {}, {
			...interrupted,
			cut: { cause: "sign_in", turnId: "t-2" },
		} as never);
		expect(container.querySelector('[role="separator"]')?.textContent).toBe(
			`The agent asked for a new sign-in at ${formatDayClock(interrupted.completedAt, NOW)}`,
		);
	});

	it.each([
		["sign_in", "The agent asked for a new sign-in"],
		["sleep", "The computer went to sleep"],
		["reopen", "The agent could not reopen the conversation"],
	] as const)(
		"names a %s cut in the transcript separator (#1334 L3)",
		async (cause, atText) => {
			const ev = {
				kind: "run_interrupted",
				runId: RUN_ID,
				branchId: "run",
				path: [],
				seq: 1,
				label: null,
				ts: MONDAY,
				reason: cause,
			} as unknown as CanonicalEvent;
			await renderTranscript([ev], {}, interrupted);
			expect(container.querySelector('[role="separator"]')?.textContent).toBe(
				`${atText} at ${formatDayClock(MONDAY, NOW)}`,
			);
		},
	);

	it.each(["sign_in", "sleep", "reopen"] as const)(
		"a %s cut transcript separator never says PrismaLens stopped (#1334 L3)",
		async (cause) => {
			const ev = {
				kind: "run_interrupted",
				runId: RUN_ID,
				branchId: "run",
				path: [],
				seq: 1,
				label: null,
				ts: MONDAY,
				reason: cause,
			} as unknown as CanonicalEvent;
			await renderTranscript([ev], {}, interrupted);
			expect(
				container.querySelector('[role="separator"]')?.textContent,
			).not.toContain("PrismaLens stopped");
		},
	);

	it("an interrupted run's page has exactly one Resume (#1010)", async () => {
		const items = deriveTranscript([], { run: interrupted });
		await act(async () => {
			renderIn(
				<>
					<RunStrip
						state="failed"
						label="Codex interrupted"
						detail="PrismaLens restarted, not resumed"
						onResume={() => {}}
					/>
					<Transcript items={items} incidentId="inc-1" agent="Codex" />
				</>,
			);
		});
		const resumes = Array.from(container.querySelectorAll("button")).filter(
			(b) => b.textContent === "Resume",
		);
		expect(resumes).toHaveLength(1);
	});
});

describe("the Resume button on the run strip (#981)", () => {
	const strip = (onResume?: () => void) =>
		act(async () => {
			renderIn(
				<RunStrip
					state="failed"
					label="Codex interrupted"
					detail="PrismaLens restarted, not resumed"
					onResume={onResume}
				/>,
			);
		});

	it("calls resume when pressed", async () => {
		const onResume = vi.fn();
		await strip(onResume);
		const button = container.querySelector<HTMLButtonElement>(
			'[data-testid="run-strip-resume"]',
		);
		expect(button?.textContent).toBe("Resume");
		await act(async () => button?.click());
		expect(onResume).toHaveBeenCalledTimes(1);
	});

	it("shows none on a run that was not interrupted", async () => {
		await strip(undefined);
		expect(
			container.querySelector('[data-testid="run-strip-resume"]'),
		).toBeNull();
	});

	it("shows a refused Resume's message through the error toast", () => {
		const toast = vi.fn();
		resumeFailed(toast)(
			new Error("The run was not interrupted by a restart, or is live"),
		);
		expect(toast).toHaveBeenCalledWith({
			title: "Run not resumed",
			description: "The run was not interrupted by a restart, or is live",
			variant: "destructive",
		});
	});
});

describe("the strip's words after a restart (#981)", () => {
	const inv = (over: Record<string, unknown> = {}) =>
		({
			id: RUN_ID,
			kind: "investigation",
			status: "running",
			error: null,
			completedAt: null,
			createdAt: MONDAY,
			updatedAt: MONDAY,
			...over,
		}) as unknown as InvestigationWithRelations;
	const words = (
		i: InvestigationWithRelations,
		state: "working" | "failed",
		restart: Parameters<typeof stripWords>[7],
	) =>
		stripWords(i, state, "Working on it", "Run 1", NOW, "Codex", null, restart);

	it("says a live run resumed after PrismaLens restarted, or by you", () => {
		const base = { stoppedAt: STOPPED, resumedAt: RESUMED };
		expect(words(inv(), "working", { ...base, by: "auto" }).detail).toBe(
			"Resumed after PrismaLens restarted",
		);
		expect(words(inv(), "working", { ...base, by: "operator" }).detail).toBe(
			"Resumed by you",
		);
		// Without a restart the strip keeps time; the activity is the transcript's (#1020).
		expect(words(inv(), "working", null).detail).toMatch(
			/^(\d+s|\d+m \d{2}s|\d+h \d{2}m|Working)$/,
		);
	});

	const RESTART_CUT = { turnId: "t-0", cause: "restart" };

	it("names why an interrupted run was not resumed", () => {
		const run = inv({
			status: "failed",
			endReason: "interrupted",
			error: NOT_RESUMED,
			cut: RESTART_CUT,
		});
		expect(words(run, "failed", null).detail).toBe(
			"PrismaLens restarted, not resumed",
		);
		expect(endReasonStatus(run, "Codex")).toEqual({
			text: "Interrupted",
			sub: NOT_RESUMED,
		});
	});

	it("names an agent exit in the strip when the cut says so (#1334 L3)", () => {
		const cut = { turnId: "t-1", cause: "agent_exit" };
		const unresumed = inv({
			status: "failed",
			endReason: "interrupted",
			error: NOT_RESUMED,
			cut,
		});
		expect(words(unresumed, "failed", null).detail).toBe(
			"Codex exited, not resumed",
		);
		const resumable = inv({
			status: "failed",
			endReason: "interrupted",
			error: "boom",
			cut,
			completedAt: null,
		});
		expect(words(resumable, "failed", null).detail).toMatch(
			/^Codex exited(, .+)?$/,
		);
		const base = {
			stoppedAt: STOPPED,
			resumedAt: RESUMED,
			cause: "agent_exit" as const,
		};
		expect(words(inv(), "working", { ...base, by: "operator" }).detail).toBe(
			"Resumed by you after its agent exited",
		);
	});

	it("reads a turn its agent's exits left cut as interrupted, though the row names no end reason (#1334 L3)", () => {
		const run = inv({
			status: "failed",
			endReason: null,
			error:
				"Not resumed: Codex exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
			cut: { turnId: "t-2", cause: "agent_exit" },
		});
		expect(stripKind(run, "failed", false)).toBe("interrupted");
		expect(words(run, "failed", null)).toEqual({
			label: "Run 1 interrupted",
			detail: "Codex exited, not resumed",
		});
		expect(endReasonStatus(run, "Codex")).toEqual({
			text: "Interrupted",
			sub: "Not resumed: Codex exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
		});
	});

	it("reads a run with no cut turn as failed, though a restart ended it, since Resume has nothing to continue (#1334 L3)", () => {
		const run = inv({
			status: "failed",
			endReason: "interrupted",
			error: "boom",
			cut: null,
		});
		expect(stripKind(run, "failed", false)).toBe("failed");
		expect(endReasonStatus(run, "Codex")).toBeNull();
	});

	it("keeps today's text on an interrupted run without that prefix", () => {
		const run = inv({
			status: "failed",
			endReason: "interrupted",
			error: "boom",
			cut: RESTART_CUT,
		});
		expect(endReasonStatus(run, "Codex")?.sub).toContain(
			"Its last command may or may not have completed.",
		);
		expect(words(run, "failed", null).detail).toMatch(/^PrismaLens restarted/);
	});

	it.each([
		["sign_in", "Codex's sign-in expired"],
		["sleep", "The computer went to sleep"],
		["reopen", "Codex could not reopen the conversation"],
	] as const)("names a %s cut in the strip (#1334 L3)", (cause, sentence) => {
		const run = inv({
			status: "failed",
			endReason: "interrupted",
			error: NOT_RESUMED,
			cut: { turnId: "t-1", cause },
		});
		expect(words(run, "failed", null).detail).toBe(`${sentence}, not resumed`);
	});

	it.each(["sign_in", "sleep", "reopen"] as const)(
		"a %s cut in the strip never reads PrismaLens restarted (#1334 L3)",
		(cause) => {
			const run = inv({
				status: "failed",
				endReason: "interrupted",
				error: NOT_RESUMED,
				cut: { turnId: "t-1", cause },
			});
			expect(words(run, "failed", null).detail).not.toContain(
				"PrismaLens restarted",
			);
		},
	);
});

describe("a resumed run's strip leaves out the time PrismaLens was off (#1010 N5)", () => {
	it("reads the seconds it worked, not the restart gap", async () => {
		const done = {
			id: RUN_ID,
			kind: "investigation",
			status: "completed",
			error: null,
			report: null,
			startedAt: new Date("2026-10-28T08:50:00").toISOString(),
			completedAt: new Date("2026-10-28T09:16:00").toISOString(),
			createdAt: new Date("2026-10-28T08:50:00").toISOString(),
			updatedAt: new Date("2026-10-28T09:16:00").toISOString(),
		} as unknown as InvestigationWithRelations;
		const w = stripWords(
			done,
			"done",
			null,
			"Run 1",
			NOW,
			"Codex",
			null,
			null,
			[restartMessage("auto")],
		);
		await act(async () => {
			renderIn(<RunStrip state="done" label={w.label} detail={w.detail} />);
		});
		const detail = container.querySelector('[data-testid="run-strip-detail"]');
		expect(detail?.textContent).toContain("took 4m 00s");
	});
});

describe("an interrupted run's part of the header at phone width (#1010 N6)", () => {
	it("reads Run 1 interrupted with the detail for screen readers, and leaves Resume to the dock on a phone", async () => {
		await act(async () => {
			renderIn(
				<RunStrip
					state="failed"
					label="Run 1 interrupted"
					detail="PrismaLens restarted, not resumed"
					reason={NOT_RESUMED}
					onResume={() => {}}
				/>,
			);
		});
		const label = container.querySelector<HTMLElement>(
			'[data-testid="run-strip-label"]',
		);
		expect(label?.textContent).toBe(
			"Run 1 interrupted, PrismaLens restarted, not resumed",
		);
		expect(
			container.querySelector('[data-testid="run-strip-detail"]')?.className,
		).toBe("sr-only");
		const resume = container.querySelector('[data-testid="run-strip-resume"]');
		expect(resume?.textContent).toBe("Resume");
		expect(resume?.className).toContain("max-md:hidden");
	});
});
