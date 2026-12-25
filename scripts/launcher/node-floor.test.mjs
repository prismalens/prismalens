// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The npm bin's Node floor (#717): refused below 24.15.0, named by --launcher-help.
import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { installLauncher, launch, workdir } from "./fixtures.mjs";

const refusal = (version) =>
	`PrismaLens requires Node.js 24.15.0 or later; this is ${version}. Download: https://nodejs.org/en/download\n`;

/** The installed bin, and an env whose Node reports `version` (#717). */
function setup(version, proxy) {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"));
	const preload = join(dir, "node-version.mjs");
	writeFileSync(
		preload,
		`import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
Object.defineProperty(process, "version", { value: "v${version}", configurable: true });
Object.defineProperty(process.versions, "node", { value: "${version}", configurable: true, enumerable: true });
${version.startsWith("24.14.") ? "delete http.setGlobalProxyFromEnv;\nsyncBuiltinESMExports();" : ""}
`,
	);
	const env = {
		NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
		PRISMALENS_INSTALL_DIR: join(dir, "install"),
		HTTP_PROXY: proxy,
		HTTPS_PROXY: proxy,
		http_proxy: proxy,
		https_proxy: proxy,
	};
	return { bin, env };
}

for (const version of ["24.14.0", "24.14.1", "24.9.0"])
	for (const [how, proxy] of [
		["without a proxy", ""],
		["with a proxy", "http://127.0.0.1:1"],
	])
		test(`Node ${version} ${how} exits 1 with the floor message before the launcher is imported`, async () => {
			const { bin, env } = setup(version, proxy);
			writeFileSync(
				join(dirname(bin), "launcher.mjs"),
				`process.stdout.write("launcher imported\\n");\nexport async function main() {}\n`,
			);
			const run = await launch(bin, ["--launcher-help"], env);
			assert.deepEqual(
				{ status: run.status, stdout: run.stdout, stderr: run.stderr },
				{ status: 1, stdout: "", stderr: refusal(version) },
			);
		});

test("Node 24.15.0 runs --launcher-help, which names the floor and http.setGlobalProxyFromEnv", async () => {
	const { bin, env } = setup("24.15.0", "");
	const run = await launch(bin, ["--launcher-help"], env);
	assert.deepEqual(
		{ status: run.status, stderr: run.stderr },
		{ status: 0, stderr: "" },
	);
	assert.ok(
		run.stdout.includes("Node.js 24.15.0 or later"),
		`help does not name the floor:\n${run.stdout}`,
	);
	assert.ok(
		run.stdout.includes("http.setGlobalProxyFromEnv"),
		`help does not name the proxy API:\n${run.stdout}`,
	);
});
