// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveSteps } from "@/components/run/run-steps";
import { formatClock, formatElapsed } from "@/lib/format-time";
import {
	deriveTranscript,
	type TranscriptItem,
} from "@/lib/investigation-events";
import { type AskRecord, deriveAsks } from "@/lib/run-asks";
import { type ApiMap, type RenderedApp, renderWithApp } from "@/test/render";
import { Transcript } from "./Transcript";
import { RewindRowsProvider, rewindRowsOf } from "./transcript/nodes.rewind";
import { hasTranscriptNode } from "./transcript/registry";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		className,
		"data-testid": testId,
	}: {
		children: React.ReactNode;
		to: string;
		className?: string;
		"data-testid"?: string;
	}) => (
		<a href={to} className={className} data-testid={testId}>
			{children}
		</a>
	),
}));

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

let container: HTMLDivElement;
let app: RenderedApp | undefined;

async function show(ui: ReactNode) {
	if (app) await app.rerender(ui);
	else app = await renderWithApp(ui);
	container = app.container;
}

beforeEach(() => {
	app = undefined;
});

describe("Transcript asks (#820)", () => {
	const ask: AskRecord = {
		askId: "00000000-0000-0000-0000-000000000001",
		title: "rm -rf /tmp/test",
		detail: "/tmp/test",
		input: null,
		server: null,
		at: "2026-10-09T10:00:00Z",
		expiresAt: "2026-10-09T10:10:00Z",
		clamped: false,
		state: "timed_out",
	};
	const steps = (asks: AskRecord[]) => ({
		all: [],
		open: new Set<number>(),
		onToggle: () => {},
		highlight: null,
		flagged: new Set<number>(),
		asks,
	});
	const item: TranscriptItem = { kind: "ask", key: "a", askId: ask.askId };

	it("shows no card and no buttons: the ask answers in the dock", async () => {
		await show(
			<Transcript
				items={[item]}
				incidentId="inc-1"
				agent="Claude Code"
				steps={steps([{ ...ask, state: "waiting" }])}
			/>,
		);
		expect(container.querySelector('[data-testid="ask-approve"]')).toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-ask"]')?.textContent,
		).toBe(
			"Claude Code asked to run rm -rf /tmp/test: waiting for your approval",
		);
	});

	it("keeps one line for an ask no step carries, saying how it ended", async () => {
		await show(
			<Transcript
				items={[item]}
				incidentId="inc-1"
				agent="Claude Code"
				steps={steps([{ ...ask, clamped: true }])}
			/>,
		);
		expect(
			container.querySelector('[data-testid="transcript-ask"]')?.textContent,
		).toBe(
			"Claude Code asked to run rm -rf /tmp/test: denied: the run's time limit was reached",
		);
	});

	it("leaves the line to the step when a step carries the ask", async () => {
		await show(
			<Transcript
				items={[item]}
				incidentId="inc-1"
				agent="Claude Code"
				steps={steps([{ ...ask, step: 1 }])}
			/>,
		);
		expect(
			container.querySelector('[data-testid="transcript-ask"]'),
		).toBeNull();
	});
});

describe("Transcript level lines (#673 w21)", () => {
	it("renders allowed and mode_kept lines with their respective testids", async () => {
		const levelItems: TranscriptItem[] = [
			{
				kind: "level",
				key: "lvl-1",
				outcome: "allowed",
				text: "Allowed at Ask always: A tool call",
			},
			{
				kind: "level",
				key: "lvl-3",
				outcome: "mode_kept",
				text: "Mode switch refused: Enter Plan Mode",
			},
		];

		await show(
			<Transcript items={levelItems} incidentId="inc-1" agent="Claude Code" />,
		);

		const allowed = container.querySelector(
			'[data-testid="transcript-allowed"]',
		);
		expect(allowed).not.toBeNull();
		expect(allowed?.textContent).toBe("Allowed at Ask always: A tool call");

		const modeKept = container.querySelector(
			'[data-testid="transcript-mode-kept"]',
		);
		expect(modeKept).not.toBeNull();
		expect(modeKept?.textContent).toBe("Mode switch refused: Enter Plan Mode");
	});
});

describe("Transcript report drafts (#673 w8-14)", () => {
	const draft = '{\n  "rootCause": null,\n  "nextSteps": []\n}';

	it("folds the draft under the answer, closed, instead of printing it", async () => {
		await show(
			<Transcript
				items={[{ kind: "prose", key: "p", text: "No cause yet.", draft }]}
				incidentId="inc-1"
				agent="Claude Code"
			/>,
		);
		const fold = container.querySelector<HTMLDetailsElement>(
			'[data-testid="transcript-report-draft"]',
		);
		expect(fold?.open).toBe(false);
		expect(fold?.querySelector("summary")?.textContent).toBe(
			"Report draft as the agent wrote it",
		);
		expect(
			container.querySelector('[data-testid="transcript-prose"]')?.textContent,
		).not.toContain("rootCause");
	});
});

describe("a step you denied (#673 w8-18)", () => {
	it("reads Denied by you, not Failed", async () => {
		const denied: AskRecord = {
			askId: "a1",
			title: "docker ps",
			detail: "docker ps",
			input: null,
			server: null,
			at: "2026-10-13T04:30:00Z",
			expiresAt: "2026-10-13T04:40:00Z",
			clamped: false,
			state: "denied",
			step: 1,
		};
		await show(
			<Transcript
				items={[
					{
						kind: "tools",
						key: "t",
						count: 1,
						summary: "",
						failed: 1,
						running: 0,
						rows: [],
						callIds: ["c1"],
					},
				]}
				incidentId="inc-1"
				agent="Claude Code"
				steps={{
					all: [
						{
							n: 1,
							callId: "c1",
							title: "docker ps",
							command: "docker ps",
							kind: "command",
							verb: "Failed",
							ok: false,
							unfinished: false,
							output: "denied",
							at: "2026-10-13T04:30:00Z",
							took: 1,
							input: null,
						},
					],
					open: new Set<number>(),
					onToggle: () => {},
					highlight: null,
					flagged: new Set<number>(),
					asks: [denied],
				}}
			/>,
		);
		const folded = container.querySelector('[data-testid="tools-expand"]');
		expect(folded?.textContent).toContain("1 denied by you");
		expect(folded?.textContent).not.toContain("failed");
		await act(async () => {
			(folded as HTMLButtonElement).click();
		});
		expect(
			container.querySelector('[data-testid="step-verb"]')?.textContent,
		).toBe("Denied by you");
	});
});

describe("a tool group", () => {
	it("folds to one quiet line that opens to its steps", async () => {
		const step = {
			n: 1,
			callId: "c1",
			title: "git log",
			command: "git log --oneline -5",
			kind: "command" as const,
			verb: "Ran",
			ok: true,
			unfinished: false,
			output: "",
			at: "2026-10-13T04:30:00Z",
			took: 1,
			input: null,
		};
		await show(
			<Transcript
				items={[
					{
						kind: "tools",
						key: "t",
						count: 1,
						summary: "ran 1 command",
						failed: 0,
						running: 0,
						rows: [],
						callIds: ["c1"],
					},
				]}
				incidentId="inc-1"
				agent="Claude Code"
				steps={{
					all: [step],
					open: new Set<number>(),
					onToggle: () => {},
					highlight: null,
					flagged: new Set<number>(),
					asks: [],
				}}
			/>,
		);
		const folded = container.querySelector('[data-testid="tools-expand"]');
		expect(folded?.textContent).toBe("Ran 1 command");
		expect(container.querySelector('[data-testid="step-verb"]')).toBeNull();
		await act(async () => {
			(folded as HTMLButtonElement).click();
		});
		expect(container.querySelector('[data-testid="step-verb"]')).not.toBeNull();
	});
});

describe("the report card", () => {
	it("says to read a stop's command first only when the agent flagged text", async () => {
		const card = async (flagged: boolean) => {
			await show(
				<Transcript
					items={[
						{
							kind: "end",
							key: "end",
							tone: "done",
							text: "Report ready",
							report: true,
						},
					]}
					incidentId={null}
					agent="Claude Code"
					report={{
						title: "Run 1 report",
						summary: "d37d888 dropped the index.",
						stop: { title: "Revert d37d888", command: "git revert d37d888" },
						flagged,
					}}
				/>,
			);
			return container.querySelector(
				'[data-testid="report-stop"] [data-testid="report-flagged"]',
			)?.textContent;
		};
		expect(await card(true)).toBe(
			"The agent flagged text that tried to instruct it while it worked. Read this command before you run it.",
		);
		expect(await card(false)).toBeUndefined();
	});

	it("reads the stop, says no lasting fix yet and offers to ask for one", async () => {
		const asked = vi.fn();
		window.addEventListener("pl:compose", asked);
		await show(
			<Transcript
				items={[
					{
						kind: "end",
						key: "end",
						tone: "done",
						text: "Report ready",
						report: true,
					},
				]}
				incidentId={null}
				agent="Claude Code"
				report={{
					title: "Run 1 report",
					summary: "d37d888 dropped the index.",
					stop: { title: "Revert d37d888" },
					lasting: null,
				}}
			/>,
		);
		expect(
			container.querySelector('[data-testid="report-stop"]')?.textContent,
		).toContain("Revert d37d888");
		expect(
			container.querySelector('[data-testid="report-lasting"]')?.textContent,
		).toContain("None named yet.");
		await act(async () => {
			(
				container.querySelector(
					'[data-testid="report-ask-lasting"]',
				) as HTMLButtonElement
			).click();
		});
		window.removeEventListener("pl:compose", asked);
		expect(asked).toHaveBeenCalledTimes(1);
	});
});

describe("Worked fold", () => {
	const reportData = {
		title: "Investigation Report",
		summary: "All systems recovered",
	};

	const items: TranscriptItem[] = [
		{
			kind: "operator",
			key: "brief",
			at: "2026-10-21T10:00:00Z",
			state: "started",
			mode: "now",
			text: "Investigate outage",
			attachments: [],
		},
		{
			kind: "prose",
			key: "p1",
			text: "Checking logs...",
		},
		{
			kind: "line",
			key: "l1",
			text: "Querying service status",
		},
		{
			kind: "end",
			key: "end",
			tone: "done",
			text: "Report ready",
			report: true,
		},
	];

	it("renders closed toggle with elapsed time, steps count, and hides middle items", async () => {
		const onToggle = vi.fn();
		const seconds = 252;
		const steps = 23;

		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				report={reportData}
				worked={{ seconds, steps, open: false, onToggle }}
			/>,
		);

		const toggle = container.querySelector('[data-testid="worked-toggle"]');
		expect(toggle).not.toBeNull();
		expect(toggle?.textContent).toBe(
			`Worked for ${formatElapsed(seconds)}, ${steps} steps`,
		);
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");

		expect(
			container.querySelector('[data-testid="transcript-operator"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-report"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-prose"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-line"]'),
		).toBeNull();
	});

	it("renders items when open and calls onToggle on click", async () => {
		const onToggle = vi.fn();

		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				report={reportData}
				worked={{ seconds: 252, steps: 23, open: true, onToggle }}
			/>,
		);

		const toggle = container.querySelector(
			'[data-testid="worked-toggle"]',
		) as HTMLButtonElement | null;
		expect(toggle).not.toBeNull();
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");

		expect(
			container.querySelector('[data-testid="transcript-operator"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-prose"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-line"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-report"]'),
		).not.toBeNull();

		await act(async () => {
			toggle?.click();
		});

		expect(onToggle).toHaveBeenCalledTimes(1);
	});

	it("formats singular step when steps is 1", async () => {
		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				report={reportData}
				worked={{ seconds: 5, steps: 1, open: false, onToggle: () => {} }}
			/>,
		);

		const toggle = container.querySelector('[data-testid="worked-toggle"]');
		expect(toggle?.textContent).toBe("Worked for 5s, 1 step");
	});

	it("renders no toggle and every item when worked is null", async () => {
		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				report={reportData}
				worked={null}
			/>,
		);

		expect(container.querySelector('[data-testid="worked-toggle"]')).toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-operator"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-prose"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-line"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-report"]'),
		).not.toBeNull();
	});

	it("renders afterReport immediately after report card and omits it when report is null", async () => {
		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				report={reportData}
				afterReport={<li data-testid="after">hypotheses</li>}
			/>,
		);

		const reportCard = container.querySelector(
			'[data-testid="transcript-report"]',
		);
		const after = container.querySelector('[data-testid="after"]');
		expect(reportCard).not.toBeNull();
		expect(after).not.toBeNull();
		expect(reportCard?.nextElementSibling).toBe(after);

		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="Claude Code"
				report={null}
				afterReport={<li data-testid="after">hypotheses</li>}
			/>,
		);

		expect(container.querySelector('[data-testid="after"]')).toBeNull();
	});
});

describe("Transcript spine (#1020)", () => {
	const op = (
		key: string,
		state: "started" | "delivered" | "answered",
		at: string,
	): TranscriptItem => ({
		kind: "operator",
		key,
		text: key,
		at,
		state,
		mode: "queue",
		attachments: [],
	});

	// 395146a00 introduces TurnEnd review query, requiring QueryClientProvider.
	it("prints Answered, marks unquoted evidence unverified and keeps a suspect's own word", async () => {
		const items: TranscriptItem[] = [
			op("brief", "started", "2026-11-03T10:00:00Z"),
			op("follow", "answered", "2026-11-03T10:01:00Z"),
			{
				kind: "finding",
				key: "f1",
				at: "2026-11-03T10:01:01Z",
				finding: {
					type: "evidence",
					id: "e1",
					observation: "<b>No backoff</b>",
					source: "retry.ts",
					quote: "q",
					direction: "supports",
					anchor: null,
					at: "x",
				},
			},
			{
				kind: "finding",
				key: "f2",
				at: "2026-11-03T10:01:02Z",
				finding: {
					type: "hypothesis",
					id: "h1",
					statement: "Retry storm",
					status: "speculative",
					evidenceIds: [],
					at: "x",
				},
			},
			{
				kind: "gateway",
				key: "g1",
				node: "knowledge",
				name: "pl_run_status",
				outcome: "Running on the first turn",
				failed: false,
				at: "x",
			},
		];
		await show(<Transcript items={items} incidentId={null} agent="Agent" />);
		const delivery = container.querySelectorAll(
			'[data-testid="transcript-delivery"]',
		);
		expect(delivery[1]?.textContent).toBe("answered");
		const evidence = container.querySelector('[data-type="evidence"]');
		expect(
			evidence?.querySelector('[data-testid="finding-unverified"]')
				?.textContent,
		).toBe("Unverified");
		// Agent text is plain text, never markup.
		expect(evidence?.textContent).toContain("<b>No backoff</b>");
		expect(evidence?.querySelector("b")).toBeNull();
		expect(
			container.querySelector('[data-testid="finding-status"]')?.textContent,
		).toBe("Speculative");
		expect(container.textContent).not.toMatch(/leading/i);
		expect(
			container.querySelector('[data-testid="transcript-gateway"]')
				?.textContent,
		).toContain("Running on the first turn");
		expect(
			container.querySelector('[data-testid="transcript-gateway"]')
				?.textContent,
		).toContain("Checked the run");
	});

	it("draws a steered message's delivery as the arrow mark, a queued one as words (#1101)", async () => {
		const items: TranscriptItem[] = [
			op("queued", "delivered", "2026-11-03T10:00:00Z"),
			{
				kind: "operator",
				key: "steered",
				text: "steered",
				at: "2026-11-03T10:01:00Z",
				state: "delivered",
				mode: "now",
				attachments: [],
			},
		];
		await show(<Transcript items={items} incidentId={null} agent="Agent" />);
		const rows = container.querySelectorAll(
			'[data-testid="transcript-operator"]',
		);
		expect(
			rows[0]?.querySelector('[data-testid="transcript-delivery"]')
				?.textContent,
		).toBe("delivered at the next pause");
		expect(
			rows[0]?.querySelector('[data-testid="transcript-steered"]'),
		).toBeNull();
		expect(
			rows[1]
				?.querySelector('[data-testid="transcript-steered"]')
				?.getAttribute("aria-label"),
		).toBe("Delivery: Steered: sent now, stopping the agent's step");
		expect(
			rows[1]?.querySelector('[data-testid="transcript-delivery"]'),
		).toBeNull();
	});

	it("never calls a chat's first message a brief", async () => {
		const items = [op("hi", "started", "2026-11-03T10:00:00Z")];
		await show(
			<Transcript
				items={items}
				incidentId={null}
				agent="Agent"
				runName="Hi"
				chat
			/>,
		);
		const line = container.querySelector('[data-testid="transcript-delivery"]');
		expect(line?.textContent).toBe("sent");
		expect(container.textContent).not.toMatch(/brief/i);
		await show(
			<Transcript
				items={items}
				incidentId={null}
				agent="Agent"
				runName="Run 2"
			/>,
		);
		expect(
			container.querySelector('[data-testid="transcript-delivery"]')
				?.textContent,
		).toBe("brief for Run 2");
	});

	it("names each resume PrismaLens wrote in five words or fewer (#1193)", async () => {
		const items: TranscriptItem[] = (
			["limit", "wake", "compact", "idle_compact"] as const
		).map((cause, i) => ({
			kind: "operator",
			key: cause,
			text: cause,
			at: `2026-11-03T10:0${i}:00Z`,
			state: "delivered",
			mode: "queue",
			attachments: [],
			system: cause,
		}));
		await show(<Transcript items={items} incidentId={null} agent="Agent" />);
		expect(
			[
				...container.querySelectorAll(
					'[data-testid="transcript-restart-label"]',
				),
			].map((n) => n.textContent),
		).toEqual([
			"PrismaLens resumed after limit",
			"PrismaLens woke the thread",
			"PrismaLens compacted and resumed",
			"PrismaLens resumed after idle compaction",
		]);
	});

	it("folds a finished turn behind Worked for, and the chevron opens it", async () => {
		const items: TranscriptItem[] = [
			op("brief", "started", "2026-11-03T10:00:00Z"),
			{
				kind: "tools",
				key: "t1",
				count: 1,
				summary: "ran 1 command",
				failed: 0,
				running: 0,
				rows: [],
				callIds: [],
				at: "2026-11-03T10:00:10Z",
				until: "2026-11-03T10:03:00Z",
			},
			{
				kind: "prose",
				key: "p1",
				text: "The answer",
				at: "2026-11-03T10:04:00Z",
			},
		];
		await show(
			<Transcript
				items={items}
				incidentId={null}
				agent="Agent"
				foldTurns={{ live: false }}
			/>,
		);
		const fold = container.querySelector<HTMLButtonElement>(
			'[data-testid="turn-fold"]',
		);
		expect(fold?.textContent).toBe(`Worked for ${formatElapsed(240)}`);
		expect(
			container.querySelector('[data-testid="transcript-tools"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="transcript-prose"]')?.textContent,
		).toContain("The answer");
		await act(async () => fold?.click());
		expect(fold?.getAttribute("aria-expanded")).toBe("true");
		expect(
			container.querySelector('[data-testid="transcript-tools"]'),
		).not.toBeNull();
	});

	it("renders a long tools group of 12 steps with steps.open = {12} and flagged = {6}: step 6 is rendered, steps 4,5 and 7..9 are folded behind two buttons (#1101)", async () => {
		const stepsAll = Array.from({ length: 12 }, (_, i) => ({
			n: i + 1,
			callId: `call-${i + 1}`,
			title: `command-${i + 1}`,
			command: `echo ${i + 1}`,
			kind: "command" as const,
			verb: "Ran",
			ok: true,
			unfinished: false,
			output: `output-${i + 1}`,
			at: "2026-11-03T10:00:00Z",
			took: 1,
			input: null,
		}));

		const item: TranscriptItem = {
			kind: "tools",
			key: "tools-long",
			count: 12,
			summary: "ran 12 commands",
			failed: 0,
			running: 0,
			rows: [],
			callIds: stepsAll.map((s) => s.callId),
		};

		await show(
			<Transcript
				items={[item]}
				incidentId="inc-1"
				agent="Agent"
				steps={{
					all: stepsAll,
					open: new Set<number>([12]),
					onToggle: () => {},
					highlight: null,
					flagged: new Set<number>([6]),
					asks: [],
				}}
			/>,
		);

		// Step 6 is flagged and should be rendered in the document
		const renderedSteps = Array.from(
			container.querySelectorAll('[data-testid="step"]'),
		);
		const renderedTitles = renderedSteps.map(
			(el) => el.querySelector('[data-testid="step-title"]')?.textContent,
		);
		expect(renderedTitles).toContain("echo 6");

		// Two unfold buttons should exist with the exact requested text
		const unfoldButtons = Array.from(
			container.querySelectorAll('[data-testid="steps-unfold"]'),
		).map((b) => b.textContent);

		expect(unfoldButtons).toEqual(["2 more", "3 more"]);
	});

	// 395146a00 introduces TurnEnd review query, requiring QueryClientProvider.
	it("renders an edit-only finished turn with no turn-summary and turn-changes reading 'Changed 1 file' (#1101)", async () => {
		const opItem = op("brief", "started", "2026-11-03T10:00:00Z");
		const toolsItem: TranscriptItem = {
			kind: "tools",
			key: "turn-tools",
			count: 1,
			summary: "edited a.ts",
			failed: 0,
			running: 0,
			rows: [],
			callIds: ["c-edit"],
		};
		const proseItem: TranscriptItem = {
			kind: "prose",
			key: "p-done",
			text: "Turn finished successfully",
			at: "2026-11-03T10:02:00Z",
		};

		const editStep = {
			n: 1,
			callId: "c-edit",
			title: "edit a.ts",
			command: "edit a.ts",
			kind: "edit" as const,
			verb: "Edited",
			ok: true,
			unfinished: false,
			output: "",
			at: "2026-11-03T10:01:00Z",
			took: 1,
			input: null,
			node: "edit",
			path: "a.ts",
			edit: { path: "a.ts", add: 3, del: 1 },
		};

		await show(
			<Transcript
				items={[opItem, toolsItem, proseItem]}
				incidentId="inc-1"
				agent="Agent"
				steps={{
					all: [editStep as never],
					open: new Set<number>(),
					onToggle: () => {},
					highlight: null,
					flagged: new Set<number>(),
					asks: [],
				}}
			/>,
		);

		const summaryEl = container.querySelector('[data-testid="turn-summary"]');
		expect(summaryEl).toBeNull();

		const changesEl = container.querySelector('[data-testid="turn-changes"]');
		expect(changesEl).not.toBeNull();
		expect(changesEl?.textContent).toContain("Changed 1 file");
	});
});

describe("the user's own message (#1193)", () => {
	it("is the message menu's trigger: it carries the message surface and right-click opens the menu", async () => {
		const items: TranscriptItem[] = [
			{
				kind: "operator",
				key: "mine",
				text: "Raise the retries",
				at: "2026-11-03T10:00:00Z",
				state: "delivered",
				mode: "queue",
				attachments: [],
			},
		];
		await show(
			<Transcript items={items} incidentId={null} agent="Claude Code" />,
		);
		const own = container.querySelector('[data-testid="transcript-operator"]');
		expect(own?.getAttribute("data-surface")).toBe("message");
		await act(async () => {
			own?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		await vi.waitFor(() =>
			expect(
				document.querySelector('[role="menu"] [data-testid="menu-copy"]'),
			).not.toBeNull(),
		);
	});
});

describe("an ask a rewind superseded (#1193)", () => {
	const RUN = "00000000-0000-0000-0000-0000000000aa";
	const event = (e: Record<string, unknown>, seq: number) =>
		({
			runId: RUN,
			branchId: "asks",
			path: [],
			seq,
			ts: "2026-11-26T05:00:00.000Z",
			...e,
		}) as unknown as CanonicalEvent;
	const opened = event(
		{
			kind: "ask_opened",
			ask: {
				askId: "ask-1",
				kind: "question",
				requiresHost: false,
				source: { kind: "tool", tool: "pl_ask_user", requestId: "ask-1" },
				title: "Set the retries to 3 or 5?",
				questions: [
					{
						id: "q1",
						prompt: "Set the retries to 3 or 5?",
						multiSelect: false,
						allowOther: true,
						options: [
							{ id: "o1", label: "3" },
							{ id: "o2", label: "5" },
						],
					},
				],
			},
		},
		1,
	);
	it.each([
		["superseded", "Superseded by an edit"],
		["restarted", "Not answered: PrismaLens restarted"],
	] as const)("closed %s, reads one line, %s", async (outcome, line) => {
		const closed = event({ kind: "ask_closed", askId: "ask-1", outcome }, 2);
		const items = deriveTranscript([opened, closed], {
			run: { id: RUN, status: "completed", live: false },
		});
		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="OpenCode"
				steps={{
					all: [],
					open: new Set<number>(),
					onToggle: () => {},
					highlight: null,
					flagged: new Set<number>(),
					asks: [],
				}}
			/>,
		);
		expect(
			[...container.querySelectorAll('[data-testid="transcript-line"]')].map(
				(l) => l.textContent,
			),
		).toEqual([line]);
	});
});

describe("a thread's rewind rows (#1193)", () => {
	const RUN = "00000000-0000-0000-0000-0000000000aa";
	const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
	const OP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
	const event = (e: Record<string, unknown>, seq: number) =>
		({
			runId: RUN,
			branchId: "rewinds",
			path: [],
			seq,
			ts: "2026-11-26T05:00:00.000Z",
			...e,
		}) as unknown as CanonicalEvent;
	const rewound = (rewindId: string, seq: number) =>
		event(
			{
				kind: "thread_rewound",
				rewindId,
				fromSeq: 1,
				turns: 1,
				messageOrdinal: 1,
				throughOrdinal: 2,
				journals: {},
				reverted: [],
				kept: [],
				priorSessions: { agentSessions: null },
				session: "fork",
				by: { kind: "you" },
			},
			seq,
		);
	const interrupted = event(
		{ kind: "rewind_interrupted", op: OP, written: [] },
		10,
	);
	const restored = (kept: { repo: string; path: string; why: string }[]) =>
		event(
			{
				kind: "rewind_restored",
				op: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
				of: OP,
				journals: {},
				restored: [{ repo: "app", path: "src/a.ts" }],
				kept,
			},
			11,
		);
	async function showRows(events: CanonicalEvent[]) {
		const items = deriveTranscript(events, {
			run: { id: RUN, status: "completed", live: false },
			nodes: hasTranscriptNode,
		});
		await show(
			<RewindRowsProvider
				value={{
					threadId: "11111111-1111-1111-1111-111111111111",
					open: () => {},
					...rewindRowsOf(events),
				}}
			>
				<Transcript
					items={items}
					incidentId="inc-1"
					agent="OpenCode"
					steps={{
						all: [],
						open: new Set<number>(),
						onToggle: () => {},
						highlight: null,
						flagged: new Set<number>(),
						asks: [],
					}}
				/>
			</RewindRowsProvider>,
		);
	}

	it("after edits A then B and an Undo of B, offers Undo on A's row and on no other", async () => {
		await showRows([
			rewound(A, 1),
			rewound(B, 2),
			event(
				{
					kind: "rewind_undone",
					rewindId: B,
					journals: {},
					restored: [],
					kept: [],
					replacedSessions: { agentSessions: null },
				},
				3,
			),
		]);
		expect(
			[...container.querySelectorAll('[data-testid="rewind-fold"]')].map(
				(row) => [
					row.textContent?.startsWith("Edit undone") ? "undone" : "live",
					!!row.querySelector('[data-testid="rewind-fold-undo"]'),
				],
			),
		).toEqual([
			["live", true],
			["undone", false],
		]);
	});

	it("keeps Restore on an interrupted rewind whose restore left paths", async () => {
		await showRows([
			interrupted,
			restored([{ repo: "app", path: "src/b.ts", why: "damaged" }]),
		]);
		expect(
			container.querySelector('[data-testid="rewind-interrupted-restore"]')
				?.textContent,
		).toBe("Restore");
	});

	it("hides Restore on an interrupted rewind whose restore left nothing", async () => {
		await showRows([interrupted, restored([])]);
		expect(
			container.querySelector('[data-testid="rewind-interrupted"]')
				?.textContent,
		).toBe("Rewind interrupted · 0 files may have changed · restored");
	});
});

function makeRunClock(runId: string, baseIso: string) {
	const baseMs = Date.parse(baseIso);
	const at = (s: number) => new Date(baseMs + s * 1000).toISOString();
	const ev = (seq: number, body: Record<string, unknown>): CanonicalEvent =>
		({
			runId,
			branchId: "main",
			path: [],
			seq,
			label: null,
			ts: at(seq),
			...body,
		}) as unknown as CanonicalEvent;
	return { at, ev };
}

describe("refused or unfinished write/edit calls in rendered Transcript", () => {
	const RUN = "00000000-0000-0000-0000-0000000000bb";
	const ASK = "00000000-0000-0000-0000-0000000000c1";
	const { at, ev } = makeRunClock(RUN, "2026-11-26T06:00:00Z");

	async function renderEditRun(
		toolName: "Write" | "Edit",
		tail: CanonicalEvent[],
		status: "cancelled" | "completed",
	) {
		const args =
			toolName === "Write"
				? { path: "src/a.ts", content: "export const a = 1;\n" }
				: { path: "src/a.ts", old_string: "a", new_string: "b" };
		const events: CanonicalEvent[] = [
			ev(1, {
				kind: "operator_message",
				text: `${toolName} src/a.ts`,
				mode: "queue",
				delivered: true,
			}),
			ev(2, {
				kind: "agent_step",
				text: "",
				toolCalls: [{ toolCallId: "call-1", name: toolName, args }],
			}),
			ev(3, {
				kind: "permission_ask",
				askId: ASK,
				title: `${toolName} src/a.ts`,
				detail: "src/a.ts",
				toolKind: "edit",
				toolCallId: "call-1",
				expiresAt: at(600),
			}),
			...tail,
		];
		const items = deriveTranscript(events, {
			run: {
				id: RUN,
				status,
				live: false,
				completedAt: events.at(-1)?.ts ?? at(4),
			},
		});
		const allSteps = deriveSteps(events, { ended: true });
		const asks = deriveAsks(events, allSteps, { live: false });
		await show(
			<Transcript
				items={items}
				incidentId="inc-1"
				agent="OpenCode"
				steps={{
					all: allSteps,
					open: new Set<number>(),
					onToggle: () => {},
					highlight: null,
					flagged: new Set<number>(),
					asks,
				}}
			/>,
		);
	}

	it.each([
		["Write", "stopped"],
		["Write", "restarted"],
		["Edit", "stopped"],
		["Edit", "restarted"],
	] as const)(
		"renders 'Nothing ran' and no 'Changed' for a %s call with a failed result and permission ask closed as %s",
		async (toolName, outcome) => {
			await renderEditRun(
				toolName,
				[
					ev(4, { kind: "permission_answer", askId: ASK, outcome }),
					ev(5, {
						kind: "tool_result",
						result: {
							name: toolName,
							toolCategory: "file",
							toolCallId: "call-1",
							source: `${toolName}(src/a.ts)`,
							ok: false,
							preview: "Denied",
						},
					}),
				],
				outcome === "stopped" ? "cancelled" : "completed",
			);
			expect(
				container.querySelector('[data-testid="tools-expand"] span.truncate')
					?.textContent,
			).toBe("Nothing ran");
			expect(
				container.querySelector('[data-testid="turn-changes"]'),
			).toBeNull();
			expect(container.textContent).not.toContain("Wrote");
			expect(container.textContent).not.toContain("Edited");
			expect(container.textContent).not.toContain("Changed");
		},
	);

	it("renders '1 file operation failed' and no change summary for an approved edit that fails", async () => {
		await renderEditRun(
			"Edit",
			[
				ev(4, { kind: "permission_answer", askId: ASK, outcome: "allowed" }),
				ev(5, {
					kind: "tool_result",
					result: {
						name: "Edit",
						toolCategory: "file",
						toolCallId: "call-1",
						source: "Edit(src/a.ts)",
						ok: false,
						preview: "File does not exist",
					},
				}),
			],
			"completed",
		);
		expect(
			container.querySelector('[data-testid="tools-expand"] span.truncate')
				?.textContent,
		).toBe("1 file operation failed");
		expect(container.querySelector('[data-testid="turn-changes"]')).toBeNull();
		expect(container.textContent).not.toContain("Changed");
	});

	it("renders '1 not finished' and no 'Changed' when stopped before a Write call returns a result", async () => {
		await renderEditRun(
			"Write",
			[ev(4, { kind: "error", message: "investigation cancelled" })],
			"cancelled",
		);
		expect(
			container.querySelector('[data-testid="tools-expand"] span.truncate')
				?.textContent,
		).toBe("1 not finished");
		expect(container.querySelector('[data-testid="turn-changes"]')).toBeNull();
		expect(container.textContent).not.toContain("Wrote");
		expect(container.textContent).not.toContain("Changed");
	});
});

describe("resumed chat follow-up Stop in rendered Transcript", () => {
	const RUN = "00000000-0000-0000-0000-0000000000cc";
	const { at, ev } = makeRunClock(RUN, "2026-11-26T07:00:00Z");

	it.each([
		[
			"explicit terminal error",
			[ev(30, { kind: "error", message: "investigation cancelled" })],
			`Stopped by you at ${formatClock(at(30))}.`,
		],
		[
			"dropped terminal event",
			[],
			`Stopped by you at ${formatClock(at(30))} after 29s.`,
		],
	] as const)(
		"renders no Stop in the completed first turn and one Stop after the resumed follow-up (%s)",
		async (_label, tail, stopText) => {
			const events: CanonicalEvent[] = [
				ev(1, {
					kind: "operator_message",
					text: "Why did latency jump?",
					mode: "queue",
					delivered: true,
				}),
				ev(5, {
					kind: "agent_step",
					text: "The TTL was lowered to 5s.",
					toolCalls: [],
				}),
				ev(6, { kind: "branch_done", reason: "submitted" }),
				ev(20, {
					kind: "operator_message",
					text: "What changed it?",
					mode: "queue",
					delivered: true,
					resumed: [{ name: "api", head: "1a2b3c4" }],
					followUp: "chat",
				}),
				...tail,
			];
			const items = deriveTranscript(events, {
				run: {
					id: RUN,
					kind: "chat",
					status: "cancelled",
					live: false,
					startedAt: at(1),
					completedAt: at(30),
					error: "Chat stopped",
					lastTurnOutcome: "stopped",
				},
			});

			await show(
				<Transcript
					items={items}
					incidentId={null}
					agent="Claude Code"
					chat
					foldTurns={{ live: false }}
				/>,
			);

			const ends = container.querySelectorAll('[data-testid="transcript-end"]');
			expect(ends).toHaveLength(1);
			const sequence = Array.from(
				container.querySelectorAll(
					'[data-testid="transcript-operator"], [data-testid="transcript-end"]',
				),
			).map((el) => el.getAttribute("data-testid"));
			expect(sequence).toEqual([
				"transcript-operator",
				"transcript-operator",
				"transcript-end",
			]);
			expect(ends[0]?.textContent).toBe(stopText);
		},
	);
});

async function showTurn(runId: string, events: CanonicalEvent[], api?: ApiMap) {
	const items = deriveTranscript(events, {
		run: {
			id: runId,
			status: "completed",
			live: false,
			completedAt: events.at(-1)?.ts ?? null,
		},
	});
	const all = deriveSteps(events, { ended: true });
	const ui = (
		<Transcript
			items={items}
			incidentId={null}
			agent="OpenCode"
			foldTurns={{ live: false }}
			{...(api
				? {
						runId,
						links: { threadId: runId, href: () => "", open: () => {} },
					}
				: {})}
			steps={{
				all,
				open: new Set<number>(),
				onToggle: () => {},
				highlight: null,
				flagged: new Set<number>(),
				asks: deriveAsks(events, all, { live: false }),
			}}
		/>
	);
	app = await renderWithApp(ui, { api });
	container = app.container;
}

const textOf = (testId: string) =>
	container.querySelector(`[data-testid="${testId}"]`)?.textContent;

const editResult = (callId: string) => ({
	kind: "tool_result",
	result: {
		name: "edit",
		toolCategory: "file",
		toolCallId: callId,
		source: "edit",
		ok: true,
		preview: "",
	},
});

describe("a finished turn's edit totals", () => {
	const RUN = "00000000-0000-0000-0000-0000000000dd";
	const { ev } = makeRunClock(RUN, "2026-11-26T08:00:00Z");
	const turn = (second: Record<string, unknown>) => [
		ev(1, {
			kind: "operator_message",
			text: "Add farewell",
			mode: "queue",
			delivered: true,
		}),
		ev(2, {
			kind: "agent_step",
			text: "",
			toolCalls: [
				{
					toolCallId: "c1",
					name: "edit",
					args: { filePath: "src/greet.js" },
				},
				{ toolCallId: "c2", name: "edit", args: second },
			],
		}),
		ev(3, editResult("c1")),
		ev(4, editResult("c2")),
		ev(11, { kind: "agent_step", text: "Done.", toolCalls: [] }),
	];

	it.each([
		["neither edit carries counts", { filePath: "test/greet.test.js" }],
		[
			"only one edit carries counts",
			{ path: "test/greet.test.js", old_string: "a", new_string: "a\nb" },
		],
	])("names the edited files with no line totals when %s", async (_, args) => {
		await showTurn(RUN, turn(args));
		expect(textOf("turn-fold")).toBe("Worked for 10s · Edited 2 files");
		expect(textOf("turn-changes-toggle")).toBe("Changed 2 files");
		expect(
			container.querySelector('[data-testid="turn-changes"]'),
		).not.toBeNull();
		expect(textOf("turn-changes")).not.toMatch(/[+−]\d/);
	});

	const file = (path: string, additions: number, deletions: number) => ({
		path,
		status: "modified",
		additions,
		deletions,
	});

	it.each([
		["its one repo", false],
		["one of its two repos", true],
	])(
		"keeps its own edits when %s has no end snapshot and a later turn ran",
		async (_, two) => {
			const getChanges = vi.fn(({ query }: { query: { scope?: string } }) => ({
				repos: [
					...(two
						? [
								{
									state: "ok",
									repo: "complete",
									files: [file("src/greet.js", 3, 0)],
									additions: 3,
									deletions: 0,
									scoped: { turns: [{ seq: 2 }], live: false },
								},
							]
						: []),
					query.scope === "all"
						? {
								state: "ok",
								repo: "project",
								files: [file("src/greet.js", 3, 0), file("later.js", 9, 0)],
								additions: 12,
								deletions: 0,
								scoped: { turns: [{ seq: 2 }], live: false },
							}
						: {
								state: "unavailable",
								repo: "project",
								reason: "no-snapshot",
							},
				],
			}));
			await showTurn(
				RUN,
				[
					...turn({ filePath: "test/greet.test.js" }),
					ev(12, {
						kind: "operator_message",
						text: "Now the later one",
						mode: "queue",
						delivered: true,
					}),
					ev(14, { kind: "agent_step", text: "Done again.", toolCalls: [] }),
				],
				{ "investigations.getChanges": getChanges },
			);
			const asked = () =>
				getChanges.mock.calls.some(([c]) => c.query.scope === "turn");
			for (let i = 0; i < 100 && !asked(); i++)
				await act(() => new Promise((done) => setTimeout(done, 0)));
			for (let i = 0; i < 5; i++)
				await act(() => new Promise((done) => setTimeout(done, 0)));
			expect(asked()).toBe(true);
			expect(textOf("turn-fold")).toBe("Worked for 10s · Edited 2 files");
		},
	);

	it("shows the turn's snapshot totals on both its lines", async () => {
		await showTurn(RUN, turn({ filePath: "test/greet.test.js" }), {
			"investigations.getChanges": ({
				query,
			}: {
				query: { scope?: string };
			}) => ({
				repos: [
					{
						state: "ok",
						repo: "project",
						files: [
							file("src/greet.js", 3, 0),
							file("test/greet.test.js", 4, 1),
							// The whole run holds more than this turn.
							...(query.scope === "all" ? [file("earlier.js", 20, 5)] : []),
						],
						additions: query.scope === "all" ? 27 : 7,
						deletions: query.scope === "all" ? 6 : 1,
						...(query.scope === "all"
							? { scoped: { turns: [{ seq: 2 }] } }
							: {}),
					},
				],
			}),
		});
		// No gap between ticks: a query that lands outside act warns and fails CI.
		for (let i = 0; i < 100 && textOf("turn-changes-open") !== "+7 −1"; i++)
			await act(() => new Promise((done) => setTimeout(done, 0)));
		expect(textOf("turn-changes-open")).toBe("+7 −1");
		expect(textOf("turn-fold")).toBe("Worked for 10s · Edited 2 files +7 −1");
	});
});

describe("Worked for leaves out waiting on the person", () => {
	const RUN = "00000000-0000-0000-0000-0000000000ee";
	const { at, ev } = makeRunClock(RUN, "2026-11-26T09:00:00Z");
	const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
	const permission = (n: number, from: number, to: number) => [
		ev(from, {
			kind: "permission_ask",
			askId: id(n),
			title: "edit a.ts",
			detail: "a.ts",
			toolKind: "edit",
			toolCallId: "c1",
		}),
		ev(to, { kind: "permission_answer", askId: id(n), outcome: "allowed" }),
	];
	const question = (
		n: number,
		from: number,
		to: number,
		source: Record<string, string> = { kind: "agent" },
	) => [
		ev(from, {
			kind: "ask_opened",
			ask: {
				askId: id(n),
				threadId: RUN,
				kind: "question",
				requiresHost: false,
				source,
				title: "Which region?",
				openedAt: at(from),
				questions: [
					{
						id: "q",
						prompt: "Which region?",
						multiSelect: false,
						allowOther: false,
						options: [
							{ id: "a", label: "us-east-2" },
							{ id: "b", label: "eu-west-1" },
						],
					},
				],
			},
		}),
		ev(to, {
			kind: "ask_closed",
			askId: id(n),
			outcome: "answered",
			answer: { kind: "question", answers: { q: ["a"] } },
		}),
	];

	it.each([
		["a permission wait", permission(1, 10, 130), 140, "20s"],
		["a question wait", question(2, 10, 190), 200, "20s"],
		[
			"a permission wait and a question wait",
			[...permission(1, 10, 130), ...question(2, 140, 320)],
			340,
			"40s",
		],
		[
			"overlapping waits, counted once",
			[...permission(1, 10, 130), ...permission(3, 40, 160)],
			170,
			"20s",
		],
		[
			"nothing for a tool's question the agent works past",
			question(4, 10, 90, {
				kind: "tool",
				tool: "pl_ask_user",
				requestId: id(4),
			}),
			100,
			"1m 40s",
		],
	])("subtracts %s", async (_, waits, end, shown) => {
		const events = [
			ev(0, {
				kind: "operator_message",
				text: "Edit a.ts",
				mode: "queue",
				delivered: true,
			}),
			ev(5, {
				kind: "agent_step",
				text: "",
				toolCalls: [
					{ toolCallId: "c1", name: "edit", args: { filePath: "a.ts" } },
				],
			}),
			...waits,
			ev(end - 5, editResult("c1")),
			ev(end, { kind: "agent_step", text: "Done.", toolCalls: [] }),
		].sort((a, b) => a.seq - b.seq);
		await showTurn(RUN, events);
		expect(textOf("turn-fold")?.split(" · ")[0]).toBe(`Worked for ${shown}`);
	});
});

describe("what the agent got, from a message's details (#1166)", () => {
	const RUN_ID = "00000000-0000-4000-8000-000000000001";
	const INPUT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
	const inputs = [
		{
			runId: RUN_ID,
			inputId: INPUT_ID,
			attempt: 1,
			chars: 2040,
			recorded: true,
		},
	];
	const api: ApiMap = {
		"investigations.turnInput": {
			id: INPUT_ID,
			seq: 1,
			attempt: 1,
			chars: 2040,
			parts: [{ type: "text", text: "Read the deploy note" }],
		},
	};
	const sent: TranscriptItem = {
		kind: "operator",
		key: "main-2",
		text: "Read the deploy note",
		at: "2026-11-03T10:00:00Z",
		state: "delivered",
		mode: "queue",
		attachments: [],
		inputs,
	};
	const q = (testId: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	const click = (el: HTMLElement | null) =>
		act(async () => {
			el?.click();
		});
	// The details body is lazy and fetches; let it land inside the test so React sees no late update.
	const bodyShown = async () => {
		const text = () => q("turn-input-part")?.querySelector("pre")?.textContent;
		for (let i = 0; i < 100 && text() === undefined; i++)
			await act(() => new Promise((r) => setTimeout(r, 10)));
		expect(text()).toBe("Read the deploy note");
	};

	it("opens from a button on the message, shows the label, and closes by that label with focus back on the message", async () => {
		const scroll = Element.prototype.scrollIntoView;
		// Newer Chrome returns a promise; an effect that returned it crashed the page.
		Element.prototype.scrollIntoView = () =>
			Promise.resolve() as unknown as undefined;
		try {
			app = await renderWithApp(
				<Transcript items={[sent]} incidentId={null} agent="Claude Code" />,
				{ api },
			);
			container = app.container;
			const open = q("turn-input-open");
			expect(open?.getAttribute("aria-label")).toBe("What the agent got");
			expect(open?.getAttribute("aria-expanded")).toBe("false");
			expect(q("turn-input")).toBeNull();

			await click(open);
			expect(q("turn-input-open")?.getAttribute("aria-expanded")).toBe("true");
			expect(q("turn-input")).not.toBeNull();
			expect(q("turn-input-label")?.textContent).toBe(
				"What the agent got · about 510 tokens · exact",
			);
			await bodyShown();

			await click(q("turn-input-label"));
			expect(q("turn-input")).toBeNull();
			expect(q("turn-input-open")?.getAttribute("aria-expanded")).toBe("false");
			expect(document.activeElement).toBe(q("transcript-operator"));
		} finally {
			Element.prototype.scrollIntoView = scroll;
		}
	});

	it("shows nothing of what it got for a message the agent got no recorded input for", async () => {
		await show(
			<Transcript
				items={[{ ...sent, inputs: undefined }]}
				incidentId={null}
				agent="Claude Code"
			/>,
		);
		expect(q("turn-input-open")).toBeNull();
		expect(q("turn-input")).toBeNull();
	});

	const handoff = (input: string): TranscriptItem => ({
		kind: "divider",
		key: "session-main-2",
		text: "New session · OpenCode · handed off from Claude Code. It got the report.",
		session: {
			how: "handoff",
			cause: "follow_up",
			harness: "opencode",
			model: null,
			from: "claude-code",
			carried: "the report",
		},
		input,
	});

	it("opens the same details from a handoff divider's What it got", async () => {
		app = await renderWithApp(
			<Transcript
				items={[handoff("main-2"), sent]}
				incidentId={null}
				agent="OpenCode"
			/>,
			{ api },
		);
		container = app.container;
		expect(q("transcript-divider")?.getAttribute("data-session")).toBe(
			"handoff",
		);
		expect(q("turn-input")).toBeNull();
		await click(q("session-what-it-got"));
		expect(q("turn-input")).not.toBeNull();
		expect(q("turn-input-label")?.textContent).toBe(
			"What the agent got · about 510 tokens · exact",
		);
		await bodyShown();
	});

	it("opens the details from a handoff divider when the turn's message is PrismaLens's restart row", async () => {
		const restart: TranscriptItem = {
			...sent,
			restart: {
				stoppedAt: "2026-11-03T09:00:00Z",
				resumedAt: "2026-11-03T09:05:00Z",
				by: "auto",
			},
		} as TranscriptItem;
		app = await renderWithApp(
			<Transcript
				items={[handoff("main-2"), restart]}
				incidentId={null}
				agent="OpenCode"
			/>,
			{ api },
		);
		container = app.container;
		expect(q("transcript-restart")).not.toBeNull();
		expect(q("turn-input-label")).toBeNull();
		await click(q("session-what-it-got"));
		expect(q("turn-input-label")?.textContent).toBe(
			"What the agent got · about 510 tokens · exact",
		);
		await bodyShown();
	});

	it("gives a delivered row from another thread the same button", async () => {
		const received: TranscriptItem = {
			kind: "node",
			key: "main-3",
			event: {
				kind: "thread_message",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 3,
				label: null,
				ts: "2026-11-03T10:00:00Z",
				direction: "received",
				peerId: "peer",
				peerLink: "/threads/peer",
				peerTitle: "Checkout 502s",
				mode: "queue",
				text: "Pool is saturated",
			} as CanonicalEvent,
			inputs,
		};
		app = await renderWithApp(
			<Transcript items={[received]} incidentId={null} agent="Claude Code" />,
			{ api },
		);
		container = app.container;
		const open = q("turn-input-open");
		expect(open?.getAttribute("aria-label")).toBe("What the agent got");
		expect(q("turn-input")).toBeNull();
		await click(open);
		expect(q("turn-input-label")?.textContent).toBe(
			"What the agent got · about 510 tokens · exact",
		);
		await bodyShown();
	});
});
