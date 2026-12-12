#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Each agent's registry facts against the pins CI installs (#1101).
 *
 *   agent-facts.mjs check [--built <checkout>]
 *     exit 1 naming each source-read fact whose `verifiedAt` is not its row's pins: the pull
 *     request check "agent facts not re-verified". Probed facts carry no versions; the bump's
 *     conformance legs assert them live.
 *   agent-facts.mjs sync [--built <checkout>] [--body <file>]
 *     moves `verifiedAt` to the new pins on each source fact whose moved packages changed no
 *     watched line, and appends to `--body` those facts, the ones left to re-read and each moved
 *     package's cancel, session and sub-agent hunks (MOVED names a JSON file of the moved pins)
 */
import {
	appendFileSync,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readPins } from "./agent-pins.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** Where each pinned package's source lives, for the hunks a bump lists; absent, no public source. */
export const SOURCES = {
	"@agentclientprotocol/claude-agent-acp": {
		repo: "agentclientprotocol/claude-agent-acp",
		tag: (v) => `v${v}`,
	},
	"@agentclientprotocol/codex-acp": {
		repo: "agentclientprotocol/codex-acp",
		tag: (v) => `v${v}`,
	},
	"opencode-ai": { repo: "anomalyco/opencode", tag: (v) => `v${v}` },
	"@openai/codex": { repo: "openai/codex", tag: (v) => `rust-v${v}` },
};

/** A changed line about one of these is what a source fact rests on. */
export const WATCHED = /cancel|abort|interrupt|session|sub-?agent/i;
const SKIPPED =
	/(^|\/)(tests?|__tests__|fixtures?)\/|\.(test|spec)\.[cm]?[jt]sx?$|\.snap$|lock\.(json|yaml)$|\.lock$/;
const BODY_BUDGET = 40_000;
const HUNKS_PER_FILE = 4;
const PROSE = /\.(md|mdx|txt)$/i;

const channelPackage = (channel) => channel.npm ?? channel.uv[0];
/** Where a row's facts are declared, by the folder-name convention pin.json follows. */
export const factsFile = (id) =>
	`packages/@prismalens/agent-host/src/registry/agents/${id}.ts`;

/** The versions a row's facts must name: its CLI pin, and its adapter's pin when it has one. */
export function pinnedAt(row, pins, adapters) {
	if (!row.facts || !row.channel) return null;
	const cli = pins[channelPackage(row.channel)];
	if (!cli) return null;
	return {
		cli,
		adapter: row.adapterPackage ? (adapters[row.adapterPackage] ?? null) : null,
	};
}

/** Each row's facts not checked on its pins: `[{ id, facts: ["name (via, checked on …)"], defs, channel, adapterPackage }]`. */
export function stale(registry, pins, adapters, staleFacts) {
	return Object.values(registry).flatMap((row) => {
		const at = pinnedAt(row, pins, adapters);
		const facts = at ? staleFacts(row.facts, at) : [];
		return facts.length
			? [
					{
						id: row.id,
						facts,
						defs: row.facts,
						channel: row.channel,
						adapterPackage: row.adapterPackage,
					},
				]
			: [];
	});
}

/**
 * Splits stale rows into facts the bump may re-verify and facts a person must re-read. A row is
 * re-verified only when it rests on at least one moved package and every one is in `quiet`: its
 * public source diffed in full with no watched hunk. Anything unproven stays held.
 */
export function sortStale(rows, moves, quiet) {
	const moved = [];
	const held = [];
	for (const row of rows) {
		const own = moves.filter(
			(m) =>
				m.package === channelPackage(row.channel) ||
				m.package === row.adapterPackage,
		);
		const proven = own.length > 0 && own.every((m) => quiet.has(m.package));
		(proven ? moved : held).push(row);
	}
	return { moved, held };
}

/** The end of the `{ … }` opened at `open`, skipping braces inside string literals. */
function closingBrace(text, open) {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (c === '"' || c === "'" || c === "`") {
			for (i++; i < text.length && text[i] !== c; i++)
				if (text[i] === "\\") i++;
		} else if (c === "{") depth++;
		else if (c === "}" && --depth === 0) return i;
	}
	return -1;
}

/** `source` with each named fact's `verifiedAt` literal set to `at`; throws on a fact it cannot find. */
export function moveVerifiedAt(source, names, at) {
	const literal = `verifiedAt: { cli: ${JSON.stringify(at.cli)}, adapter: ${JSON.stringify(at.adapter)} }`;
	let out = source;
	for (const name of names) {
		const head = new RegExp(`\\b${name}: \\{`).exec(out);
		const open = head ? head.index + head[0].length - 1 : -1;
		const close = open < 0 ? -1 : closingBrace(out, open);
		const body = close < 0 ? "" : out.slice(open, close);
		const next = body.replace(/verifiedAt:\s*\{[^}]*\}/, literal);
		if (next === body && !body.includes(literal))
			throw new Error(`no verifiedAt for fact ${name}`);
		out = out.slice(0, open) + next + out.slice(close);
	}
	return out;
}

/** True when a moved package's diff is complete, every changed file's patch is present, and none touches a watched line. */
export function isQuiet(files) {
	return (
		Array.isArray(files) &&
		files.length < 300 &&
		files.every(
			// GitHub omits `patch` for binaries and oversized diffs: an unseen change is unproven.
			(f) => SKIPPED.test(f.filename) || (!!f.patch && !hunks(f.patch).length),
		)
	);
}

/** The hunks of a unified diff whose added or removed lines match `watched`. */
export function hunks(patch, watched = WATCHED) {
	return patch
		.split(/^(?=@@ )/m)
		.filter((h) => h.startsWith("@@ "))
		.filter((h) =>
			h
				.split("\n")
				.slice(1)
				.some((l) => /^[+-]/.test(l) && watched.test(l)),
		)
		.map((h) => h.trimEnd());
}

/** One moved package's watched hunks as Markdown, from a compare's `files`. */
export function diffSection(pkg, from, to, files, url) {
	const head = `#### \`${pkg}\` ${from} → ${to}: hunks touching cancel, session or sub-agent code`;
	if (!files)
		return `${head}\n\nNo public source to diff; read its release notes.`;
	// Code before prose, so one long file of docs never pushes the code out of the body's budget.
	const shown = files
		.filter((f) => f.patch && !SKIPPED.test(f.filename))
		.map((f) => ({ name: f.filename, hunks: hunks(f.patch) }))
		.filter((f) => f.hunks.length)
		.sort((x, y) => Number(PROSE.test(x.name)) - Number(PROSE.test(y.name)));
	const list = shown.map((f) => {
		const more = f.hunks.length - HUNKS_PER_FILE;
		const body = f.hunks
			.slice(0, HUNKS_PER_FILE)
			.map((h) => h.split("\n").slice(0, 30).join("\n"))
			.join("\n");
		return `<details><summary><code>${f.name}</code>: ${f.hunks.length} hunk${f.hunks.length === 1 ? "" : "s"}</summary>\n\n\`\`\`diff\n${body}\n\`\`\`\n${more > 0 ? `\n${more} more in the compare.\n` : ""}</details>`;
	});
	const capped =
		files.length >= 300
			? " GitHub lists 300 files at most; the rest are left out."
			: "";
	return [
		head,
		"",
		`${shown.length} of ${files.length} changed files match.${capped} Full diff: ${url}`,
		"",
		...list,
	].join("\n");
}

async function compare(repo, a, b) {
	const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
	const res = await fetch(
		`https://api.github.com/repos/${repo}/compare/${a}...${b}`,
		{
			headers: {
				Accept: "application/vnd.github+json",
				"User-Agent": "agent-facts",
				...(token ? { Authorization: `Bearer ${token}` } : {}),
			},
		},
	);
	if (!res.ok)
		throw new Error(
			`GitHub compare ${repo} ${a}...${b} answered ${res.status}`,
		);
	return (await res.json()).files ?? [];
}

async function loadRegistry(checkout) {
	return import(
		pathToFileURL(
			join(checkout, "packages/@prismalens/config/dist/providers/harness.js"),
		).href
	);
}

function staleLines(rows) {
	return rows.flatMap(({ id, facts, defs }) =>
		facts.map((f) => {
			const name = f.split(" ")[0];
			const at = defs?.[name]?.where;
			return `- ${id}: ${f}${at ? `, read in \`${at}\`` : ""}`;
		}),
	);
}

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: { built: { type: "string" }, body: { type: "string" } },
	});
	const [command] = positionals;
	const pins = readPins();
	const adapters = json(
		"packages/@prismalens/agent-adapters/package.json",
	).devDependencies;
	const { HARNESS_REGISTRY, staleFacts } = await loadRegistry(
		values.built ?? ROOT,
	);

	if (command === "check") {
		const rows = stale(HARNESS_REGISTRY, pins, adapters, staleFacts);
		if (!rows.length) {
			console.log("every agent fact names its row's pins");
			return;
		}
		console.log(
			"Facts checked on other versions than the pins; re-read each and move its verifiedAt:",
		);
		for (const line of staleLines(rows)) console.log(line);
		process.exit(1);
	}
	if (command !== "sync") {
		console.error(
			"usage: agent-facts.mjs check | sync [--built <checkout>] [--body <file>]",
		);
		process.exit(2);
	}
	const moves = process.env.MOVED
		? JSON.parse(readFileSync(process.env.MOVED, "utf8"))
		: [];
	if (!values.body) return;
	const sections = [];
	const quiet = new Set();
	for (const m of moves) {
		const src = SOURCES[m.package];
		let section;
		try {
			const files = src
				? await compare(src.repo, src.tag(m.current), src.tag(m.version))
				: null;
			if (isQuiet(files)) quiet.add(m.package);
			section = src
				? diffSection(
						m.package,
						m.current,
						m.version,
						files,
						`https://github.com/${src.repo}/compare/${src.tag(m.current)}...${src.tag(m.version)}`,
					)
				: diffSection(m.package, m.current, m.version, null);
		} catch (e) {
			section = `#### \`${m.package}\` ${m.current} → ${m.version}\n\nNo diff: ${e.message}.`;
		}
		sections.push("", section);
	}
	const { moved, held } = sortStale(
		stale(HARNESS_REGISTRY, pins, adapters, staleFacts),
		moves,
		quiet,
	);
	for (const row of moved) {
		const file = join(ROOT, factsFile(row.id));
		if (!existsSync(file))
			throw new Error(`${row.id}: no ${factsFile(row.id)}`);
		const names = row.facts.map((f) => f.split(" ")[0]);
		const at = pinnedAt(HARNESS_REGISTRY[row.id], pins, adapters);
		writeFileSync(file, moveVerifiedAt(readFileSync(file, "utf8"), names, at));
	}
	const parts = [
		"",
		"### Agent facts to re-read",
		"",
		...(moved.length
			? [
					"No watched line changed in the packages these source-read facts rest on, so the bump moved their `verifiedAt` to the new pins:",
					"",
					...staleLines(moved),
					"",
				]
			: []),
		held.length
			? "The conformance legs asserted the probed facts on the new pins. These source-read facts still name the old versions, because a watched line changed or the diff could not be read in full, and the `agent facts not re-verified` check stays red until each is read again and its `verifiedAt` moved in this PR:"
			: "No source-read fact is left to re-read.",
		"",
		...staleLines(held),
		...sections,
	];
	let text = `${parts.join("\n")}\n`;
	if (text.length > BODY_BUDGET)
		text = `${text.slice(0, BODY_BUDGET)}\n\n(cut at ${BODY_BUDGET} characters; open the compare links)\n`;
	appendFileSync(values.body, text);
	console.log(`appended ${text.length} characters to ${values.body}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
