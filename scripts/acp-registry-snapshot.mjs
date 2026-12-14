#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Writes packages/@prismalens/config/src/acp-registry.json from the public ACP registry,
 * nightly into a rolling PR (agent-release-watch.yml).
 * Source: the agentclientprotocol/registry repository, served aggregated from REGISTRY_URL.
 *
 *   node scripts/acp-registry-snapshot.mjs [--from <registry.json>]
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makerLetters } from "../packages/@prismalens/config/src/providers/model-makers.ts";
import { writeJsonFormatted } from "./lib/write-json.mjs";

export const REGISTRY_URL =
	"https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const DECISIONS = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"packages/@prismalens/config/src/acp-mark-terms.json",
);
const MARKS_OUT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"packages/@prismalens/config/src/acp-marks.json",
);
const OUT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"packages/@prismalens/config/src/acp-registry.json",
);

// Registry text is untrusted: a part outside these charsets drops its line (#848).
const SAFE_ARG = /^[\w@%+=:,./-]+$/;
const SAFE_PACKAGE = /^[\w@%+=:,./][\w@%+=:,./-]*$/;
const SAFE_ARCHIVE = /^https:\/\/[\w.~%+:,=/-]+$/;
const SAFE_PLATFORM = /^[\w-]+$/;

const command = (tool, pkg, args) => {
	const parts = [...tool, pkg, ...args];
	return typeof pkg === "string" &&
		SAFE_PACKAGE.test(pkg) &&
		parts.every((p) => typeof p === "string" && SAFE_ARG.test(p))
		? parts.join(" ")
		: null;
};

/** The lines a person copies to install one agent; a binary names its archive per platform. */
export function installOf(distribution = {}) {
	const lines = [];
	const argsOf = (d) => (Array.isArray(d.args) ? d.args : []);
	for (const [tool, d] of [
		[["npx", "-y"], distribution.npx],
		[["uvx"], distribution.uvx],
	]) {
		const line = d && command(tool, d.package, argsOf(d));
		if (line) lines.push(line);
	}
	for (const [platform, b] of Object.entries(distribution.binary ?? {}))
		if (SAFE_PLATFORM.test(platform) && SAFE_ARCHIVE.test(b?.archive ?? ""))
			lines.push(`${platform}: ${b.archive}`);
	return lines;
}

/**
 * Each agent's tile, from `acp-mark-terms.json` (#1101). Registry icons are single-colour
 * glyphs, and logos are drawn only in their owners' own colours, so none is drawn here.
 */
export function markOf(id, name, decisions) {
	const d = decisions[id];
	return {
		letters: d?.letters ?? makerLetters(name),
		withheld: d?.line ?? "Its owner's terms are not read yet.",
		...(d?.terms ? { terms: d.terms } : {}),
	};
}

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const ANY_TILE = [...ALNUM].flatMap((a) => [...ALNUM].map((b) => a + b));

/** Two-letter tiles for `name`, best first: its maker letters, other word pairs, then its own letters. */
function tileCandidates(name) {
	const words =
		name.replace(/\(.*?\)/g, "").match(/[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+/g) ??
		[];
	const initials = words.map((w) => w.charAt(0).toUpperCase());
	const chars = words.join("").toUpperCase();
	const out = [makerLetters(name)];
	for (let i = 0; i < initials.length; i++)
		for (let j = i + 1; j < initials.length; j++)
			out.push(initials[i] + initials[j]);
	for (const c of chars.slice(1)) out.push((chars[0] ?? "?") + c);
	for (let n = 2; n <= 9; n++) out.push((chars[0] ?? "?") + n);
	return out;
}

/**
 * Each agent's mark with a tile no other agent has (#1101). A decided `letters` claims first, then
 * the tile `previous` bundled for that id, so a new registry entry never moves an existing tile.
 */
export function marksOf(agents, decisions, previous = {}) {
	const ids = agents
		.filter((a) => typeof a.id === "string" && typeof a.name === "string")
		.sort((x, y) => x.id.localeCompare(y.id));
	const marks = Object.fromEntries(
		ids.map((a) => [a.id, markOf(a.id, a.name, decisions)]),
	);
	const taken = new Set();
	const settle = (pick) => {
		for (const a of ids) {
			if (marks[a.id].settled) continue;
			const letters = pick(a);
			if (letters && !taken.has(letters)) {
				taken.add(letters);
				marks[a.id] = { ...marks[a.id], letters, settled: true };
			}
		}
	};
	settle((a) => decisions[a.id]?.letters);
	settle((a) => previous[a.id]?.letters);
	settle((a) => tileCandidates(a.name).find((l) => !taken.has(l)));
	// A name's own candidates can run out (ten "AA (n)" agents); any free pair keeps tiles unique.
	settle(() => ANY_TILE.find((l) => !taken.has(l)));
	for (const id of Object.keys(marks)) delete marks[id].settled;
	return marks;
}

/** `{ id, name, description, install }` per agent, by name. */
export function snapshotOf(registry) {
	if (!registry || !Array.isArray(registry.agents))
		throw new Error("the registry has no agents array");
	return registry.agents
		.filter((a) => typeof a.id === "string" && typeof a.name === "string")
		.map((a) => ({
			id: a.id,
			name: a.name,
			description: typeof a.description === "string" ? a.description : "",
			install: installOf(a.distribution),
			...(["cursor", "antigravity-acp"].includes(a.id) && a.distribution?.binary
				? {
						version: a.version,
						distribution: { binary: a.distribution.binary },
					}
				: {}),
		}))
		.filter((a) => a.install.length > 0)
		.sort(
			(x, y) => x.name.localeCompare(y.name, "en") || x.id.localeCompare(y.id),
		);
}

async function main() {
	const at = process.argv.indexOf("--from");
	const registry =
		at > 0
			? JSON.parse(readFileSync(process.argv[at + 1], "utf8"))
			: await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(30_000) }).then(
					(r) => {
						if (!r.ok) throw new Error(`${REGISTRY_URL} answered ${r.status}`);
						return r.json();
					},
				);
	const decisions = JSON.parse(readFileSync(DECISIONS, "utf8"));
	const entries = snapshotOf(registry);
	// The marks sit apart from the entries so the app shell reads them without the registry's schema.
	const previous = existsSync(MARKS_OUT)
		? JSON.parse(readFileSync(MARKS_OUT, "utf8"))
		: {};
	const marks = marksOf(registry.agents, decisions, previous);
	writeJsonFormatted([
		[OUT, entries],
		[MARKS_OUT, marks],
	]);
	console.log(
		`acp-registry.json: ${entries.length} agents from ${at > 0 ? process.argv[at + 1] : REGISTRY_URL}`,
	);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
	await main();
