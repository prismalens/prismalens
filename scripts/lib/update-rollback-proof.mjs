#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Install and restart under `pl service`, on real systemd or launchd. The first update works. The
// second migrates the database and fails before it commits to the home, so the handoff must outlive
// the service it stops, put the database and the previous version back, and leave the service
// running it.
//   node scripts/lib/update-rollback-proof.mjs <dir-with-app-tarball>
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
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

const MAC = process.platform === "darwin";
const uid = process.getuid?.();
const work = realpathSync(mkdtempSync(join(tmpdir(), "pl-rollback-proof-")));
// systemd would expand the variable in the arguments of the handoff it is given.
const home = join(work, "home-$PL_UNSET");
const mirror = join(work, "mirror");
// launchd loads a plist from any folder, so there a scratch HOME holds the service's files too.
const userHome = MAC ? join(work, "user") : homedir();
const LAUNCHD = `gui/${uid}/io.prismalens.server`;
const updateEnv = {
	PRISMALENS_RELEASE_BASE_URL: `file://${mirror}`,
	PRISMALENS_INSTALLER_SCRIPT: INSTALLER,
};
const env = {
	HOME: userHome,
	PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
	SHELL: "/bin/bash",
	TMPDIR: tmpdir(),
	PRISMALENS_HOME: home,
	PRISMALENS_TELEMETRY: "off",
	...updateEnv,
	...(MAC ? {} : { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }),
};
const run = (file, args) => {
	const r = spawnSync(file, args, { env, encoding: "utf8", timeout: 300_000 });
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const systemctl = (...args) => run("systemctl", ["--user", ...args]);
const show = (prop) =>
	systemctl("show", "-p", prop, "--value", UNIT).out.trim();
const units = () =>
	systemctl(
		"list-units",
		"--all",
		"--plain",
		"--no-legend",
		"prismalens-update-*",
	).out.trim();
const handingOff = () =>
	run("pgrep", ["-u", String(uid), "-f", "update-handoff.js"]).code === 0;
const dropInDir = join(userHome, ".config", "systemd", "user", `${UNIT}.d`);

/** The service's process, or 0. */
function servicePid() {
	if (!MAC) return Number(show("MainPID"));
	return Number(
		/^\s*pid = (\d+)$/m.exec(run("launchctl", ["print", LAUNCHD]).out)?.[1] ??
			0,
	);
}

/** Why this account can't be used, before anything is written. */
function refusal() {
	if (!MAC)
		return disposableUserRefusal({
			env: process.env,
			uid,
			exists: (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })),
			systemctl: (...args) => systemctl(...args),
		});
	if (run("launchctl", ["print", LAUNCHD]).code === 0)
		return `${LAUNCHD} is already loaded`;
	const plist = join(
		userInfo().homedir,
		"Library/LaunchAgents/io.prismalens.server.plist",
	);
	if (existsSync(plist)) return `${plist} already exists`;
}
const installed = [
	join(userHome, ".local", "share", "prismalens"),
	...["pl", "prismalens"].map((name) => join(userHome, ".local", "bin", name)),
];
const bin = installed[1];
const pl = (...args) => run(bin, args);
const refused =
	refusal() ??
	installed
		.filter((path) => existsSync(path))
		.map((path) => `${path} already exists`)[0];
if (refused) {
	rmSync(work, { recursive: true, force: true });
	throw new Error(`[rollback] refusing to run: ${refused}`);
}

/** Has the service see the mirror: a drop-in for systemd, the plist's own environment for launchd. */
function serviceSeesMirror() {
	if (!MAC) {
		mkdirSync(dropInDir, { recursive: true });
		const lines = Object.entries(updateEnv).map(
			([k, v]) => `Environment="${k}=${v}"\n`,
		);
		writeFileSync(
			join(dropInDir, "rollback-proof.conf"),
			`[Service]\n${lines.join("")}`,
		);
		return;
	}
	// `pl service install` loads the plist as soon as it is written, so the load edits it first.
	const shim = join(work, "shim");
	mkdirSync(shim);
	const edits = Object.entries({ HOME: userHome, ...updateEnv }).map(
		([k, v]) =>
			`\tplutil -replace EnvironmentVariables.${k} -string '${v}' "$3" || exit 1\n`,
	);
	writeFileSync(
		join(shim, "launchctl"),
		`#!/bin/sh\nif [ "$1" = bootstrap ]; then\n${edits.join("")}fi\nexec /bin/launchctl "$@"\n`,
		{ mode: 0o755 },
	);
	env.PATH = `${shim}:${env.PATH}`;
}

const dir = resolve(process.argv[2] ?? "");
const tarball = join(
	dir,
	readdirSync(dir).find((f) => /^prismalens-\d.*\.tgz$/.test(f)) ?? "",
);
const version = tarballVersion(tarball);
const [major, minor, patch] = version.split(/[.-]/).map(Number);
const good = `${major}.${minor}.${patch + 1}`;
const bad = `${major}.${minor + 1}.0`;

function release(archive, v) {
	const to = join(mirror, `v${v}`);
	mkdirSync(to, { recursive: true });
	copyFileSync(archive, join(to, archiveFile(v)));
	const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
	writeFileSync(join(to, "SHA256SUMS"), `${sum}  ${archiveFile(v)}\n`);
}

/** This build as `bad`, with one more migration, failing before its commit: past that, an update stays. */
function broken(archive) {
	const retagged = retagArchive(archive, bad, work);
	const root = archiveRoot(bad, ownTarget());
	const tar = (...args) => {
		const r = spawnSync("tar", args, { cwd: work, encoding: "utf8" });
		check(r.status === 0, `tar ${args[0]}: ${r.stderr}`);
	};
	tar("-xzf", basename(retagged));
	const app = join(work, root, "app");
	const migration = join(app, "dist/prisma/sqlite/schema", MIGRATION);
	check(existsSync(dirname(migration)), "the archive has no migrations folder");
	mkdirSync(migration);
	writeFileSync(
		join(migration, "migration.sql"),
		'CREATE TABLE "rollback_proof" ("id" TEXT NOT NULL PRIMARY KEY);\n',
	);
	const main = join(app, "dist/src/bootstrap/main.js");
	const patched = readFileSync(main, "utf8").replace(
		"updated = await activateUpdate(home, version, backupFile);",
		'throw new Error("this release cannot read the database");',
	);
	check(
		patched.includes("this release cannot read the database"),
		"main.js no longer commits an update the same way",
	);
	writeFileSync(main, patched);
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

/** Installs and restarts into `next` from the app, as the owner does; returns the old pid. */
async function update(next) {
	const pid = servicePid();
	// Offering the version from the day-long cache keeps the check off the network.
	mkdirSync(join(home, "cache/update"), { recursive: true });
	writeFileSync(
		join(home, "cache/update/check.json"),
		JSON.stringify({ checkedAt: Date.now(), latest: next }),
	);
	const cookie = await operatorCookie();
	const res = await fetch(`${URL_BASE}/api/settings/update/install`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: URL_BASE, cookie },
		body: JSON.stringify({ version: next }),
	});
	check(
		res.status === 202,
		`installing ${next} answered ${res.status}: ${await res.text()}`,
	);
	return pid;
}

const recorded = (what, cond) =>
	until(what, () => cond(result()), {
		ms: 300_000,
		detail: () => `it recorded ${JSON.stringify(result())}`,
	});

/** The service runs `v` in a new process, `pl` starts it, and the handoff has gone. */
async function settledOn(v, oldPid) {
	await until(`${v} answers`, async () => (await answering()) === v);
	const pid = servicePid();
	check(
		pid > 0 && pid !== oldPid,
		`the service's process is ${pid}, and was ${oldPid}`,
	);
	const wrapper = pl("--version").out.trim();
	check(wrapper === v, `pl --version says ${wrapper}, not ${v}`);
	await until(
		"the handoff has gone",
		() => !handingOff() && (MAC || !units()),
		{ ms: 30_000 },
	);
	return pid;
}

async function main() {
	const archive = buildArchive(tarball);
	release(archive, version);
	release(retagArchive(archive, good, work), good);
	release(broken(archive), bad);
	ok(
		`mirror holds ${version}, ${good}, and a ${bad} that migrates and then fails before its commit`,
	);

	mkdirSync(userHome, { recursive: true });
	const install = run("sh", [
		INSTALLER,
		"--version",
		version,
		"--no-modify-path",
	]);
	check(install.code === 0, `install.sh: ${install.out.slice(-800)}`);
	serviceSeesMirror();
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
	ok(`${version} runs as the service (pid ${servicePid()})`);

	const first = await update(good);
	await recorded("the handoff records success", (r) => r.result === "done");
	check(
		result().from === version && result().to === good,
		`the handoff recorded ${JSON.stringify(result())}`,
	);
	ok(
		`updated: ${good} runs as the service (pid ${await settledOn(good, first)})`,
	);

	database((db) =>
		db
			.prepare(
				"INSERT INTO settings (id, key, value, updatedAt) VALUES ('rollback-proof', 'rollback.proof', 'kept', CURRENT_TIMESTAMP)",
			)
			.run(),
	);
	const second = await update(bad);
	await until(`${bad} migrates the database`, () =>
		tables().includes("rollback_proof"),
	);
	ok(`${bad} started and migrated the database`);
	check(
		handingOff(),
		`the handoff died with the service; it recorded ${JSON.stringify(result())}`,
	);
	ok("the handoff outlived the service it was started from");

	await recorded("the handoff records the restore", (r) =>
		r.reason?.includes("; database restored from"),
	);
	const { result: outcome, from, to, reason } = result();
	check(
		outcome === "failed" && from === good && to === bad,
		`the handoff recorded ${JSON.stringify(result())}`,
	);
	const pid = await settledOn(good, second);
	ok(`recorded: ${result().reason}`);
	check(
		result().reason === reason,
		`the service didn't start cleanly: ${result().reason}`,
	);
	check(
		!tables().includes("rollback_proof"),
		"the failed version's table is still in the database",
	);
	check(setting() === "kept", "a row written before the update is gone");
	ok(
		`${good} runs as the service again (pid ${pid}) on the database from before the update`,
	);
}

let failed = false;
try {
	await main();
} catch (e) {
	failed = true;
	console.error(`[rollback] FAIL ${e?.stack ?? e}`);
	if (MAC) console.error(run("launchctl", ["print", LAUNCHD]).out);
	else {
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
	}
	const log = join(home, "logs", "service.log");
	if (existsSync(log)) console.error(readFileSync(log, "utf8").slice(-3_000));
} finally {
	if (existsSync(bin)) pl("service", "uninstall");
	if (!MAC) {
		rmSync(dropInDir, { recursive: true, force: true });
		systemctl("daemon-reload");
	}
	for (const path of installed) rmSync(path, { recursive: true, force: true });
	if (failed) console.error(`[rollback] kept ${work}`);
	else rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
