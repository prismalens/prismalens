// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// No launcher move goes to an older version, and its comparator is the app's (#1239).
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
// A namespace import: a missing export fails its own test, not the whole file.
import { homeRootCases } from "../install/home-roots.mjs";
import {
	HOST,
	installLauncher,
	lastJson,
	launch,
	release,
	workdir,
} from "./fixtures.mjs";
import * as launcher from "./launcher.mjs";

const VECTORS = JSON.parse(
	readFileSync(
		new URL("../install/version-order.json", import.meta.url),
		"utf8",
	),
);
const N3 = "0.5.7-nightly.20261117.3";
const N9 = "0.5.7-nightly.20261117.9";
const N10 = "0.5.7-nightly.20261117.10";
const BOTH = ["20260901000000_init", "20261117000000_threads"];

const sign = (n) => (n === null ? null : n > 0 ? 1 : n < 0 ? -1 : 0);

for (const { a, b, order } of VECTORS)
	test(`the launcher orders ${a} against ${b} as ${order}`, () => {
		assert.equal(sign(launcher.compareVersions(a, b)), order);
		assert.equal(
			sign(launcher.compareVersions(b, a)),
			order === 0 ? 0 : -order,
		);
	});

for (const bad of [
	"0.09.1",
	"0.9.1-nightly.20990101.01",
	"0.9.1-rc.1",
	"vv0.9.0",
])
	test(`the launcher's comparator refuses ${bad}`, () => {
		assert.equal(launcher.compareVersions(bad, "0.9.0"), null);
		assert.equal(launcher.compareVersions("0.9.0", bad), null);
	});

test("downgradeRefusal refuses only an older version, without restore or PRISMALENS_ALLOW_DOWNGRADE=1", () => {
	const at = (version, channel = "stable") => ({ version, channel });
	const want = at("0.5.6");
	const current = at(N3, "nightly");
	const refusal = `stable 0.5.6 is older than the nightly ${N3} this copy runs, and a workspace ${N3} migrated may not open in it; nothing was changed. Set PRISMALENS_ALLOW_DOWNGRADE=1 to go back anyway, after restoring the prismalens.db.bak-* file made before those migrations.`;
	assert.equal(launcher.downgradeRefusal(want, current, { env: {} }), refusal);
	assert.equal(
		launcher.downgradeRefusal(want, current, {
			env: { PRISMALENS_ALLOW_DOWNGRADE: "0" },
		}),
		refusal,
	);
	assert.equal(
		launcher.downgradeRefusal(want, current, { restore: true, env: {} }),
		null,
	);
	assert.equal(
		launcher.downgradeRefusal(want, current, {
			env: { PRISMALENS_ALLOW_DOWNGRADE: "1" },
		}),
		null,
	);
	assert.equal(
		launcher.downgradeRefusal(at("0.5.7"), at("0.5.7"), { env: {} }),
		null,
	);
	assert.equal(
		launcher.downgradeRefusal(at("0.5.8"), at("0.5.7"), { env: {} }),
		null,
	);
	assert.equal(launcher.downgradeRefusal(want, undefined, { env: {} }), null);
});

for (const c of homeRootCases(mkdtempSync(join(tmpdir(), "launcher-roots-")))) {
	test(`launcherRoots, against home-roots.json: ${c.name}`, () => {
		const resolve = () =>
			launcher.launcherRoots(c.env, process.platform, { homedir: c.user });
		if (c.message) assert.throws(resolve, { message: c.message });
		else
			assert.deepEqual(resolve(), {
				home: c.home,
				installDir: c.install,
				npmDir: join(c.install, "npm"),
			});
	});
}

test("launcherRoots takes --home before PRISMALENS_HOME, made absolute, and refuses PRISMALENS_LAUNCHER_DIR", () => {
	const env = { PRISMALENS_HOME: "/env-home", PRISMALENS_INSTALL_DIR: "/i" };
	assert.equal(
		launcher.launcherRoots(env, "linux", { home: "/flag-home", homedir: "/u" })
			.home,
		"/flag-home",
	);
	assert.equal(
		launcher.launcherRoots(env, "linux", { homedir: "/u" }).home,
		"/env-home",
	);
	assert.throws(
		() =>
			launcher.launcherRoots({ PRISMALENS_LAUNCHER_DIR: "/c" }, "linux", {
				homedir: "/u",
			}),
		{
			message:
				"PRISMALENS_LAUNCHER_DIR was removed in 0.6.0; set PRISMALENS_INSTALL_DIR to a folder and runtimes go in its npm folder",
		},
	);
});

const nightlyRelease = (version, over = {}) => ({
	tag_name: `v${version}`,
	draft: false,
	assets: [
		{ name: "SHA256SUMS" },
		{ name: `prismalens-${version}-linux-x64.tar.gz` },
	],
	...over,
});

test("newestNightly takes the newest published nightly that has SHA256SUMS and this target's archive", () => {
	const v = (run) => `0.5.7-nightly.20261117.${run}`;
	const releases = [
		nightlyRelease(v(9)),
		nightlyRelease(v(10)),
		nightlyRelease(v(11), { draft: true }),
		nightlyRelease(v(12), {
			assets: [{ name: `prismalens-${v(12)}-linux-x64.tar.gz` }],
		}),
		nightlyRelease(v(13), { assets: [{ name: "SHA256SUMS" }] }),
		nightlyRelease("0.5.8"),
	];
	assert.equal(launcher.newestNightly(releases, "linux-x64"), v(10));
});

test("newestNightly never goes below its floor, and is null when nothing qualifies", () => {
	const releases = [nightlyRelease(N9)];
	assert.equal(launcher.newestNightly(releases, "linux-x64", N10), null);
	assert.equal(launcher.newestNightly(releases, "linux-x64", N9), N9);
	assert.equal(launcher.newestNightly(releases, "darwin-arm64"), null);
});

/** A mirror holding `versions`, a launcher at `own`, and an empty workspace. */
function setup(own, versions) {
	const dir = workdir();
	const mirror = join(dir, "mirror");
	const cache = join(dir, "install", "npm");
	const workspace = join(dir, "ws");
	mkdirSync(workspace);
	for (const v of versions) release(mirror, v);
	return {
		dir,
		mirror,
		cache,
		workspace,
		bin: installLauncher(join(dir, "pkg"), own),
		env: {
			PRISMALENS_INSTALL_DIR: dirname(cache),
			PRISMALENS_RELEASE_BASE_URL: pathToFileURL(mirror).href,
			PRISMALENS_HOME: workspace,
			PRISMALENS_ALLOW_DOWNGRADE: "",
		},
	};
}
const pointerText = (cache) =>
	readFileSync(join(cache, `active-${HOST}.json`), "utf8");
const current = (cache) => JSON.parse(pointerText(cache)).current.version;
const toNightly = (version) => [
	"--launcher-switch",
	"nightly",
	"--version",
	version,
];

async function ok(bin, args, env) {
	const r = await launch(bin, args, env);
	assert.equal(r.status, 0, r.stderr);
	return r;
}

/** Exit 1 with the downgrade refusal naming both runtimes, and the pointer file untouched. */
async function refused(bin, args, env, cache, older, newer) {
	const before = pointerText(cache);
	const r = await launch(bin, args, env);
	assert.equal(r.status, 1, r.stderr);
	assert.ok(
		r.stderr.includes(`${older} is older than the ${newer} this copy runs`),
		r.stderr,
	);
	assert.equal(pointerText(cache), before);
	return r;
}

test("--launcher-switch previous to an older nightly is refused and leaves the pointer file unchanged; the override takes it", async () => {
	const { bin, cache, env } = setup("0.5.6", ["0.5.6", N9, N10]);
	await ok(bin, toNightly(N9), env);
	await ok(bin, toNightly(N10), env);
	await refused(
		bin,
		["--launcher-switch", "previous"],
		env,
		cache,
		`nightly ${N9}`,
		`nightly ${N10}`,
	);
	await ok(bin, ["--launcher-switch", "previous"], {
		...env,
		PRISMALENS_ALLOW_DOWNGRADE: "1",
	});
	assert.equal(current(cache), N9);
});

test("a direct switch to an older nightly is refused and leaves the pointer file unchanged", async () => {
	const { bin, cache, env } = setup("0.5.6", ["0.5.6", N9, N10]);
	await ok(bin, toNightly(N10), env);
	await refused(
		bin,
		toNightly(N9),
		env,
		cache,
		`nightly ${N9}`,
		`nightly ${N10}`,
	);
});

test("a switch to the launcher's own older stable is refused from a newer nightly; --restore takes it", async () => {
	const { bin, cache, env } = setup("0.5.6", ["0.5.6", N3]);
	await ok(bin, toNightly(N3), env);
	await refused(
		bin,
		["--launcher-switch", "stable"],
		env,
		cache,
		"stable 0.5.6",
		`nightly ${N3}`,
	);
	await ok(bin, ["--launcher-switch", "stable", "--restore"], env);
	assert.equal(current(cache), "0.5.6");
});

for (const [what, args] of [
	["startup", ["--exit", "0"]],
	["--launcher-repair", ["--launcher-repair"]],
	["--launcher-switch stable", ["--launcher-switch", "stable"]],
]) {
	test(`a launcher older than the committed stable pointer refuses at ${what}, changing nothing`, async () => {
		const { dir, cache, env } = setup("0.5.7", ["0.5.6", "0.5.7"]);
		await ok(installLauncher(join(dir, "new"), "0.5.7"), ["--exit", "0"], env);
		const old = installLauncher(join(dir, "old"), "0.5.6");
		const r = await refused(
			old,
			args,
			env,
			cache,
			"stable 0.5.6",
			"stable 0.5.7",
		);
		assert.equal(r.stdout, "");
	});
}

function migrated(workspace, names) {
	const db = new DatabaseSync(join(workspace, "prismalens.db"));
	db.exec(
		'CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY, "checksum" TEXT, "finished_at" DATETIME, "migration_name" TEXT, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME, "applied_steps_count" INTEGER)',
	);
	for (const [i, n] of names.entries())
		db.prepare(
			'INSERT INTO "_prisma_migrations" VALUES (?, ?, CURRENT_TIMESTAMP, ?, NULL, NULL, CURRENT_TIMESTAMP, 1)',
		).run(String(i), "x", n);
	db.close();
}

const SKEW = (version) =>
	`records a migration PrismaLens ${version} does not ship (20261117000000_threads)`;

test("a switch given no --home checks the default workspace's migrations", async () => {
	const { bin, mirror, cache, workspace, env } = setup("0.5.6", ["0.5.6"]);
	release(mirror, N3);
	await ok(bin, ["--exit", "0"], env);
	migrated(workspace, BOTH);
	const before = pointerText(cache);
	const r = await launch(bin, toNightly(N3), env);
	assert.equal(r.status, 1, r.stderr);
	assert.ok(r.stderr.includes(SKEW(N3)), r.stderr);
	assert.equal(pointerText(cache), before);
});

/** On nightly N9, then N9 is pruned from the cache and the server; `previous` is the older stable. */
async function prunedNightly() {
	const s = setup("0.5.6", ["0.5.6", N9]);
	await ok(s.bin, ["--exit", "0"], s.env);
	await ok(s.bin, toNightly(N9), s.env);
	const { dir } = JSON.parse(pointerText(s.cache)).current;
	rmSync(join(s.cache, dir), { recursive: true });
	rmSync(join(s.mirror, `v${N9}`), { recursive: true });
	return s;
}

/** Answers GitHub's releases list inside the launcher process, which takes no URL for it. */
function withReleases(s, versions) {
	const list = versions.map((v) => ({
		tag_name: `v${v}`,
		draft: false,
		assets: [
			{ name: "SHA256SUMS" },
			{
				name: `prismalens-${v}-${HOST}.${HOST.startsWith("win32") ? "zip" : "tar.gz"}`,
			},
		],
	}));
	const hook = join(s.dir, "releases.mjs");
	writeFileSync(
		hook,
		`const real = globalThis.fetch;
globalThis.fetch = (url, init) =>
	String(url).startsWith("https://api.github.com/repos/prismalens/prismalens/releases")
		? Promise.resolve(Response.json(${JSON.stringify(list)}))
		: real(url, init);
`,
	);
	return { ...s.env, NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` };
}

test("a pruned, uncached nightly starts no runtime, exits non-zero and prints the command that moves on", async () => {
	const s = await prunedNightly();
	const before = pointerText(s.cache);
	const r = await launch(s.bin, ["--exit", "0"], s.env);
	assert.equal(r.status, 1, r.stderr);
	assert.equal(r.stdout, "");
	assert.equal(
		r.stderr.trim(),
		`prismalens: nightly ${N9} is no longer on the release server (nightlies are pruned) and is not cached here, so nothing was started. Run prismalens --launcher-switch nightly to move to a newer nightly, or install a stable newer than it with npm install -g prismalens@latest and run prismalens --launcher-switch stable. If neither is out yet, wait for one.`,
	);
	assert.equal(pointerText(s.cache), before);
});

test("the printed command, with no runtime and no --home, moves to the newest nightly", async () => {
	const s = await prunedNightly();
	release(s.mirror, N10);
	const env = withReleases(s, [N3, N10]);
	await ok(s.bin, ["--launcher-switch", "nightly"], env);
	assert.equal(current(s.cache), N10);
	const ran = lastJson((await ok(s.bin, ["--exit", "0"], env)).stdout);
	assert.equal(ran.version, N10);
});

test("the printed command refuses when no nightly is as new as the pointer", async () => {
	const s = await prunedNightly();
	release(s.mirror, N3);
	const before = pointerText(s.cache);
	const r = await launch(
		s.bin,
		["--launcher-switch", "nightly"],
		withReleases(s, [N3]),
	);
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stderr.trim(),
		`prismalens: no nightly for ${HOST} is newer than ${N9}; nothing was changed`,
	);
	assert.equal(pointerText(s.cache), before);
});

test("the printed command refuses when the only newer nightly can't open the workspace", async () => {
	const s = await prunedNightly();
	release(s.mirror, N10);
	migrated(s.workspace, BOTH);
	const before = pointerText(s.cache);
	const r = await launch(
		s.bin,
		["--launcher-switch", "nightly"],
		withReleases(s, [N10]),
	);
	assert.equal(r.status, 1, r.stderr);
	assert.ok(r.stderr.includes(SKEW(N10)), r.stderr);
	assert.equal(pointerText(s.cache), before);
});
