// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AccessLevel, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { afterEach, describe, expect, it } from "vitest";
import { runThread } from "./run-thread.js";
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

/** The modes each agent advertises: Antigravity 1.6.1's and OpenCode's. */
const MODES = {
	opencode: "build,plan",
	antigravity: "default,accept-edits,auto,plan",
};

/** One turn whose agent asks to edit a file, then to run a `curl`, before it answers. */
async function turn(
	at: "start" | "follow-up",
	harness: keyof typeof MODES,
	accessLevel: AccessLevel | undefined,
) {
	const runDir = tmp("run");
	const person: string[] = [];
	const kinds: string[] = [];
	for await (const event of runThread({
		runId: "11111111-1111-4111-8111-111111111111",
		context: { thread: { subject: "none" } },
		harness,
		descriptor: {
			...HARNESS_REGISTRY[harness],
			binary: process.execPath,
			acpArgs: () => [FAKE],
		},
		cwd: tmp("clone"),
		runDir,
		...(accessLevel ? { accessLevel } : {}),
		...(at === "follow-up"
			? {
					resume: {
						sessionId: "ses_old",
						text: "go on",
						mode: "queue" as const,
						heads: [],
					},
				}
			: {}),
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
			FAKE_ASK_EDIT: "1",
			FAKE_MODES: MODES[harness],
		},
		initTimeoutMs: 10_000,
		promptTimeoutMs: 10_000,
	}))
		kinds.push(event.kind);
	const wire = readFileSync(join(runDir, "transcript.jsonl"), "utf8").split("\n");
	const opened = wire
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { d: string; m: string })
		.filter((line) => line.d === "out")
		.map(
			(line) =>
				JSON.parse(line.m) as { method?: string; params?: { sessionId?: string } },
		)
		.filter((m) => /^session\/(new|load|resume)$/.test(m.method ?? ""))
		.map((m) => m.params?.sessionId ?? "a new session");
	const setModes = wire
		.filter((line) => line.includes("session/set_mode"))
		.map((line) => /modeId\\?":\\?"([\w-]+)/.exec(line)?.[1]);
	return { opened, person, setModes, last: kinds.at(-1) };
}

const CURL = "curl -s http://localhost:9090/api/v1/query?query=up";
const EDIT = "Edit app.ts";

describe.each([
	["start", "a new session"],
	["follow-up", "ses_old"],
] as const)("the level picked at a thread's %s, on %s", (at, session) => {
	// One run per case: each starts a fake agent.
	it.each([
		["opencode", "supervised", [EDIT, CURL], []],
		["opencode", "auto-edits", [CURL], []],
		["opencode", "auto", [CURL], []],
		["opencode", "full-access", [], []],
		["antigravity", "supervised", [EDIT, CURL], []],
		["antigravity", "auto-edits", [CURL], []],
		// Its own reviewer passes what it can in this mode, so what it still asks is the person's.
		["antigravity", "auto", [EDIT, CURL], ["auto"]],
		["antigravity", "full-access", [], []],
	] as const)("%s at %s leaves the person %j and switches the mode to %j", async (harness, level, person, setModes) => {
		expect(await turn(at, harness, level)).toEqual({
			opened: [session],
			person,
			setModes,
			last: "branch_done",
		});
	});
});

it.each(["opencode", "antigravity"] as const)(
	"a follow-up on a thread with no stored level still asks for everything, on %s",
	async (harness) => {
		expect(await turn("follow-up", harness, undefined)).toEqual({
			opened: ["ses_old"],
			person: [EDIT, CURL],
			setModes: [],
			last: "branch_done",
		});
	},
);
