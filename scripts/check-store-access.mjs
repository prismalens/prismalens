#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Holds two rules of docs/operations/backend.md, "Stores and transactions":
//   - the files that reach the database through the Prisma client, not a store, are a list that
//     only shrinks (tools/lint/store-prisma-callers.json);
//   - each table is queried by one *.store.ts file.
//   node scripts/check-store-access.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ratchet, renamed } from "./check-async-ratchet.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LIST = "tools/lint/store-prisma-callers.json";
const SCOPE = ["apps/runtime/src", "apps/runtime/scripts"];
const FIX =
	"query through a store (docs/operations/backend.md, Stores and transactions)";

/** Product and script code outside the store itself: what the list covers. */
export const covered = (file) =>
	/\.ts$/.test(file) &&
	!/\.(?:spec|test)\.ts$|\.d\.ts$|\.store\.ts$/.test(file) &&
	!/(?:^|\/)(?:__fixtures__|generated)\//.test(file) &&
	!file.startsWith("apps/runtime/src/store/");

const SOURCE = String.raw`["'][^"']*\bstore/(index|client|prisma/[\w./-]+|generated/[\w./-]+)(?:\.[jt]s)?["']`;
const STATIC = new RegExp(
	String.raw`^[ \t]*(import|export)\b([^;'"]*?)\bfrom\s*${SOURCE}`,
	"gm",
);
const DYNAMIC = new RegExp(String.raw`\bimport\s*\(\s*${SOURCE}`, "g");

/**
 * Whether the text takes the Prisma client: PrismaService in any form, as a type too, since
 * a class handed one queries with it; from the other modules a type alone is a row's shape.
 */
export function takesClient(text) {
	if (DYNAMIC.test(text)) {
		DYNAMIC.lastIndex = 0;
		return true;
	}
	for (const [, , names, module] of text.matchAll(STATIC))
		if (module.startsWith("prisma/") || !/^\s+type\b/.test(names)) return true;
	return false;
}

const MODEL_ARG = /\bwriteMany\(\s*["'](\w+)["']/g;
const DELEGATE = /\bdb\.([a-z]\w*)\b/g;
const lower = (name) => name[0].toLowerCase() + name.slice(1);

/** The tables a store's text queries: each `db.<table>` and each model `writeMany` names. */
export function tablesOf(text) {
	const tables = new Set();
	for (const [, table] of text.matchAll(DELEGATE)) tables.add(table);
	for (const [, model] of text.matchAll(MODEL_ARG)) tables.add(lower(model));
	return [...tables].sort();
}

/** One line per table that more than one store queries. `stores` maps a file to its text. */
export function shared(stores) {
	const owners = new Map();
	for (const [file, text] of Object.entries(stores))
		for (const table of tablesOf(text))
			owners.set(table, [...(owners.get(table) ?? []), file]);
	return [...owners]
		.filter(([, files]) => files.length > 1)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(
			([table, files]) =>
				`${table}: queried by ${files.sort().join(" and ")}; one store owns a table`,
		);
}

const git = (...args) =>
	execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

/** origin/main's list under today's file names; undefined when main has no list yet. */
function baseList() {
	const base = git("merge-base", "HEAD", "origin/main").trim();
	let listed;
	try {
		listed = JSON.parse(git("show", `${base}:${LIST}`));
	} catch {
		console.warn(
			"store access: origin/main has no list yet; add-check skipped",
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
	return renamed(listed, moves);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const files = git(
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		...SCOPE,
	)
		.split("\n")
		.filter(Boolean);
	const text = (file) => {
		try {
			return readFileSync(join(ROOT, file), "utf8");
		} catch {
			return ""; // deleted in the working tree
		}
	};
	const flagged = files.filter((f) => covered(f) && takesClient(text(f)));
	const stores = Object.fromEntries(
		files
			.filter(
				(f) => f.startsWith("apps/runtime/src/") && f.endsWith(".store.ts"),
			)
			.map((f) => [f, text(f)]),
	);
	const allowlist = JSON.parse(readFileSync(join(ROOT, LIST), "utf8"));
	const errors = [
		...ratchet({ allowlist, flagged, base: baseList(), fix: FIX }).map(
			(e) => `Prisma client: ${e}`,
		),
		...shared(stores),
	];
	if (process.argv.includes("--list")) {
		console.log(JSON.stringify(flagged.sort(), null, "\t"));
	} else if (errors.length) {
		console.error(errors.join("\n"));
		process.exit(1);
	} else
		console.log(
			`store access: ${allowlist.length} files still on the Prisma client, ${Object.keys(stores).length} stores`,
		);
}
