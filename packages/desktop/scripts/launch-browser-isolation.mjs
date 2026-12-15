// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { openHome } from "@prismalens/config";
import electron from "electron";

const measure = process.env.PL_MEASURE_GUEST === "1";
for (const layout of measure ? ["A", "B", "C"] : ["A"]) {
	const scratch = mkdtempSync(join(tmpdir(), "pl-browser-"));
	const script = fileURLToPath(
		new URL(
			measure ? "./measure-guest-profile.mjs" : "./browser-isolation.mjs",
			import.meta.url,
		),
	);
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	try {
		for (const key of [
			"HOME",
			"USERPROFILE",
			"APPDATA",
			"LOCALAPPDATA",
			"TEMP",
			"TMP",
			"TMPDIR",
			"PRISMALENS_HOME",
			"CODEX_HOME",
			"TURBO_CONFIG_DIR_PATH",
			"XDG_CACHE_HOME",
			"XDG_STATE_HOME",
			"XDG_CONFIG_HOME",
			"XDG_DATA_HOME",
			"XDG_RUNTIME_DIR",
			...Object.keys(env).filter((name) => name.startsWith("XDG_")),
		]) {
			env[key] = join(scratch, key);
			mkdirSync(env[key], { recursive: true, mode: 0o700 });
		}
		// The fixture writes its port into the home before opening the profile (#1411).
		const userData = join(scratch, "profile");
		if (layout === "B") env.PRISMALENS_HOME = join(userData, "home");
		mkdirSync(env.PRISMALENS_HOME, { recursive: true });
		const { instanceId } = openHome(env.PRISMALENS_HOME);
		const parent = join(env.PRISMALENS_HOME, "data", "browser", "desktop");
		if (measure) {
			env.PL_LAYOUT = layout;
			env.PL_BROWSER_REPORT = join(scratch, "report.txt");
			console.log("::group::Guest layout", layout);
		}
		const args = [
			...process.argv.slice(2),
			`--user-data-dir=${userData}`,
			script,
		];
		for (const phase of ["write", "read"]) {
			const child = spawnSync(electron, [...args, phase], {
				env,
				stdio: "inherit",
			});
			if (child.error) throw child.error;
			if (measure) {
				console.log(layout, phase, "exit", child.status);
				for (const dir of [
					layout === "C" ? parent : userData,
					join(parent, instanceId),
				]) {
					for (const file of [
						join(dir, "Cookies"),
						join(dir, "Network", "Cookies"),
					]) {
						if (!existsSync(file)) {
							console.log(file, "absent");
							continue;
						}
						try {
							const db = new DatabaseSync(file, { readOnly: true });
							console.log(
								file,
								db
									.prepare(
										"SELECT COUNT(*) AS rows, COUNT(NULLIF(length(encrypted_value),0)) AS encrypted FROM cookies",
									)
									.get(),
							);
							db.close();
						} catch (error) {
							console.error(error.message);
						}
					}
				}
				if (existsSync(env.PL_BROWSER_REPORT))
					console.log(
						readFileSync(env.PL_BROWSER_REPORT, "utf8")
							.split("phase " + phase)
							.at(-1),
					);
			}
			if (child.status !== 0) {
				process.exitCode = child.status ?? 1;
				break;
			}
		}
		if (measure && process.platform === "darwin") {
			const denials = spawnSync(
				"/usr/bin/log",
				[
					"show",
					"--last",
					"1m",
					"--style",
					"compact",
					"--predicate",
					`eventMessage CONTAINS "deny" AND eventMessage CONTAINS "${scratch}"`,
				],
				{ encoding: "utf8" },
			);
			console.log(
				"sandbox",
				denials.status,
				denials.stdout?.slice(-4000),
				denials.stderr?.slice(-300),
			);
			console.log("::endgroup::");
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
	}
}
