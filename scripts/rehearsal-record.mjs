#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Release rehearsals (#1468): a `rehearsal-*` tag runs the whole pipeline, and each step that
// would write somewhere public records what it would have done instead.
//   node scripts/rehearsal-record.mjs check --rehearsal <bool> --tag <t> --version <v> --fault <f>
//     --publish <bool> --ref <ref> --tag-exists <bool>     prints "rehearsal" or "real"
//   node scripts/rehearsal-record.mjs record --step <s> --tag <t> --version <v> --sums <d>
//     --admission <d> --would <text> --out <file>
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isNightlyVersion } from "../packages/@prismalens/config/src/utils/version-order.ts";

export const REHEARSAL_TAG = /^rehearsal-[0-9A-Za-z][0-9A-Za-z.-]*$/;
const FAULTS = ["none", "missing-row", "digest-mismatch"];

/** "rehearsal" or "real" for a run's inputs; throws on the first rule they break. */
export function checkInputs({
	rehearsal,
	tag,
	version,
	fault,
	publish,
	ref,
	tagExists,
}) {
	if (!rehearsal) {
		if (tag || version || (fault && fault !== "none"))
			throw new Error(
				"tag, version and rehearsal-fault are for rehearsals only",
			);
		return "real";
	}
	if (!REHEARSAL_TAG.test(tag))
		throw new Error(`the rehearsal tag "${tag}" doesn't match rehearsal-*`);
	if (!isNightlyVersion(version))
		throw new Error(
			`the rehearsal version "${version}" isn't a nightly version (x.y.z-nightly.<yyyymmdd>.<run>)`,
		);
	if (tagExists) throw new Error(`v${version} already exists`);
	if (publish) throw new Error("a rehearsal can't publish");
	if (ref)
		throw new Error(`a rehearsal runs on the dispatched ref, not ref ${ref}`);
	if (!FAULTS.includes(fault))
		throw new Error(`unknown rehearsal fault "${fault}"`);
	return "rehearsal";
}

/** What a public step would have done, for a rehearsal tag only. */
export function record({ step, tag, version, sums, admission, would, at }) {
	if (!REHEARSAL_TAG.test(tag))
		throw new Error(`${tag} isn't a rehearsal tag; the recorder refuses it`);
	return { schema: 1, step, tag, version, sums, admission, would, at };
}

function main([command, ...args]) {
	const { values: a } = parseArgs({
		args,
		options: Object.fromEntries(
			[
				"rehearsal",
				"tag",
				"version",
				"fault",
				"publish",
				"ref",
				"tag-exists",
				"step",
				"sums",
				"admission",
				"would",
				"out",
			].map((k) => [k, { type: "string", default: "" }]),
		),
	});
	if (command === "check") {
		const mode = checkInputs({
			rehearsal: a.rehearsal === "true",
			tag: a.tag,
			version: a.version,
			fault: a.fault,
			publish: a.publish === "true",
			ref: a.ref,
			tagExists: a["tag-exists"] === "true",
		});
		process.stdout.write(`${mode}\n`);
		return;
	}
	if (command === "record") {
		const fields = {
			step: a.step,
			tag: a.tag,
			version: a.version,
			sums: a.sums,
			admission: a.admission,
			would: a.would,
			at: new Date().toISOString(),
		};
		writeFileSync(a.out, `${JSON.stringify(record(fields), null, 2)}\n`);
		return;
	}
	throw new Error(`unknown command "${command ?? ""}"; use check or record`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`rehearsal-record: ${error.message}\n`);
		process.exitCode = 1;
	}
}
