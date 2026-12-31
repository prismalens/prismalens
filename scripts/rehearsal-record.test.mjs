import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { checkInputs, record } from "./rehearsal-record.mjs";

const base = {
	rehearsal: true,
	tag: "rehearsal-R0.1",
	version: "0.6.0-nightly.20261213.9005",
	fault: "none",
	publish: false,
	ref: "",
	tagExists: false,
};
const throws = (fn, message) => assert.throws(fn, { name: "Error", message });
test("checkInputs accepts rehearsal faults and ordinary runs", () => {
	assert.equal(checkInputs(base), "rehearsal");
	assert.equal(checkInputs({ ...base, fault: "missing-row" }), "rehearsal");
	assert.equal(checkInputs({ ...base, fault: "digest-mismatch" }), "rehearsal");
	assert.equal(
		checkInputs({ ...base, rehearsal: false, tag: "", version: "", fault: "" }),
		"real",
	);
	assert.equal(
		checkInputs({
			...base,
			rehearsal: false,
			tag: "",
			version: "",
			fault: "none",
		}),
		"real",
	);
});
test("rehearsal rules reject inputs in the specified order", () => {
	throws(
		() => checkInputs({ ...base, tag: "rehearsal-", version: "bad" }),
		'the rehearsal tag "rehearsal-" doesn\'t match rehearsal-*',
	);
	throws(
		() => checkInputs({ ...base, version: "0.6.0", tagExists: true }),
		'the rehearsal version "0.6.0" isn\'t a nightly version (x.y.z-nightly.<yyyymmdd>.<run>)',
	);
	throws(
		() => checkInputs({ ...base, version: "01.2.3-rc", tagExists: true }),
		'the rehearsal version "01.2.3-rc" isn\'t a nightly version (x.y.z-nightly.<yyyymmdd>.<run>)',
	);
	throws(
		() => checkInputs({ ...base, tagExists: true, publish: true }),
		"v0.6.0-nightly.20261213.9005 already exists",
	);
	throws(
		() => checkInputs({ ...base, publish: true, ref: "main" }),
		"a rehearsal can't publish",
	);
	throws(
		() => checkInputs({ ...base, ref: "main", fault: "bad" }),
		"a rehearsal runs on the dispatched ref, not ref main",
	);
	throws(
		() => checkInputs({ ...base, fault: "bad" }),
		'unknown rehearsal fault "bad"',
	);
});
test("checkInputs rejects a rehearsal-suffixed version", () => {
	throws(
		() => checkInputs({ ...base, version: "0.6.0-rehearsal.1" }),
		'the rehearsal version "0.6.0-rehearsal.1" isn\'t a nightly version (x.y.z-nightly.<yyyymmdd>.<run>)',
	);
});
test("checkInputs rejects nightly versions with build metadata", () => {
	throws(
		() => checkInputs({ ...base, version: "0.6.0-nightly.20261213.9001+ci.1" }),
		'the rehearsal version "0.6.0-nightly.20261213.9001+ci.1" isn\'t a nightly version (x.y.z-nightly.<yyyymmdd>.<run>)',
	);
});
test("checkInputs accepts a nightly rehearsal version", () => {
	assert.equal(
		checkInputs({ ...base, version: "0.6.0-nightly.20261213.9005" }),
		"rehearsal",
	);
});
test("real runs reject each rehearsal-only input", () => {
	const real = { ...base, rehearsal: false, tag: "", version: "", fault: "" };
	const message = "tag, version and rehearsal-fault are for rehearsals only";
	throws(() => checkInputs({ ...real, tag: "rehearsal-a" }), message);
	throws(
		() => checkInputs({ ...real, version: "0.6.0-nightly.20261213.9005" }),
		message,
	);
	throws(() => checkInputs({ ...real, fault: "missing-row" }), message);
});
test("record returns exactly the supplied fields and refuses a real tag", () => {
	const fields = {
		step: "promote",
		tag: "rehearsal-1",
		version: "0.6.0-nightly.20261213.9005",
		sums: "abc",
		admission: "def",
		would: "publish",
		at: "2026-01-01T00:00:00.000Z",
	};
	assert.deepEqual(record(fields), { schema: 1, ...fields });
	throws(
		() => record({ ...fields, tag: "v0.6.0" }),
		"v0.6.0 isn't a rehearsal tag; the recorder refuses it",
	);
});
const script = resolve("scripts/rehearsal-record.mjs");
const run = (...args) =>
	spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
test("check CLI prints its mode and reports errors with exit 1", () => {
	const args = [
		"check",
		"--rehearsal",
		"true",
		"--tag",
		"rehearsal-1",
		"--version",
		"0.6.0-nightly.20261213.9005",
		"--fault",
		"none",
		"--publish",
		"false",
		"--ref",
		"",
		"--tag-exists",
		"false",
	];
	const ok = run(...args);
	assert.equal(ok.status, 0);
	assert.equal(ok.stdout.trim(), "rehearsal");
	assert.equal(ok.stderr, "");
	const bad = run(
		"check",
		"--rehearsal",
		"true",
		"--tag",
		"bad",
		"--version",
		"0.6.0-nightly.20261213.9005",
		"--fault",
		"none",
		"--publish",
		"false",
		"--ref",
		"",
		"--tag-exists",
		"false",
	);
	assert.equal(bad.status, 1);
	assert.equal(
		bad.stderr.trim(),
		'rehearsal-record: the rehearsal tag "bad" doesn\'t match rehearsal-*',
	);
});
test("record CLI writes the record with an ISO timestamp and refuses real tags", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rehearsal-record-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const out = join(dir, "record.json");
	const args = [
		"record",
		"--step",
		"promote",
		"--tag",
		"rehearsal-1",
		"--version",
		"0.6.0-nightly.20261213.9005",
		"--sums",
		"abc",
		"--admission",
		"def",
		"--would",
		"publish",
		"--out",
		out,
	];
	const ok = run(...args);
	assert.equal(ok.status, 0);
	const actual = JSON.parse(readFileSync(out, "utf8"));
	assert.match(actual.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
	assert.equal(new Date(actual.at).toISOString(), actual.at);
	assert.deepEqual(actual, {
		schema: 1,
		step: "promote",
		tag: "rehearsal-1",
		version: "0.6.0-nightly.20261213.9005",
		sums: "abc",
		admission: "def",
		would: "publish",
		at: actual.at,
	});
	const bad = run(
		"record",
		"--step",
		"promote",
		"--tag",
		"v0.6.0",
		"--version",
		"0.6.0",
		"--sums",
		"abc",
		"--admission",
		"def",
		"--would",
		"publish",
		"--out",
		out,
	);
	assert.equal(bad.status, 1);
	assert.equal(
		bad.stderr.trim(),
		"rehearsal-record: v0.6.0 isn't a rehearsal tag; the recorder refuses it",
	);
});
