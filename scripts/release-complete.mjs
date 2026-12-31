#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Fails unless a release carries what it must, each file matching its SHA256SUMS line (#717, #1239).
// --cli (the default) checks the five archives the npm launcher pins; --full checks the whole
// attached set of scripts/release-artifacts.mjs exactly, and is the release gate's mode.
//   node scripts/release-complete.mjs [--cli | --full] --dir <assets-dir> <version> [--channel <c>]
//   node scripts/release-complete.mjs [--cli | --full] --public <tag> <version> [--base <url>] [--channel <c>]
import { createHash } from "node:crypto";
import {
	createReadStream,
	existsSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { classify, payload, SUMS } from "./release-artifacts.mjs";

/** The targets scripts/build-standalone.mjs builds and scripts/launcher/launcher.mjs runs. */
export const TARGETS = payload("0.0.0", "release")
	.filter((p) => p.row.kind === "cli-archive")
	.map((p) => p.row.id.slice("cli-".length));

/** A nightly's version carries `-nightly.`; anything else is a stable release. */
export const channelOf = (version) =>
	/-nightly\./.test(version) ? "nightly" : "release";

// GitHub, not the mirror: this checks the GitHub release the mirror is copied from.
export const DEFAULT_BASE =
	"https://github.com/prismalens/prismalens/releases/download";

export const archiveName = (version, target) =>
	`prismalens-${version}-${target}.${target.startsWith("win32") ? "zip" : "tar.gz"}`;

export function parseSums(text) {
	const sums = new Map();
	for (const line of text.split(/\r?\n/)) {
		const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
		if (m) sums.set(m[2], m[1].toLowerCase());
	}
	return sums;
}

/** Problems, empty when complete. `hashes` maps each archive present to its sha256. */
export function missing(version, hashes, sumsText) {
	if (sumsText === null) return ["SHA256SUMS is not attached"];
	const sums = parseSums(sumsText);
	const problems = [];
	for (const target of TARGETS) {
		const name = archiveName(version, target);
		if (!hashes.has(name)) problems.push(`${name} is not attached`);
		else if (!sums.has(name)) problems.push(`${name} is not in SHA256SUMS`);
		else if (hashes.get(name) !== sums.get(name))
			problems.push(`${name} does not match SHA256SUMS`);
	}
	return problems;
}

/**
 * Problems with the whole attached set, each naming its row; empty when exact. `present` is every
 * file name attached (or in the folder), `hashes` the sha256 of each payload file read.
 */
export function missingFull(version, channel, present, hashes, sumsText) {
	const problems = [];
	const expected = payload(version, channel);
	const names = new Set(expected.map((p) => p.name));
	if (sumsText === null) problems.push(`${SUMS} is not attached`);
	const sums = sumsText === null ? new Map() : parseSums(sumsText);
	for (const { row, name } of expected) {
		if (!present.has(name)) problems.push(`${row.id}: ${name} is not attached`);
		else if (sumsText === null) continue;
		else if (!sums.has(name))
			problems.push(`${row.id}: ${name} is not in ${SUMS}`);
		else if (hashes.get(name) !== sums.get(name))
			problems.push(`${row.id}: ${name} does not match ${SUMS}`);
	}
	for (const name of sums.keys())
		if (!names.has(name))
			problems.push(
				`${SUMS} lists ${name}, which is no ${channel} payload file`,
			);
	for (const name of present)
		if (name !== SUMS && !names.has(name))
			problems.push(
				`${name} is attached but ${classify(name) ? `not emitted for ${channel} ${version}` : "is no row of scripts/release-artifacts.mjs"}`,
			);
	return problems;
}

async function sha256(stream) {
	const hash = createHash("sha256");
	for await (const chunk of stream) hash.update(chunk);
	return hash.digest("hex");
}

export async function verifyDir(dir, version) {
	const hashes = new Map();
	for (const t of TARGETS) {
		const name = archiveName(version, t);
		if (existsSync(join(dir, name)))
			hashes.set(name, await sha256(createReadStream(join(dir, name))));
	}
	const sums = existsSync(join(dir, "SHA256SUMS"))
		? readFileSync(join(dir, "SHA256SUMS"), "utf8")
		: null;
	return missing(version, hashes, sums);
}

export async function verifyDirFull(
	dir,
	version,
	channel = channelOf(version),
) {
	const present = new Set(readdirSync(dir));
	const hashes = new Map();
	for (const { name } of payload(version, channel))
		if (present.has(name))
			hashes.set(name, await sha256(createReadStream(join(dir, name))));
	const sums = present.has(SUMS) ? readFileSync(join(dir, SUMS), "utf8") : null;
	return missingFull(version, channel, present, hashes, sums);
}

/** Reads the release as a stranger would: no token, so a draft or private asset is absent. */
async function anonymous(url) {
	if (url.startsWith("file:")) {
		const file = fileURLToPath(url);
		return existsSync(file) ? Readable.toWeb(createReadStream(file)) : null;
	}
	const res = await fetch(url, { signal: AbortSignal.timeout(600_000) });
	if (res.status === 404) return null;
	if (!res.ok) throw new Error(`GET ${url} returned HTTP ${res.status}`);
	return res.body;
}

/** Problems, and each present archive's sha256 keyed by target. */
export async function readPublic({ base, tag, version }) {
	const root = `${(base || DEFAULT_BASE).replace(/\/+$/, "")}/${tag}`;
	const sumsBody = await anonymous(`${root}/SHA256SUMS`);
	const sums = sumsBody ? await new Response(sumsBody).text() : null;
	const hashes = new Map();
	if (sums !== null) {
		for (const t of TARGETS) {
			const name = archiveName(version, t);
			const body = await anonymous(`${root}/${name}`);
			if (body) hashes.set(name, await sha256(body));
		}
	}
	const digests = Object.fromEntries(
		TARGETS.filter((t) => hashes.has(archiveName(version, t))).map((t) => [
			t,
			hashes.get(archiveName(version, t)),
		]),
	);
	return { problems: missing(version, hashes, sums), digests };
}

export async function verifyPublic(release) {
	return (await readPublic(release)).problems;
}

/** The whole payload read anonymously; strays can't be seen this way, so the draft inventory checks those. */
export async function verifyPublicFull({ base, tag, version, channel }) {
	const root = `${(base || DEFAULT_BASE).replace(/\/+$/, "")}/${tag}`;
	const sumsBody = await anonymous(`${root}/${SUMS}`);
	const sums = sumsBody ? await new Response(sumsBody).text() : null;
	const present = new Set(sums === null ? [] : [SUMS]);
	const hashes = new Map();
	for (const { name } of payload(version, channel)) {
		const body = await anonymous(`${root}/${name}`);
		if (!body) continue;
		present.add(name);
		hashes.set(name, await sha256(body));
	}
	return missingFull(version, channel, present, hashes, sums);
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const args = process.argv.slice(2);
	const full = args[0] === "--full";
	if (args[0] === "--full" || args[0] === "--cli") args.shift();
	const flag = (name) =>
		args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
	const [mode, where, version] = args;
	const base = flag("--base");
	if (!["--dir", "--public"].includes(mode) || !where || !version) {
		console.error(
			"usage: release-complete.mjs [--cli | --full] --dir <dir> <version> [--channel <c>] | [--cli | --full] --public <tag> <version> [--base <url>] [--channel <c>]",
		);
		process.exit(2);
	}
	const channel = flag("--channel") ?? channelOf(version);
	const problems = full
		? mode === "--dir"
			? await verifyDirFull(where, version, channel)
			: await verifyPublicFull({ base, tag: where, version, channel })
		: mode === "--dir"
			? await verifyDir(where, version)
			: await verifyPublic({ base, tag: where, version });
	for (const p of problems) console.error(`::error::${p}`);
	if (problems.length) process.exit(1);
	console.log(
		full
			? `${where}: the ${channel} set of ${payload(version, channel).length} files and ${SUMS}, exactly, each matching it`
			: `${where}: ${TARGETS.length} archives, each matching SHA256SUMS`,
	);
}
