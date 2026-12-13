import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

test("seed refuses an existing output before starting the producer", (t) => {
	const args = fixture(t);
	const archive = join(args.root, "archive");
	writeFileSync(archive, "archive");
	const result = spawnSync(
		process.execPath,
		[
			"scripts/survival-fixture.mjs",
			"seed",
			"--pl",
			"does-not-exist",
			"--producer",
			archive,
			"--version",
			"0.6.0",
			"--out",
			args.dir,
		],
		{
			encoding: "utf8",
			env: { ...process.env, PRISMALENS_TEST_ROOT: args.root },
			timeout: 5000,
		},
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /EEXIST/);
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
