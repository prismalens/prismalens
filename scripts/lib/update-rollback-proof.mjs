#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A failed Install and restart under `pl service` on real systemd: the next version migrates the
// database and then can't serve, so the handoff must outlive the service it stops, put the database
// and the previous version back, and leave the service running it.
//   node scripts/lib/update-rollback-proof.mjs <dir-with-app-tarball>
import { execFile, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { archiveRoot } from "../install/package-manifests.mjs";
import {
	archiveFile,
	buildArchive,
	ownTarget,
	retagArchive,
	tarballVersion,
} from "./launcher-mirror.mjs";
import { disposableUserRefusal, until } from "./service-proof-log.mjs";

const UNIT = "prismalens.service";
const PORT = 3191;
const URL_BASE = `http://127.0.0.1:${PORT}`;
const INSTALLER = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../install/install.sh",
);
const MIGRATION = "29990101000000_rollback_proof";
const ok = (m) => console.log(`[rollback] OK   ${m}`);
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}

const refused = disposableUserRefusal({
	env: process.env,
	uid: process.getuid?.(),
	exists: (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })),
	systemctl: (...args) => {
		const r = spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
		return { code: r.status, out: r.stdout ?? "" };
	},
});
if (refused) throw new Error(`[rollback] refusing to run: ${refused}`);
const installed = [
	join(homedir(), ".local", "share", "prismalens"),
	...["pl", "prismalens"].map((name) => join(homedir(), ".local", "bin", name)),
];
for (const path of installed)
	if (existsSync(path))
		throw new Error(`[rollback] refusing to run: ${path} already exists`);

const dir = resolve(process.argv[2] ?? "");
const tarball = join(
	dir,
	readdirSync(dir).find((f) => /^prismalens-\d.*\.tgz$/.test(f)) ?? "",
);
const version = tarballVersion(tarball);
const next = version.replace(
	/^(\d+)\.(\d+)\..*$/,
	(_, a, b) => `${a}.${+b + 1}.0`,
);
const work = mkdtempSync(join(tmpdir(), "pl-rollback-proof-"));
const home = join(work, "home");
const mirror = join(work, "mirror");
const bin = installed[1];
const dropInDir = join(homedir(), ".config", "systemd", "user", `${UNIT}.d`);

// The service's own files stay in the disposable HOME, where its manager looks.
const env = {
	HOME: homedir(),
	PATH: "/usr/bin:/bin",
	SHELL: "/bin/bash",
	XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
	PRISMALENS_HOME: home,
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_RELEASE_BASE_URL: `file://${mirror}`,
};
const run = (file, args) => {
	const r = spawnSync(file, args, { env, encoding: "utf8", timeout: 300_000 });
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const systemctl = (...args) => run("systemctl", ["--user", ...args]);
const show = (prop) =>
	systemctl("show", "-p", prop, "--value", UNIT).out.trim();
const pl = (...args) => run(bin, args);

function release(archive, v) {
	const to = join(mirror, `v${v}`);
	mkdirSync(to, { recursive: true });
	copyFileSync(archive, join(to, archiveFile(v)));
	const sums = spawnSync("sha256sum", [archiveFile(v)], {
		cwd: to,
		encoding: "utf8",
	});
	writeFileSync(join(to, "SHA256SUMS"), sums.stdout);
}

/** This build as the next version, with one more migration and a server that can't listen. */
function brokenNext(archive) {
	const retagged = retagArchive(archive, next, work);
	const root = archiveRoot(next, ownTarget());
	const tar = (...args) => {
		const r = spawnSync("tar", args, { cwd: work, encoding: "utf8" });
		check(r.status === 0, `tar ${args[0]}: ${r.stderr}`);
	};
	tar("-xzf", basename(retagged));
	const modules = join(work, root, "app", "node_modules", "@prismalens");
	const migration = join(
		modules,
		"database/dist/prisma/sqlite/schema",
		MIGRATION,
	);
	check(existsSync(dirname(migration)), "the archive has no migrations folder");
	mkdirSync(migration);
	writeFileSync(
		join(migration, "migration.sql"),
		'CREATE TABLE "rollback_proof" ("id" TEXT NOT NULL PRIMARY KEY);\n',
	);
	const main = join(modules, "api/dist/src/main.js");
	const broken = readFileSync(main, "utf8").replace(
		"await app.listen(port, host);",
		'throw new Error("this release cannot listen");',
	);
	check(
		broken.includes("this release cannot listen"),
		"main.js no longer starts the server the same way",
	);
	writeFileSync(main, broken);
	tar("-czf", basename(retagged), root);
	rmSync(join(work, root), { recursive: true });
	return retagged;
}

async function answering() {
	try {
		const res = await fetch(`${URL_BASE}/api/instance`, {
			signal: AbortSignal.timeout(2_000),
		});
		return res.ok ? (await res.json()).version : null;
	} catch {
		return null;
	}
}

/** The operator's own session: an operator link from `pl pair`, redeemed as a browser does. */
async function operatorCookie() {
	// Awaited, so fetch sees the server close its idle connection meanwhile.
	const paired = await promisify(execFile)(
		bin,
		["pair", "--operator", "--home", home],
		{ env },
	);
	const token = /https?:\/\/\S+?#(\S+)/.exec(
		paired.stdout + paired.stderr,
	)?.[1];
	check(token, "pl pair gave no operator link");
	const res = await fetch(`${URL_BASE}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: URL_BASE },
		body: JSON.stringify({ token, name: "rollback proof" }),
	});
	const cookie = res.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."));
	check(cookie, `pairing answered ${res.status}`);
	return cookie.split(";")[0];
}

function database(read) {
	const db = new DatabaseSync(join(home, "data", "prismalens.db"), {
		timeout: 10_000,
	});
	try {
		return read(db);
	} finally {
		db.close();
	}
}
const tables = () =>
	database((db) =>
		db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
			.all()
			.map((r) => r.name),
	);
const setting = () =>
	database(
		(db) =>
			db
				.prepare("SELECT value FROM settings WHERE key = 'rollback.proof'")
				.get()?.value,
	);
const result = () => {
	try {
		return JSON.parse(
			readFileSync(join(home, "state/update/result.json"), "utf8"),
		);
	} catch {
		return {};
	}
};

async function main() {
	const archive = buildArchive(tarball);
	release(archive, version);
	release(brokenNext(archive), next);
	ok(
		`mirror holds ${version} and a ${next} that migrates and then can't listen`,
	);

	const install = run("sh", [
		INSTALLER,
		"--version",
		version,
		"--no-modify-path",
	]);
	check(install.code === 0, `install.sh: ${install.out.slice(-800)}`);
	mkdirSync(dropInDir, { recursive: true });
	writeFileSync(
		join(dropInDir, "rollback-proof.conf"),
		`[Service]\nEnvironment="PRISMALENS_RELEASE_BASE_URL=file://${mirror}"\nEnvironment="PRISMALENS_INSTALLER_SCRIPT=${INSTALLER}"\n`,
	);
	const service = pl(
		"service",
		"install",
		"--port",
		String(PORT),
		"--home",
		home,
	);
	check(service.code === 0, `pl service install: ${service.out.slice(-800)}`);
	await until(
		`${version} answers`,
		async () => (await answering()) === version,
	);
	const oldPid = show("MainPID");
	ok(`${version} runs under systemd (pid ${oldPid})`);

	// Offering the next version from the day-long cache keeps the check off the network.
	mkdirSync(join(home, "cache/update"), { recursive: true });
	writeFileSync(
		join(home, "cache/update/check.json"),
		JSON.stringify({ checkedAt: Date.now(), latest: next }),
	);
	database((db) =>
		db
			.prepare(
				"INSERT INTO settings (id, key, value, updatedAt) VALUES ('rollback-proof', 'rollback.proof', 'kept', CURRENT_TIMESTAMP)",
			)
			.run(),
	);
	const res = await fetch(`${URL_BASE}/api/settings/update/install`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: URL_BASE,
			cookie: await operatorCookie(),
		},
		body: JSON.stringify({ version: next }),
	});
	check(
		res.status === 202,
		`install answered ${res.status}: ${await res.text()}`,
	);

	await until(`${next} migrates the database`, () =>
		tables().includes("rollback_proof"),
	);
	ok(`${next} started and migrated the database`);
	check(
		run("pgrep", ["-u", String(process.getuid()), "-f", "update-handoff.js"])
			.code === 0,
		`the handoff died with the service; it recorded ${JSON.stringify(result())}`,
	);
	ok("the handoff outlived the service it was started from");

	await until(
		"the handoff records the restore",
		() => result().reason?.includes("; database restored from"),
		{
			ms: 240_000,
			detail: () => `it recorded ${JSON.stringify(result())}`,
		},
	);
	const { result: outcome, from, to, reason } = result();
	check(
		outcome === "failed" && from === version && to === next,
		`the handoff recorded ${JSON.stringify(result())}`,
	);
	ok(`recorded: ${reason}`);
	await until(
		`${version} comes back`,
		async () => (await answering()) === version,
	);
	check(
		show("ActiveState") === "active" && show("MainPID") !== oldPid,
		`the service is ${show("ActiveState")}`,
	);
	check(
		!tables().includes("rollback_proof"),
		"the new version's table is still in the database",
	);
	check(setting() === "kept", "a row written before the update is gone");
	const wrapper = pl("--version").out.trim();
	check(wrapper === version, `pl --version says ${wrapper}`);
	ok(
		`${version} runs under systemd again (pid ${show("MainPID")}) on the database from before the update`,
	);
	await until(
		"the handoff's unit is gone",
		() =>
			!systemctl(
				"list-units",
				"--all",
				"--plain",
				"--no-legend",
				"prismalens-update-*",
			).out.trim(),
		{ ms: 30_000 },
	);
	ok("the handoff left no unit behind");
}

let failed = false;
try {
	await main();
} catch (e) {
	failed = true;
	console.error(`[rollback] FAIL ${e?.stack ?? e}`);
	console.error(systemctl("status", UNIT, "--no-pager").out);
	console.error(
		run("journalctl", [
			"--user",
			"-b",
			"-u",
			"prismalens*",
			"-n",
			"60",
			"--no-pager",
		]).out,
	);
	const log = join(home, "logs", "service.log");
	if (existsSync(log)) console.error(readFileSync(log, "utf8").slice(-3_000));
} finally {
	if (existsSync(bin)) pl("service", "uninstall");
	rmSync(dropInDir, { recursive: true, force: true });
	systemctl("daemon-reload");
	for (const path of installed) rmSync(path, { recursive: true, force: true });
	if (failed) console.error(`[rollback] kept ${work}`);
	else rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
