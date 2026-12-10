// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Fixes } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	causeCategory,
	commandOf,
	endedRun,
	failedStrip,
	type FixOption,
	fixStage,
	liveCheck,
	nextStrip,
	noteOf,
	nothingToRun,
	splitOptions,
	startsRun,
} from "./fixes";

const opt: FixOption = {
	id: "a",
	index: 0,
	kind: "stop-impact",
	title: "Roll back booklogr-api to v1.41",
	detail: "Undo deploy v1.42",
	command: "kubectl rollout undo deployment/booklogr-api",
	facts: [],
	priority: "high",
	readOnly: false,
	appliedAt: null,
	lastCheck: null,
	canUndo: false,
	unlinked: false,
};

const base = {
	ended: false,
	cleared: false,
	runs: 1,
	live: null,
	failed: null,
	reported: true,
	option: opt,
	checkable: true,
	hasNextOption: true,
};

const firing = [{ status: "triggered", resolvedAt: null }];

describe("splitOptions", () => {
	it("keeps stop-impact options in rank order, at most three, and the lasting fix", () => {
		const o = (index: number, kind: FixOption["kind"]) => ({ ...opt, id: String(index), index, kind });
		const fixes: Fixes = {
			investigationId: "r",
			flagged: false,
			options: [o(4, "stop-impact"), o(0, "probe"), o(1, "stop-impact"), o(2, "lasting"), o(3, "stop-impact"), o(5, "stop-impact")],
		};
		const r = splitOptions(fixes);
		expect(r.stop.map((s) => s.id)).toEqual(["1", "3", "4"]);
		expect(r.lasting?.id).toBe("2");
		expect(splitOptions(undefined)).toEqual({ stop: [], lasting: null });
	});
});

describe("fixStage", () => {
	it("is ready until applied, then applied, then checked", () => {
		const input = {
			option: opt,
			copied: true,
			checking: false,
			check: null,
			alerts: firing,
		};
		expect(fixStage(input)).toMatchObject({ stage: "ready", copied: true });
		const applied = {
			...input,
			option: { ...opt, appliedAt: "2026-10-11T12:20:00Z" },
		};
		expect(fixStage(applied).stage).toBe("applied");
		expect(
			fixStage({
				...applied,
				check: { verdict: "not_yet", at: "2026-10-11T12:23:00Z" },
			}).stage,
		).toBe("checked");
		// After a reload the option's own last check stands.
		expect(
			fixStage({
				...applied,
				option: {
					...applied.option,
					lastCheck: { verdict: "it_worked", at: "2026-10-11T12:30:00Z" },
				},
			}).stage,
		).toBe("worked");
		// A check from before the option was applied again does not count.
		expect(
			fixStage({
				...applied,
				check: { verdict: "not_yet", at: "2026-10-11T12:10:00Z" },
			}).stage,
		).toBe("applied");
	});

	it("worked only when every alert cleared after it was applied", () => {
		const applied = {
			option: { ...opt, appliedAt: "2026-10-11T12:20:00Z" },
			copied: false,
			checking: false,
			check: null,
		};
		expect(
			fixStage({
				...applied,
				alerts: [{ status: "resolved", resolvedAt: "2026-10-11T12:31:00Z" }],
			}),
		).toMatchObject({ stage: "worked", clearedAt: "2026-10-11T12:31:00Z" });
		expect(
			fixStage({
				...applied,
				alerts: [{ status: "resolved", resolvedAt: "2026-10-11T12:00:00Z" }],
			}).stage,
		).toBe("applied");
	});
});

describe("walk 8 packet 3 on the Next strip", () => {
	const at = "2026-10-11T12:20:00Z";
	const notYet = (extra: object, value: number | null, checkedAt = "2026-10-11T12:20:20Z") =>
		nextStrip({
			...base,
			...extra,
			stage: { stage: "checked", appliedAt: at, check: { verdict: "not_yet", at: checkedAt, value } },
		}).text;

	it("never offers Copy for a flagged command away from its warning (w8-19)", () => {
		const ready = nextStrip({ ...base, flagged: true, stage: { stage: "ready", copied: false, copyFailed: false } });
		expect(ready.primary).toBeUndefined();
		expect(ready.text).toMatch(/flagged text that tried to instruct it; read the command and its warning under Stop the impact/);
		const copied = nextStrip({ ...base, flagged: true, stage: { stage: "ready", copied: true, copyFailed: false } });
		expect(copied.primary?.id).toBe("applied");
		expect(copied.secondary).toBeUndefined();
	});

	it("words a reloaded check by the rule's operator, never 'over' for == 0 (w8-20)", () => {
		expect(notYet({ threshold: { op: "==", value: 0 } }, null)).toMatch(/^Not yet: still matching the alert's rule at /);
		expect(notYet({ threshold: { op: "<", value: 1 } }, null)).toMatch(/^Not yet: still under the alert threshold at /);
		expect(notYet({ threshold: { op: ">", value: 1 } }, null)).toMatch(/^Not yet: still over the alert threshold at /);
		expect(notYet({ threshold: { op: "==", value: 0 } }, 0)).toMatch(/^Not yet: 0 at /);
	});

	it("says 'at or' on the side of the rule that includes the threshold (#834 review)", () => {
		expect(notYet({ threshold: { op: ">=", value: 1 } }, null)).toMatch(/^Not yet: still at or above the alert threshold at /);
		expect(notYet({ threshold: { op: "<=", value: 1 } }, null)).toMatch(/^Not yet: still at or below the alert threshold at /);
		const cleared = (op: ">" | ">=" | "<" | "<=") =>
			nextStrip({
				...base,
				threshold: { op, value: 1 },
				stage: { stage: "checked", appliedAt: at, check: { verdict: "below_threshold", at, value: null } },
			}).text;
		expect(cleared(">")).toMatch(/^At or below the alert threshold at /);
		expect(cleared(">=")).toMatch(/^Below the alert threshold at /);
		expect(cleared("<")).toMatch(/^At or above the alert threshold at /);
		expect(cleared("<=")).toMatch(/^Above the alert threshold at /);
	});

	it("shows the cause you recorded at Resolve (w8-21)", () => {
		const s = nextStrip({ ...base, ended: true, cause: "booklogr-api container stopped", option: null, stage: null });
		expect(s.text).toBe(
			"Resolved. Your recorded cause: booklogr-api container stopped. If the alert fires again, PrismaLens opens a new incident and links it here.",
		);
		expect(nextStrip({ ...base, ended: true, option: null, stage: null }).text).toMatch(/^Resolved\. If the alert/);
	});

	it("says just after you applied it inside a minute (w8-22)", () => {
		expect(notYet({}, 0)).toMatch(/, just after you applied it\./);
		expect(notYet({}, 0, "2026-10-11T12:21:10Z")).toMatch(/, 1 minute after you applied it\./);
	});
});

describe("causeCategory (#673 w9-3)", () => {
	it("Given the standing report's category, Then the header shows it", () => {
		expect(causeCategory(null, "infrastructure")).toBe("infrastructure");
	});

	it("Given a report that named a cause but no category, Then no Cause fact reads 'Unknown'", () => {
		expect(causeCategory(null, "unknown")).toBeNull();
		expect(causeCategory(undefined, undefined)).toBeNull();
	});

	it("Given a category you recorded at Resolve, Then it wins (w8-21)", () => {
		expect(causeCategory("config", "infrastructure")).toBe("config");
		expect(causeCategory("unknown", "infrastructure")).toBe("unknown");
	});
});

describe("startsRun (#834 review)", () => {
	it("holds only the Next actions that start a run until the box's agent loads", () => {
		expect(startsRun("investigate")).toBe(true);
		expect(startsRun("retry")).toBe(true);
		for (const id of ["copy", "applied", "check", "resolve", "watch"] as const)
			expect(startsRun(id)).toBe(false);
	});
});

describe("a sentence where the command goes (#673 w8-15)", () => {
	// Walk 8, Run 4: "Hold off on rolling back 8a99430" carried this as its command.
	const hold = { ...opt, title: "Hold off on rolling back 8a99430", command: "None confirmed on current evidence." };

	it("reads it as text, not a command", () => {
		expect(commandOf(hold)).toBeNull();
		expect(noteOf(hold)).toBe("None confirmed on current evidence.");
		expect(commandOf({ command: "Restart the api pod" })).toBeNull();
		for (const command of [
			"kubectl rollout undo deployment/booklogr-api",
			"Restart-Service booklogr",
			"SELECT pg_cancel_backend(42);",
			"git revert 8a99430\ngit push",
		]) {
			expect(commandOf({ command })).toBe(command);
			expect(noteOf({ command })).toBeNull();
		}
	});

	it("offers no Copy and no I applied it on the Next strip", () => {
		const s = nextStrip({ ...base, option: hold, stage: { stage: "ready", copied: false, copyFailed: false } });
		expect(s.text).toBe("Hold off on rolling back 8a99430. There is nothing to run; the reason is under Stop the impact.");
		expect(s.primary).toBeUndefined();
		expect(s.secondary).toBeUndefined();
	});

	it("keeps I applied it, with no Copy, for a step done by hand (#834 review)", () => {
		const restart = { ...opt, title: "Restart the api pod", command: "Restart the api pod" };
		expect(nothingToRun(restart)).toBe(false);
		expect(nothingToRun(hold)).toBe(true);
		const s = nextStrip({ ...base, option: restart, stage: { stage: "ready", copied: false, copyFailed: false } });
		expect(s.text).toBe("Restart the api pod. The steps are under Stop the impact.");
		expect(s.primary?.id).toBe("applied");
		expect(s.secondary).toBeUndefined();
	});
});

describe("nextStrip", () => {
	it("says a live run waits for your approval, with no other action (#673 w5-14)", () => {
		const strip = nextStrip({
			ended: false,
			cleared: false,
			runs: 1,
			live: { name: "Run 2", waiting: true },
			failed: null,
			reported: false,
			option: null,
			stage: null,
			checkable: false,
			hasNextOption: false,
		});
		expect(strip).toMatchObject({
			tone: "warn",
			text: "Run 2 waits for your approval. Approve or deny it in the box below.",
		});
		expect(strip.primary).toBeUndefined();
	});

	it("walks copy, I applied it, Check now", () => {
		const ready = nextStrip({
			...base,
			stage: { stage: "ready", copied: false, copyFailed: false },
		});
		expect(ready.primary?.id).toBe("copy");
		const copied = nextStrip({
			...base,
			stage: { stage: "ready", copied: true, copyFailed: false },
		});
		expect(copied.primary?.id).toBe("applied");
		expect(copied.secondary?.id).toBe("copy");
		const applied = nextStrip({
			...base,
			stage: { stage: "applied", appliedAt: "2026-10-11T12:20:00Z" },
		});
		expect(applied.primary?.id).toBe("check");
	});

	it("says so when the clipboard was blocked and the command is selected", () => {
		const s = nextStrip({
			...base,
			stage: { stage: "ready", copied: false, copyFailed: true },
		});
		expect(s.text).toMatch(/blocked the clipboard/);
		expect(s.primary?.id).toBe("applied");
	});

	it("never offers I applied it on an old report's option", () => {
		const s = nextStrip({
			...base,
			option: { ...opt, id: null, readOnly: true },
			stage: { stage: "ready", copied: true, copyFailed: false },
		});
		expect(s.primary?.id).toBe("copy");
	});

	it("never offers I applied it on a check's option, which has no incident to record it on", () => {
		for (const stage of [
			{ stage: "ready", copied: true, copyFailed: false },
			{ stage: "ready", copied: false, copyFailed: true },
		] as const) {
			const s = nextStrip({ ...base, option: { ...opt, unlinked: true }, stage });
			expect(s.primary?.id).not.toBe("applied");
		}
		const s = nextStrip({
			...base,
			option: { ...opt, command: null, unlinked: true },
			stage: { stage: "ready", copied: false, copyFailed: false },
		});
		expect(s.primary).toBeUndefined();
	});

	it("offers no check when nothing can check the alert", () => {
		const s = nextStrip({
			...base,
			checkable: false,
			stage: { stage: "applied", appliedAt: "2026-10-11T12:20:00Z" },
		});
		expect(s.primary).toBeUndefined();
		expect(s.text).toMatch(/clears on its own/);
	});

	it("words each verdict; It worked only from the alert clearing", () => {
		const at = "2026-10-11T12:20:00Z";
		const notYet = nextStrip({
			...base,
			stage: {
				stage: "checked",
				appliedAt: at,
				check: { verdict: "not_yet", at: "2026-10-11T12:23:00Z", value: 2.1 },
			},
		});
		expect(notYet.text).toMatch(/^Not yet: 2.1 at .*, 3 minutes after/);
		const inSeconds = nextStrip({
			...base,
			unit: "s",
			stage: {
				stage: "checked",
				appliedAt: at,
				check: { verdict: "not_yet", at: "2026-10-11T12:23:00Z", value: 0.31 },
			},
		});
		expect(inSeconds.text).toMatch(/^Not yet: 310ms at /);
		expect(notYet.secondary?.id).toBe("next-option");
		const below = nextStrip({
			...base,
			stage: {
				stage: "checked",
				appliedAt: at,
				check: { verdict: "below_threshold", at, value: 0.5 },
			},
		});
		expect(below.text).toMatch(/^Below the alert threshold: 0.5 at/);
		const unsupported = nextStrip({
			...base,
			stage: {
				stage: "checked",
				appliedAt: at,
				check: { verdict: "could_not_check", at, retryable: false },
			},
		});
		expect(unsupported.text).toBe(
			"Could not check; the alert clears on its own once its rule sees the recovery.",
		);
		expect(unsupported.primary).toBeUndefined();
		const worked = nextStrip({
			...base,
			stage: { stage: "worked", appliedAt: at, clearedAt: at },
		});
		expect(worked.primary?.id).toBe("resolve");
	});

	it("reads a live check the same as the verdict a reload keeps", () => {
		const appliedAt = "2026-10-11T12:20:00Z";
		const at = "2026-10-11T12:23:00Z";
		for (const verdict of ["not_yet", "below_threshold"] as const) {
			const strip = (check: Parameters<typeof liveCheck>[0] | null) =>
				nextStrip({
					...base,
					stage: {
						stage: "checked",
						appliedAt,
						check: check ? liveCheck(check) : { verdict, at },
					},
				}).text;
			const live = strip({
				stepId: "00000000-0000-4000-8000-000000000001",
				verdict,
				checkedAt: at,
				value: null,
				threshold: null,
				reason: null,
				message: verdict === "not_yet" ? "Not yet." : "Below the alert threshold.",
				retryable: false,
			});
			expect(live).toBe(strip(null));
			expect(live).not.toMatch(/^(Not yet|Below the alert threshold)\.$/);
		}
	});

	it("keeps the no-retry wording after a reload (#673 w7-8)", () => {
		const appliedAt = "2026-10-11T12:20:00Z";
		const at = "2026-10-11T12:22:00Z";
		const saved = (lastCheck: FixOption["lastCheck"], checkable: boolean) =>
			nextStrip({
				...base,
				checkable,
				stage: fixStage({
					option: { appliedAt, lastCheck },
					copied: false,
					alerts: firing,
					checking: false,
					check: null,
				}),
			});
		const noRetry =
			"Could not check; the alert clears on its own once its rule sees the recovery.";
		const kept = saved({ verdict: "could_not_check", at, retryable: false }, true);
		expect(kept.text).toBe(noRetry);
		expect(kept.primary).toBeUndefined();
		const older = saved({ verdict: "could_not_check", at }, false);
		expect(older.text).toBe(noRetry);
		expect(older.primary).toBeUndefined();
		const timedOut = saved({ verdict: "could_not_check", at }, true);
		expect(timedOut.primary).toEqual({ id: "check", label: "Try again" });
	});

	it("links the incident a Resolved one fired again as, else says it will", () => {
		const resolved = { ...base, ended: true, option: null, stage: null };
		expect(nextStrip(resolved).link).toBeUndefined();
		expect(nextStrip(resolved).text).toMatch(/links it here/);
		const refired = nextStrip({
			...resolved,
			refiredAs: { id: "00000000-0000-4000-8000-000000000011", number: 11 },
		});
		expect(refired.text).toBe("Resolved.");
		expect(refired.link).toEqual({
			incidentId: "00000000-0000-4000-8000-000000000011",
			label: "Fired again as INC-11",
		});
	});

	it("names a merged incident's survivor and never calls it Resolved (#673 w5-17)", () => {
		const merged = nextStrip({
			...base,
			ended: true,
			option: null,
			stage: null,
			mergedInto: { id: "00000000-0000-4000-8000-000000000004", number: 4 },
		});
		expect(merged.text).toBe("Merged into");
		expect(merged.link).toEqual({
			incidentId: "00000000-0000-4000-8000-000000000004",
			label: "INC-4",
		});
		expect(merged.primary).toBeUndefined();
	});

	it("Alerts cleared offers Resolve and does not say Resolved (#673 w5-28)", () => {
		const cleared = nextStrip({
			...base,
			ended: false,
			cleared: true,
			option: null,
			stage: null,
		});
		expect(cleared.text).not.toMatch(/^Resolved/);
		expect(cleared.primary?.id).toBe("resolve");
	});

	it("Alerts cleared wins over an unapplied fix and keeps the refire link", () => {
		const stored = nextStrip({
			...base,
			ended: false,
			cleared: true,
			alertsCleared: true,
			stage: { stage: "ready", copied: false, copyFailed: false },
			refiredAs: { id: "00000000-0000-4000-8000-000000000009", number: 9 },
		});
		expect(stored.primary?.id).toBe("resolve");
		expect(stored.text).not.toMatch(/comes back/);
		expect(stored.link?.label).toBe("Fired again as INC-9");
		const plain = nextStrip({ ...base, stage: null, cleared: true, alertsCleared: true });
		expect(plain.text).toMatch(/^Every alert has cleared/);
	});

	it("says a thread with no service has no code to read, and offers to add one", () => {
		const s = nextStrip({
			...base,
			option: null,
			stage: null,
			runs: 0,
			reported: false,
			noService: true,
		});
		expect(s.text).toMatch(/no service is attached/);
		expect(s.primary?.id).toBe("investigate");
		expect(s.secondary?.id).toBe("services");
	});

	it("falls back to the run when there is no option", () => {
		const none = { ...base, option: null, stage: null };
		expect(nextStrip({ ...none, runs: 0, reported: false }).primary?.id).toBe(
			"investigate",
		);
		expect(
			nextStrip({
				...none,
				reported: false,
				failed: { name: "Run 2", reason: "Rate limited." },
			}).primary?.id,
		).toBe("retry");
		// A known fix comes first, in the same words as the agent picker (#831 v5-39).
		expect(failedStrip("Run 2", "Rate limited (429)", "Codex")).toEqual({
			name: "Run 2",
			reason: "The model provider limited the request rate.",
			next: "Try again in a minute, or pick another model.",
		});
		expect(
			nextStrip({
				...none,
				reported: false,
				failed: failedStrip("Run 2", "Authentication required", "Codex"),
			}).text,
		).toBe(
			"Run 2 stopped before a finding. Codex is not signed in to its model provider. Sign in with its own CLI, then retry.",
		);
		expect(nextStrip({ ...none, live: { name: "Run 3" } }).primary?.id).toBe(
			"watch",
		);
		expect(nextStrip(none).text).toBe("The report names a cause but no lasting fix yet.");
		expect(
			nextStrip({ ...none, lastingFix: "Restore the books title index." }).text,
		).toBe("Lasting fix: Restore the books title index.");
		expect(nextStrip({ ...none, cleared: true }).primary?.id).toBe("resolve");
	});
});

describe("the latest run's end on the Next strip (#1010)", () => {
	const none = { ...base, option: null, stage: null, reported: false };

	it("an interrupted run reads interrupted and offers Resume, never Retry run", () => {
		const restart = { turnId: "turn-0", cause: "restart" as const };
		const ended = endedRun({ endReason: "interrupted", error: "API restarted while the run was in flight", cut: restart }, "failed", "Run 2", "Codex");
		expect(ended.failed).toBeNull();
		const s = nextStrip({ ...none, ...ended });
		expect(s.primary).toEqual({ id: "resume", label: "Resume" });
		expect(s.text).toBe("Run 2 was interrupted when PrismaLens restarted. Resume picks it up where it stopped.");
		const unresumed = endedRun({ endReason: "interrupted", error: "Not resumed: Codex isn't signed in.", cut: restart }, "failed", "Run 2", "Codex");
		expect(nextStrip({ ...none, ...unresumed }).text).toBe("Run 2 was interrupted when PrismaLens restarted and not resumed: Codex isn't signed in.");
	});

	it("a run its agent's exit cut names the exit, not a restart (#1334 L3)", () => {
		const cut = { turnId: "turn-1", cause: "agent_exit" as const };
		const ended = endedRun({ endReason: "interrupted", error: null, cut }, "failed", "Run 2", "Codex");
		expect(nextStrip({ ...none, ...ended }).text).toBe("Run 2 was interrupted when its agent exited. Resume picks it up where it stopped.");
		const capped = endedRun(
			{ endReason: "interrupted", error: "Not resumed: Codex exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.", cut },
			"failed",
			"Run 2",
			"Codex",
		);
		expect(nextStrip({ ...none, ...capped }).text).toBe(
			"Run 2 was interrupted when its agent exited and not resumed: Codex exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
		);
	});

	it.each([
		["sign_in", "its agent's sign-in expired"],
		["sleep", "the computer went to sleep"],
		["reopen", "its agent could not reopen the conversation"],
	] as const)("a run a %s cut names that cause (#1334 L3)", (cause, when) => {
		const cut = { turnId: "turn-1", cause };
		const ended = endedRun({ endReason: "interrupted", error: null, cut }, "failed", "Run 2", "Codex");
		expect(nextStrip({ ...none, ...ended }).text).toBe(
			`Run 2 was interrupted when ${when}. Resume picks it up where it stopped.`,
		);
	});

	it.each(["sign_in", "sleep", "reopen"] as const)(
		"a run a %s cut never reads PrismaLens restarted (#1334 L3)",
		(cause) => {
			const cut = { turnId: "turn-1", cause };
			const ended = endedRun({ endReason: "interrupted", error: null, cut }, "failed", "Run 2", "Codex");
			expect(nextStrip({ ...none, ...ended }).text).not.toContain("PrismaLens restarted");
		},
	);

	it("a run a restart ended with no cut turn offers no Resume, since it has nothing to continue (#1334 L3)", () => {
		const ended = endedRun({ endReason: "interrupted", error: "API restarted while the run was in flight", cut: null }, "failed", "Run 2", "Codex");
		expect(ended.interrupted).toBeNull();
		expect(nextStrip({ ...none, ...ended }).primary).toEqual({ id: "retry", label: "Retry run" });
	});

	it("a turn its agent's exits left cut reads interrupted though the row names no end reason (#1334 L3)", () => {
		const ended = endedRun({ endReason: null, error: "Not resumed: Codex exited while opening its session 4 times, so PrismaLens stopped trying.", cut: { cause: "agent_exit" } }, "failed", "Run 2", "Codex");
		expect(ended.failed).toBeNull();
		expect(nextStrip({ ...none, ...ended }).text).toBe(
			"Run 2 was interrupted when its agent exited and not resumed: Codex exited while opening its session 4 times, so PrismaLens stopped trying.",
		);
	});

	it("a failed run keeps Retry run", () => {
		const ended = endedRun({ endReason: null, error: "Rate limited (429)" }, "failed", "Run 2", "Codex");
		expect(ended.interrupted).toBeNull();
		expect(nextStrip({ ...none, ...ended }).primary).toEqual({ id: "retry", label: "Retry run" });
	});

	it("a run you stopped is unchanged", () => {
		const ended = endedRun({ endReason: "operator", error: null }, "stopped", "Run 2", "Codex");
		expect(ended).toEqual({ failed: null, interrupted: null });
		expect(nextStrip({ ...none, ...ended }).primary).toEqual({ id: "investigate", label: "Investigate again" });
	});
});
