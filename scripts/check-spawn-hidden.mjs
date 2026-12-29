#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Every child process the app, the sim or the browser test harness starts passes `windowsHide: true`, in the call's own
// options literal. Without it, a server running with no console opens a console window per
// child on Windows: a background `pl up` polling git opened hundreds (#1101). Held at zero.
//   node scripts/check-spawn-hidden.mjs [--list]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ts = createRequire(join(ROOT, "tools/registry/package.json"))(
	"typescript",
);

/** Product code and the sim; tests and fixtures start their own children and are left out. */
export const DIRS = [
	"apps/runtime/src",
	...readdirSync(join(ROOT, "packages"))
		.map((p) => `packages/${p}/src`)
		.filter((d) => existsSync(join(ROOT, d))),
	"tools/registry/src",
	"scripts/sim",
];
/** The browser harness, which Playwright runs with no console of its own. */
export const HARNESS = [
	"scripts/pl-up-e2e.mjs",
	...readdirSync(join(ROOT, "apps/web"))
		.filter((f) => /^playwright[\w.]*\.config\.ts$/.test(f))
		.map((f) => `apps/web/${f}`),
	...readdirSync(join(ROOT, "apps/web/e2e"), { recursive: true })
		.map((f) => `apps/web/e2e/${String(f).split("\\").join("/")}`)
		.filter((f) => /\.(mjs|ts)$/.test(f) && !/(\.test\.|\.d\.ts$)/.test(f)),
];
/**
 * Build, install and desktop proof scripts a hidden parent reaches. Here alone `windowsHide: false`
 * passes, for a child that opens a window on purpose: hiding it would hide that window too.
 */
export const TOOLS = [
	"apps/desktop/scripts/browser-agent.mjs",
	"apps/desktop/scripts/browser-isolation.mjs",
	"apps/desktop/scripts/launch-browser-isolation.mjs",
	"scripts/journeys/targets/packed.mjs",
	"scripts/lib/npm-install-retry.mjs",
	"scripts/pack-cli.mjs",
];
const SKIP = /(\.(test|spec)\.|__fixtures__|\/e2e\/|\.d\.m?ts$)/;
const CHILD = new Set(["node:child_process", "child_process", "cross-spawn"]);
const CALLS = new Set([
	"spawn",
	"spawnSync",
	"exec",
	"execSync",
	"execFile",
	"execFileSync",
	"fork",
]);

function files(dir) {
	const out = [];
	for (const n of readdirSync(join(ROOT, dir), { recursive: true })) {
		const f = `${dir}/${String(n).split("\\").join("/")}`;
		if (
			/\.(m?[jt]sx?)$/.test(f) &&
			!SKIP.test(f) &&
			!f.includes("node_modules")
		)
			out.push(f);
	}
	return out;
}

/** True when `node` is an object literal with `windowsHide: true`, or `false` where `stated`. */
function hides(node, stated) {
	return (
		node &&
		ts.isObjectLiteralExpression(node) &&
		node.properties.some(
			(p) =>
				ts.isPropertyAssignment(p) &&
				p.name.getText() === "windowsHide" &&
				(p.initializer.kind === ts.SyntaxKind.TrueKeyword ||
					(stated && p.initializer.kind === ts.SyntaxKind.FalseKeyword)),
		)
	);
}

/**
 * Each command named as a string literal, in a spawn call, such as `spawnSync("sh", …)`, or in the
 * lookup of its full path: `programOnPath("ps")`, `windowsProgram("System32", "taskkill.exe")`.
 */
const literals = new Set();

function check(file) {
	const text = readFileSync(resolve(ROOT, file), "utf8");
	const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	/** Local name → true for a child_process or cross-spawn function, or a promisified one. */
	const fns = new Set();
	const spaces = new Set();
	for (const s of src.statements) {
		if (!ts.isImportDeclaration(s) || !s.importClause) continue;
		const from = s.moduleSpecifier.text;
		const c = s.importClause;
		if (!CHILD.has(from)) continue;
		if (c.name) spaces.add(c.name.text);
		const b = c.namedBindings;
		if (b && ts.isNamespaceImport(b)) spaces.add(b.name.text);
		if (b && ts.isNamedImports(b))
			for (const e of b.elements)
				if (CALLS.has((e.propertyName ?? e.name).text)) fns.add(e.name.text);
	}
	const bad = [];
	const report = (n, what) => {
		const { line } = src.getLineAndCharacterOfPosition(n.getStart());
		bad.push(`${file}:${line + 1}: ${what} without windowsHide: true`);
	};
	const visit = (n) => {
		// A program handed to `node -e` as text starts its children unseen by the call checks.
		if (
			(ts.isStringLiteral(n) || ts.isTemplateLiteral(n)) &&
			/require\(["'](node:)?child_process["']\)/.test(n.getText()) &&
			!/windowsHide:\s*true/.test(n.getText())
		)
			report(n, "a child process in an inline program");
		// const run = promisify(execFile): `run` is a spawn too.
		if (
			ts.isVariableDeclaration(n) &&
			ts.isIdentifier(n.name) &&
			n.initializer &&
			ts.isCallExpression(n.initializer) &&
			/promisify$/.test(n.initializer.expression.getText()) &&
			n.initializer.arguments[0] &&
			fns.has(n.initializer.arguments[0].getText())
		)
			fns.add(n.name.text);
		if (ts.isCallExpression(n)) {
			const e = n.expression;
			const hit =
				(ts.isIdentifier(e) && fns.has(e.text)) ||
				(ts.isPropertyAccessExpression(e) &&
					ts.isIdentifier(e.expression) &&
					spaces.has(e.expression.text) &&
					(CALLS.has(e.name.text) || e.name.text === "sync"));
			const first = n.arguments[0];
			if (hit && first && ts.isStringLiteral(first)) literals.add(first.text);
			const last = n.arguments.at(-1);
			if (e.getText() === "programOnPath" && first && ts.isStringLiteral(first))
				literals.add(first.text);
			if (e.getText() === "windowsProgram" && last && ts.isStringLiteral(last))
				literals.add(last.text.replace(/^taskkill\.exe$/, "taskkill"));
			if (hit && !n.arguments.some((a) => hides(a, TOOLS.includes(file))))
				report(n, `${e.getText()}(…)`);
		}
		ts.forEachChild(n, visit);
	};
	visit(src);
	return bad;
}

/** The commands product code and the sim spawn by literal name; see scripts/system-tools.json. */
export function spawnedCommands() {
	literals.clear();
	DIRS.flatMap(files).flatMap(check);
	return [...literals].sort();
}

/** The calls in `paths` that would open a console window. */
export function unhidden(paths) {
	return paths.flatMap(check);
}

function main() {
	const bad = unhidden([...DIRS.flatMap(files), ...HARNESS, ...TOOLS]);
	for (const b of bad) console.error(b);
	if (bad.length) {
		console.error(
			`\n${bad.length} child process call(s) without windowsHide: true in their options literal. Add it: on Windows each one opens a console window.`,
		);
		process.exitCode = 1;
	} else console.log("spawn-hidden: every child process call hides its window");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
