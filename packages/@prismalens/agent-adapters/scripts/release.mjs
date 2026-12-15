// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inc, valid } from "semver";
import { ADAPTER, bundleAdapters } from "./bundle.mjs";
import { packAdapters } from "./pack.mjs";

const manifest = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const vendors = Object.keys(manifest.devDependencies).filter((name) =>
	ADAPTER.test(name),
);

function exact(version) {
	if (!/^\d+\.\d+\.\d+$/.test(version) || valid(version) !== version)
		throw new Error(`Invalid adapter release version: ${version}`);
	return version;
}

export function releaseVersion(published, latest) {
	const current = exact(published.version);
	let changed = false;
	for (const name of vendors) {
		const previous = published.prismalens?.adapters?.[name];
		if (previous !== undefined) exact(previous);
		if (exact(latest[name]) !== previous) changed = true;
	}
	return changed ? exact(inc(current, "patch")) : null;
}

async function metadata(name) {
	const response = await fetch(`https://registry.npmjs.org/${name}/latest`, {
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
	const result = await response.json();
	if (result.name !== name)
		throw new Error(`Unexpected registry response for ${name}`);
	return result;
}

async function prepare() {
	const published = await metadata(manifest.name);
	const latest = Object.fromEntries(
		await Promise.all(
			vendors.map(async (name) => [name, (await metadata(name)).version]),
		),
	);
	const version = releaseVersion(published, latest);
	if (!version) {
		console.log("Published adapters already match both vendors.");
		return;
	}
	const source = mkdtempSync(join(tmpdir(), "adapter-release-"));
	try {
		execFileSync(
			"npm",
			[
				"install",
				"--prefix",
				".",
				"--ignore-scripts",
				"--omit=optional",
				"--no-audit",
				"--no-fund",
				...vendors.map((name) => `${name}@${latest[name]}`),
			],
			{ cwd: source, stdio: "inherit", shell: process.platform === "win32" },
		);
		const bundled = await bundleAdapters(source);
		for (const name of vendors)
			if (bundled[name]?.version !== latest[name])
				throw new Error(`Wrong bundled version of ${name}`);
		const { tarball } = packAdapters({ source, version });
		console.log(tarball);
		if (process.env.GITHUB_OUTPUT)
			appendFileSync(process.env.GITHUB_OUTPUT, `tarball=${tarball}\n`);
	} finally {
		rmSync(source, { recursive: true, force: true });
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
	await prepare();
