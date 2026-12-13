#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Candidate admission (#1468): a channel goes public only once every distributed install owner
// has installed and booted the exact candidate bytes on each OS it ships to.
//   node scripts/admission-rows.mjs plan --channel <c> --version <v> [--enabled <job>]... [--tag <t> --fault <f>]
//   node scripts/admission-rows.mjs verdict --channel <c> --version <v> --tag <t> --sums-sha256 <d> --sums <file>
//     --rows <dir> [--enabled <job>]... [--lineage <file>] [--published <file>] --out <admission.json>
// The verdict recomputes the required rows itself; it never trusts the plan's output.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import semver from "semver";
import * as registry from "../packages/@prismalens/providers/src/install-owners.install-owner.ts";
import { parseSums } from "./admission-row.mjs";
import { classify, payload } from "./release-artifacts.mjs";

const RUNNERS = {
	"linux-x64": "ubuntu-latest",
	"linux-arm64": "ubuntu-24.04-arm",
	"darwin-arm64": "macos-latest",
	"darwin-x64": "macos-15-intel",
	"win32-x64": "windows-latest",
};
// A row on its OS's native arch keeps the bare `owner/os` id.
const NATIVE = { linux: "x64", darwin: "arm64", win32: "x64" };
const OWNERS = Object.values(registry).filter((owner) => owner.distributed);
const PRECEDENCE = ["first-support-invalid", "digest-mismatch", "missing-row"];
/** The row a missing-row rehearsal drops, and the one a digest-mismatch rehearsal corrupts. */
export const FAULT_ROW = "portable/linux";
export const FAULTS = ["none", "missing-row", "digest-mismatch"];

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const ownerOf = (id, owners) => owners.find((owner) => owner.id === id);

/** Every owner/OS/arch row admission requires for this candidate, sorted by id. */
export function requiredRows({
	channel,
	version,
	enabled = [],
	owners = OWNERS,
	rows = payload(version, channel),
}) {
	return [...ownerRows({ enabled, owners, rows }), ...connectRows(rows)].sort(
		byId,
	);
}

/** The desktop AppImage connected to a CLI server (scripts/proofs/connect.mjs); owner-free. */
function connectRows(rows) {
	const named = (id) => rows.find((p) => p.row.id === id)?.name;
	const artifacts = [named("appimage-linux-x64"), named("cli-linux-x64")];
	if (!artifacts.every(Boolean)) return [];
	return [
		{
			id: "connect/linux",
			owner: null,
			os: "linux",
			arch: "x64",
			runner: RUNNERS["linux-x64"],
			artifacts,
			proof: "connect",
		},
	];
}

function ownerRows({ enabled, owners, rows }) {
	return owners
		.flatMap((owner) =>
			owner.admission.os.flatMap((os) => {
				const matched = rows.filter(
					(p) =>
						owner.admission.artifacts?.includes(p.row.id) &&
						(p.row.os === os || p.row.os === null),
				);
				const arches = [
					...new Set(matched.map((p) => p.row.arch).filter(Boolean)),
				];
				return (arches.length ? arches : [NATIVE[os]]).map((arch) => {
					const artifacts = matched
						.filter((p) => p.row.arch === arch || p.row.arch == null)
						.map((p) => p.name);
					// An owner a publish job makes is required when that job runs; its artifacts are what it stages.
					const required = owner.admission.jobs?.length
						? owner.admission.jobs.some((job) => enabled.includes(job))
						: artifacts.length > 0;
					if (!required) return null;
					const runner = RUNNERS[`${os}-${arch}`];
					if (!runner) throw new Error(`no runner for ${os}-${arch}`);
					return {
						id:
							arch === NATIVE[os]
								? `${owner.id}/${os}`
								: `${owner.id}/${os}-${arch}`,
						owner: owner.id,
						os,
						arch,
						runner,
						artifacts,
					};
				});
			}),
		)
		.filter(Boolean);
}

const inSeries = (v) =>
	semver.valid(v) && semver.major(v) === 0 && semver.minor(v) === 6;
const highest = (versions) =>
	versions.length ? { version: versions.sort(semver.rcompare)[0] } : null;

/**
 * The version this owner would update from, or null on first support. A lineage entry wins;
 * else an artifact owner needs a published 0.6 release on its channel carrying one of its
 * assets, and a job-only owner any published stable 0.6.
 */
export function predecessor({
	owner,
	channel,
	lineage,
	published = [],
	owners = OWNERS,
}) {
	const entries = (lineage?.entries ?? []).filter(
		(e) => e.owner === owner && e.channel === channel,
	);
	if (entries.length) return highest(entries.map((e) => e.version));
	const artifacts = ownerOf(owner, owners)?.admission?.artifacts ?? [];
	const releases = published
		.filter((r) => !r.isDraft && /^v\d/.test(r.tag))
		.map((r) => ({ ...r, version: r.tag.slice(1) }))
		.filter((r) => inSeries(r.version));
	if (!artifacts.length)
		return highest(
			releases.filter((r) => !r.isPrerelease).map((r) => r.version),
		);
	return highest(
		releases
			.filter((r) => r.isPrerelease === (channel === "nightly"))
			.filter((r) =>
				r.assets.some((name) => artifacts.includes(classify(name)?.row.id)),
			)
			.map((r) => r.version),
	);
}

function digestOk(result, row, { sums, sumsSha256, tag, version, channel }) {
	const assets = result.target?.assets ?? {};
	return (
		result.target?.sums === sumsSha256 &&
		result.tag === tag &&
		result.version === version &&
		result.channel === channel &&
		(row?.artifacts ?? []).every((name) => name in assets) &&
		Object.entries(assets).every(([name, sha]) => sums[name] === sha)
	);
}

/** The admission reason and every finding behind it. */
export function verdict({
	required,
	results,
	sums,
	sumsSha256,
	tag,
	version,
	channel,
	lineage,
	published = [],
	owners = OWNERS,
}) {
	const prior = (owner) =>
		predecessor({ owner, channel, lineage, published, owners });
	const passed = results.filter((r) => r.result === "pass");
	const findings = new Set();
	for (const result of passed) {
		const row = required.find((r) => r.id === result.row);
		if (result.mode === "first-support" && prior(result.owner))
			findings.add(`first-support-invalid:${result.owner}/${channel}`);
		if (!digestOk(result, row, { sums, sumsSha256, tag, version, channel }))
			findings.add(`digest-mismatch:${result.row}`);
	}
	for (const row of required)
		if (!passed.some((r) => r.row === row.id))
			findings.add(
				`missing-row:${row.owner && prior(row.owner) ? `update/${row.owner}` : row.id}`,
			);
	const rank = (f) => {
		const at = f.indexOf(":");
		return [PRECEDENCE.indexOf(f.slice(0, at)), f.slice(at + 1)];
	};
	const sorted = [...findings].sort((a, b) => {
		const [pa, sa] = rank(a);
		const [pb, sb] = rank(b);
		return pa - pb || (sa < sb ? -1 : sa > sb ? 1 : 0);
	});
	return { reason: sorted[0] ?? "admitted", findings: sorted };
}

function readRows(dir) {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && e.name === "row.json")
		.map((e) => JSON.parse(readFileSync(join(e.parentPath, e.name), "utf8")));
}

const readJson = (file) =>
	file ? JSON.parse(readFileSync(file, "utf8")) : null;

function main(argv) {
	const [command, ...rest] = argv;
	const { values: a } = parseArgs({
		args: rest,
		options: {
			channel: { type: "string" },
			version: { type: "string" },
			tag: { type: "string" },
			fault: { type: "string", default: "none" },
			enabled: { type: "string", multiple: true, default: [] },
			lineage: { type: "string" },
			published: { type: "string" },
			"sums-sha256": { type: "string" },
			sums: { type: "string" },
			rows: { type: "string" },
			out: { type: "string" },
		},
	});
	const enabled = a.enabled.filter(Boolean);
	const required = requiredRows({
		channel: a.channel,
		version: a.version,
		enabled,
	});
	if (command === "plan") {
		if (!FAULTS.includes(a.fault))
			throw new Error(`unknown fault "${a.fault}"`);
		if (a.fault !== "none" && !a.tag?.startsWith("rehearsal-"))
			throw new Error(`a fault needs a rehearsal tag, not "${a.tag ?? ""}"`);
		const rows =
			a.fault === "missing-row"
				? required.filter((r) => r.id !== FAULT_ROW)
				: required;
		process.stdout.write(
			`${JSON.stringify({ rows, matrix: { include: rows } })}\n`,
		);
		return 0;
	}
	if (command === "verdict") {
		const results = readRows(a.rows);
		const input = {
			required,
			results,
			sums: parseSums(readFileSync(a.sums, "utf8")),
			sumsSha256: a["sums-sha256"],
			tag: a.tag,
			version: a.version,
			channel: a.channel,
			lineage: readJson(a.lineage),
			published: readJson(a.published) ?? [],
		};
		const { reason, findings } = verdict(input);
		const report = {
			schema: 1,
			reason,
			findings,
			required,
			results,
			sumsSha256: input.sumsSha256,
			tag: input.tag,
			version: input.version,
		};
		writeFileSync(a.out, `${JSON.stringify(report, null, 2)}\n`);
		process.stdout.write(`${reason}\n`);
		return reason === "admitted" ? 0 : 1;
	}
	throw new Error(`unknown command "${command ?? ""}"; use plan or verdict`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`admission-rows: ${error.message}\n`);
		process.exitCode = 2;
	}
}
