#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A test that reads a real file's time stamp pins it first with utimes, or it passes or fails by the
// clock's tick: a same-size edit kept its mtime and the test passed on one runner only (#1371, #1372).
//   node scripts/check-real-mtimes.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ts = createRequire(
	join(ROOT, "packages/@prismalens/registry/package.json"),
)("typescript");
const TESTS = ["*.test.*", "*.spec.*"];
/** A call that reads the real file system's stat record. */
const REAL_STAT = /\b(?:fs\.|fsp\.|promises\.)?(?:l|f)?stat(?:Sync)?\(/;
const FIELD = "(?:mtime|ctime|atime|birthtime)(?:Ms|Ns)?";
/** `.mtimeMs`, `["mtimeMs"]` or `{ mtimeMs } =`. */
const TIME_READ = new RegExp(
	`\\.${FIELD}\\b|\\[\\s*["'\`]${FIELD}["'\`]\\s*\\]|\\{[^}]*\\b${FIELD}\\b[^}]*\\}\\s*=`,
);
const PINS = /\b(?:l|f)?utimes(?:Sync)?\(/;
const TEST_CALL = /^(it|test)(\.\w+)*$/;
const HOOK_CALL = /^(beforeEach|beforeAll)$/;

/** `text` with each string literal's contents blanked, lines kept: code quoted in a fixture is not code. */
function maskStrings(/** @type {string} */ text) {
	const src = ts.createSourceFile("t.ts", text, ts.ScriptTarget.Latest, true);
	const out = text.split("");
	const visit = (/** @type {any} */ n) => {
		const key =
			n.parent &&
			ts.isElementAccessExpression(n.parent) &&
			n.parent.argumentExpression === n;
		if (
			!key &&
			(ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
		)
			for (let i = n.getStart() + 1; i < n.getEnd() - 1; i++)
				if (out[i] !== "\n") out[i] = " ";
		ts.forEachChild(n, visit);
	};
	visit(src);
	return out.join("");
}

/**
 * The lines of a test's source that read a time field of a real stat it has not pinned yet. A test
 * reads a real stat when its body, or a function of the file it calls, takes one. It is pinned by a
 * beforeEach or beforeAll of the file, or by a utimes call (or a call to a function of the file that
 * makes one) before the read. Code outside every test is held to the file as a whole.
 * @param {string} text
 * @returns {number[]}
 */
export function unpinnedReads(source) {
	const text = maskStrings(source);
	if (!REAL_STAT.test(text) || !TIME_READ.test(text)) return [];
	const src = ts.createSourceFile("t.ts", text, ts.ScriptTarget.Latest, true);
	const lineOf = (/** @type {number} */ pos) =>
		src.getLineAndCharacterOfPosition(pos).line + 1;
	/** Names of the file's functions whose body pins a time, and those whose body takes a stat. */
	const pinners = new Set();
	const statters = new Set();
	let hooksPin = false;
	/** @type {{ start: number, end: number, from: number, body: string }[]} */
	const tests = [];
	const visit = (/** @type {any} */ n) => {
		if (
			(ts.isFunctionDeclaration(n) && n.name) ||
			(ts.isVariableDeclaration(n) &&
				n.initializer &&
				(ts.isArrowFunction(n.initializer) ||
					ts.isFunctionExpression(n.initializer)))
		) {
			if (PINS.test(n.getText())) pinners.add(n.name.getText());
			if (REAL_STAT.test(n.getText())) statters.add(n.name.getText());
		}
		if (ts.isCallExpression(n)) {
			const callee = n.expression.getText().replace(/\(.*$/s, "");
			const fn = n.arguments.find(
				(a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a),
			);
			if (fn && HOOK_CALL.test(callee) && PINS.test(fn.getText()))
				hooksPin = true;
			if (fn && TEST_CALL.test(callee))
				tests.push({
					start: lineOf(fn.getStart()),
					end: lineOf(fn.getEnd()),
					from: fn.getStart(),
					body: fn.getText(),
				});
		}
		ts.forEachChild(n, visit);
	};
	visit(src);
	const callOf = (/** @type {Set<string>} */ names) =>
		new RegExp(`\\b(?:${[...names].join("|") || "(?!)"})\\(`);
	/** Where in `body` its first pin is, or Infinity. */
	const firstPin = (/** @type {string} */ body) => {
		const at = [PINS, callOf(pinners)]
			.map((re) => body.search(re))
			.filter((i) => i >= 0);
		return at.length ? Math.min(...at) : Number.POSITIVE_INFINITY;
	};
	const lines = text.split("\n");
	/** @type {number[]} */
	const lineStart = [0];
	for (const l of lines) lineStart.push((lineStart.at(-1) ?? 0) + l.length + 1);
	const inTest = (/** @type {number} */ l) =>
		tests.filter((t) => t.start <= l && l <= t.end).at(-1);
	return lines.flatMap((l, i) => {
		if (!TIME_READ.test(l)) return [];
		const t = inTest(i + 1);
		if (!t) return PINS.test(text) ? [] : [i + 1];
		const real = REAL_STAT.test(t.body) || callOf(statters).test(t.body);
		const read = lineStart[i] + l.search(TIME_READ) - t.from;
		return !real || hooksPin || firstPin(t.body) < read || restores(l, t.body)
			? []
			: [i + 1];
	});
}

/** A read whose bound names are used only in utimes calls of the test: a capture to restore, not a comparison. */
function restores(/** @type {string} */ line, /** @type {string} */ body) {
	const bound = line.match(/\b(?:const|let|var)\s+(?:\{([^}]*)\}|(\w+))\s*=/);
	if (!bound) return false;
	const names = (bound[1] ?? bound[2] ?? "")
		.split(",")
		.map((n) => n.split(":").at(-1)?.trim() ?? "")
		.filter(Boolean);
	const pins = [...body.matchAll(/\b(?:l|f)?utimes(?:Sync)?\(([^)]*)\)/g)].map(
		(m) => m[1] ?? "",
	);
	const uses = (/** @type {string} */ n, /** @type {string} */ t) =>
		t.match(new RegExp(`\\b${n}\\b`, "g"))?.length ?? 0;
	return (
		names.length > 0 &&
		names.every((n) => {
			const inPins = pins.reduce((k, p) => k + uses(n, p), 0);
			return inPins > 0 && uses(n, body) - uses(n, line) === inPins;
		})
	);
}

function main() {
	const files = execFileSync("git", ["ls-files", "--", ...TESTS], {
		cwd: ROOT,
		encoding: "utf8",
	})
		.split("\n")
		.filter((f) => /\.(m?[jt]sx?)$/.test(f));
	const bad = files.flatMap((f) =>
		unpinnedReads(readFileSync(join(ROOT, f), "utf8")).map((l) => `${f}:${l}`),
	);
	for (const b of bad)
		console.error(`${b}: reads a real file time stamp the test never pins`);
	if (bad.length) {
		console.error(
			`\n${bad.length} read(s) of a real mtime, ctime or atime. Set it first with utimesSync(file, t, t) and compare against t.`,
		);
		process.exitCode = 1;
	} else console.log("real-mtimes: every test pins the file times it reads");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
