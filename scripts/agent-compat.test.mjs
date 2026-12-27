// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	AgentCompatSchema,
	rate,
} from "../packages/@prismalens/config/dist/agent-compat.js";

const CLI = fileURLToPath(new URL("./agent-compat.mjs", import.meta.url));
const VERSION = "0.9990.0";
const EMPTY = { schema: 1, components: {} };

const failRow = ["probe", `codex\t${VERSION}\tfail\tfirst failure\n`];
const passRow = `codex\t${VERSION}\tpass\t\n`;

const probe = (os, text) => [`probe-failures-${os}.tsv`, text];
const leg = (os, fields = {}) => [
	`leg-codex-${os}.json`,
	JSON.stringify({
		component: "codex",
		version: VERSION,
		os,
		tier: 2,
		ok: false,
		note: "line one\nline two",
		...fields,
	}),
];

const entry = (fields) => ({
	range: `=${VERSION}`,
	rating: "broken",
	os: ["win32"],
	note: "first failure",
	by: "nightly",
	...fields,
});
const manifest = (ranges, withdrawn = []) => ({
	schema: 1,
	components: { codex: { ranges, withdrawn } },
});

function apply(t, initial, files) {
	const dir = mkdtempSync(join(tmpdir(), "agent-compat-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const target = join(dir, "agent-compat.json");
	const before =
		typeof initial === "string" ? initial : JSON.stringify(initial);
	writeFileSync(target, before);
	for (const [name, text] of files) writeFileSync(join(dir, name), text);
	const result = spawnSync(
		process.execPath,
		[CLI, "apply", ...files.map(([name]) => name)],
		{ cwd: dir, encoding: "utf8", timeout: 30_000 },
	);
	return { ...result, before, after: readFileSync(target, "utf8") };
}

/** Runs apply, requires success, and returns the schema-checked manifest with sorted OS lists. */
function applied(t, initial, files) {
	const result = apply(t, initial, files);
	assert.equal(result.status, 0, result.stderr);
	const written = JSON.parse(result.after);
	AgentCompatSchema.parse(written);
	for (const component of Object.values(written.components))
		for (const range of component.ranges) range.os?.sort();
	return written;
}

test("a failed windows probe adds exactly one broken win32 entry", (t) => {
	const out = applied(t, EMPTY, [probe("windows-latest", failRow[1])]);
	assert.deepEqual(out, manifest([entry()]));
});

test("probe and tier 1 failures on two OSes list both in one entry", (t) => {
	const out = applied(t, EMPTY, [
		probe("windows-latest", failRow[1]),
		leg("ubuntu-latest", { tier: 1, note: "first failure" }),
	]);
	assert.deepEqual(out, manifest([entry({ os: ["linux", "win32"] })]));
});

test("a tier 2 only failure is graceful with the first note line", (t) => {
	const out = applied(t, EMPTY, [leg("ubuntu-latest")]);
	assert.deepEqual(
		out,
		manifest([entry({ rating: "graceful", os: ["linux"], note: "line one" })]),
	);
});

test("tier 1 wins over a tier 2 failure listed before it", (t) => {
	const tier2 = leg("ubuntu-latest", { note: "tier two" });
	const [, tier1] = leg("ubuntu-latest", { tier: 1, note: "tier one\nmore" });
	const out = applied(t, EMPTY, [tier2, ["leg-codex-tier1.json", tier1]]);
	assert.deepEqual(out, manifest([entry({ os: ["linux"], note: "tier one" })]));
});

test("an explicit pass removes the nightly range", (t) => {
	const out = applied(t, manifest([entry()]), [
		probe("windows-latest", passRow),
	]);
	const codex = out.components.codex ?? { ranges: [], withdrawn: [] };
	assert.deepEqual(codex, { ranges: [], withdrawn: [] });
});

test("a pass on one OS keeps the nightly range for the untested OS", (t) => {
	const out = applied(t, manifest([entry({ os: ["darwin", "win32"] })]), [
		probe("windows-latest", passRow),
	]);
	assert.deepEqual(out, manifest([entry({ os: ["darwin"] })]));
});

test("an empty probe file is not a pass", (t) => {
	const out = applied(t, manifest([entry()]), [probe("windows-latest", "")]);
	assert.deepEqual(out, manifest([entry()]));
});

const human = entry({
	rating: "supported",
	note: "checked by hand",
	by: "sumit",
});
const pulled = { version: "0.9989.0", reason: "bad release", by: "sumit" };

test("a person's entry is unchanged and still decides the rating after a failure", (t) => {
	const out = applied(t, manifest([human], [pulled]), [
		probe("windows-latest", failRow[1]),
	]);
	assert.deepEqual(
		out.components.codex.ranges.filter((range) => range.by !== "nightly"),
		[human],
	);
	assert.deepEqual(out.components.codex.withdrawn, [pulled]);
	assert.deepEqual(rate(out, "codex", VERSION, "win32"), {
		rating: "supported",
		note: "checked by hand",
	});
});

test("a person's entry survives a pass", (t) => {
	const out = applied(t, manifest([human], [pulled]), [
		probe("windows-latest", passRow),
	]);
	assert.deepEqual(out, manifest([human], [pulled]));
});

const good = probe("windows-latest", failRow[1]);
const malformed = {
	"a probe row with too few columns": probe("ubuntu-latest", "codex\tfail\n"),
	"a probe row with an unknown result": probe(
		"ubuntu-latest",
		`codex\t${VERSION}\tmaybe\tx\n`,
	),
	"a probe row for an unknown component": probe(
		"ubuntu-latest",
		`nope\t${VERSION}\tfail\tx\n`,
	),
	"a leg that is not JSON": ["leg-codex-ubuntu-latest.json", "{"],
	"a leg without ok": leg("ubuntu-latest", { ok: undefined }),
	"a leg with a string ok": leg("ubuntu-latest", { ok: "false" }),
	"a leg with an unknown tier": leg("ubuntu-latest", { tier: 3 }),
	"a leg with an unknown OS": leg("plan9-latest"),
};
for (const [name, file] of Object.entries(malformed)) {
	test(`${name} is refused and nothing is applied`, (t) => {
		const result = apply(t, EMPTY, [good, file]);
		assert.equal(result.status, 1, result.stderr);
		assert.ok(result.stderr.includes(file[0]), result.stderr);
		assert.equal(result.after, result.before);
	});
}

test("a malformed manifest is refused and left as it was", (t) => {
	const result = apply(t, '{"schema":2,"components":{}}', [good]);
	assert.equal(result.status, 1, result.stderr);
	assert.ok(result.stderr.includes("agent-compat.json"), result.stderr);
	assert.equal(result.after, result.before);
});

const CURSOR = "2026.12.04";
const cursorEntry = entry({ range: `=${CURSOR}` });
const cursorRow = probe(
	"windows-latest",
	`cursor\t${CURSOR}\tfail\tfirst failure\n`,
);

test("a padded Cursor failure is written with its exact version beside a semver one", (t) => {
	const out = applied(t, EMPTY, [
		probe("windows-latest", `${failRow[1]}${cursorRow[1]}`),
	]);
	assert.deepEqual(out, {
		schema: 1,
		components: {
			codex: { ranges: [entry()], withdrawn: [] },
			cursor: { ranges: [cursorEntry], withdrawn: [] },
		},
	});
});

test("a padded Cursor leg is written with its exact version", (t) => {
	const out = applied(t, EMPTY, [
		leg("ubuntu-latest", {
			component: "cursor",
			version: CURSOR,
			tier: 1,
			note: "first failure",
		}),
	]);
	assert.deepEqual(out.components.cursor, {
		ranges: [entry({ range: `=${CURSOR}`, os: ["linux"] })],
		withdrawn: [],
	});
});

test("a padded Cursor pass removes its nightly range", (t) => {
	const initial = {
		schema: 1,
		components: { cursor: { ranges: [cursorEntry], withdrawn: [] } },
	};
	const out = applied(t, initial, [
		probe("windows-latest", `cursor\t${CURSOR}\tpass\t\n`),
	]);
	assert.deepEqual(out.components.cursor ?? { ranges: [], withdrawn: [] }, {
		ranges: [],
		withdrawn: [],
	});
});

const unratedRow = `codex\t${VERSION}\tunrated\tEBUSY: resource busy\n`;
const prior = entry({ os: ["linux", "win32"], note: "earlier failure" });
const unrated = {
	"an unrated probe row": probe("windows-latest", unratedRow),
	"a leg with ok null": leg("windows-latest", { ok: null }),
};
const passing = {
	"a probe pass": probe("windows-latest", passRow),
	"a leg pass": [
		"leg-codex-pass.json",
		leg("windows-latest", { tier: 1, ok: true })[1],
	],
};
for (const [unratedName, unratedFile] of Object.entries(unrated)) {
	for (const [passName, passFile] of Object.entries(passing)) {
		// Rows from one OS's probe share a file, so those two are joined into it.
		const paired = (first, second) =>
			first[0] === second[0]
				? [[first[0], first[1] + second[1]]]
				: [first, second];
		for (const [order, pair] of [
			["before", paired(unratedFile, passFile)],
			["after", paired(passFile, unratedFile)],
		]) {
			test(`${unratedName} ${order} ${passName} keeps that OS's rule while another OS updates`, (t) => {
				const out = applied(t, manifest([prior]), [
					...pair,
					probe("ubuntu-latest", passRow),
				]);
				assert.deepEqual(
					out,
					manifest([entry({ os: ["win32"], note: "earlier failure" })]),
				);
			});
		}
	}
}

for (const [name, file] of Object.entries(unrated)) {
	test(`${name} alone keeps the rule it found`, (t) => {
		const out = applied(t, manifest([prior]), [file]);
		assert.deepEqual(out, manifest([prior]));
	});

	test(`${name} adds no rule, and another OS's failure is still added`, (t) => {
		const out = applied(t, EMPTY, [file, leg("ubuntu-latest", { tier: 1 })]);
		assert.deepEqual(
			out,
			manifest([entry({ os: ["linux"], note: "line one" })]),
		);
	});
}

for (const [component, version] of [
	["codex", "0.9990.00"],
	["codex", "0.0180.0"],
	["codex", CURSOR],
	["opencode", "1.02.3"],
]) {
	test(`a padded ${component} version ${version} is refused and nothing is applied`, (t) => {
		const bad = probe("ubuntu-latest", `${component}\t${version}\tfail\tx\n`);
		const result = apply(t, EMPTY, [cursorRow, bad]);
		assert.equal(result.status, 1, result.stderr);
		assert.ok(result.stderr.includes(bad[0]), result.stderr);
		assert.equal(result.after, result.before);
	});
}

for (const [a, b] of [
	[CURSOR, "2026.12.4"],
	["2026.12.4", CURSOR],
]) {
	test(`a Cursor pass for ${a} clears the nightly rule for ${b}`, (t) => {
		const initial = {
			schema: 1,
			components: {
				cursor: { ranges: [entry({ range: `=${b}` })], withdrawn: [] },
			},
		};
		assert.deepEqual(
			applied(t, initial, [probe("windows-latest", `cursor\t${a}\tpass\t\n`)]),
			EMPTY,
		);
	});
	test(`a Cursor failure for ${a} survives a pass for ${b}`, (t) => {
		const rows = `cursor\t${a}\tfail\tfirst failure\ncursor\t${b}\tpass\t\n`;
		const out = applied(t, EMPTY, [probe("windows-latest", rows)]);
		assert.deepEqual(out.components.cursor, {
			ranges: [entry({ range: `=${a}` })],
			withdrawn: [],
		});
	});
}
for (const [name, rows] of [
	["before", unratedRow + failRow[1]],
	["after", failRow[1] + unratedRow],
]) {
	test(`an unrated probe ${name} a failure keeps the conclusive failure`, (t) => {
		assert.deepEqual(
			applied(t, EMPTY, [probe("windows-latest", rows)]),
			manifest([entry()]),
		);
	});
}
