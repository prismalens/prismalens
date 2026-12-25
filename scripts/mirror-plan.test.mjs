// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What the mirror keeps, deletes and uploads (#1215, #1239 (c)): the target set is every kept tag's
// `mirror: all` files plus the natives of the highest kept version, deletion precedes upload, and
// a run killed at any point leaves the bucket under the ceiling and a rerun reaches the target.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { keptTags, parseListing, plan } from "./mirror-plan.mjs";

const SCRIPT = fileURLToPath(new URL("./mirror-plan.mjs", import.meta.url));

const listing = (rows) =>
	rows
		.map(
			([key, bytes]) =>
				`2026-11-24 10:00:00 ${String(bytes).padStart(10)} ${key}`,
		)
		.join("\n");

/** The names a DIST1 stable release attaches, by literal name, not from the matrix. */
const names = (v) => ({
	cli: [
		`prismalens-${v}-darwin-arm64.tar.gz`,
		`prismalens-${v}-darwin-x64.tar.gz`,
		`prismalens-${v}-linux-arm64.tar.gz`,
		`prismalens-${v}-linux-x64.tar.gz`,
		`prismalens-${v}-win32-x64.zip`,
	],
	zips: [
		"PrismaLens-Windows-X64-unsigned.zip",
		"PrismaLens-macOS-ARM64-unsigned.zip",
		"PrismaLens-Linux-X64-unsigned.zip",
	],
	natives: [
		`PrismaLens-Setup-${v}-win-x64-unsigned.exe`,
		`PrismaLens-${v}-mac-arm64-unsigned.dmg`,
		`prismalens-app_${v}_amd64-unsigned.deb`,
	],
	scripts: ["install.sh", "install.ps1"],
	sbom: [`prismalens-${v}.cdx.json`],
	manifest: ["release-artifacts.json"],
});

/** One kept tag's inputs: its SHA256SUMS names and each file's bytes. */
const tagData = (list, size = 10) => ({
	sums: list.map((n) => `${"a".repeat(64)}  ${n}`).join("\n"),
	sizes: new Map([...list, "SHA256SUMS"].map((n) => [n, size])),
});
const release = (v) => {
	const n = names(v);
	return [
		...n.cli,
		...n.zips,
		...n.natives,
		...n.scripts,
		...n.sbom,
		...n.manifest,
	];
};
/** Before DIST1: the CLI archives, the zips, the scripts and the SBOM, no natives and no manifest. */
const preDist1 = (v) => {
	const n = names(v);
	return [...n.cli, ...n.zips, ...n.scripts, ...n.sbom];
};

/** The bucket after a full successful mirror of `tags` ({tag: [names]}), natives only for the highest. */
const bucketOf = (tags, size = 10) => {
	const highest = Object.keys(tags).sort().at(-1);
	const objects = new Map();
	for (const [tag, list] of Object.entries(tags))
		for (const name of [...list, "SHA256SUMS"]) {
			const native = names(tag.slice(1)).natives.includes(name);
			const sbom = names(tag.slice(1)).sbom.includes(name);
			if (sbom || (native && tag !== highest)) continue;
			objects.set(`${tag}/${name}`, size);
		}
	return objects;
};
const dataFor = (tags, size = 10) =>
	Object.fromEntries(
		Object.entries(tags).map(([tag, list]) => [tag, tagData(list, size)]),
	);

test("the listing parser keeps only objects under vX.Y.Z/ prefixes, with their sizes, from aws's output including CRLF line ends", () => {
	const text = [
		"2026-11-24 10:00:00        100 v0.5.7/prismalens-0.5.7-linux-x64.tar.gz",
		"2026-11-24 10:00:00         20 v0.5.7/SHA256SUMS",
		"2026-11-24 10:00:00         30 v0.5.7-nightly.20261117.3/a",
		"2026-11-24 10:00:00         40 notes/readme.txt",
		"2026-11-24 10:00:00         50 v0.5/x",
		"",
		"Total Objects: 2",
	].join("\r\n");
	assert.deepEqual(
		[...parseListing(text)],
		[
			["v0.5.7/prismalens-0.5.7-linux-x64.tar.gz", 100],
			["v0.5.7/SHA256SUMS", 20],
		],
	);
});

test("the kept tags are the newest `keep` stable tags of the bucket and the input, ordered by version number and not by text", () => {
	const objects = parseListing(
		listing([
			["v0.5.9/a", 1],
			["v0.5.10/a", 1],
			["v0.5.2/a", 1],
			["v0.5.1/a", 1],
		]),
	);
	assert.deepEqual(
		[
			keptTags(objects, "v0.5.11", 3),
			keptTags(objects, "v0.5.9", 2),
			keptTags(objects, "v0.5.1", 5),
		],
		[
			["v0.5.9", "v0.5.10", "v0.5.11"],
			["v0.5.9", "v0.5.10"],
			["v0.5.1", "v0.5.2", "v0.5.9", "v0.5.10"],
		],
	);
});

for (const tag of ["v0.5.7-nightly.1", "v0.5.7-rc.1", "0.5.7", "v0.5"]) {
	test(`keptTags refuses ${JSON.stringify(tag)}, naming it`, () => {
		assert.throws(
			() => keptTags(new Map(), tag, 3),
			new Error(`${tag} is not a stable release tag (vX.Y.Z)`),
		);
	});
}

test("the target is every kept tag's mirror-all rows and SHA256SUMS, plus natives for the highest kept tag only, and never the SBOM", () => {
	const tags = {
		"v0.5.5": release("0.5.5"),
		"v0.5.6": release("0.5.6"),
	};
	const p = plan({
		objects: new Map([["v0.5.5/SHA256SUMS", 10]]),
		tag: "v0.5.6",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor(tags),
	});
	const n5 = names("0.5.5");
	const n6 = names("0.5.6");
	const target = (n, natives) => [
		...n.cli,
		...n.zips,
		...n.scripts,
		...n.manifest,
		...(natives ? n.natives : []),
		"SHA256SUMS",
	];
	assert.deepEqual(
		[p.skip, p.kept, p.deletes, p.targetBytes],
		[
			false,
			["v0.5.5", "v0.5.6"],
			[],
			10 * (target(n5, false).length + target(n6, true).length),
		],
	);
	assert.deepEqual([...p.uploads].sort(), target(n6, true).sort());
	assert.equal(
		p.uploads.some((u) => u.endsWith(".cdx.json")),
		false,
	);
});

test("uploads put SHA256SUMS last, after every other file of the tag", () => {
	const p = plan({
		objects: new Map(),
		tag: "v0.5.6",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor({ "v0.5.6": release("0.5.6") }),
	});
	assert.deepEqual(
		[p.uploads.at(-1), p.uploads.filter((u) => u === "SHA256SUMS").length],
		["SHA256SUMS", 1],
	);
});

test("after mirroring release N the bucket has no natives for N-1 but keeps N-1's zips, archives and scripts", () => {
	const old = release("0.5.5");
	const cur = release("0.5.6");
	// N-1 mirrored when it was the newest: its natives are in the bucket.
	const objects = bucketOf({ "v0.5.5": old });
	assert.equal(
		objects.has("v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe"),
		true,
	);
	const p = plan({
		objects,
		tag: "v0.5.6",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor({ "v0.5.5": old, "v0.5.6": cur }),
	});
	assert.deepEqual(p.deletes, [
		"v0.5.5/PrismaLens-0.5.5-mac-arm64-unsigned.dmg",
		"v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe",
		"v0.5.5/prismalens-app_0.5.5_amd64-unsigned.deb",
	]);
	// 10 bytes each: N-1's 5 archives, 3 zips, 2 scripts, manifest and SHA256SUMS, plus N's 15.
	assert.equal(p.targetBytes, 10 * (12 + 15));
});

test("mirroring an older kept tag after N keeps N's natives, uploads its missing file and its SHA256SUMS, and nothing of N (out-of-order repair)", () => {
	const tags = { "v0.5.5": release("0.5.5"), "v0.5.6": release("0.5.6") };
	const objects = bucketOf(tags);
	objects.delete("v0.5.5/prismalens-0.5.5-linux-x64.tar.gz");
	const p = plan({
		objects,
		tag: "v0.5.5",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor(tags),
	});
	// N's natives are in the target (counted in its bytes) and so not deleted.
	assert.deepEqual(
		[p.deletes, p.uploads, p.targetBytes],
		[[], ["prismalens-0.5.5-linux-x64.tar.gz", "SHA256SUMS"], 10 * (12 + 15)],
	);
});

test("an older tag mirrored after N gets no natives of its own: they are in the target for the highest kept tag only", () => {
	const tags = { "v0.5.5": release("0.5.5"), "v0.5.6": release("0.5.6") };
	const objects = bucketOf({ "v0.5.6": tags["v0.5.6"] });
	const p = plan({
		objects,
		tag: "v0.5.5",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor(tags),
	});
	assert.deepEqual(
		[
			p.deletes,
			[...p.uploads].sort(),
			p.uploads.some((u) => /unsigned\.(exe|dmg|deb)$/.test(u)),
		],
		[
			[],
			[
				...names("0.5.5").cli,
				...names("0.5.5").zips,
				...names("0.5.5").scripts,
				...names("0.5.5").manifest,
				"SHA256SUMS",
			].sort(),
			false,
		],
	);
});

test("re-mirroring a pre-DIST1 tag passes: its SHA256SUMS has no natives and no manifest, every name classifies, the zips are kept and only SHA256SUMS is uploaded again", () => {
	const tags = { "v0.5.4": preDist1("0.5.4"), "v0.5.5": release("0.5.5") };
	const p = plan({
		objects: bucketOf(tags),
		tag: "v0.5.4",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor(tags),
	});
	assert.deepEqual([p.skip, p.deletes, p.uploads], [false, [], ["SHA256SUMS"]]);
	const fresh = plan({
		objects: new Map(),
		tag: "v0.5.4",
		keep: 1,
		ceiling: 1e9,
		tags: dataFor({ "v0.5.4": preDist1("0.5.4") }),
	});
	assert.deepEqual(
		[...fresh.uploads].sort(),
		[
			...names("0.5.4").cli,
			...names("0.5.4").zips,
			...names("0.5.4").scripts,
			"SHA256SUMS",
		].sort(),
	);
});

test("an object with a different size is uploaded again and one with the same size is not, except SHA256SUMS, which is always uploaded, last", () => {
	const tags = { "v0.5.6": release("0.5.6") };
	const objects = bucketOf(tags);
	objects.set("v0.5.6/install.sh", 11);
	const p = plan({
		objects,
		tag: "v0.5.6",
		keep: 3,
		ceiling: 1e9,
		tags: dataFor(tags),
	});
	assert.deepEqual(p.uploads, ["install.sh", "SHA256SUMS"]);
});

test("everything in the bucket outside the target is deleted: dropped tags, a retired tag's strays, and files the SUMS no longer names", () => {
	const tags = { "v0.5.6": release("0.5.6") };
	const objects = bucketOf(tags);
	objects.set("v0.5.1/prismalens-0.5.1-linux-x64.tar.gz", 5);
	objects.set("v0.5.6/prismalens-0.5.6.cdx.json", 5);
	objects.set("v0.5.6/stray.bin", 5);
	const p = plan({
		objects,
		tag: "v0.5.6",
		keep: 1,
		ceiling: 1e9,
		tags: dataFor(tags),
	});
	assert.deepEqual(p.deletes, [
		"v0.5.1/prismalens-0.5.1-linux-x64.tar.gz",
		"v0.5.6/prismalens-0.5.6.cdx.json",
		"v0.5.6/stray.bin",
	]);
});

test("a tag older than the newest `keep` is skipped: nothing deleted, nothing uploaded", () => {
	const objects = bucketOf({
		"v0.5.4": release("0.5.4"),
		"v0.5.5": release("0.5.5"),
		"v0.5.6": release("0.5.6"),
	});
	assert.deepEqual(
		plan({
			objects,
			tag: "v0.5.1",
			keep: 3,
			ceiling: 1,
			tags: {},
		}),
		{
			skip: true,
			kept: ["v0.5.4", "v0.5.5", "v0.5.6"],
			deletes: [],
			uploads: [],
			targetBytes: 0,
		},
	);
});

test("a target over the ceiling throws with the byte counts before it lists anything to change, and exactly at the ceiling passes", () => {
	const tags = { "v0.5.6": preDist1("0.5.6") };
	const bytes = 11 * 10; // 5 archives, 3 zips, 2 scripts and SHA256SUMS; the SBOM is not mirrored
	const args = {
		objects: new Map(),
		tag: "v0.5.6",
		keep: 3,
		tags: dataFor(tags),
	};
	assert.equal(plan({ ...args, ceiling: bytes }).targetBytes, bytes);
	assert.throws(
		() => plan({ ...args, ceiling: bytes - 1 }),
		new Error(
			`the kept set (v0.5.6) is ${bytes} bytes, over the ${bytes - 1} ceiling; nothing was changed`,
		),
	);
});

test("a name that classifies as no row throws naming the tag and the file, before any change", () => {
	assert.throws(
		() =>
			plan({
				objects: new Map(),
				tag: "v0.5.6",
				keep: 3,
				ceiling: 1e9,
				tags: dataFor({ "v0.5.6": [...release("0.5.6"), "surprise.bin"] }),
			}),
		new Error("v0.5.6/surprise.bin is no row of scripts/release-artifacts.mjs"),
	);
});

test("a kept tag with no SHA256SUMS data, and a file with no size on its release, each throw naming them", () => {
	assert.throws(
		() =>
			plan({
				objects: new Map([["v0.5.5/a", 1]]),
				tag: "v0.5.6",
				keep: 3,
				ceiling: 1e9,
				tags: dataFor({ "v0.5.6": preDist1("0.5.6") }),
			}),
		new Error("no SHA256SUMS for kept tag v0.5.5"),
	);
	const data = dataFor({ "v0.5.6": preDist1("0.5.6") });
	data["v0.5.6"].sizes.delete("install.sh");
	assert.throws(
		() =>
			plan({
				objects: new Map(),
				tag: "v0.5.6",
				keep: 3,
				ceiling: 1e9,
				tags: data,
			}),
		new Error("v0.5.6/install.sh has no size on its release"),
	);
});

const total = (objects) => [...objects.values()].reduce((a, b) => a + b, 0);
const applyDeletes = (objects, p) => {
	const next = new Map(objects);
	for (const k of p.deletes) next.delete(k);
	return next;
};
const applyUploads = (objects, p, tag, data, count = p.uploads.length) => {
	const next = new Map(objects);
	for (const name of p.uploads.slice(0, count))
		next.set(`${tag}/${name}`, data[tag].sizes.get(name));
	return next;
};

test("a run killed after the delete step and one killed mid-upload each leave the bucket under the ceiling, and a rerun reaches the target set", () => {
	const tags = {
		"v0.5.4": release("0.5.4"),
		"v0.5.5": release("0.5.5"),
		"v0.5.6": release("0.5.6"),
	};
	const data = dataFor(tags);
	const before = bucketOf({
		"v0.5.3": release("0.5.3"),
		"v0.5.4": tags["v0.5.4"],
		"v0.5.5": tags["v0.5.5"],
	});
	const p = plan({
		objects: before,
		tag: "v0.5.6",
		keep: 3,
		ceiling: 1e9,
		tags: data,
	});
	// A ceiling the finished bucket fills exactly: the target and nothing else.
	const ceiling = p.targetBytes;
	const strict = (objects) =>
		plan({ objects, tag: "v0.5.6", keep: 3, ceiling, tags: data });
	assert.equal(strict(before).targetBytes, ceiling);
	const afterDelete = applyDeletes(before, p);
	const midUpload = applyUploads(afterDelete, p, "v0.5.6", data, 4);
	assert.deepEqual(
		[
			total(afterDelete) <= ceiling,
			total(midUpload) <= ceiling,
			p.deletes.some((k) => k.startsWith("v0.5.3/")),
			p.deletes.some((k) => k.startsWith("v0.5.5/") && k.endsWith(".exe")),
		],
		[true, true, true, true],
	);
	const rerun = strict(midUpload);
	assert.deepEqual([rerun.deletes, rerun.uploads], [[], p.uploads.slice(4)]);
	const done = applyUploads(midUpload, rerun, "v0.5.6", data);
	assert.deepEqual(
		[strict(done).deletes, strict(done).uploads, [...done.keys()].sort()],
		[[], ["SHA256SUMS"], [...bucketOf(tags).keys()].sort()],
	);
});

test("the CLI's keep command prints the kept tags, one per line", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-plan-"));
	const file = join(dir, "listing.txt");
	writeFileSync(
		file,
		listing([
			["v0.5.4/a", 1],
			["v0.5.5/a", 1],
		]),
	);
	const r = spawnSync(
		process.execPath,
		[SCRIPT, "keep", "--listing", file, "--tag", "v0.5.6", "--keep", "2"],
		{ encoding: "utf8" },
	);
	assert.deepEqual([r.status, r.stdout, r.stderr], [0, "v0.5.5\nv0.5.6\n", ""]);
});

test("the CLI's plan command prints the plan as JSON from the listing, SHA256SUMS and sizes files, and exits 1 with an ::error:: when it throws", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-plan-"));
	const tags = join(dir, "tags");
	mkdirSync(tags);
	const file = join(dir, "listing.txt");
	writeFileSync(
		file,
		listing([["v0.5.1/prismalens-0.5.1-linux-x64.tar.gz", 5]]),
	);
	const list = preDist1("0.5.6");
	const d = tagData(list, 7);
	writeFileSync(join(tags, "v0.5.6.SHA256SUMS"), d.sums);
	writeFileSync(
		join(tags, "v0.5.6.sizes"),
		[...d.sizes].map(([n, b]) => `${b} ${n}`).join("\n"),
	);
	const run = (ceiling) =>
		spawnSync(
			process.execPath,
			[
				SCRIPT,
				"plan",
				"--listing",
				file,
				"--tag",
				"v0.5.6",
				"--keep",
				"1",
				"--ceiling",
				String(ceiling),
				"--tags-dir",
				tags,
			],
			{ encoding: "utf8" },
		);
	const ok = run(1e9);
	const bytes = 11 * 7; // the same ten mirrored files and SHA256SUMS
	const n = names("0.5.6");
	const uploads = [
		...[...n.cli, ...n.zips, ...n.scripts].sort((a, b) => a.localeCompare(b)),
		"SHA256SUMS",
	];
	const over = run(bytes - 1);
	assert.deepEqual(
		[ok.status, JSON.parse(ok.stdout), over.status, over.stdout, over.stderr],
		[
			0,
			{
				skip: false,
				kept: ["v0.5.6"],
				deletes: ["v0.5.1/prismalens-0.5.1-linux-x64.tar.gz"],
				uploads,
				targetBytes: bytes,
			},
			1,
			"",
			`::error::the kept set (v0.5.6) is ${bytes} bytes, over the ${bytes - 1} ceiling; nothing was changed\n`,
		],
	);
});
