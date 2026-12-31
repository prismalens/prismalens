import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

function archiveFixture(
	args,
	record,
	empty = false,
	exits = false,
	wal = false,
	sqlite = false,
) {
	const source = join(args.root, "archive-source");
	const archive = join(args.root, "producer.tar");
	mkdirSync(source);
	if (!empty) {
		const top = join(source, "prismalens-0.6.0-test");
		const bin = join(top, "app", "dist", "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(top, "app", "package.json"), '{"type":"module"}');
		writeFileSync(
			join(bin, "prismalens.js"),
			`import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const argv = process.argv.slice(1);
const args = argv.slice(1);
const home = args[args.indexOf("--home") + 1];
if (args[0] === "pair") {
 if (args.join("\\n") !== ["pair", "--operator", "--home", JSON.parse(fs.readFileSync(${JSON.stringify(record)})).argv[3]].join("\\n")) process.exit(2);
 console.log("Open: http://127.0.0.1:1/pair#synthetic-token");
 process.exit(0);
}
const requests = [];
let row = null;
const save = (stopped) => fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv, stopped, requests, key: process.env.PRISMALENS_ENCRYPTION_KEY, install: process.env.PRISMALENS_INSTALL, log: process.env.PRISMALENS_LOG_FILE_LOCATION }));
save(null);
for (const name of ["home.json", "config/app.json", "data/prismalens.db", "secrets/encryption.key", "auth.secret", "logs/x.log"]) {
 const file = path.join(home, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "fixture:" + name);
}
if (${wal}) fs.writeFileSync(path.join(home, "data/prismalens.db-wal"), "pending");
const seal = (value) => {
 const iv = crypto.randomBytes(12);
 const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(process.env.PRISMALENS_ENCRYPTION_KEY, "hex"), iv);
 const sealed = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
 return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64");
};
const server = http.createServer((req, res) => {
 let text = "";
 req.on("data", (chunk) => { text += chunk; });
 req.on("end", () => {
  const reply = (status, headers = {}, body = "{}") => { res.writeHead(status, headers); res.end(body); };
  if (req.url === "/health/ready") return reply(200);
  const sameOrigin = req.headers.origin === "http://" + req.headers.host;
  if (req.method === "POST" && req.url === "/api/pairing/redeem") {
   if (!sameOrigin || JSON.parse(text).token !== "synthetic-token") return reply(401);
   requests.push("redeem");
   return reply(200, { "set-cookie": "prismalens.device.synthetic=cookie; Path=/; HttpOnly" }, JSON.stringify({ deviceKey: "synthetic-key" }));
  }
  if (req.method === "PUT" && req.url === "/api/settings/agents/shared-set/servers") {
   if (!sameOrigin || req.headers.cookie !== "prismalens.device.synthetic=cookie" || req.headers["x-prismalens-device-key"] !== "synthetic-key") return reply(401);
   const body = JSON.parse(text);
   requests.push(body);
   row = seal([{ ...body, files: [], hash: "synthetic-hash", valuesFor: "synthetic-hash" }]);
   return reply(200);
  }
  reply(404);
 });
});
server.listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1");
process.on("message", (message) => { if (message === "prismalens:stop") { setTimeout(() => { for (const name of ["home.json", "config/app.json", "data/prismalens.db"]) fs.writeFileSync(path.join(home, name), "final:" + name); if (${sqlite} && row) { const file = path.join(home, "data/prismalens.db"); fs.rmSync(file); const db = new DatabaseSync(file); db.exec("create table settings (key text primary key, value text)"); db.prepare("insert into settings values (?, ?)").run("AGENT_SHARED_SERVERS", row); db.close(); } save("message"); server.close(() => process.exit(0)); }, 500); } });
process.on("SIGTERM", () => { save("SIGTERM"); server.close(() => process.exit(0)); });
`,
		);
		if (exits) writeFileSync(join(bin, "prismalens.js"), "process.exit(3);\n");
		const runtime = join(
			top,
			"node",
			process.platform === "win32" ? "node.exe" : "bin/node",
		);
		mkdirSync(dirname(runtime), { recursive: true });
		if (process.platform === "win32") copyFileSync(process.execPath, runtime);
		else
			writeFileSync(
				runtime,
				`#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
				{ mode: 0o755 },
			);
	} else writeFileSync(join(source, "empty"), "empty");
	const tar = spawnSync("tar", ["-cf", "../producer.tar", "."], {
		cwd: source,
		encoding: "utf8",
	});
	assert.equal(tar.status, 0, tar.stderr);
	return archive;
}

function runSeed(root, archive, out, timeout = 60000) {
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
			timeout,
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
	assert.equal(
		result.stderr.trim(),
		"survival-fixture: the producer archive holds 0 app/dist/bin/prismalens.js, not one",
	);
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
	const result = runSeed(root, archive, out, 15000);
	assert.equal(result.signal, null);
	assert.equal(result.status, 1);
	assert.match(
		result.stderr.trim(),
		/^survival-fixture: the producer's up didn't answer \/health\/ready on [0-9]+$/,
	);
	assert.equal(existsSync(join(out, "synthetic.json")), false);
});

test("seed runs the archived producer and copies only allowlisted files", (t) => {
	const args = fixture(t);
	const root = join(args.root, "run with space");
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
	assert.match(
		recorded.argv[0],
		/[\\/]app[\\/]dist[\\/]bin[\\/]prismalens\.js$/,
	);
	assert.deepEqual(recorded.argv.slice(1, 4), [
		"up",
		"--home",
		join(producerDir, "home"),
	]);
	assert.notEqual(recorded.argv[3], out);
	assert.equal(relative(root, recorded.argv[3]).startsWith(`..${sep}`), false);
	assert.equal(recorded.argv[4], "--port");
	assert.match(recorded.argv[5], /^[0-9]+$/);
	assert.deepEqual(recorded.argv.slice(6), ["--no-open"]);
	assert.equal(recorded.install, "standalone");
	assert.equal(recorded.stopped, "message");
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
		readFileSync(join(out, "config/app.json")),
		Buffer.from("final:config/app.json"),
	);
	assert.deepEqual(
		readFileSync(join(out, "data/prismalens.db")),
		Buffer.from("final:data/prismalens.db"),
	);
	assert.deepEqual(
		readFileSync(join(out, "home.json")),
		Buffer.from("final:home.json"),
	);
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

test("seed rejects a non-empty database WAL without writing a marker", (t) => {
	const args = fixture(t);
	const root = join(args.root, "run");
	mkdirSync(root);
	const out = join(root, "out");
	const archive = archiveFixture(
		args,
		join(args.root, "record"),
		false,
		false,
		true,
	);
	const result = runSeed(root, archive, out);
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr.trim(),
		"survival-fixture: the producer left data/prismalens.db-wal; its database isn't complete",
	);
	assert.equal(existsSync(join(out, "synthetic.json")), false);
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

// The script tests run unbuilt in CI, so the real schema loads from source.
async function realStorage() {
	const source = (path) => new URL(`../${path}`, import.meta.url).href;
	const redirects = {
		"../lazy-schema.js": source("packages/wire/src/config/lazy-schema.ts"),
		"./tool-server-live.js": source(
			"packages/wire/src/schemas/tool-server-live.ts",
		),
		"./tool-server-values.js": source(
			"packages/wire/src/schemas/tool-server-values.ts",
		),
	};
	const hooks = registerHooks({
		resolve: (specifier, context, next) =>
			Object.hasOwn(redirects, specifier)
				? { url: redirects[specifier], shortCircuit: true }
				: next(specifier, context),
	});
	try {
		const { TokenVault } = await import(
			source("apps/runtime/src/integrations/engine/token-vault.ts")
		);
		const { SharedMcpServerStoredSchema } = await import(
			source("packages/wire/src/schemas/agent-setup.ts")
		);
		return { TokenVault, SharedMcpServerStoredSchema };
	} finally {
		hooks.deregister();
	}
}

test("seed stores a shared server whose row decrypts under the producer digest and parses after an archive round trip with no key files", async (t) => {
	const args = fixture(t);
	const root = join(args.root, "run");
	mkdirSync(root);
	const out = join(root, "out");
	const record = join(args.root, "pl-record.json");
	const archive = archiveFixture(args, record, false, false, false, true);
	const result = runSeed(root, archive, out);
	assert.equal(result.status, 0, result.stderr);
	const digest = createHash("sha256")
		.update(readFileSync(archive))
		.digest("hex");
	const recorded = JSON.parse(readFileSync(record, "utf8"));
	assert.equal(recorded.key, digest);
	const server = {
		name: "survival",
		def: {
			type: "stdio",
			command: recorded.argv[0],
			args: ["--version"],
			env: ["SEED_VALUE"],
		},
		values: { SEED_VALUE: "synthetic" },
		recipients: ["codex"],
		from: null,
	};
	assert.deepEqual(recorded.requests, ["redeem", server]);

	const packed = spawnSync("tar", ["-czf", "../../seed.tar.gz", "."], {
		cwd: out,
		encoding: "utf8",
	});
	assert.equal(packed.status, 0, packed.stderr);
	const restored = join(args.root, "restored");
	mkdirSync(restored);
	const unpacked = spawnSync("tar", ["-xzf", "../seed.tar.gz"], {
		cwd: restored,
		encoding: "utf8",
	});
	assert.equal(unpacked.status, 0, unpacked.stderr);
	assert.deepEqual(
		["secrets", "auth.secret"].filter((name) =>
			existsSync(join(restored, name)),
		),
		[],
	);
	const marked = JSON.parse(
		readFileSync(join(restored, "synthetic.json"), "utf8"),
	);
	const db = new DatabaseSync(join(restored, "data/prismalens.db"), {
		readOnly: true,
	});
	let row;
	try {
		row = db
			.prepare("select value from settings where key = ?")
			.get("AGENT_SHARED_SERVERS");
	} finally {
		db.close();
	}
	assert.equal(row.value.includes("synthetic"), false);
	const { TokenVault, SharedMcpServerStoredSchema } = await realStorage();
	const stored = TokenVault.fromHex(marked.producer.sha256).decryptJSON(
		Buffer.from(row.value, "base64"),
	);
	assert.equal(stored.length, 1);
	assert.deepEqual(SharedMcpServerStoredSchema.parse(stored[0]), {
		...server,
		files: [],
		hash: "synthetic-hash",
		valuesFor: "synthetic-hash",
	});
});
