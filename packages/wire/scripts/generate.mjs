// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The build's first step. Turbo, which sets TURBO_HASH in every task, has already run
// registry:gen before the build; a direct `pnpm build` has not, so it generates here.
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function generate({
	env = process.env,
	run = (command) => execSync(command, { stdio: "inherit", windowsHide: true }),
} = {}) {
	if (!env.TURBO_HASH) run("pnpm run registry:gen");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) generate();
