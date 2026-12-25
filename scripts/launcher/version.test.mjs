// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl --version` is pl doctor's probe, so it answers from the runtime pointer inside the
// probe's 5 s budget and never installs a runtime.
import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import {
	HOST,
	httpsServer,
	installLauncher,
	launch,
	release,
	serveDir,
	tlsCert,
	workdir,
} from "./fixtures.mjs";
import { writePointer } from "./launcher.mjs";

const servers = [];
after(() => {
	for (const s of servers) s.close();
});

const OWN = "0.5.6";
const NIGHTLY = "0.5.7-nightly.20261117.4";

/** A launcher at OWN, an empty install folder, and a release server holding OWN to count requests. */
async function setup() {
	const dir = workdir();
	const mirror = join(dir, "mirror");
	release(mirror, OWN);
	const server = await httpsServer(serveDir(mirror));
	servers.push(server);
	const install = join(dir, "install");
	return {
		server,
		install,
		root: resolve(install, "npm"),
		bin: installLauncher(join(dir, "pkg"), OWN),
		env: {
			PRISMALENS_INSTALL_DIR: install,
			PRISMALENS_RELEASE_BASE_URL: server.url,
			NODE_EXTRA_CA_CERTS: tlsCert().file,
		},
	};
}

for (const flag of ["--version", "-v"])
	test(`pl ${flag} with no runtime installed prints the launcher's own version, installs nothing and asks no server`, async () => {
		const { bin, env, install, root, server } = await setup();
		const out = await launch(bin, [flag], env);
		assert.equal(out.status, 0, out.stderr);
		assert.equal(out.stdout, `${OWN}\n`);
		assert.equal(
			out.stderr,
			`prismalens: the ${OWN} runtime is not installed in ${root} yet; the first pl command installs it\n`,
		);
		assert.deepEqual([...server.hits], [], "the release server was asked");
		assert.deepEqual(
			existsSync(install) ? readdirSync(install) : [],
			[],
			"something was created under the install folder",
		);
		assert.ok(out.ms < 5000, `took ${out.ms} ms, pl doctor's budget is 5000`);
	});

test("pl --version with a nightly pointer prints the pointer's version and nothing on stderr", async () => {
	const { bin, env, root, server } = await setup();
	writePointer(root, HOST, {
		current: {
			channel: "nightly",
			version: NIGHTLY,
			tag: `v${NIGHTLY}`,
			target: HOST,
			sha256: "0".repeat(64),
			dir: `prismalens-${NIGHTLY}-${HOST}`,
		},
	});
	const out = await launch(bin, ["--version"], env);
	assert.equal(out.status, 0, out.stderr);
	assert.equal(out.stdout, `${NIGHTLY}\n`);
	assert.equal(out.stderr, "");
	assert.deepEqual([...server.hits], [], "the release server was asked");
	assert.deepEqual(
		readdirSync(root),
		[`active-${HOST}.json`],
		"a runtime folder appeared beside the pointer",
	);
	assert.ok(out.ms < 5000, `took ${out.ms} ms, pl doctor's budget is 5000`);
});
