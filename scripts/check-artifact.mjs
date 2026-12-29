#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Gate one release artifact: its deepest path under every Windows install prefix it
 * lands in, its bytes and file count against scripts/artifact-budgets.json, and a
 * licence text for every package it carries (#906). Upstream agent packages (the bundled
 * adapters and the Claude Agent SDK) are measured apart and only reported, so an agent pin
 * bump cannot fail our budget and our own growth still does (#1082 P1). Fails on a test
 * fixture of our own.
 *
 *   node scripts/check-artifact.mjs <file.tgz|file.tar.gz|file.zip> [--budgets <json>] [--write]
 * `bytes` and `files` are ceilings; `baseline` only warns with the change (#1353).
 * --write lowers a baseline to a smaller measure.
 *
 * The limit is 260 - 40 for a 20-char username: the margin keeps the next deeper
 * dependency or migration folder from reaching MAX_PATH on a default Windows box.
 */

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { archiveRoot } from "./install/package-manifests.mjs";
import { delta, summarize, verdict } from "./lib/budget-verdict.mjs";
import { missingLicences } from "./lib/node-modules-tree.mjs";

export const LIMIT = 220;
const U = "u".repeat(20);
const HOME = `C:\\Users\\${U}`;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BUDGETS = join(ROOT, "scripts", "artifact-budgets.json");

const scoopPath = (version) =>
	`${HOME}\\scoop\\apps\\prismalens${version.includes("-nightly.") ? "-nightly" : ""}\\${version}\\_tmp\\`;

const win = (entry) => entry.split("/").join("\\");

/** Where each Windows install channel puts the artifact's entries, as [model, prefix, entry]. */
export function pathModels({ kind, key, name, version, top }, entries) {
	const models = [];
	for (const entry of entries) {
		if (kind === "npm") {
			const rel = entry.replace(/^package\//, "");
			models.push([
				"npm-global",
				`${HOME}\\AppData\\Roaming\\npm\\node_modules\\${win(name)}\\`,
				rel,
			]);
			// The standalone archive is this tree relocated to app/ (scripts/build-standalone.mjs).
			if (name === "prismalens") {
				models.push([
					"installer",
					`${HOME}\\AppData\\Local\\prismalens\\runtime\\${version}\\`,
					`app/${rel}`,
				]);
				models.push([
					"scoop",
					scoopPath(version),
					`${archiveRoot(version, "win32-x64")}/app/${rel}`,
				]);
			}
		} else {
			// install.ps1 unpacks without the top dir; Scoop's extract_dir unpacks into _tmp (#905).
			models.push([
				"installer",
				`${HOME}\\AppData\\Local\\prismalens\\runtime\\${version}\\`,
				entry.slice(top.length + 1),
			]);
			if (key?.startsWith("win32-"))
				models.push(["scoop", scoopPath(version), entry]);
		}
	}
	const deepest = new Map();
	for (const [model, prefix, entry] of models) {
		const length = prefix.length + entry.length;
		if (!deepest.has(model) || deepest.get(model).length < length)
			deepest.set(model, { model, prefix, entry: win(entry), length });
	}
	return [...deepest.values()];
}

/** The budget key and install-model inputs of an artifact, from its file name and contents. */
export function describe(file, root) {
	const pkgJson = join(root, "package", "package.json");
	if (existsSync(pkgJson)) {
		const { name, version, prismalens } = JSON.parse(
			readFileSync(pkgJson, "utf8"),
		);
		// npm's prismalens is the launcher (#717); the app tarball of that name is a build input.
		const key = prismalens?.release ? `${name}-launcher` : name;
		return { kind: "npm", key, name, version, top: "package" };
	}
	const match =
		/^prismalens-(.+)-((?:linux|darwin|win32)-(?:x64|arm64))\.(?:zip|tar\.gz)$/.exec(
			basename(file),
		);
	if (!match)
		throw new Error(`${basename(file)} is not an artifact this checks`);
	const top = archiveRoot(match[1], match[2]);
	if (!existsSync(join(root, top)))
		throw new Error(`${basename(file)} has no top-level ${top}/`);
	return { kind: "standalone", key: match[2], version: match[1], top };
}

function extract(file, into) {
	if (/\.(tgz|tar\.gz)$/.test(file)) {
		// Relative, from its folder: GNU tar (Git Bash) reads `C:\...` as a remote host.
		execFileSync("tar", ["-xzf", basename(file), "-C", into], {
			cwd: dirname(file),
		});
	} else if (file.endsWith(".zip")) {
		if (process.platform !== "win32")
			throw new Error("zip check runs on Windows");
		// Windows' own bsdtar reads zips; Git Bash's GNU tar, first on PATH in CI, does not.
		execFileSync("C:\\Windows\\System32\\tar.exe", ["-xf", file, "-C", into]);
	} else throw new Error(`${file}: not a .tgz, .tar.gz or .zip`);
}

function files(root) {
	const out = [];
	const walk = (dir) => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = join(dir, e.name);
			if (e.isDirectory()) walk(p);
			else out.push(relative(root, p).split(sep).join("/"));
		}
	};
	walk(root);
	return out;
}

/** Files an agent pin bump moves: the bundled adapters, their packed licence texts and the SDK. */
export const UPSTREAM = [
	/(^|\/)dist\/adapters\/(?!bundled\.json$)/,
	/(^|\/)node_modules\/@anthropic-ai\/claude-agent-sdk\//,
	/(^|\/)@prismalens\/agent-adapters\/THIRD_PARTY_LICENSES\//,
];

/** The adapters' own tarball holds those licence texts at its root; another package's are its own. */
export const isUpstream = (entry, name) =>
	UPSTREAM.some((r) => r.test(entry)) ||
	(name === "@prismalens/agent-adapters" &&
		entry.startsWith("package/THIRD_PARTY_LICENSES/"));

/** Our own test fixtures; a third party's are its to ship. */
const isOwnFixture = (entry) =>
	/\/__fixtures__\//.test(entry) &&
	!/node_modules\/(?!@prismalens\/)/.test(entry);

/** `entries` compressed the way `file` compresses them: each apart in a zip, one stream in a tarball. */
export function compressedBytes(file, root, entries) {
	const bodies = entries.map((e) => readFileSync(join(root, e)));
	return file.endsWith(".zip")
		? bodies.reduce((n, b) => n + gzipSync(b).length, 0)
		: gzipSync(Buffer.concat(bodies)).length;
}

/** The biggest unpacked files, so a budget breach names what grew (#885). */
export function largest(root, entries, count = 5) {
	return entries
		.map((e) => ({ entry: e, size: statSync(join(root, e)).size }))
		.sort((a, b) => b.size - a.size)
		.slice(0, count);
}

/**
 * `problems` are past a ceiling and `warnings` above a baseline. `measured` holds what the
 * budget was judged on.
 */
export function checkArtifact(file, budgets, lowerWith = "--write") {
	const problems = [];
	const warnings = [];
	const lines = [];
	const summary = [];
	let measured;
	const root = mkdtempSync(join(tmpdir(), "pl-artifact-"));
	try {
		extract(resolve(file), root);
		const info = describe(file, root);
		const entries = files(root);
		for (const { model, prefix, entry, length } of pathModels(info, entries)) {
			lines.push(`${model} ${length}/${LIMIT} ${prefix} + ${entry}`);
			if (length > LIMIT)
				problems.push(
					`${model}: ${length} chars is over ${LIMIT} for a 20-char username: ${prefix}${entry}`,
				);
		}
		for (const entry of entries.filter(isOwnFixture).sort())
			problems.push(`a test fixture is packed: ${entry}`);
		const upstream = entries.filter((e) => isUpstream(e, info.name));
		const own = entries.filter((e) => !isUpstream(e, info.name));
		// Never the archive's size less an estimate of upstream's: that can reach 0 and hide our growth.
		const bytes = upstream.length
			? compressedBytes(file, root, own)
			: statSync(file).size;
		const upBytes = upstream.length ? compressedBytes(file, root, upstream) : 0;
		const count = own.length;
		const budget = budgets[info.key];
		measured = { key: info.key, bytes, files: count };
		lines.push(
			`${info.key} ${bytes} bytes, ${count} files of our own (ceiling ${budget ? `${budget.bytes} bytes, ${budget.files} files` : "none"}); upstream agent packages ${upBytes} bytes, ${upstream.length} files, not budgeted`,
		);
		if (!budget) problems.push(`no budget for ${info.key} in the budget file`);
		else {
			let grew = false;
			const judge = (n, unit) => {
				const ceiling = budget[unit];
				const baseline = budget.baseline?.[unit] ?? ceiling;
				const state = verdict(n, ceiling, baseline);
				const what = `${info.key}: ${n} ${unit}, ceiling ${ceiling}, baseline ${baseline} (${delta(n, baseline, unit)})`;
				summary.push(what);
				if (state === "over") problems.push(`over the ceiling: ${what}`);
				if (state === "warn") warnings.push(what);
				grew ||= state !== "ok";
				if (n < baseline)
					lines.push(
						`${info.key} ${unit} is below the baseline: lower it with \`node scripts/check-artifact.mjs <artifact> ${lowerWith}\``,
					);
			};
			judge(bytes, "bytes");
			judge(count, "files");
			if (grew)
				for (const { entry, size } of largest(root, entries))
					lines.push(`  largest unpacked: ${size} bytes ${entry}`);
		}
		// An npm tarball's own bundled.json sits under package/, which the node_modules walk skips.
		const missing = missingLicences(
			info.kind === "npm" ? join(root, info.top) : root,
		);
		lines.push(
			`licences: ${missing.length === 0 ? "every package carries one" : `${missing.length} missing`}`,
		);
		for (const m of missing) problems.push(`no licence text: ${m}`);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
	return { lines, problems, warnings, summary, measured };
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			budgets: {
				type: "string",
				default: DEFAULT_BUDGETS,
			},
			write: { type: "boolean", default: false },
		},
	});
	if (positionals.length === 0) {
		console.error(
			"usage: check-artifact.mjs <artifact>... [--budgets <json>] [--write]",
		);
		process.exit(2);
	}
	const budgets = JSON.parse(readFileSync(values.budgets, "utf8"));
	let failed = false;
	let lowered = false;
	for (const file of positionals) {
		console.log(`==> ${basename(file)}`);
		const { lines, problems, warnings, summary, measured } = checkArtifact(
			file,
			budgets,
			values.budgets === DEFAULT_BUDGETS
				? "--write"
				: `--budgets "${values.budgets}" --write`,
		);
		for (const l of lines) console.log(`  ${l}`);
		for (const w of warnings) console.log(`::warning::${basename(file)}: ${w}`);
		for (const p of problems) console.log(`::error::${basename(file)}: ${p}`);
		summarize(summary);
		failed ||= problems.length > 0;
		const budget = budgets[measured.key];
		if (!values.write || !budget) continue;
		for (const unit of ["bytes", "files"]) {
			const was = budget.baseline?.[unit] ?? budget[unit];
			if (measured[unit] >= was) continue;
			console.log(
				`  lowered ${measured.key} ${unit} baseline: ${was} -> ${measured[unit]}`,
			);
			budget.baseline = { ...budget.baseline, [unit]: measured[unit] };
			lowered = true;
		}
	}
	if (lowered)
		writeFileSync(values.budgets, `${JSON.stringify(budgets, null, "\t")}\n`);
	process.exit(failed ? 1 : 0);
}
