// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	appendFileSync,
	closeSync,
	existsSync,
	openSync,
	readdirSync,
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
import {
	type AllowEntry,
	findWarnings,
	readAllowlist,
	summarize,
	unexpected,
} from "../../../scripts/lib/warning-lines.mjs";
import type { Stack } from "./stacks";

// Playwright loads a reporter as an ES module, where __dirname does not exist.
const ALLOWLIST = fileURLToPath(
	new URL("../../../scripts/warnings/e2e.json", import.meta.url),
);
const QUIET_MS = 250;
const SETTLE_MAX_MS = 5_000;

/** The stacks whose API logs the run reads. */
export function logStacks(): Stack[] {
	// Against `pl up`, the installed app runs its workspace under the prefix (scripts/pl-up-e2e.mjs).
	const prefix = process.env.PL_UP_PREFIX;
	return process.env.PL_UP_E2E === "1" && prefix
		? [{ index: 0, workspaceDir: join(prefix, "workspace") } as Stack]
		: JSON.parse(process.env.PRISMALENS_E2E_STACKS ?? "[]");
}

/** Resolves once no stack's log changed size for QUIET_MS, or after SETTLE_MAX_MS. */
export async function logsSettled(stacks: Stack[]): Promise<void> {
	const sizes = () =>
		stacks
			.flatMap((s) => {
				const dir = join(s.workspaceDir, "logs");
				return existsSync(dir)
					? readdirSync(dir).map((n) => `${n}:${statSync(join(dir, n)).size}`)
					: [];
			})
			.join();
	const deadline = Date.now() + SETTLE_MAX_MS;
	let last = sizes();
	while (Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, QUIET_MS));
		const now = sizes();
		if (now === last) return;
		last = now;
	}
}

/**
 * Fails the run when a stack's API logged a WARN or ERROR that scripts/warnings/e2e.json does not
 * name, and names the test it logged during (#1372). The app's log is the stack's own pino file.
 */
export default class ServerWarningsReporter implements Reporter {
	private readonly read = new Map<string, number>();
	private readonly hits: { test: string; lines: string[] }[] = [];
	private readonly allow: AllowEntry[];
	private readonly stacks: Stack[];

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
		// The servers are gone by now; e2e/server-warnings.teardown.ts let their logs settle first.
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

	private check(test: string, stack: Stack): void {
		const bad = unexpected(findWarnings(this.newLines(stack)), this.allow);
		if (bad.length > 0) this.hits.push({ test, lines: summarize(bad) });
	}

	/** The whole lines each of the stack's log files gained since the last test that ran on it. */
	private newLines(stack: Stack): string {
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
