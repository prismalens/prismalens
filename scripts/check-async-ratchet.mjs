#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Holds the files that predate no-sync-calls.grit and noFloatingPromises to a list that only
// shrinks. biome.json is the list: the plugin's `!file` includes and the rule's "off" override.
// noFloatingPromises is on only here: in biome.json it makes every Biome run scan the project.
// Fails on a file the rules flag that the list lacks, an entry they no longer flag, and an entry
// origin/main did not have.
//   node scripts/check-async-ratchet.mjs
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = "./tools/lint/no-sync-calls.grit";
export const RULES = {
	sync: {
		title: "plugin",
		name: "no-sync-calls",
		fix: "use the async form (node:fs/promises, spawn, execFile)",
	},
	floating: {
		title: "lint/nursery/noFloatingPromises",
		name: "noFloatingPromises",
		fix: "await the promise, return it, or mark it `void` with a .catch",
	},
};

const isFile = (p) => !/[*{]/.test(p);

/** The scope globs and both allowlists, read from a parsed biome.json. */
export function readLists(biome) {
	const plugin = biome.plugins.find((p) => p.path === PLUGIN);
	const off = biome.overrides.find(
		(o) => o.linter?.rules?.nursery?.noFloatingPromises === "off",
	);
	if (!plugin || !off) throw new Error("biome.json lost a ratchet entry");
	return {
		scope: plugin.includes.filter((p) => !p.startsWith("!")),
		excludes: plugin.includes.filter(
			(p) => p.startsWith("!") && !isFile(p.slice(1)),
		),
		sync: plugin.includes
			.filter((p) => p.startsWith("!") && isFile(p.slice(1)))
			.map((p) => p.slice(1)),
		floating: off.includes,
	};
}

/** What is wrong with one allowlist, given the files flagged now and the list on origin/main. */
export function ratchet({ allowlist, flagged, base, fix }) {
	const listed = new Set(allowlist);
	const now = new Set(flagged);
	const errors = [];
	for (const f of [...now].sort())
		if (!listed.has(f)) errors.push(`${f}: new violation; ${fix}`);
	for (const f of [...listed].sort()) {
		if (!now.has(f))
			errors.push(`${f}: no longer needs its allowlist entry; delete it`);
		else if (base && !base.includes(f))
			errors.push(`${f}: added to the allowlist; the list may only shrink`);
	}
	return errors;
}

/** `base` under the names its files have now, from `git diff --name-status`: a moved file is no new entry. */
export function renamed(base, nameStatus) {
	const to = new Map(
		[...nameStatus.matchAll(/^R\d+\t([^\t\r\n]+)\t([^\t\r\n]+)/gm)].map((m) => [
			m[1],
			m[2],
		]),
	);
	return base.map((f) => to.get(f) ?? f);
}

/** Files each rule flags across the scope, ignoring both allowlists. */
function flaggedNow(lists) {
	const cfg = join(ROOT, `.async-ratchet-${process.pid}.biome.json`);
	writeFileSync(
		cfg,
		JSON.stringify({
			root: true,
			vcs: { enabled: true, clientKind: "git", useIgnoreFile: true },
			files: { includes: [...lists.scope, ...lists.excludes] },
			formatter: { enabled: false },
			assist: { enabled: false },
			linter: {
				rules: { preset: "none", nursery: { noFloatingPromises: "error" } },
			},
			plugins: [{ path: PLUGIN }],
		}),
	);
	let out;
	try {
		out = execFileSync(
			process.execPath,
			[
				join(ROOT, "node_modules/@biomejs/biome/bin/biome"),
				"lint",
				`--config-path=${cfg}`,
				"--reporter=github",
				"--max-diagnostics=none",
				".",
			],
			{ cwd: ROOT, encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 26 },
		);
	} catch (e) {
		out = e.stdout ?? "";
		if (!out.includes("::")) throw e;
	} finally {
		rmSync(cfg, { force: true });
	}
	const hits = { sync: new Set(), floating: new Set() };
	for (const m of out.matchAll(/^::error title=([^,]+),file=([^,]+),/gm)) {
		const file = decodeURIComponent(m[2]).replaceAll("\\", "/");
		const rel = file.startsWith(ROOT.replaceAll("\\", "/"))
			? file.slice(ROOT.length + 1)
			: file;
		for (const [k, rule] of Object.entries(RULES))
			if (m[1] === rule.title) hits[k].add(rel);
	}
	return { sync: [...hits.sync], floating: [...hits.floating] };
}

/** origin/main's lists; undefined only when main predates the ratchet. Throws if main is unreadable. */
function baseLists() {
	const git = (...args) =>
		execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
	const base = git("merge-base", "HEAD", "origin/main").trim();
	const biome = JSON.parse(git("show", `${base}:biome.json`));
	if (!biome.plugins?.some((p) => p.path === PLUGIN)) {
		console.warn(
			"async ratchet: origin/main has no allowlist yet; add-check skipped",
		);
		return undefined;
	}
	const moves = git(
		"diff",
		"-M",
		"-l0",
		"--diff-filter=R",
		"--name-status",
		base,
	);
	const lists = readLists(biome);
	return Object.fromEntries(
		Object.keys(RULES).map((k) => [k, renamed(lists[k], moves)]),
	);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { readFileSync } = await import("node:fs");
	const lists = readLists(
		JSON.parse(readFileSync(join(ROOT, "biome.json"), "utf8")),
	);
	const now = flaggedNow(lists);
	const base = baseLists();
	const errors = Object.keys(RULES).flatMap((k) =>
		ratchet({
			allowlist: lists[k],
			flagged: now[k],
			base: base?.[k],
			fix: RULES[k].fix,
		}).map((e) => `${RULES[k].name}: ${e}`),
	);
	if (errors.length) {
		console.error(errors.join("\n"));
		process.exit(1);
	}
	console.log(
		`async ratchet: ${lists.sync.length} sync-call and ${lists.floating.length} floating-promise files left`,
	);
}
