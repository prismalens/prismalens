// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { resolveWindowsPowerShell } from "./config/index.js";
import { resolveOnPath } from "./config/harness-selection.js";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 31_000 }); // a cold Windows PowerShell took 10.2 s on a hosted runner; 3x, rounded up (#1154)

interface Tool {
	platforms: string[];
	args?: string[];
	resolver?: "resolveWindowsPowerShell";
	opensWindow?: boolean;
	status?: number;
}
const manifest = JSON.parse(
	readFileSync(join(__dirname, "../../../../scripts/system-tools.json"), "utf8"),
) as { path: Record<string, string[]>; tools: Record<string, Tool> };

/** Only the OS's own directories, as a service manager or a bare login starts the app (#1372). */
function minimalPath(): string {
	const dirs = (manifest.path[process.platform] ?? []).map((d) =>
		d.replace("%SystemRoot%", process.env.SystemRoot ?? "C:\\Windows"),
	);
	// Git for Windows lives outside the system directories; a user's PATH holds its folder.
	const git = process.platform === "win32" && resolveOnPath("git", process.env.PATH ?? "");
	return [...dirs, ...(git ? [dirname(git)] : [])].join(delimiter);
}

const tools = Object.entries(manifest.tools).filter(([, t]) =>
	t.platforms.includes(process.platform),
);

describe(`every OS tool PrismaLens launches starts with only the system directories on PATH (${process.platform})`, () => {
	for (const [name, tool] of tools) {
		// Explorer opens a window for any argument; a developer's desktop is spared it.
		const run = tool.opensWindow && !process.env.CI ? it.skip : it;
		run(
			`${[name, ...(tool.args ?? [])].join(" ")} exits ${tool.status ?? 0}${tool.opensWindow ? " (opens a window, so CI only)" : ""}`,
			() => {
				const env: NodeJS.ProcessEnv = { ...process.env, PATH: minimalPath() };
				// Windows reads `Path`; one key, or the child sees both.
				for (const k of Object.keys(env))
					if (k !== "PATH" && k.toUpperCase() === "PATH") delete env[k];
				const file =
					tool.resolver === "resolveWindowsPowerShell"
						? resolveWindowsPowerShell(env)
						: name;
				const r = spawnSync(file, tool.args ?? [], {
					env,
					encoding: "utf8",
					timeout: 30_000,
					windowsHide: true,
				});
				expect(r.error?.message).toBeUndefined();
				expect(r.status).toBe(tool.status ?? 0);
			},
		);
	}
});
