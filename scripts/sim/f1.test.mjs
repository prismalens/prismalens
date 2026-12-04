// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import {
	CASES,
	decisionsFor,
	F_SKIP_CAUSE,
	main,
	parseRestart,
	SLICE,
	similarNames,
	TARGET,
	verdictF,
} from "./f1.mjs";

const URL = "http://127.0.0.1:4010";
const WORKSPACE = "D:/ws";
const SHA = "ce855640c";
const AT = "2026-12-04T12:34:56.000Z";
const RTL = /[\u0590-\u05FF\u0600-\u06FF]/;

/** The RTL word a name begins with, or "" when it does not begin with one. */
function openingRtlWord(name) {
	const match = /^[\u0590-\u05FF\u0600-\u06FF]+/.exec(name);
	return match ? match[0] : "";
}

function f1Fixture(t, state) {
	const root = mkdtempSync(join(tmpdir(), "sim-f1-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const simDir = join(root, "sim");
	const out = join(root, "out");
	mkdirSync(simDir);
	mkdirSync(out);
	if (state !== undefined) {
		writeFileSync(join(simDir, "state.json"), JSON.stringify(state));
	}
	return { simDir, out };
}

const ready = { url: URL, workspace: WORKSPACE, run: "r1" };

function passed(observed = { picked: "target" }) {
	return { result: "pass", observed, evidence: [] };
}

function skipped(cause = "named skip") {
	return { result: "skipped", cause, observed: {}, evidence: [] };
}

function failed(cause = "missed") {
	return { result: "fail", cause, observed: {}, evidence: [] };
}

function f1Deps(simDir, cases, over = {}) {
	return {
		simDir,
		sha: () => SHA,
		dirty: () => false,
		now: () => new Date(AT),
		log: () => {},
		cases,
		...over,
	};
}

function trackingCases(calls, resultFor) {
	return {
		h: async (sim, out) => {
			calls.push({ id: "h", sim, out });
			return resultFor("h", sim, out);
		},
		f: async (sim, out) => {
			calls.push({ id: "f", sim, out });
			return resultFor("f", sim, out);
		},
	};
}

async function caseOrder(t, argv) {
	const calls = [];
	const { simDir, out } = f1Fixture(t, ready);
	await main(
		[...argv, "--out", out],
		f1Deps(
			simDir,
			trackingCases(calls, () => passed()),
		),
	);
	return calls.map((call) => call.id);
}

async function exitFor(t, results) {
	const { simDir, out } = f1Fixture(t, ready);
	return main(
		["--out", out],
		f1Deps(
			simDir,
			trackingCases([], (id) => results[id]),
		),
	);
}

function assertFailed(actual) {
	assert.equal(actual.result, "fail");
	assert.equal(typeof actual.cause, "string");
	assert.notEqual(actual.cause, "");
}

const passInput = {
	before: "approval",
	after: "approval",
	stillPending: true,
	firstAnswer: "answered:approved",
	secondAnswer: "refused:409",
	decisions: 1,
};

const skipInput = {
	before: "approval",
	after: "interrupted",
	stillPending: false,
	firstAnswer: "refused:409",
	secondAnswer: "refused:409",
	decisions: 0,
};

test("CASES is h then f, TARGET is 59 and SLICE is reconciliation-w05", () => {
	assert.deepEqual(CASES, ["h", "f"]);
	assert.equal(TARGET, 59);
	assert.equal(SLICE, "reconciliation-w05");
});

test("F_SKIP_CAUSE starts with F1-F: and contains L3", () => {
	assert.equal(F_SKIP_CAUSE.startsWith("F1-F:"), true);
	assert.equal(F_SKIP_CAUSE.includes("L3"), true);
});

test("similarNames(100) returns 100 distinct names, exactly 10 with a Hebrew or Arabic character, RTL names at indexes 9 and 59 that begin with the same RTL word, exactly 10 containing SLICE including the target, and 90 LTR names sharing a 40-character prefix", () => {
	const names = similarNames(100);
	assert.equal(names.length, 100);
	assert.equal(new Set(names).size, 100);
	assert.equal(names.filter((name) => RTL.test(name)).length, 10);
	const ninth = openingRtlWord(names[9]);
	const atTarget = openingRtlWord(names[59]);
	assert.notEqual(ninth, "");
	assert.equal(ninth, atTarget);
	assert.equal(names[9].startsWith(ninth), true);
	assert.equal(names[59].startsWith(atTarget), true);
	assert.equal(RTL.test(ninth), true);
	assert.equal(names.filter((name) => name.includes(SLICE)).length, 10);
	assert.equal(names[TARGET].includes(SLICE), true);
	const ltr = names.filter((name) => !RTL.test(name));
	assert.equal(ltr.length, 90);
	const head = ltr[0].slice(0, 40);
	assert.equal(head.length, 40);
	assert.equal(
		ltr.every((name) => name.startsWith(head)),
		true,
	);
});

test("decisionsFor counts approved and denied permission_answer events for the ask and ignores other outcomes, ask_closed and other ask ids", () => {
	const askId = "ask-7";
	const events = [
		{ kind: "permission_answer", askId, outcome: "approved" },
		{ kind: "permission_answer", askId, outcome: "approved" },
		{ kind: "permission_answer", askId, outcome: "approved" },
		{ kind: "permission_answer", askId, outcome: "approved" },
		{ kind: "permission_answer", askId, outcome: "denied" },
		{ kind: "permission_answer", askId, outcome: "restarted" },
		{ kind: "permission_answer", askId, outcome: "unattended" },
		{ kind: "permission_answer", askId, outcome: "cancelled" },
		{ kind: "ask_closed", askId, outcome: "approved" },
		{ kind: "permission_answer", askId: "ask-8", outcome: "approved" },
		{ kind: "permission_requested", askId, outcome: "approved" },
	];
	assert.equal(decisionsFor(events, askId), 5);
	assert.equal(decisionsFor([], askId), 0);
});

test("parseRestart reads old pid 100, new pid 200 and 1234 ms from a restart line, including inside surrounding lines, and returns null when that line is absent", () => {
	const line = "restarted app (pid 100 -> 200) in 1234 ms";
	const parsed = { oldPid: 100, newPid: 200, ms: 1234 };
	assert.deepEqual(parseRestart(line), parsed);
	assert.deepEqual(parseRestart(`boot ok\n${line}\nstill healthy\n`), parsed);
	assert.equal(parseRestart("boot ok\nstill healthy\n"), null);
});

test("verdictF fails when before is not approval and the cause names that before value, including when the rest would have been a skip", () => {
	const queued = verdictF({ ...passInput, before: "queued" });
	assert.equal(queued.result, "fail");
	assert.equal(queued.cause.includes("queued"), true);
	const interruptedFirst = verdictF({ ...skipInput, before: "interrupted" });
	assert.equal(interruptedFirst.result, "fail");
	assert.equal(interruptedFirst.cause.includes("interrupted"), true);
});

test("verdictF passes only for a still-pending approval, one answered:approved, a refused:409 and one decision, and fails when after, stillPending, the first answer or the decision count differs", () => {
	assert.deepEqual(verdictF(passInput), { result: "pass" });
	assertFailed(verdictF({ ...passInput, after: "running" }));
	assertFailed(verdictF({ ...passInput, stillPending: false }));
	assertFailed(verdictF({ ...passInput, firstAnswer: "refused:409" }));
	assertFailed(verdictF({ ...passInput, decisions: 0 }));
});

test("verdictF skips with F_SKIP_CAUSE only for an interrupted thread with nothing pending, two refused:409 answers and zero decisions, and fails when the ask is still pending or the second answer was approved", () => {
	assert.deepEqual(verdictF(skipInput), {
		result: "skipped",
		cause: F_SKIP_CAUSE,
	});
	assertFailed(verdictF({ ...skipInput, stillPending: true }));
	assertFailed(verdictF({ ...skipInput, secondAnswer: "answered:approved" }));
});

test("verdictF fails an interrupted thread that recorded one decision", () => {
	assertFailed(verdictF({ ...skipInput, decisions: 1 }));
});

test("verdictF fails an interrupted thread whose first answer is refused:500", () => {
	assertFailed(verdictF({ ...skipInput, firstAnswer: "refused:500" }));
});

test("verdictF fails an approval that recorded two decisions", () => {
	assertFailed(verdictF({ ...passInput, decisions: 2 }));
});

test("verdictF fails an approval whose second answer is answered:approved", () => {
	assertFailed(verdictF({ ...passInput, secondAnswer: "answered:approved" }));
});

test("main returns 2 and runs no case for an unknown --case, and writes no stamp", async (t) => {
	const calls = [];
	const { simDir, out } = f1Fixture(t, ready);
	const code = await main(
		["--case", "nope", "--out", out],
		f1Deps(
			simDir,
			trackingCases(calls, () => passed()),
		),
	);
	assert.deepEqual(
		calls.map((call) => call.id),
		[],
	);
	assert.equal(code, 2);
	assert.equal(existsSync(join(out, "f1-h.json")), false);
	assert.equal(existsSync(join(out, "f1-f.json")), false);
});

test("main runs h then f by default and for --case all", async (t) => {
	assert.deepEqual(await caseOrder(t, []), ["h", "f"]);
	assert.deepEqual(await caseOrder(t, ["--case", "all"]), ["h", "f"]);
});

test("main --case h runs only h and --case f runs only f", async (t) => {
	assert.deepEqual(await caseOrder(t, ["--case", "h"]), ["h"]);
	assert.deepEqual(await caseOrder(t, ["--case", "f"]), ["f"]);
});

test("main returns 2 and runs no case when state.json is missing, and writes no stamp", async (t) => {
	const calls = [];
	const { simDir, out } = f1Fixture(t, undefined);
	const code = await main(
		["--case", "h", "--out", out],
		f1Deps(
			simDir,
			trackingCases(calls, () => passed()),
		),
	);
	assert.deepEqual(
		calls.map((call) => call.id),
		[],
	);
	assert.equal(code, 2);
	assert.equal(existsSync(join(out, "f1-h.json")), false);
});

test("main returns 2 and runs no case when state.json lacks url, and writes no stamp", async (t) => {
	const calls = [];
	const { simDir, out } = f1Fixture(t, { workspace: WORKSPACE });
	const code = await main(
		["--case", "all", "--out", out],
		f1Deps(
			simDir,
			trackingCases(calls, () => passed()),
		),
	);
	assert.deepEqual(
		calls.map((call) => call.id),
		[],
	);
	assert.equal(code, 2);
	assert.equal(existsSync(join(out, "f1-h.json")), false);
	assert.equal(existsSync(join(out, "f1-f.json")), false);
});

test("main returns 2 and runs no case when state.json lacks workspace, and writes no stamp", async (t) => {
	const calls = [];
	const { simDir, out } = f1Fixture(t, { url: URL });
	const code = await main(
		["--case", "f", "--out", out],
		f1Deps(
			simDir,
			trackingCases(calls, () => passed()),
		),
	);
	assert.deepEqual(
		calls.map((call) => call.id),
		[],
	);
	assert.equal(code, 2);
	assert.equal(existsSync(join(out, "f1-f.json")), false);
});

test("main calls the case runner with url, workspace and run from state.json and the out directory", async (t) => {
	const calls = [];
	const { simDir, out } = f1Fixture(t, ready);
	const code = await main(
		["--case", "h", "--out", out],
		f1Deps(
			simDir,
			trackingCases(calls, () => passed()),
		),
	);
	assert.deepEqual(
		calls.map((call) => call.id),
		["h"],
	);
	assert.deepEqual(calls[0].sim, {
		url: URL,
		workspace: WORKSPACE,
		run: "r1",
	});
	assert.equal(calls[0].out, out);
	assert.equal(code, 0);
});

test("main writes run null when state.json has no run", async (t) => {
	const { simDir, out } = f1Fixture(t, { url: URL, workspace: WORKSPACE });
	const code = await main(
		["--case", "h", "--out", out],
		f1Deps(simDir, {
			h: async () => passed(),
			f: async () => passed(),
		}),
	);
	const stamp = JSON.parse(readFileSync(join(out, "f1-h.json"), "utf8"));
	assert.equal(stamp.run, null);
	assert.equal(code, 0);
});

test("main writes each f1 stamp with version, case, sha, dirty, run, at, result, observed and evidence relative to out, and cause only when the case gave one", async (t) => {
	const { simDir, out } = f1Fixture(t, ready);
	const code = await main(
		["--out", out],
		f1Deps(
			simDir,
			{
				h: async (_sim, caseOut) => {
					const shot = join(caseOut, "shots", "h.png");
					mkdirSync(join(caseOut, "shots"), { recursive: true });
					writeFileSync(shot, "h");
					return {
						result: "pass",
						observed: { picked: "repo-target", options: 100 },
						evidence: [shot],
					};
				},
				f: async (_sim, caseOut) => {
					const shot = join(caseOut, "shots", "f.png");
					mkdirSync(join(caseOut, "shots"), { recursive: true });
					writeFileSync(shot, "f");
					return {
						result: "skipped",
						cause: "F1-F: pending approval does not survive (L3)",
						observed: { status: "interrupted" },
						evidence: [shot],
					};
				},
			},
			{ dirty: () => true },
		),
	);
	const h = JSON.parse(readFileSync(join(out, "f1-h.json"), "utf8"));
	const f = JSON.parse(readFileSync(join(out, "f1-f.json"), "utf8"));
	const { evidence: hEvidence, ...hRest } = h;
	const { evidence: fEvidence, ...fRest } = f;
	assert.deepEqual(hRest, {
		version: 1,
		case: "F1-H",
		sha: SHA,
		dirty: true,
		run: "r1",
		at: AT,
		result: "pass",
		observed: { picked: "repo-target", options: 100 },
	});
	assert.deepEqual(fRest, {
		version: 1,
		case: "F1-F",
		sha: SHA,
		dirty: true,
		run: "r1",
		at: AT,
		result: "skipped",
		cause: "F1-F: pending approval does not survive (L3)",
		observed: { status: "interrupted" },
	});
	assert.deepEqual(
		hEvidence.map((p) => p.replaceAll("\\", "/")),
		["shots/h.png"],
	);
	assert.deepEqual(
		fEvidence.map((p) => p.replaceAll("\\", "/")),
		["shots/f.png"],
	);
	assert.equal(
		hEvidence.every((p) => !isAbsolute(p)),
		true,
	);
	assert.equal(
		fEvidence.every((p) => !isAbsolute(p)),
		true,
	);
	assert.equal(code, 0);
});

test("main records a thrown case as result fail with the error message and returns 1", async (t) => {
	const { simDir, out } = f1Fixture(t, ready);
	const code = await main(
		["--case", "h", "--out", out],
		f1Deps(simDir, {
			h: async () => {
				throw new Error("picker missed the target");
			},
			f: async () => passed(),
		}),
	);
	assert.equal(code, 1);
	const stamp = JSON.parse(readFileSync(join(out, "f1-h.json"), "utf8"));
	assert.equal(stamp.result, "fail");
	assert.equal(stamp.cause, "picker missed the target");
});

test("main returns 0 when every case passed or was skipped", async (t) => {
	assert.equal(await exitFor(t, { h: passed(), f: passed() }), 0);
	assert.equal(await exitFor(t, { h: skipped(), f: passed() }), 0);
	assert.equal(await exitFor(t, { h: skipped(), f: skipped() }), 0);
});

test("main returns 1 when any case failed", async (t) => {
	assert.equal(await exitFor(t, { h: failed(), f: passed() }), 1);
	assert.equal(await exitFor(t, { h: passed(), f: failed() }), 1);
	assert.equal(await exitFor(t, { h: skipped(), f: failed() }), 1);
});
