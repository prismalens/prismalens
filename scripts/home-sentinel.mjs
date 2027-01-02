#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The CI sentinel (fslayout1 §2.3, plan-v5 §2.6 c): test steps run with the user's home, its
 * OS data folders and the OS temp pointed at empty folders, and afterwards nothing may be in
 * them but what home-sentinel.json names: an array of { path, owner }, each an exact relative
 * path to a tool's own folder, never a pattern. A test, or anything it
 * starts, that writes outside its harness home fails the job.
 *
 *   home-sentinel.mjs env <dir>           make <dir>/ambient and <dir>/temp; print KEY=value lines
 *   home-sentinel.mjs check <dir>         exit 1, listing each stray path, unless both are clean
 *   home-sentinel.mjs seed <dir> <root>   leave one stray file in ambient or temp (proves check fails)
 *   home-sentinel.mjs prove <dir>         check, then seed each root in turn: each seed must fail it
 */
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {{ path: string; owner: string; empty?: boolean }} Exception */

/** @type {Exception[]} */
const EXCEPTIONS = JSON.parse(
	readFileSync(new URL("./home-sentinel.json", import.meta.url), "utf8"),
);

/**
 * Every variable a home or temp lookup reads, pointed into `dir`.
 *
 * @param {string} dir
 */
export function sentinelEnv(dir) {
	const ambient = path.join(dir, "ambient");
	const temp = path.join(dir, "temp");
	return {
		HOME: path.join(ambient, "home"),
		USERPROFILE: path.join(ambient, "home"),
		APPDATA: path.join(ambient, "appdata"),
		LOCALAPPDATA: path.join(ambient, "localappdata"),
		XDG_CONFIG_HOME: path.join(ambient, "xdg-config"),
		XDG_DATA_HOME: path.join(ambient, "xdg-data"),
		XDG_STATE_HOME: path.join(ambient, "xdg-state"),
		XDG_CACHE_HOME: path.join(ambient, "xdg-cache"),
		TMPDIR: temp,
		TEMP: temp,
		TMP: temp,
	};
}

/** @param {string} dir */
export function prepare(dir) {
	const env = sentinelEnv(dir);
	for (const value of new Set(Object.values(env)))
		mkdirSync(value, { recursive: true });
	return env;
}

/**
 * Each path under the sentinel, relative and `/`-separated, that no exception covers.
 *
 * @param {string} dir
 */
export function strays(dir, exceptions = EXCEPTIONS) {
	// An `empty` exception allows the folder itself; anything written in it is still a stray.
	const emptyOnly = new Set(
		exceptions
			.filter((/** @type {Exception} */ e) => e.empty)
			.map((/** @type {Exception} */ e) => e.path),
	);
	const allowed = new Set(
		exceptions
			.filter((/** @type {Exception} */ e) => !e.empty)
			.map((/** @type {Exception} */ e) => e.path),
	);
	const roots = new Set(
		Object.values(sentinelEnv(dir)).map((p) => rel(dir, p)),
	);
	/** @type {string[]} */
	const found = [];
	const walk = (/** @type {string} */ abs) => {
		for (const entry of readdirSync(abs, { withFileTypes: true })) {
			const child = path.join(abs, entry.name);
			const name = rel(dir, child);
			if (allowed.has(name)) continue;
			if (entry.isDirectory() && emptyOnly.has(name)) {
				walk(child);
				continue;
			}
			if (entry.isDirectory() && (roots.has(name) || covers(allowed, name)))
				walk(child);
			else found.push(entry.isDirectory() ? `${name}/` : name);
		}
	};
	for (const top of ["ambient", "temp"])
		if (existsSync(path.join(dir, top))) walk(path.join(dir, top));
	return found.sort();
}

/**
 * An empty sentinel folder that leads to an exception is walked, not reported.
 *
 * @param {Set<string>} allowed @param {string} name
 */
function covers(allowed, name) {
	for (const a of allowed) if (a.startsWith(`${name}/`)) return true;
	return false;
}

/** @param {string} dir @param {string} p */
function rel(dir, p) {
	return path.relative(dir, p).split(path.sep).join("/");
}

/** @param {string} dir @param {string} [root] */
export function seed(dir, root) {
	const env = sentinelEnv(dir);
	const where = root === "temp" ? env.TEMP : env.HOME;
	const file = path.join(where, ".prismalens-escape");
	writeFileSync(file, "seeded by home-sentinel.mjs\n");
	return file;
}

/**
 * The same sentinel, seeded once in each root, must report exactly that seed.
 *
 * @param {string} dir
 */
function proveSeeds(dir) {
	for (const root of ["ambient", "temp"]) {
		const file = seed(dir, root);
		const found = strays(dir);
		rmSync(file);
		const want = rel(dir, file);
		if (found.length !== 1 || found[0] !== want) {
			console.error(
				`home sentinel: a seeded ${root} escape (${want}) was not caught; it reported ${JSON.stringify(found)}`,
			);
			return 1;
		}
		console.log(`home sentinel: the seeded ${root} escape ${want} fails it`);
	}
	return 0;
}

/** @param {string[]} argv */
function main([command, dir, root]) {
	if (!dir) {
		console.error(
			"usage: home-sentinel.mjs env|check|prove|seed <dir> [ambient|temp]",
		);
		return 2;
	}
	const abs = path.resolve(dir);
	if (command === "env") {
		for (const [key, value] of Object.entries(prepare(abs)))
			console.log(`${key}=${value}`);
		return 0;
	}
	if (command === "seed") {
		console.log(`seeded ${seed(abs, root)}`);
		return 0;
	}
	if (command === "check" || command === "prove") {
		const found = strays(abs);
		if (found.length === 0) {
			console.log(`home sentinel: nothing outside the harness under ${abs}`);
			return command === "prove" ? proveSeeds(abs) : 0;
		}
		console.error(
			`home sentinel: ${found.length} path(s) written outside the harness home, in the user's home, its data folders or OS temp:`,
		);
		for (const f of found.slice(0, 100)) console.error(`  ${f}`);
		console.error(
			"A test must write under PRISMALENS_HOME or its own temp folder; a tool's own folder goes in scripts/home-sentinel.json with its reason.",
		);
		return 1;
	}
	console.error(`unknown command ${command}`);
	return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
