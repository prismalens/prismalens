#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The survival fixture (plan-v5 §3.7, #1468): a candidate's installers plus a synthetic seed home,
// kept on a `survival-fixture-<version>` release that nightly prune never matches, so later
// survival rows can seed from the exact producer. A seed is made by that producer in a harness run
// root, never copied from a real home, and holds only the writer inventory's allowlist.
//   node scripts/survival-fixture.mjs seed --producer <cli archive> --version <v> --out <dir>
//   node scripts/survival-fixture.mjs check --seed <dir>
//   node scripts/survival-fixture.mjs publish --seed <dir> --assets <dir> --version <v> [--dry-run]
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, matchesGlob, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(new URL(".", import.meta.url));
export const INVENTORY = join(here, "survival", "writer-inventory.json");
const MARKER = "synthetic.json";

export const fixtureTag = (version) => `survival-fixture-${version}`;
export const seedName = (version) => `survival-seed-${version}.tar.gz`;

export function matchesAllow(rel, allow) {
	return allow.some((glob) => matchesGlob(rel, glob));
}

/** The real path of `p`, or of its nearest existing ancestor joined with the rest. */
function canonical(p) {
	const abs = resolve(p);
	if (existsSync(abs)) return realpathSync(abs);
	const parent = dirname(abs);
	return parent === abs ? abs : join(canonical(parent), relative(parent, abs));
}

const inside = (child, parent) => {
	const r = relative(canonical(parent), canonical(child));
	return r === "" || (!r.startsWith("..") && !r.startsWith(sep) && r !== "..");
};

function walk(dir, base = dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const full = join(dir, e.name);
		const rel = relative(base, full).split(sep).join("/");
		if (e.isDirectory()) return walk(full, base);
		if (e.isFile()) return [rel];
		throw new Error(
			`${rel} is a link or special file; a seed holds plain files only`,
		);
	});
}

/** Refuses anything but a harness seed of allowlisted files; returns its producer and files. */
export function checkSeed({ dir, home, defaultHome, inventory }) {
	const marker = join(dir, MARKER);
	if (!existsSync(marker))
		throw new Error(`${dir} has no synthetic.json, so it isn't a harness seed`);
	let m;
	try {
		m = JSON.parse(readFileSync(marker, "utf8"));
	} catch {
		m = null;
	}
	if (
		m?.schema !== 1 ||
		typeof m.producer?.version !== "string" ||
		!m.producer.version ||
		!/^[0-9a-f]{64}$/.test(m.producer?.sha256 ?? "")
	)
		throw new Error(
			`${marker} isn't a harness marker (schema 1 with producer.version and producer.sha256)`,
		);
	for (const real of [home, defaultHome].filter(Boolean))
		if (inside(dir, real))
			throw new Error(
				`${dir} is inside ${real}; a seed is made in a harness run root, never a real home`,
			);
	const files = walk(dir).sort();
	const outside = files.filter((f) => !matchesAllow(f, inventory.allow));
	if (outside.length)
		throw new Error(
			`${dir} holds files outside the writer inventory's allowlist: ${outside.join(", ")}`,
		);
	return { producer: m.producer, files };
}

const sha256 = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");

function freePort() {
	return new Promise((ok, fail) => {
		const s = createServer();
		s.once("error", fail);
		s.listen(0, "127.0.0.1", () => {
			const { port } = s.address();
			s.close(() => ok(port));
		});
	});
}

async function ready(port, child, ms = 120_000) {
	const until = Date.now() + ms;
	while (Date.now() < until && child.exitCode === null) {
		try {
			const r = await fetch(`http://127.0.0.1:${port}/health/ready`, {
				signal: AbortSignal.timeout(2_000),
			});
			if (r.status === 200) return true;
		} catch {}
		await new Promise((r) => setTimeout(r, 500));
	}
	return false;
}

/**
 * Runs tar in `cwd` with the archive path relative to it: Git Bash's GNU tar reads
 * `C:\...` as a remote host, and Windows' bsdtar has no --force-local.
 */
function runTar([mode, archive, ...members], cwd) {
	const rel = relative(cwd, archive).split(sep).join("/");
	return spawnSync("tar", [mode, rel, ...members], { cwd, stdio: "inherit" });
}

/** What the CLI's bin/pl shim runs: `<top>/node/...` on `<top>/app/dist/bin/prismalens.js`. */
function archiveEntry(dir) {
	const tops = readdirSync(dir, { withFileTypes: true })
		.filter((e) => e.isDirectory())
		.map((e) => join(dir, e.name))
		.filter((top) =>
			existsSync(join(top, "app", "dist", "bin", "prismalens.js")),
		);
	if (tops.length !== 1)
		throw new Error(
			`the producer archive holds ${tops.length} app/dist/bin/prismalens.js, not one`,
		);
	const node = ["bin/node", "node.exe", "bin/node.exe", "node"]
		.map((rel) => join(tops[0], "node", rel))
		.find((f) => existsSync(f));
	if (!node) throw new Error("the producer archive holds no node/ runtime");
	return { node, script: join(tops[0], "app", "dist", "bin", "prismalens.js") };
}

/** The launcher stop message (LAUNCHER_STOP_MESSAGE, #819): Windows has no catchable SIGTERM. */
const STOP_MESSAGE = "prismalens:stop";
const STOP_MS = 60_000;

async function approveConnector(node, script, home, port, env) {
	const pair = spawnSync(node, [script, "pair", "--operator", "--home", home], {
		env,
		encoding: "utf8",
		timeout: 30_000,
	});
	const token = pair.stdout?.match(/\/pair#([^\s#]+)/)?.[1];
	if (pair.status !== 0 || !token) throw new Error("producer pairing failed");
	const origin = `http://127.0.0.1:${port}`;
	const headers = { origin, "content-type": "application/json" };
	const redeemed = await fetch(`${origin}/api/pairing/redeem`, {
		method: "POST",
		headers,
		body: JSON.stringify({ token, name: "Survival fixture" }),
		signal: AbortSignal.timeout(15_000),
	});
	const cookie = redeemed.headers
		.getSetCookie()
		.find((entry) => entry.startsWith("prismalens.device."))
		?.split(";")[0];
	if (!redeemed.ok || !cookie)
		throw new Error(`producer redeem returned ${redeemed.status}`);
	const approved = await fetch(
		`${origin}/api/settings/agents/shared-set/servers`,
		{
			method: "PUT",
			headers: { ...headers, cookie },
			body: JSON.stringify({
				name: "survival",
				def: {
					type: "stdio",
					// Bind the small CLI entry. The bundled runtime exceeds the connector hash limit.
					command: script,
					args: ["--version"],
					env: ["SEED_VALUE"],
				},
				values: { SEED_VALUE: "synthetic" },
				recipients: ["codex"],
				from: null,
			}),
			signal: AbortSignal.timeout(30_000),
		},
	);
	if (!approved.ok)
		throw new Error(`producer connector approval returned ${approved.status}`);
}

/**
 * Unpacks the producer archive, boots its own runtime on a scratch home in the run root, stops it,
 * and copies only the inventory's allowlist into a fresh `out` with the marker naming that archive.
 */
async function seed({ producer, version, out }) {
	const root = process.env.PRISMALENS_TEST_ROOT;
	if (!root || !inside(out, root))
		throw new Error(
			`--out must be inside PRISMALENS_TEST_ROOT (${root ?? "unset"}); run this under scripts/run-root.mjs`,
		);
	mkdirSync(dirname(out), { recursive: true });
	// A fresh seed only: an existing folder may hold another run's writes.
	mkdirSync(out);
	const producerSha256 = sha256(producer);
	const work = mkdtempSync(join(root, "survival-producer-"));
	const unpacked = join(work, "cli");
	mkdirSync(unpacked);
	const tar = runTar(["-xf", producer], unpacked);
	if (tar.status !== 0)
		throw new Error(`unpacking ${producer}: tar exited ${tar.status}`);
	const { node, script } = archiveEntry(unpacked);
	const home = join(work, "home");
	const port = await freePort();
	// A public synthetic key lets a later harness reopen this seed without shipping secrets.
	const env = {
		...process.env,
		PRISMALENS_ENCRYPTION_KEY: producerSha256,
		PRISMALENS_INSTALL: "standalone",
		PRISMALENS_TELEMETRY: "off",
		PRISMALENS_UPDATE_CHECK: "off",
		PRISMALENS_LOG_FILE_LOCATION: join(work, "logs"),
	};
	// The archive's own node, not its pl shim: a shell in between would be what we stop.
	const child = spawn(
		node,
		[script, "up", "--home", home, "--port", String(port), "--no-open"],
		{
			env,
			stdio: ["ignore", "inherit", "inherit", "ipc"],
		},
	);
	const exited = new Promise((ok, fail) => {
		child.once("exit", ok);
		child.once("error", fail);
	});
	const ok = await Promise.race([ready(port, child), exited.then(() => false)]);
	const stop = async () => {
		if (child.exitCode === null && child.signalCode === null) {
			child.send(STOP_MESSAGE);
			const stopped = await Promise.race([
				exited.then(() => true),
				new Promise((r) => setTimeout(r, STOP_MS, false).unref()),
			]);
			if (!stopped) {
				child.kill("SIGKILL");
				await exited;
				throw new Error(`the producer didn't stop within ${STOP_MS} ms`);
			}
		}
	};
	try {
		if (ok) await approveConnector(node, script, home, port, env);
	} finally {
		await stop();
	}
	if (!ok)
		throw new Error(`the producer's up didn't answer /health/ready on ${port}`);
	// A clean shutdown checkpoints SQLite; a WAL left behind holds commits the db lacks.
	const wal = join(home, "data", "prismalens.db-wal");
	if (existsSync(wal) && statSync(wal).size > 0)
		throw new Error(
			"the producer left data/prismalens.db-wal; its database isn't complete",
		);
	// Secrets, logs and anything else the producer wrote stay behind in the scratch home.
	const { allow } = JSON.parse(readFileSync(INVENTORY, "utf8"));
	for (const rel of walk(home).filter((f) => matchesAllow(f, allow))) {
		mkdirSync(dirname(join(out, rel)), { recursive: true });
		copyFileSync(join(home, rel), join(out, rel));
	}
	writeFileSync(
		join(out, MARKER),
		`${JSON.stringify({ schema: 1, producer: { version, sha256: producerSha256 } }, null, "\t")}\n`,
	);
}

function check(dir) {
	return checkSeed({
		dir: resolve(dir),
		home: homedir(),
		defaultHome: join(homedir(), ".prismalens"),
		inventory: JSON.parse(readFileSync(INVENTORY, "utf8")),
	});
}

/** Packs the checked seed beside the exact installers, writes SHA256SUMS, and creates the fixture release. */
function publish({ seed: dir, assets, version, dryRun }) {
	const { files, producer } = check(dir);
	if (producer.version !== version)
		throw new Error(
			`the seed was written by ${producer.version}, not ${version}; publish it under its producer's version`,
		);
	// The producer's own archive ships beside the seed, byte for byte.
	const producerAsset = readdirSync(assets).find(
		(n) => n !== "SHA256SUMS" && sha256(join(assets, n)) === producer.sha256,
	);
	if (!producerAsset)
		throw new Error(
			`no file in ${assets} has the seed's producer digest ${producer.sha256}`,
		);
	const tarball = join(assets, seedName(version));
	const tar = runTar(["-czf", tarball, ...files], dir);
	if (tar.status !== 0) throw new Error(`tar exited ${tar.status}`);
	const names = readdirSync(assets)
		.filter((n) => n !== "SHA256SUMS")
		.sort();
	writeFileSync(
		join(assets, "SHA256SUMS"),
		names.map((n) => `${sha256(join(assets, n))}  ${n}\n`).join(""),
	);
	const args = [
		"release",
		"create",
		fixtureTag(version),
		"--prerelease",
		"--title",
		`Survival fixture ${version}`,
		"--notes",
		`The ${version} installers and a synthetic seed home its exact bytes wrote (plan-v5 §3.7).`,
		...[...names, "SHA256SUMS"].map((n) => join(assets, n)),
	];
	if (dryRun) return console.log(`gh ${args.join(" ")}`);
	const gh = spawnSync("gh", args, { stdio: "inherit" });
	if (gh.status !== 0) throw new Error(`gh release create exited ${gh.status}`);
}

async function main([command, ...argv]) {
	const { values: a } = parseArgs({
		args: argv,
		options: {
			seed: { type: "string" },
			assets: { type: "string" },
			version: { type: "string" },
			producer: { type: "string" },
			out: { type: "string" },
			"dry-run": { type: "boolean", default: false },
		},
	});
	if (command === "check") return console.log(check(a.seed).files.join("\n"));
	if (command === "seed")
		return seed({
			producer: resolve(a.producer),
			version: a.version,
			out: resolve(a.out),
		});
	if (command === "publish")
		return publish({
			seed: a.seed,
			assets: resolve(a.assets),
			version: a.version,
			dryRun: a["dry-run"],
		});
	throw new Error("usage: survival-fixture.mjs seed|check|publish ...");
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
	main(process.argv.slice(2)).catch((e) => {
		console.error(`survival-fixture: ${e.message}`);
		process.exit(1);
	});
