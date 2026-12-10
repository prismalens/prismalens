// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// home-roots.json made concrete under a test root: each case's environment, and either the
// home and install folder it resolves to or the exact refusal. install.Tests.ps1 reads the JSON itself.
import { readFileSync } from "node:fs";
import path from "node:path";

const table = JSON.parse(
	readFileSync(new URL("./home-roots.json", import.meta.url), "utf8"),
);

/** @returns {{ name: string, env: Record<string, string>, home?: string, install?: string, message?: string, installerMessage?: string }[]} */
export function homeRootCases(root, platform = process.platform) {
	const p = platform === "win32" ? path.win32 : path.posix;
	const os = platform === "win32" ? "win32" : "unix";
	const at = (v) => (Array.isArray(v) ? p.join(root, ...v) : v);
	return table.cases
		.filter((c) => !c.platforms || c.platforms.includes(os))
		.map((c) => {
			const env = {
				...(platform === "win32"
					? { USERPROFILE: at(["user"]), LOCALAPPDATA: at(["local"]) }
					: { HOME: at(["user"]), XDG_DATA_HOME: at(["data"]) }),
			};
			for (const [k, v] of Object.entries(c.env)) env[k] = at(v);
			const home = c.home && at(c.home);
			const install = c.install && at(c.install[os]);
			const fill = (text) =>
				text
					.replace("{home}", () => home ?? "")
					.replace("{install}", () => install ?? "")
					.replace("{value}", () => at(c.value) ?? "");
			const message = c.refused ? fill(table.messages[c.refused]) : undefined;
			const installerMessage = c.refused
				? fill(
						table.installerMessages?.[c.refused] ?? table.messages[c.refused],
					)
				: undefined;
			return {
				name: c.name,
				env,
				user: at(["user"]),
				home,
				install,
				message,
				installerMessage,
			};
		});
}
