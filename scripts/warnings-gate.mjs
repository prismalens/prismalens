#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Runs a command, passes its output through, and fails when it printed a WARN or ERROR line
// that scripts/warnings/<check>.json does not name (#1372). A warning nobody reads is a bug that waits.
//   node scripts/warnings-gate.mjs <check> -- <command> [args…]
//   node scripts/warnings-gate.mjs <check> --log <file>   (a saved log, such as a CI job's)
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	findWarnings,
	readAllowlist,
	summarize,
	unexpected,
} from "./lib/warning-lines.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The report for `text` against `check`'s allowlist: the lines to print, and whether it passes. */
export function verdict(
	/** @type {string} */ check,
	/** @type {string} */ text,
	allowFile = join(ROOT, "scripts", "warnings", `${check}.json`),
) {
	const bad = unexpected(findWarnings(text), readAllowlist(allowFile));
	if (bad.length === 0)
		return {
			ok: true,
			lines: [`warnings-gate ${check}: no unexpected warning`],
		};
	return {
		ok: false,
		lines: [
			`::error::warnings-gate ${check}: ${bad.length} warning line(s) no entry in scripts/warnings/${check}.json names. Fix the cause, or add an entry with its reason and issue:`,
			...summarize(bad).map((s) => `  ${s}`),
		],
	};
}

/** Runs `cmd`, mirrors its output, and resolves with its exit code and everything it printed. */
async function run(/** @type {string[]} */ cmd) {
	// It wraps `pnpm install`, so it runs before cross-spawn exists; only Windows needs it, for .cmd shims.
	const { spawn } = await import(
		process.platform === "win32" ? "cross-spawn" : "node:child_process"
	);
	return new Promise((resolve) => {
		const [file = "", ...args] = cmd;
		const child = spawn(file, args, {
			stdio: ["inherit", "pipe", "pipe"],
			windowsHide: true,
		});
		let text = "";
		child.stdout.on("data", (d) => {
			process.stdout.write(d);
			text += d;
		});
		child.stderr.on("data", (d) => {
			process.stderr.write(d);
			text += d;
		});
		child.on("close", (code) => resolve({ code: code ?? 1, text }));
	});
}

async function main(/** @type {string[]} */ argv) {
	const [check, mode, ...rest] = argv;
	if (!check || (mode !== "--" && mode !== "--log") || rest.length === 0) {
		console.error(
			"usage: warnings-gate.mjs <check> -- <command…> | <check> --log <file>",
		);
		return 2;
	}
	const { code, text } =
		mode === "--log"
			? { code: 0, text: readFileSync(String(rest[0]), "utf8") }
			: await run(rest);
	const { ok, lines } = verdict(check, text);
	for (const l of lines) (ok ? console.log : console.error)(l);
	if (!ok && process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`### Unexpected warnings (${check})\n\n\`\`\`\n${lines.slice(1).join("\n")}\n\`\`\`\n`,
		);
	return code !== 0 ? code : ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
	process.exitCode = await main(process.argv.slice(2));
