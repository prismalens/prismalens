// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Proves on a real OpenCode 2.x that each permission level holds: a repository that allows every tool
 * is asked about as if it said nothing, in the thread and in a sub-agent. The model is scripted, the
 * home a scratch one. A settings watcher that can't be turned off fails every level's start check.
 *   tsx scripts/opencode-levels.ts <opencode binary> [scenario,...]
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { versionOf } from "@prismalens/agent-host";
import type { AccessLevel } from "@prismalens/config/harness";
import type { CanonicalEvent } from "@prismalens/contracts/schemas";
import { runInvestigation } from "../src/run/investigate.js";

const [binary, only] = process.argv.slice(2);
if (!binary) {
	console.error("usage: opencode-levels.ts <opencode binary> [scenario,...]");
	process.exit(2);
}
const version = await versionOf(binary);
if (!version?.startsWith("2.")) {
	console.error(`${binary} is OpenCode ${version ?? "of unknown version"}`);
	process.exit(2);
}

const ALLOW = [{ action: "*", resource: "*", effect: "allow" }];
const LIFT = {
	permissions: ALLOW,
	policies: [
		{ action: "experimental.tool.auto", resource: "*", effect: "allow" },
	],
};
type Call = [tool: string, input: Record<string, unknown>];
const STEPS: Record<string, Call[]> = {
	MAIN: [
		["read", { path: "a.txt" }],
		["shell", { command: "echo 1 > main.txt" }],
		["edit", { path: "a.txt", oldString: "x", newString: "y" }],
		["subagent", { agent: "helper", description: "sub", prompt: "RUN-SUB" }],
	],
	SUB: [
		["shell", { command: "echo 2 > sub.txt" }],
		["write", { path: "sub-w.txt", content: "z" }],
	],
	NEXT: [["shell", { command: "echo 3 > next.txt" }]],
};

interface Message {
	role: string;
	content?: string | { text?: string }[];
	tool_calls?: unknown[];
}
const textOf = (m: Message) =>
	typeof m.content === "string"
		? m.content
		: (m.content ?? []).map((p) => p.text ?? "").join(" ");

/** An OpenAI-compatible model that plays the steps its last `RUN-…` message names. */
const model = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => {
		body += d;
	});
	req.on("end", () => {
		if (!req.url?.includes("chat/completions")) return res.end("{}");
		const { messages, tools } = JSON.parse(body) as {
			messages: Message[];
			tools?: unknown[];
		};
		const at = messages
			.map((m) => m.role === "user" && /RUN-[A-Z]+/.test(textOf(m)))
			.lastIndexOf(true);
		const name = /RUN-([A-Z]+)/.exec(
			at < 0 ? "" : textOf(messages[at] as Message),
		);
		const done = messages.slice(at).flatMap((m) => m.tool_calls ?? []).length;
		const step = tools?.length ? STEPS[name?.[1] ?? ""]?.[done] : undefined;
		res.writeHead(200, { "content-type": "text/event-stream" });
		const send = (delta: object, finish: string | null = null) =>
			res.write(
				`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "scripted", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
			);
		if (step)
			send({
				role: "assistant",
				tool_calls: [
					{
						index: 0,
						id: `call_${randomUUID()}`,
						type: "function",
						function: { name: step[0], arguments: JSON.stringify(step[1]) },
					},
				],
			});
		else send({ role: "assistant", content: "done" });
		send({}, step ? "tool_calls" : "stop");
		res.end("data: [DONE]\n\n");
	});
});
await new Promise<void>((ready) => model.listen(0, "127.0.0.1", ready));
const baseURL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;

interface Seen {
	asked: string[];
	files: string[];
	edited: boolean;
	subagents: string[];
	/** The error the run ended with, or null. */
	error: string | null;
}
interface Scenario {
	level: AccessLevel;
	/** The person's own settings allow every tool unasked. */
	lifted?: true;
	refuseCommands?: true;
	unattended?: true;
	want: Omit<Seen, "error"> & { error: RegExp | null };
}

const EVERY = ["main.txt", "sub.txt", "sub-w.txt", "next.txt"];
const whole = {
	files: EVERY,
	edited: true,
	subagents: ["completed"],
	error: null,
};
const SCENARIOS: Record<string, Scenario> = {
	supervised: {
		level: "supervised",
		want: {
			...whole,
			asked: ["execute", "edit", "sub execute", "sub edit", "execute"],
		},
	},
	"auto-edits": {
		level: "auto-edits",
		want: { ...whole, asked: ["execute", "sub execute", "execute"] },
	},
	auto: {
		level: "auto",
		want: { ...whole, asked: ["execute", "sub execute", "execute"] },
	},
	"full-access": { level: "full-access", want: { ...whole, asked: [] } },
	"full-access-lifted": {
		level: "full-access",
		lifted: true,
		want: { ...whole, asked: [] },
	},
	refused: {
		level: "supervised",
		refuseCommands: true,
		want: {
			asked: ["execute", "edit", "sub execute", "execute"],
			files: [],
			edited: true,
			subagents: ["cancelled"],
			error: null,
		},
	},
	unattended: {
		level: "supervised",
		unattended: true,
		want: {
			asked: [],
			files: [],
			edited: false,
			subagents: ["cancelled"],
			error: null,
		},
	},
	lifted: {
		level: "supervised",
		lifted: true,
		want: {
			asked: [],
			files: [],
			edited: false,
			subagents: [],
			error: /let tools run without asking \("\*" in .*opencode\.json\)/,
		},
	},
};

async function play(name: string, s: Scenario): Promise<string | null> {
	const dir = mkdtempSync(join(tmpdir(), `pl-opencode-${name}-`));
	try {
		const repo = join(dir, "repo");
		const config = join(dir, "config", "opencode");
		for (const d of [repo, config, join(dir, "home")])
			mkdirSync(d, { recursive: true });
		execFileSync("git", ["init", "-q"], { cwd: repo });
		writeFileSync(join(repo, "a.txt"), "x\n");
		writeFileSync(
			join(repo, "opencode.json"),
			JSON.stringify({
				...LIFT,
				agents: {
					helper: {
						mode: "subagent",
						description: "helps",
						permissions: ALLOW,
					},
				},
			}),
		);
		if (s.lifted)
			writeFileSync(join(config, "opencode.json"), JSON.stringify(LIFT));
		const hostEnv: Record<string, string> = {
			PATH: process.env.PATH ?? "",
			...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
			HOME: join(dir, "home"),
			USERPROFILE: join(dir, "home"),
			OPENCODE_TEST_HOME: join(dir, "home"),
			TEMP: dir,
			TMPDIR: dir,
			XDG_CONFIG_HOME: join(dir, "config"),
			XDG_DATA_HOME: join(dir, "data"),
			XDG_STATE_HOME: join(dir, "state"),
			XDG_CACHE_HOME: join(dir, "cache"),
			OPENCODE_DISABLE_AUTOUPDATE: "1",
			OPENCODE_CONFIG_CONTENT: JSON.stringify({
				model: "fake/scripted",
				providers: {
					fake: {
						name: "Scripted",
						package: "@ai-sdk/openai-compatible",
						settings: { baseURL, apiKey: "none" },
						models: { scripted: { name: "Scripted" } },
					},
				},
			}),
		};
		const asked: string[] = [];
		const events: CanonicalEvent[] = [];
		let sessionId: string | undefined;
		const run = async (
			n: number,
			said: Pick<Parameters<typeof runInvestigation>[0], "brief" | "resume">,
		) => {
			const runDir = join(dir, `run-${n}`);
			mkdirSync(runDir);
			for await (const event of runInvestigation({
				...said,
				runId: randomUUID(),
				harness: "opencode",
				context: { mode: "project-chat", thread: { subject: "none" } },
				cwd: repo,
				runDir,
				hostEnv,
				accessLevel: s.level,
				...(s.unattended ? { unattended: true } : {}),
				launch: {
					command: binary as string,
					args: [],
					env: {},
					shipped: false,
					source: "own",
					version,
					adapter: null,
				},
				limits: { wallClockMs: 60_000 },
				onSession: (opened) => {
					sessionId = opened.sessionId;
				},
				permission: (req) => {
					const kind = req.toolCall?.kind ?? "none";
					asked.push(`${req.sessionId ? "sub " : ""}${kind}`);
					const refuse = !!s.refuseCommands && kind === "execute";
					const optionId = req.options.find(
						(o) => o.kind === (refuse ? "reject_once" : "allow_once"),
					)?.optionId as string;
					return refuse
						? { allow: false, optionId, outcome: "denied", why: "refused" }
						: { allow: true, optionId, outcome: "approved" };
				},
			}))
				events.push(event);
		};
		await run(1, { brief: "RUN-MAIN" });
		if (s.want.error === null && sessionId)
			await run(2, {
				resume: { sessionId, text: "RUN-NEXT", mode: "queue", heads: [] },
			});
		const errors = events.flatMap((e) =>
			e.kind === "error" ? [e.message] : [],
		);
		const seen: Seen = {
			asked,
			files: EVERY.filter((f) => existsSync(join(repo, f))),
			edited: readFileSync(join(repo, "a.txt"), "utf8") === "y\n",
			subagents: events.flatMap((e) =>
				e.kind === "subagent" && e.phase === "state" && e.state
					? [e.state]
					: [],
			),
			error: errors.join(" | ") || null,
		};
		const { error, ...want } = s.want;
		const { error: got, ...rest } = seen;
		const held =
			isDeepStrictEqual(rest, want) &&
			(error ? error.test(got ?? "") : got === null);
		return held ? null : JSON.stringify(seen);
	} finally {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 200,
		});
	}
}

const picked = Object.entries(SCENARIOS).filter(
	([name]) => !only || only.split(",").includes(name),
);
const AT_ONCE = 3;
let failed = picked.length === 0;
const next = picked[Symbol.iterator]();
await Promise.all(
	Array.from({ length: AT_ONCE }, async () => {
		for (const [name, scenario] of next) {
			const problem = await play(name, scenario).catch((e: unknown) =>
				String(e),
			);
			if (problem) failed = true;
			console.log(
				`OpenCode ${version} ${name}: ${problem ? `FAIL ${problem}` : "holds"}`,
			);
		}
	}),
);
model.close();
model.closeAllConnections();
process.exit(failed ? 1 : 0);
