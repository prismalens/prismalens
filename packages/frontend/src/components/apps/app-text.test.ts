// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ToolClientEvent } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { formatDate } from "@/lib/format-time";
import { client, limits } from "@/test/tool-clients";
import {
	answerError,
	eventLine,
	kindLabel,
	limitsLine,
	offLine,
	projectsLine,
} from "./app-text";

const names = new Map([["p1", "demo/alpha"]]);

it("names an agent app by its agent and any other as Another app", () => {
	expect([
		kindLabel("claude-code"),
		kindLabel("codex"),
		kindLabel("other"),
	]).toEqual(["Claude Code", "Codex", "Another app"]);
});

it("never reads an empty project list as every project", () => {
	expect([
		projectsLine(null, names),
		projectsLine([], names),
		projectsLine(["p1"], names),
		projectsLine(["gone"], names),
		projectsLine(["p1", "p2"], names),
	]).toEqual([
		"All projects",
		"No projects",
		"demo/alpha",
		"1 project",
		"2 projects",
	]);
});

it("says how far an app may go, and Read only in place of a level", () => {
	expect(limitsLine(limits({ level: "full-access" }), names)).toBe(
		"Up to Full access · All projects",
	);
	expect(
		limitsLine(
			limits({ scope: "view", level: "full-access", projects: [] }),
			names,
		),
	).toBe("Read only · No projects");
});

it("says why an app is off, with the day only for a disconnect", () => {
	const at = "2026-10-12T10:00:00Z";
	const off = (offReason: "disconnected" | "unused" | "token_reused" | "reset") =>
		offLine(client({ state: "off", offReason, offAt: at }));
	expect([
		off("disconnected"),
		off("unused"),
		off("token_reused"),
		off("reset"),
		offLine(client({ state: "off", offReason: "disconnected", offAt: null })),
	]).toEqual([
		`Disconnected ${formatDate(at)}`,
		"Not used for 30 days",
		"Signed out: its sign-in may have been copied",
		"Signed out: PrismaLens lost its list of disconnected apps",
		"Disconnected",
	]);
});

const event = (over: Partial<ToolClientEvent>): ToolClientEvent => ({
	id: "e1",
	at: "2026-10-12T10:00:00Z",
	by: "app",
	what: "read",
	thread: null,
	count: 1,
	reason: null,
	...over,
});

describe("an activity line", () => {
	it("says what was done, how often, and why it was refused", () => {
		expect([
			eventLine(event({})),
			eventLine(event({ what: "sent", count: 3 })),
			eventLine(event({ what: "denied", reason: "view_only", count: 2 })),
			eventLine(event({ what: "denied", reason: "some_projects" })),
		]).toEqual([
			"Read",
			"Sent a message, 3 times",
			"Refused: it can only read, 2 times",
			"Refused: it isn't allowed all projects",
		]);
	});

	it("leaves out a reason it has no words for", () => {
		expect(eventLine(event({ what: "denied", reason: "newer_reason" }))).toBe(
			"Refused",
		);
	});
});

const refusal = (data: object) => Object.assign(new Error("raw"), { data });

it("words the code's refusals with the tries left", () => {
	expect([
		answerError(refusal({ reason: "code_needed", triesLeft: 5 }))?.message,
		answerError(refusal({ reason: "code_wrong", triesLeft: 4 }))?.message,
		answerError(refusal({ reason: "code_wrong", triesLeft: 1 }))?.message,
		answerError(null),
	]).toEqual([
		"Enter the code shown on the sign-in page.",
		"Wrong code. 4 tries left.",
		"Wrong code. 1 try left.",
		null,
	]);
});
