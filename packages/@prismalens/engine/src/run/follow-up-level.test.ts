// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AccessLevel, HARNESS_REGISTRY } from "@prismalens/config/harness";
import { afterEach, describe, expect, it } from "vitest";
import { runInvestigation } from "./investigate.js";
import { optionOf } from "./permission.js";

const FAKE = join(
	dirname(fileURLToPath(import.meta.url)),
	"__fixtures__",
	"fake-acp-harness.mjs",
);

const dirs: string[] = [];
const tmp = (name: string) => {
	const dir = mkdtempSync(join(tmpdir(), `pl-${name}-`));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100,
		});
});

/** One follow-up on a reopened session, whose agent asks to run a `curl` before it answers. */
async function followUp(
	harness: "opencode" | "antigravity",
	mode: string,
	accessLevel: AccessLevel,
) {
	const runDir = tmp("run");
	const person: string[] = [];
	const kinds: string[] = [];
	for await (const event of runInvestigation({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { mode: "project-chat", thread: { subject: "none" } },
		harness,
		descriptor: {
			...HARNESS_REGISTRY[harness],
			binary: process.execPath,
			acpArgs: () => [FAKE],
		},
		cwd: tmp("clone"),
		runDir,
		accessLevel,
		resume: {
			sessionId: "ses_old",
			text: "go on",
			mode: "queue",
			heads: [],
		},
		permission: (req) => {
			person.push(req.toolCall?.title ?? "");
			const allow = optionOf(req, "allow");
			if (!allow) throw new Error("no allow option");
			return { allow: true, optionId: allow.optionId, outcome: "approved" };
		},
		env: {
			...process.env,
			GEMINI_API_KEY: "test-key",
			FAKE_ACP_MODE: "resume",
			FAKE_LOAD_SESSION: "1",
			FAKE_RESUME_CURL: "1",
			FAKE_MODES: mode,
		},
		initTimeoutMs: 10_000,
		promptTimeoutMs: 10_000,
	}))
		kinds.push(event.kind);
	const setModes = readFileSync(join(runDir, "transcript.jsonl"), "utf8")
		.split("\n")
		.filter((line) => line.includes("session/set_mode"));
	return { person, setModes, last: kinds.at(-1) };
}

const CURL = "curl -s http://localhost:9090/api/v1/query?query=up";

describe("a follow-up at another level that runs in the same agent mode", () => {
	// One run per case: each starts a fake agent.
	it.each([
		["opencode", "build", "supervised", [CURL]],
		["opencode", "build", "full-access", []],
		["antigravity", "default", "supervised", [CURL]],
		["antigravity", "default", "full-access", []],
	] as const)("%s keeps %s and answers its asks at %s", async (harness, mode, level, person) => {
		expect(await followUp(harness, mode, level)).toEqual({
			person,
			setModes: [],
			last: "branch_done",
		});
	});
});
