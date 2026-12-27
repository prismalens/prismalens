// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const HOST = "https://github.com/";
/** Nothing listens on port 1, so git says at once that it can't connect. */
const CLOSED = "http://127.0.0.1:1/";

/**
 * GitHub as this process's git sees it, with no network: every address is unreachable until
 * `serve` puts a local repo behind one.
 */
export function fakeGitHost(dir: string) {
	const config = join(dir, "git-host.config");
	const point = (base: string, address: string) =>
		execFileSync("git", [
			"config",
			"--file",
			config,
			"--add",
			`url.${base}.insteadOf`,
			address,
		]);
	const before = process.env.GIT_CONFIG_GLOBAL;
	point(CLOSED, HOST);
	process.env.GIT_CONFIG_GLOBAL = config;
	return {
		/** The address of a repo on the host, there or not. */
		url: (name: string) => `${HOST}acme/${name}.git`,
		serve: (name: string, repo: string) =>
			point(pathToFileURL(repo).href, `${HOST}acme/${name}.git`),
		restore() {
			if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
			else process.env.GIT_CONFIG_GLOBAL = before;
		},
	};
}
