#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What mirror-release.yml keeps, deletes and uploads (#1215, #1239 (c)). The bucket's target set is
// every kept tag's `mirror: all` files plus the natives of the highest kept version only; anything
// outside it is deleted before any upload, so a killed run never leaves the bucket over its ceiling.
//   node scripts/mirror-plan.mjs keep --listing <file> --tag <tag> --keep <n>
//   node scripts/mirror-plan.mjs plan --listing <file> --tag <tag> --keep <n> --ceiling <bytes> --tags-dir <dir>
// <file> is `aws s3 ls --recursive` output; <dir> holds <tag>.SHA256SUMS and <tag>.sizes ("<bytes> <name>"
// lines from the GitHub release) for each kept tag.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { classify, SUMS } from "./release-artifacts.mjs";

const STABLE = /^v\d+\.\d+\.\d+$/;

const cmpVersion = (a, b) => {
	const pa = a.slice(1).split(".").map(Number);
	const pb = b.slice(1).split(".").map(Number);
	for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
	return 0;
};

/** Objects under vX.Y.Z/ prefixes, from `aws s3 ls --recursive`; anything else is never touched. */
export function parseListing(text) {
	const objects = new Map();
	for (const line of text.split(/\r?\n/)) {
		const m = /^\S+\s+\S+\s+(\d+)\s+(.+)$/.exec(line.trim());
		if (!m) continue;
		const [tag] = m[2].split("/");
		if (STABLE.test(tag)) objects.set(m[2], Number(m[1]));
	}
	return objects;
}

/** The newest `keep` stable tags among the bucket's and the input tag. */
export function keptTags(objects, tag, keep) {
	if (!STABLE.test(tag))
		throw new Error(`${tag} is not a stable release tag (vX.Y.Z)`);
	const tags = new Set([...objects.keys()].map((k) => k.split("/")[0]));
	tags.add(tag);
	return [...tags].sort(cmpVersion).slice(-keep);
}

const sumsNames = (text) =>
	text
		.split(/\r?\n/)
		.map((l) => /^[0-9a-f]{64}\s+\*?(.+)$/i.exec(l.trim())?.[1])
		.filter(Boolean);

/**
 * The plan for mirroring `tag`. `tags` maps each kept tag to { sums, sizes } (its SHA256SUMS text and
 * a name → bytes map). Throws when a name classifies as no matrix row or a size is unknown.
 */
export function plan({ objects, tag, keep, ceiling, tags }) {
	const kept = keptTags(objects, tag, keep);
	if (!kept.includes(tag))
		return { skip: true, kept, deletes: [], uploads: [], targetBytes: 0 };
	const highest = kept[kept.length - 1];
	const target = new Map();
	for (const t of kept) {
		const data = tags[t];
		if (!data) throw new Error(`no SHA256SUMS for kept tag ${t}`);
		for (const name of [...sumsNames(data.sums), SUMS]) {
			if (name !== SUMS) {
				const c = classify(name);
				if (!c)
					throw new Error(
						`${t}/${name} is no row of scripts/release-artifacts.mjs`,
					);
				if (c.row.mirror === false) continue;
				if (c.row.mirror === "newest" && t !== highest) continue;
			}
			const size = data.sizes.get(name);
			if (size === undefined)
				throw new Error(`${t}/${name} has no size on its release`);
			target.set(`${t}/${name}`, size);
		}
	}
	const targetBytes = [...target.values()].reduce((a, b) => a + b, 0);
	if (targetBytes > ceiling)
		throw new Error(
			`the kept set (${kept.join(" ")}) is ${targetBytes} bytes, over the ${ceiling} ceiling; nothing was changed`,
		);
	const deletes = [...objects.keys()].filter((k) => !target.has(k)).sort();
	// SHA256SUMS last: a client that finds it can fetch every file it names. It always goes up:
	// sizes can't tell a stale same-size copy, and the next step diffs it against GitHub's.
	const uploads = [...target.keys()]
		.filter(
			(k) =>
				k.startsWith(`${tag}/`) &&
				(k === `${tag}/${SUMS}` || objects.get(k) !== target.get(k)),
		)
		.map((k) => k.slice(tag.length + 1))
		.sort((a, b) => (a === SUMS) - (b === SUMS) || a.localeCompare(b));
	return { skip: false, kept, deletes, uploads, targetBytes };
}

const sizesOf = (text) =>
	new Map(
		text
			.split(/\r?\n/)
			.map((l) => /^(\d+)\s+(.+)$/.exec(l.trim()))
			.filter(Boolean)
			.map((m) => [m[2], Number(m[1])]),
	);

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			listing: { type: "string" },
			tag: { type: "string" },
			keep: { type: "string" },
			ceiling: { type: "string" },
			"tags-dir": { type: "string" },
		},
	});
	try {
		const objects = parseListing(readFileSync(values.listing, "utf8"));
		const keep = Number(values.keep);
		if (positionals[0] === "keep")
			console.log(keptTags(objects, values.tag, keep).join("\n"));
		else if (positionals[0] === "plan") {
			const tags = {};
			for (const t of keptTags(objects, values.tag, keep)) {
				const dir = values["tags-dir"];
				tags[t] = {
					sums: readFileSync(join(dir, `${t}.SHA256SUMS`), "utf8"),
					sizes: sizesOf(readFileSync(join(dir, `${t}.sizes`), "utf8")),
				};
			}
			console.log(
				JSON.stringify(
					plan({
						objects,
						tag: values.tag,
						keep,
						ceiling: Number(values.ceiling),
						tags,
					}),
				),
			);
		} else {
			console.error(
				"usage: mirror-plan.mjs keep|plan --listing <file> --tag <tag> --keep <n> [--ceiling <bytes> --tags-dir <dir>]",
			);
			process.exit(2);
		}
	} catch (err) {
		console.error(`::error::${err.message}`);
		process.exit(1);
	}
}
