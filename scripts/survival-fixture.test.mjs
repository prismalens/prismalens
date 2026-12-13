import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
