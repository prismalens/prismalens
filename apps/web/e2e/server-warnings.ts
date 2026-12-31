// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	FullResult,
	Reporter,
	TestCase,
	TestResult,
} from "@playwright/test/reporter";
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import {
	type AllowEntry,
	findWarnings,
	readAllowlist,
	summarize,
	unexpected,
} from "../../../scripts/lib/warning-lines.mjs";
import { keyInState } from "./device-key";
import type { Stack } from "./stacks";

// Playwright loads a reporter as an ES module, where __dirname does not exist.
const ALLOWLIST = fileURLToPath(
	new URL("../../../scripts/warnings/e2e.json", import.meta.url),
);
const MARK_WAIT_MS = 30_000;

/** A stack whose API log the run reads, the API's origin and the owner session that can reach it. */
export type LogStack = Pick<Stack, "index" | "workspaceDir"> & {
	apiOrigin: string;
	pairedState: string;
};

/** The stacks whose API logs the run reads. */
export function logStacks(): LogStack[] {
	// Against `pl up`, the installed app runs its workspace under the prefix (scripts/pl-up-e2e.mjs).
	const prefix = process.env.PL_UP_PREFIX;
	if (process.env.PL_UP_E2E === "1" && prefix)
		return [
			{
				index: 0,
				workspaceDir: join(prefix, "workspace"),
				apiOrigin: `http://localhost:${process.env.PL_UP_PORT ?? "3100"}`,
				pairedState: join(prefix, "paired-state.json"),
			},
		];
	const stacks: Stack[] = JSON.parse(process.env.PRISMALENS_E2E_STACKS ?? "[]");
	return stacks.map((s) => ({
		index: s.index,
		workspaceDir: s.workspaceDir,
		apiOrigin: `http://localhost:${s.apiPort}`,
		pairedState: join(s.workspaceDir, "paired-state.json"),
	}));
}

/**
 * Asks each stack's API to log a fresh mark and waits until its log file holds it. The
 * transport writes in order, so every record logged before the mark is on disk too.
 */
export async function logsAcknowledged(stacks: LogStack[]): Promise<void> {
	await Promise.all(stacks.map(acknowledged));
}

async function acknowledged(stack: LogStack): Promise<void> {
	// A run that selected no test on this stack never paired it, so nothing reached its API.
	if (!existsSync(stack.pairedState)) return;
	const { cookies } = JSON.parse(readFileSync(stack.pairedState, "utf8")) as {
		cookies: { name: string; value: string }[];
	};
	const mark = randomUUID();
	const res = await fetch(`${stack.apiOrigin}/api/settings/about/log-mark`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: stack.apiOrigin,
			[DEVICE_KEY_HEADER]: keyInState(stack.pairedState),
			cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
		},
		body: JSON.stringify({ mark }),
	});
	if (!res.ok)
		throw new Error(
			`stack ${stack.index} refused the log mark (${res.status}): ${await res.text()}`,
		);
	const dir = join(stack.workspaceDir, "logs");
	const deadline = Date.now() + MARK_WAIT_MS;
	while (Date.now() < deadline) {
		const logs = existsSync(dir)
			? readdirSync(dir).filter((n) => n.endsWith(".log"))
			: [];
		if (logs.some((n) => readFileSync(join(dir, n), "utf8").includes(mark)))
			return;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(
		`stack ${stack.index}'s log did not show mark ${mark} within ${MARK_WAIT_MS / 1000} s`,
	);
}

/**
 * Fails the run when a stack's API logged a WARN or ERROR that scripts/warnings/e2e.json does not
 * name, and names the test it logged during (#1372). The app's log is the stack's own pino file.
 */
export default class ServerWarningsReporter implements Reporter {
	private readonly read = new Map<string, number>();
	private readonly hits: { test: string; lines: string[] }[] = [];
	private readonly allow: AllowEntry[];
	private readonly stacks: LogStack[];

	constructor(opts: { allowlist?: string } = {}) {
		this.allow = readAllowlist(opts.allowlist ?? ALLOWLIST);
		this.stacks = logStacks();
	}

	onTestEnd(test: TestCase, result: TestResult): void {
		// A pairing test names the stack it pairs (e2e/pair.setup.ts); any other runs on its worker's.
		const named = test.annotations.find((a) => a.type === "stack")?.description;
		const stack =
			named === undefined
				? this.stacks[result.parallelIndex]
				: this.stacks.find((s) => String(s.index) === named);
		if (stack)
			this.check(
				`${test.location.file}:${test.location.line} ${test.titlePath().slice(1).join(" > ")}`,
				stack,
			);
	}

	async onEnd(
		result: FullResult,
	): Promise<{ status: FullResult["status"] } | undefined> {
		// The servers are gone by now; e2e/server-warnings.teardown.ts had each acknowledge its log first.
		for (const stack of this.stacks)
			this.check(`after the last test on stack ${stack.index}`, stack);
		if (this.hits.length === 0) return;
		const report = [
			`The app logged ${this.hits.length} test(s)' worth of warnings no entry in scripts/warnings/e2e.json names. Fix the cause, or add an entry with its reason and issue:`,
			...this.hits.flatMap((h) => [h.test, ...h.lines.map((l) => `  ${l}`)]),
		];
		console.error(`\n${report.join("\n")}`);
		if (process.env.GITHUB_STEP_SUMMARY)
			appendFileSync(
				process.env.GITHUB_STEP_SUMMARY,
				`### Unexpected app warnings\n\n\`\`\`\n${report.join("\n")}\n\`\`\`\n`,
			);
		return result.status === "passed" ? { status: "failed" } : undefined;
	}

	private check(test: string, stack: LogStack): void {
		const bad = unexpected(findWarnings(this.newLines(stack)), this.allow);
		if (bad.length > 0) this.hits.push({ test, lines: summarize(bad) });
	}

	/** The whole lines each of the stack's log files gained since the last test that ran on it. */
	private newLines(stack: LogStack): string {
		const dir = join(stack.workspaceDir, "logs");
		if (!existsSync(dir)) return "";
		let text = "";
		for (const name of readdirSync(dir).filter((n) => n.endsWith(".log"))) {
			const file = join(dir, name);
			const from = this.read.get(file) ?? 0;
			const size = statSync(file).size;
			if (size <= from) continue;
			const buf = Buffer.alloc(size - from);
			const fd = openSync(file, "r");
			try {
				readSync(fd, buf, 0, buf.length, from);
			} finally {
				closeSync(fd);
			}
			const chunk = buf.toString("utf8");
			const end = chunk.lastIndexOf("\n") + 1;
			this.read.set(file, from + Buffer.byteLength(chunk.slice(0, end)));
			text += chunk.slice(0, end);
		}
		return text;
	}
}
