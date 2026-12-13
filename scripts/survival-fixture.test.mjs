import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";

const version = "0.6.0-nightly.20261213.1";
const producer = { version, sha256: "a".repeat(64) };
const inventory = {
	schema: 1,
	allow: ["synthetic.json", "home.json", "config/**"],
};

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "survival-fixture-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, "seed");
	mkdirSync(dir);
	return {
		root,
		dir,
		home: join(root, "home"),
		defaultHome: join(root, "default-home"),
		inventory,
	};
}

function write(dir, name, content = "") {
	const path = join(dir, name);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function marker(dir, value = { schema: 1, producer }) {
	write(dir, "synthetic.json", JSON.stringify(value));
}

const load = () => import("./survival-fixture.mjs");

test("checkSeed rejects a junction inside the seed", async (t) => {
	const args = fixture(t);
	marker(args.dir);
	mkdirSync(args.home);
	symlinkSync(args.home, join(args.dir, "link"), "junction");
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: "link is a link or special file; a seed holds plain files only",
	});
});

test("checkSeed rejects a junction pointing inside the operator home", async (t) => {
	const args = fixture(t);
	mkdirSync(args.home);
	const target = join(args.home, "seed");
	mkdirSync(target);
	marker(target);
	rmSync(args.dir, { recursive: true });
	symlinkSync(target, args.dir, "junction");
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${args.dir} is inside ${args.home}; a seed is made in a harness run root, never a real home`,
	});
});

function archiveFixture(args, record, empty = false, exits = false) {
	const source = join(args.root, "archive-source");
	const archive = join(args.root, "producer.tar.gz");
	mkdirSync(source);
	if (!empty) {
		const bin = join(source, "prismalens-0.6.0-test", "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(
			join(bin, "pl"),
			`#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args, log: process.env.PRISMALENS_LOG_FILE_LOCATION }));
const home = args[args.indexOf("--home") + 1];
for (const name of ["home.json", "config/app.json", "data/prismalens.db", "secrets/encryption.key", "auth.secret", "webhook.secret", "logs/x.log"]) {
 const file = path.join(home, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "fixture");
}
const server = http.createServer((req, res) => { res.statusCode = req.url === "/health/ready" ? 200 : 404; res.end(); });
server.listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
			{ mode: 0o755 },
		);
		if (exits)
			writeFileSync(
				join(bin, "pl"),
				`#!${process.execPath}
process.exit(3);
`,
				{ mode: 0o755 },
			);
		writeFileSync(
			join(bin, "pl.cmd"),
			`@echo off\r\n"${process.execPath}" "%~dp0pl" %*\r\n`,
		);
	} else writeFileSync(join(source, "empty"), "empty");
	const tar = spawnSync("tar", ["-czf", "../producer.tar.gz", "."], {
		cwd: source,
		encoding: "utf8",
	});
	assert.equal(tar.status, 0, tar.stderr);
	return archive;
}

function runSeed(root, archive, out) {
	return spawnSync(
		process.execPath,
		[
			"scripts/survival-fixture.mjs",
			"seed",
			"--producer",
			archive,
			"--version",
			"0.6.0",
			"--out",
			out,
		],
		{
			encoding: "utf8",
			env: { ...process.env, PRISMALENS_TEST_ROOT: root },
			timeout: 15000,
		},
	);
}

function producerDirs(root) {
	return readdirSync(root).filter((name) =>
		name.startsWith("survival-producer-"),
	);
}

test("seed refuses an existing output before unpacking or starting the producer", (t) => {
	const args = fixture(t);
	const started = join(args.root, "started");
	const archive = archiveFixture(args, started);
	const result = runSeed(args.root, archive, args.dir);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /EEXIST/);
	assert.equal(existsSync(started), false);
	assert.deepEqual(producerDirs(args.root), []);
});

test("seed rejects an archive without a producer executable", (t) => {
	const args = fixture(t);
	const archive = archiveFixture(args, join(args.root, "started"), true);
	const result = runSeed(args.root, archive, join(args.root, "out"));
	assert.equal(result.status, 1);
	assert.match(result.stderr, /the producer archive holds 0 bin\//);
});

test("publish rejects a seed from a different producer version", (t) => {
	const args = fixture(t);
	marker(args.dir, {
		schema: 1,
		producer: { version: "0.6.0-nightly.1.1", sha256: "a".repeat(64) },
	});
	const assets = join(args.root, "assets");
	mkdirSync(assets);
	const result = spawnSync(
		process.execPath,
		[
			"scripts/survival-fixture.mjs",
			"publish",
			"--seed",
			args.dir,
			"--assets",
			assets,
			"--version",
			"0.6.0-nightly.2.2",
			"--dry-run",
		],
		{
			encoding: "utf8",
			timeout: 5000,
			env: { ...process.env, HOME: args.home, USERPROFILE: args.home },
		},
	);
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/the seed was written by 0\.6\.0-nightly\.1\.1, not 0\.6\.0-nightly\.2\.2/,
	);
});

test("matchesAllow matches config/** and rejects an unlisted secret", async () => {
	const { matchesAllow } = await load();
	assert.equal(matchesAllow("config/channel.json", ["config/**"]), true);
	assert.equal(
		matchesAllow("secrets/token", ["home.json", "config/**"]),
		false,
	);
});

test("checkSeed rejects a missing marker", async (t) => {
	const args = fixture(t);
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${args.dir} has no synthetic.json, so it isn't a harness seed`,
	});
});

test("checkSeed rejects marker schema 2", async (t) => {
	const args = fixture(t);
	marker(args.dir, { schema: 2, producer });
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${join(args.dir, "synthetic.json")} isn't a harness marker (schema 1 with producer.version and producer.sha256)`,
	});
});

test("checkSeed rejects an uppercase sha256", async (t) => {
	const args = fixture(t);
	marker(args.dir, {
		schema: 1,
		producer: { version, sha256: "A".repeat(64) },
	});
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${join(args.dir, "synthetic.json")} isn't a harness marker (schema 1 with producer.version and producer.sha256)`,
	});
});

test("checkSeed rejects the operator home itself", async (t) => {
	const args = fixture(t);
	marker(args.dir);
	args.home = args.dir;
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${args.dir} is inside ${args.home}; a seed is made in a harness run root, never a real home`,
	});
});

test("checkSeed rejects a seed nested in the default home", async (t) => {
	const args = fixture(t);
	args.defaultHome = args.root;
	marker(args.dir);
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${args.dir} is inside ${args.defaultHome}; a seed is made in a harness run root, never a real home`,
	});
});

test("checkSeed reports disallowed files in sorted order", async (t) => {
	const args = fixture(t);
	marker(args.dir);
	write(args.dir, "home.json");
	write(args.dir, "config/channel.json");
	write(args.dir, "secrets/token");
	write(args.dir, "agents/x.json");
	const { checkSeed } = await load();
	assert.throws(() => checkSeed(args), {
		message: `${args.dir} holds files outside the writer inventory's allowlist: agents/x.json, secrets/token`,
	});
});

test("checkSeed returns the producer and sorted files for a valid seed", async (t) => {
	const args = fixture(t);
	marker(args.dir);
	write(args.dir, "home.json");
	write(args.dir, "config/channel.json");
	const { checkSeed } = await load();
	assert.deepEqual(checkSeed(args), {
		producer,
		files: ["config/channel.json", "home.json", "synthetic.json"],
	});
});

test("fixtureTag names the fixture outside the nightly prune pattern", async () => {
	const { fixtureTag } = await load();
	const tag = fixtureTag(version);
	assert.equal(tag, "survival-fixture-0.6.0-nightly.20261213.1");
	assert.equal(/^v(\d+\.\d+\.\d+-nightly\.\d+\.\d+)$/.test(tag), false);
});

test("seedName names the compressed seed", async () => {
	const { seedName } = await load();
	assert.equal(
		seedName(version),
		"survival-seed-0.6.0-nightly.20261213.1.tar.gz",
	);
});

test("seed refuses a junction escape before creating output or unpacking the producer", (t) => {
	const args = fixture(t);
	const root = join(args.root, "run");
	const outside = join(args.root, "outside");
	const started = join(args.root, "started");
	const archive = archiveFixture(args, started);
	mkdirSync(root);
	mkdirSync(outside);
	symlinkSync(outside, join(root, "link"), "junction");
	const result = runSeed(root, archive, join(root, "link", "new-seed"));
	assert.equal(result.status, 1);
	assert.match(result.stderr, /--out must be inside PRISMALENS_TEST_ROOT/);
	assert.equal(existsSync(join(outside, "new-seed")), false);
	assert.equal(existsSync(started), false);
	assert.deepEqual(producerDirs(root), []);
});

test("seed exits promptly without a marker when the producer exits before readiness", (t) => {
	const args = fixture(t);
	const root = join(args.root, "run");
	mkdirSync(root);
	const out = join(root, "out");
	const archive = archiveFixture(args, join(args.root, "started"), false, true);
	const result = runSeed(root, archive, out);
	assert.equal(result.signal, null);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /up didn't answer \/health\/ready on [0-9]+/);
	assert.equal(existsSync(join(out, "synthetic.json")), false);
});

test("seed runs the archived producer and copies only allowlisted files", (t) => {
	const args = fixture(t);
	const root = join(args.root, "run");
	mkdirSync(root);
	const out = join(root, "out");
	const record = join(args.root, "pl-record.json");
	const archive = archiveFixture(args, record);
	const result = runSeed(root, archive, out);
	assert.equal(result.status, 0, result.stderr);
	const recorded = JSON.parse(readFileSync(record, "utf8"));
	const dirs = producerDirs(root);
	assert.equal(dirs.length, 1);
	const producerDir = join(root, dirs[0]);
	assert.deepEqual(recorded.args.slice(0, 3), [
		"up",
		"--home",
		join(producerDir, "home"),
	]);
	assert.notEqual(recorded.args[2], out);
	assert.equal(relative(out, recorded.args[2]).startsWith(`..${sep}`), true);
	assert.equal(recorded.args[3], "--port");
	assert.match(recorded.args[4], /^[0-9]+$/);
	assert.deepEqual(recorded.args.slice(5), ["--no-open"]);
	assert.equal(recorded.log, join(producerDir, "logs"));
	assert.equal(relative(out, recorded.log).startsWith(`..${sep}`), true);
	const files = (dir, base = dir) =>
		readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
			entry.isDirectory()
				? files(join(dir, entry.name), base)
				: [relative(base, join(dir, entry.name)).split(sep).join("/")],
		);
	assert.deepEqual(files(out).sort(), [
		"config/app.json",
		"data/prismalens.db",
		"home.json",
		"synthetic.json",
	]);
	assert.deepEqual(
		JSON.parse(readFileSync(join(out, "synthetic.json"), "utf8")),
		{
			schema: 1,
			producer: {
				version: "0.6.0",
				sha256: createHash("sha256")
					.update(readFileSync(archive))
					.digest("hex"),
			},
		},
	);
	const check = spawnSync(
		process.execPath,
		["scripts/survival-fixture.mjs", "check", "--seed", out],
		{
			encoding: "utf8",
			timeout: 5000,
			env: { ...process.env, HOME: args.home, USERPROFILE: args.home },
		},
	);
	assert.equal(check.status, 0, check.stderr);
});

test("publish requires an asset matching the seed digest and accepts a match on dry run", (t) => {
	const args = fixture(t);
	const assets = join(args.root, "assets");
	mkdirSync(assets);
	const bytes = "producer bytes";
	const digest = createHash("sha256").update(bytes).digest("hex");
	marker(args.dir, { schema: 1, producer: { version, sha256: digest } });
	const asset = join(assets, "cli.tar.gz");
	writeFileSync(asset, "other bytes");
	const publish = () =>
		spawnSync(
			process.execPath,
			[
				"scripts/survival-fixture.mjs",
				"publish",
				"--seed",
				args.dir,
				"--assets",
				assets,
				"--version",
				version,
				"--dry-run",
			],
			{
				encoding: "utf8",
				timeout: 5000,
				env: { ...process.env, HOME: args.home, USERPROFILE: args.home },
			},
		);
	const rejected = publish();
	assert.equal(rejected.status, 1);
	assert.equal(
		rejected.stderr.trim(),
		`survival-fixture: no file in ${assets} has the seed's producer digest ${digest}`,
	);
	writeFileSync(asset, bytes);
	const accepted = publish();
	assert.equal(accepted.status, 0, accepted.stderr);
});
