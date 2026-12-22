// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deriveTranscript, pinnedTo } from "@/lib/investigation-events";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Transcript } from "./Transcript";
import { followUpState, mergeRunEvents } from "./useInvestigationRun";

const runId = "11111111-1111-4111-8111-111111111111";
const at = "2026-09-30T10:00:00.000Z";
const step = (seq: number, text: string): CanonicalEvent => ({
	kind: "agent_step",
	runId,
	branchId: "run",
	path: [],
	seq,
	ts: at,
	text,
	toolCalls: [],
});
const followUp = (seq: number, resumed: { name: string; head: string }[]): CanonicalEvent => ({
	kind: "operator_message",
	runId,
	branchId: "run",
	path: [],
	seq,
	ts: at,
	text: "Why the pool?",
	mode: "queue",
	delivered: true,
	resumed,
});

describe("mergeRunEvents (#747)", () => {
	it("keeps the stored history and appends a follow-up's live events once each", () => {
		const history = [step(0, "first"), step(1, "second")];
		const live = [step(1, "second"), followUp(2, []), step(3, "answer")];
		expect(mergeRunEvents(history, live).map((e) => e.seq)).toEqual([0, 1, 2, 3]);
	});
});

describe("followUpState (#747)", () => {
	it("is never resumable while the run is live", () => {
		expect(followUpState({ status: "running", resumable: true })).toEqual({
			resumable: false,
			continuable: false,
			resumeBlockedReason: null,
		});
		expect(followUpState({ status: "cancelled", resumable: true, continuable: true }).continuable).toBe(true);
		expect(followUpState({ status: "completed", resumable: true }).resumable).toBe(true);
		expect(
			followUpState({
				status: "failed",
				resumable: false,
				resumeBlockedReason: "Local agent can't reopen a finished session, so a new session starts from the thread's record.",
			}).resumeBlockedReason,
		).toBe("Local agent can't reopen a finished session, so a new session starts from the thread's record.");
	});
});

describe("the follow-up divider (#747)", () => {
	it("names every repo with its short commit, or just the commit for one", () => {
		expect(
			pinnedTo({
				repos: [
					{ name: "api", head: "1a2b3c4d5e6f" },
					{ name: "worker", head: "5d6e7f8a9b0c" },
				],
			}),
		).toBe("api@1a2b3c4, worker@5d6e7f8");
		expect(pinnedTo({ repos: [{ name: "repo", head: "1a2b3c4d5e6f" }] })).toBe("1a2b3c4");
	});

	// The divider joins the follow-up's hover meta (META_ROW.resumed, #1101 operator review 2026-11-15).
	it("puts the resumed line in the follow-up message's meta, not a row of its own", () => {
		const items = deriveTranscript(
			[step(0, "The pool is exhausted."), followUp(1, [{ name: "repo", head: "1a2b3c4d5e6f" }])],
		);
		expect(items.map((i) => i.kind)).toEqual(["prose", "divider", "operator"]);
		const html = renderToStaticMarkup(
			createElement(TooltipProvider, null, createElement(Transcript, { items, incidentId: "inc-1", agent: "OpenCode" })),
		);
		expect(html).not.toContain('data-testid="transcript-divider"');
		const meta = /data-testid="message-meta">(.*?)<\/span><p/.exec(html)?.[1] ?? "";
		expect(meta.replace(/<[^>]+>/g, "")).toMatch(
			/^You, \d\d:\d\d, continued the run, Resumed in the same session, code at 1a2b3c4$/,
		);
	});
});
