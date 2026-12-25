// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// mirror-release.yml's steps, run as bash with `aws`, `gh` and `curl` stubbed: one group for the
// whole bucket, stable tags only, delete before upload, single-part uploads, SHA256SUMS last (#1215,
// #1239 (c)). The plan's own rules are pinned in mirror-plan.test.mjs.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mirror = parse(
	readFileSync(join(root, ".github/workflows/mirror-release.yml"), "utf8"),
);
const steps = mirror.jobs.mirror.steps;
const step = (name) => {
	const found = steps.find((s) => s.name === name);
	assert.ok(found, `no step named ${name}`);
	return found;
};

// GitHub runs a step under `shell: bash` as `bash --noprofile --norc -eo pipefail`.
const shell =
	mirror.jobs.mirror.defaults?.run?.shell === "bash"
		? ["--noprofile", "--norc", "-eo", "pipefail", "-c"]
		: ["-e", "-c"];

const posix = (p) => p.replaceAll("\\", "/");
const sha = (text) => createHash("sha256").update(text).digest("hex");

/**
 * Runs one step's script in a scratch dir. `aws` prints `listing` and exits `awsExit`; `gh release
 * download <tag> -p <name>` copies fixtures/<tag>/<name>; `gh release view <tag>` prints
 * fixtures/<tag>/sizes; `curl <url>` copies served/<path of url>. Every call is logged.
 */
function run(
	name,
	{
		env,
		listing = "",
		awsExit = 0,
		fixtures = {},
		served = {},
		files = {},
		withScripts = false,
	},
) {
	const dir = mkdtempSync(join(tmpdir(), "pl-mirror-"));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	const log = join(dir, "calls.log");
	writeFileSync(log, "");
	writeFileSync(join(dir, "listing.out"), listing);
	const stub = (cmd, body) => {
		writeFileSync(join(bin, cmd), `#!/usr/bin/env bash\n${body}\n`);
		chmodSync(join(bin, cmd), 0o755);
	};
	stub(
		"aws",
		`echo "$*" >> "${posix(log)}"\ncase "$1 $2" in "s3 ls" | "s3api list-multipart-uploads") cat "${posix(join(dir, "listing.out"))}" ;; esac\nexit ${awsExit}`,
	);
	stub(
		"gh",
		[
			`echo "$*" >> "${posix(log)}"`,
			`fix="${posix(join(dir, "fixtures"))}"`,
			`if [ "$1 $2" = "release download" ]; then`,
			`  tag=$3; shift 3; pat=; out=; to=.`,
			`  while [ $# -gt 0 ]; do case $1 in -p) pat=$2; shift 2;; -O) out=$2; shift 2;; -D) to=$2; shift 2;; *) shift;; esac; done`,
			`  [ -f "$fix/$tag/$pat" ] || { echo "no $tag/$pat" >&2; exit 1; }`,
			`  if [ -n "$out" ]; then cp "$fix/$tag/$pat" "$out"; else cp "$fix/$tag/$pat" "$to/$pat"; fi`,
			`elif [ "$1 $2" = "release view" ]; then cat "$fix/$3/sizes"; fi`,
		].join("\n"),
	);
	stub(
		"curl",
		[
			`echo "curl $*" >> "${posix(log)}"`,
			`url=; out=`,
			`while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift 2;; -*) shift;; *) url=$1; shift;; esac; done`,
			`src="${posix(join(dir, "served"))}/\${url#https://downloads.prismalens.io/}"`,
			`[ -f "$src" ] || { echo "404 $url" >&2; exit 22; }`,
			`if [ -n "$out" ]; then cp "$src" "$out"; else cat "$src"; fi`,
		].join("\n"),
	);
	const put = (base, tree) => {
		for (const [path, content] of Object.entries(tree)) {
			const file = join(dir, base, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, content);
		}
	};
	put("fixtures", fixtures);
	put("served", served);
	put(".", files);
	mkdirSync(join(dir, "tmp"), { recursive: true });
	if (withScripts) {
		mkdirSync(join(dir, "scripts"));
		for (const f of ["mirror-plan.mjs", "release-artifacts.mjs"])
			copyFileSync(join(root, "scripts", f), join(dir, "scripts", f));
	}
	const r = spawnSync("bash", [...shell, step(name).run], {
		cwd: dir,
		encoding: "utf8",
		env: {
			...process.env,
			BUCKET: "bucket",
			ENDPOINT: "https://r2.example",
			CEILING_BYTES: "5000",
			KEEP: "3",
			PLAN: posix(join(dir, "tmp", "plan.json")),
			GITHUB_REPOSITORY: "prismalens/prismalens",
			RUNNER_TEMP: posix(join(dir, "tmp")),
			GITHUB_OUTPUT: posix(join(dir, "out.txt")),
			...env,
			PATH: `${bin}${delimiter}${process.env.PATH}`,
		},
	});
	const read = (f) =>
		readFileSync(join(dir, f), { encoding: "utf8", flag: "r" });
	return {
		status: r.status,
		stdout: r.stdout,
		stderr: r.stderr,
		dir,
		read,
		calls: read("calls.log").trim().split("\n").filter(Boolean),
	};
}

const row = (key, bytes) =>
	`2026-11-24 10:00:00 ${String(bytes).padStart(10)} ${key}`;
const AWS_LS =
	"s3 ls s3://bucket/ --recursive --endpoint-url https://r2.example";
const sumsLine = (name, hash = "a".repeat(64)) => `${hash}  ${name}`;

test("every tag's job shares one concurrency group and none is cancelled", () => {
	assert.deepEqual(mirror.concurrency, {
		group: "mirror-prismalens-releases",
		"cancel-in-progress": false,
	});
});

for (const tag of [
	"v0.5.7-nightly.20261117.3",
	"v0.5.7-rc.1",
	"0.5.7",
	"v0.5",
	"v0.5.7 ",
]) {
	test(`${JSON.stringify(tag)} is refused before the bucket is read or written`, () => {
		const r = run("Only stable release tags are mirrored", {
			env: { TAG: tag },
		});
		assert.equal(r.status, 1);
		assert.equal(
			r.stdout,
			`::error::${tag} is not a stable release tag (vX.Y.Z); nothing was written\n`,
		);
		assert.deepEqual(r.calls, []);
	});
}

test("a stable tag passes the tag check", () => {
	const r = run("Only stable release tags are mirrored", {
		env: { TAG: "v0.5.7" },
	});
	assert.equal(r.status, 0);
	assert.deepEqual(r.calls, []);
});

test("the steps run in this order: stable check, abort multipart, plan, delete, download, upload, verify, ceiling", () => {
	assert.deepEqual(
		steps.filter((s) => s.name).map((s) => s.name),
		[
			"Only stable release tags are mirrored",
			"Abort incomplete multipart uploads",
			"Plan the kept set",
			"Delete everything outside the kept set",
			"Download this release's files to upload",
			"Upload, SHA256SUMS last",
			"The mirror serves the same bytes",
			"The bucket stays under its ceiling",
		],
	);
});

test("the job writes with put-object and delete-object only: no s3 cp, sync or mv and no multipart creation", () => {
	const scripts = steps.map((s) => s.run ?? "").join("\n");
	assert.deepEqual(
		[
			/aws s3 (cp|sync|mv|rm)\b/.test(scripts),
			/create-multipart-upload|upload-part\b/.test(scripts),
			scripts.includes("aws s3api put-object"),
			scripts.includes("aws s3api delete-object"),
		],
		[false, false, true, true],
	);
});

test("the download, upload and verify steps are skipped when the plan says skip, and the delete step is not", () => {
	assert.deepEqual(
		[
			"Download this release's files to upload",
			"Upload, SHA256SUMS last",
			"The mirror serves the same bytes",
			"Delete everything outside the kept set",
		].map((n) => step(n).if),
		[
			"steps.plan.outputs.skip != 'true'",
			"steps.plan.outputs.skip != 'true'",
			"steps.plan.outputs.skip != 'true'",
			undefined,
		],
	);
});

const upload = (key, id) => ({ Key: key, UploadId: id });

test("an incomplete multipart upload is aborted by its key and id before anything else runs", () => {
	const r = run("Abort incomplete multipart uploads", {
		listing: JSON.stringify({
			Uploads: [
				upload("v0.5.7/PrismaLens-Setup-0.5.7-win-x64-unsigned.exe", "id-1"),
				upload("v0.5.6/prismalens-0.5.6-linux-x64.tar.gz", "id-2"),
			],
		}),
	});
	assert.equal(r.status, 0);
	assert.deepEqual(r.calls, [
		"s3api list-multipart-uploads --bucket bucket --endpoint-url https://r2.example --output json",
		"s3api abort-multipart-upload --bucket bucket --key v0.5.7/PrismaLens-Setup-0.5.7-win-x64-unsigned.exe --upload-id id-1 --endpoint-url https://r2.example",
		"s3api abort-multipart-upload --bucket bucket --key v0.5.6/prismalens-0.5.6-linux-x64.tar.gz --upload-id id-2 --endpoint-url https://r2.example",
	]);
	assert.equal(
		r.stdout,
		"Aborting the incomplete upload of v0.5.7/PrismaLens-Setup-0.5.7-win-x64-unsigned.exe\nAborting the incomplete upload of v0.5.6/prismalens-0.5.6-linux-x64.tar.gz\n",
	);
});

test("no incomplete multipart upload, whether the listing is empty or has no Uploads, aborts nothing", () => {
	const calls = ["", "{}"].map(
		(listing) => run("Abort incomplete multipart uploads", { listing }).calls,
	);
	assert.deepEqual(calls, [
		[
			"s3api list-multipart-uploads --bucket bucket --endpoint-url https://r2.example --output json",
		],
		[
			"s3api list-multipart-uploads --bucket bucket --endpoint-url https://r2.example --output json",
		],
	]);
});

test("a failed multipart listing stops the step with aws's status instead of reading as no uploads", () => {
	const r = run("Abort incomplete multipart uploads", { awsExit: 255 });
	assert.deepEqual([r.status, r.calls.length], [255, 1]);
});

// v0.5.5 (N-1) carries its natives; the input v0.5.6 is the newest; v0.5.1 falls out of KEEP=3.
const BUCKET = [
	row("v0.5.1/prismalens-0.5.1-linux-x64.tar.gz", 90),
	row("v0.5.4/prismalens-0.5.4-linux-x64.tar.gz", 100),
	row("v0.5.4/SHA256SUMS", 10),
	row("v0.5.5/prismalens-0.5.5-linux-x64.tar.gz", 100),
	row("v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe", 400),
	row("v0.5.5/SHA256SUMS", 20),
	"2026-11-24 10:00:00         12 notes/readme.txt",
].join("\n");
const release = (v, files) => ({
	[`v${v}/SHA256SUMS`]: files.map(([n]) => sumsLine(n)).join("\n"),
	[`v${v}/sizes`]: [...files, ["SHA256SUMS", 30]]
		.map(([n, b]) => `${b} ${n}`)
		.join("\n"),
});
const PLAN_FIXTURES = {
	...release("0.5.4", [["prismalens-0.5.4-linux-x64.tar.gz", 100]]),
	...release("0.5.5", [
		["prismalens-0.5.5-linux-x64.tar.gz", 100],
		["PrismaLens-Setup-0.5.5-win-x64-unsigned.exe", 400],
	]),
	...release("0.5.6", [
		["prismalens-0.5.6-linux-x64.tar.gz", 120],
		["PrismaLens-Setup-0.5.6-win-x64-unsigned.exe", 500],
		["prismalens-0.5.6.cdx.json", 50],
	]),
};

test("the plan step reads the bucket and each kept tag's SHA256SUMS and sizes, writes the plan, and reports it: N-1's natives and the dropped tag are deleted, the SBOM is never uploaded, SHA256SUMS goes last", () => {
	const r = run("Plan the kept set", {
		env: { TAG: "v0.5.6" },
		listing: BUCKET,
		fixtures: PLAN_FIXTURES,
		withScripts: true,
	});
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(r.calls, [
		AWS_LS,
		"release download v0.5.4 -p SHA256SUMS -O " +
			`${posix(join(r.dir, "tmp"))}/tags/v0.5.4.SHA256SUMS --repo prismalens/prismalens`,
		'release view v0.5.4 --json assets --jq .assets[] | "\\(.size) \\(.name)" --repo prismalens/prismalens',
		"release download v0.5.5 -p SHA256SUMS -O " +
			`${posix(join(r.dir, "tmp"))}/tags/v0.5.5.SHA256SUMS --repo prismalens/prismalens`,
		'release view v0.5.5 --json assets --jq .assets[] | "\\(.size) \\(.name)" --repo prismalens/prismalens',
		"release download v0.5.6 -p SHA256SUMS -O " +
			`${posix(join(r.dir, "tmp"))}/tags/v0.5.6.SHA256SUMS --repo prismalens/prismalens`,
		'release view v0.5.6 --json assets --jq .assets[] | "\\(.size) \\(.name)" --repo prismalens/prismalens',
	]);
	const plan = JSON.parse(r.read("tmp/plan.json"));
	assert.deepEqual(plan, {
		skip: false,
		kept: ["v0.5.4", "v0.5.5", "v0.5.6"],
		deletes: [
			"v0.5.1/prismalens-0.5.1-linux-x64.tar.gz",
			"v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe",
		],
		uploads: plan.uploads,
		targetBytes: 130 + 130 + 650,
	});
	assert.deepEqual(
		[
			[...plan.uploads].sort(),
			plan.uploads.at(-1),
			plan.uploads.includes("prismalens-0.5.6.cdx.json"),
		],
		[
			[
				"PrismaLens-Setup-0.5.6-win-x64-unsigned.exe",
				"SHA256SUMS",
				"prismalens-0.5.6-linux-x64.tar.gz",
			],
			"SHA256SUMS",
			false,
		],
	);
	assert.equal(
		r.stdout,
		"Kept: v0.5.4 v0.5.5 v0.5.6; target 910 bytes; delete 2, upload 3\n",
	);
	assert.equal(
		r.read("out.txt"),
		`skip=false\nplan=${posix(join(r.dir, "tmp"))}/plan.json\n`,
	);
});

test("the plan step fails with the byte counts and publishes no step output when the kept set is over the ceiling", () => {
	const r = run("Plan the kept set", {
		env: { TAG: "v0.5.6", CEILING_BYTES: "909" },
		listing: BUCKET,
		fixtures: PLAN_FIXTURES,
		withScripts: true,
	});
	assert.equal(r.status, 1);
	assert.equal(
		r.stderr,
		"::error::the kept set (v0.5.4 v0.5.5 v0.5.6) is 910 bytes, over the 909 ceiling; nothing was changed\n",
	);
	// No `plan=` or `skip=` for a later step to act on.
	assert.equal(existsSync(join(r.dir, "out.txt")), false);
});

test("the plan step stops when the bucket listing fails, rather than reading it as empty", () => {
	const r = run("Plan the kept set", {
		env: { TAG: "v0.5.6" },
		awsExit: 255,
		withScripts: true,
	});
	assert.deepEqual([r.status, r.calls], [255, [AWS_LS]]);
});

test("the delete step removes each planned key, in order, with delete-object and nothing else", () => {
	const r = run("Delete everything outside the kept set", {
		files: {
			"tmp/plan.json": JSON.stringify({
				deletes: [
					"v0.5.1/prismalens-0.5.1-linux-x64.tar.gz",
					"v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe",
				],
			}),
		},
	});
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(r.calls, [
		"s3api delete-object --bucket bucket --key v0.5.1/prismalens-0.5.1-linux-x64.tar.gz --endpoint-url https://r2.example",
		"s3api delete-object --bucket bucket --key v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe --endpoint-url https://r2.example",
	]);
	assert.equal(
		r.stdout,
		"Removing v0.5.1/prismalens-0.5.1-linux-x64.tar.gz\nRemoving v0.5.5/PrismaLens-Setup-0.5.5-win-x64-unsigned.exe\n",
	);
});

test("the delete step with nothing to delete makes no call", () => {
	const r = run("Delete everything outside the kept set", {
		files: { "tmp/plan.json": JSON.stringify({ deletes: [] }) },
	});
	assert.deepEqual([r.status, r.calls], [0, []]);
});

const A = "alpha-bytes";
const B = "beta-bytes";
const SUMS = [
	sumsLine("prismalens-0.5.7-linux-x64.tar.gz", sha(A)),
	sumsLine("PrismaLens-Setup-0.5.7-win-x64-unsigned.exe", sha(B)),
].join("\n");
const UPLOADS = [
	"PrismaLens-Setup-0.5.7-win-x64-unsigned.exe",
	"prismalens-0.5.7-linux-x64.tar.gz",
	"SHA256SUMS",
];
const downloadRun = (bytes) =>
	run("Download this release's files to upload", {
		env: { TAG: "v0.5.7" },
		fixtures: {
			"v0.5.7/SHA256SUMS": SUMS,
			"v0.5.7/prismalens-0.5.7-linux-x64.tar.gz": bytes.a,
			"v0.5.7/PrismaLens-Setup-0.5.7-win-x64-unsigned.exe": bytes.b,
		},
		files: {
			"tmp/plan.json": JSON.stringify({ uploads: UPLOADS }),
			"tmp/uploads.txt": "",
		},
	});

test("the download step fetches SHA256SUMS first, then each planned file but SHA256SUMS, checking each against its own line", () => {
	const r = downloadRun({ a: A, b: B });
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(r.calls, [
		"release download v0.5.7 -p SHA256SUMS -D assets --repo prismalens/prismalens",
		"release download v0.5.7 -p PrismaLens-Setup-0.5.7-win-x64-unsigned.exe -D assets --repo prismalens/prismalens",
		"release download v0.5.7 -p prismalens-0.5.7-linux-x64.tar.gz -D assets --repo prismalens/prismalens",
	]);
	assert.equal(
		r.stdout,
		"PrismaLens-Setup-0.5.7-win-x64-unsigned.exe: OK\nprismalens-0.5.7-linux-x64.tar.gz: OK\n",
	);
	assert.equal(r.read("tmp/uploads.txt"), `${UPLOADS.join("\n")}\n`);
});

test("the download step fails naming the file whose bytes differ from SHA256SUMS", () => {
	const r = downloadRun({ a: A, b: "tampered" });
	assert.equal(r.status, 1);
	assert.equal(
		r.stdout.includes("PrismaLens-Setup-0.5.7-win-x64-unsigned.exe: FAILED"),
		true,
	);
});

const uploadRun = (uploads) =>
	run("Upload, SHA256SUMS last", {
		env: { TAG: "v0.5.7" },
		files: {
			"tmp/uploads.txt": `${uploads.join("\n")}\n`,
			"assets/SHA256SUMS": "sums",
			"assets/install.sh": "sh",
			"assets/release-artifacts.json": "{}",
			"assets/a.exe": "exe",
		},
	});

test("the upload step puts each planned file as one put-object under the tag, in plan order with SHA256SUMS last, with its content type and an immutable cache header", () => {
	const r = uploadRun([
		"a.exe",
		"install.sh",
		"release-artifacts.json",
		"SHA256SUMS",
	]);
	const put = (name, type) =>
		`s3api put-object --bucket bucket --key v0.5.7/${name} --body assets/${name} --cache-control public, max-age=31536000, immutable --content-type ${type} --endpoint-url https://r2.example`;
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(r.calls, [
		put("a.exe", "application/octet-stream"),
		put("install.sh", "text/plain"),
		put("release-artifacts.json", "application/json"),
		put("SHA256SUMS", "text/plain"),
	]);
});

test("the upload step with an empty plan uploads nothing", () => {
	const r = uploadRun([]);
	assert.deepEqual([r.status, r.calls], [0, []]);
});

const verifyRun = (served) =>
	run("The mirror serves the same bytes", {
		env: { TAG: "v0.5.7" },
		files: {
			"tmp/uploads.txt": "a.tar.gz\nSHA256SUMS\n",
			"assets/SHA256SUMS": `${sumsLine("a.tar.gz", sha(A))}\n`,
		},
		served,
	});

test("the verify step reads SHA256SUMS and each uploaded file back from the mirror and passes when the bytes match", () => {
	const r = verifyRun({
		"v0.5.7/SHA256SUMS": `${sumsLine("a.tar.gz", sha(A))}\n`,
		"v0.5.7/a.tar.gz": A,
	});
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(r.calls, [
		"curl -fsSL https://downloads.prismalens.io/v0.5.7/SHA256SUMS",
		"curl -fsSL https://downloads.prismalens.io/v0.5.7/a.tar.gz -o " +
			`${posix(join(r.dir, "tmp"))}/served`,
	]);
});

test("the verify step fails when the mirror serves different bytes for a file, or a different SHA256SUMS, or 404s", () => {
	const sums = `${sumsLine("a.tar.gz", sha(A))}\n`;
	assert.deepEqual(
		[
			verifyRun({ "v0.5.7/SHA256SUMS": sums, "v0.5.7/a.tar.gz": "other" })
				.status,
			verifyRun({
				"v0.5.7/SHA256SUMS": `${sumsLine("a.tar.gz", "0".repeat(64))}\n`,
				"v0.5.7/a.tar.gz": A,
			}).status,
			verifyRun({ "v0.5.7/SHA256SUMS": sums }).status,
		],
		[1, 1, 22],
	);
});

const ceilingRun = (total, ceiling) =>
	run("The bucket stays under its ceiling", {
		env: { CEILING_BYTES: String(ceiling) },
		listing: `${row("v0.5.7/a", 10)}\n\nTotal Objects: 1\n   Total Size: ${total}`,
	});

test("the ceiling step passes at the ceiling and fails one byte over, naming the bytes", () => {
	const at = ceilingRun(5000, 5000);
	const over = ceilingRun(5001, 5000);
	assert.deepEqual(
		[at.status, at.stdout, over.status, over.stdout],
		[
			0,
			"Bucket holds 5000 bytes (ceiling 5000)\n",
			1,
			"Bucket holds 5001 bytes (ceiling 5000)\n::error::The mirror holds 5001 bytes, over its 5000 ceiling\n",
		],
	);
});

test("the ceiling step stops when the bucket listing fails, rather than reading it as empty", () => {
	const r = run("The bucket stays under its ceiling", { awsExit: 255 });
	assert.deepEqual([r.status, r.calls.length], [255, 1]);
});
