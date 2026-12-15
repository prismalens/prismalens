// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
const cp = require("node:child_process");
const fs = require("node:fs/promises");
const { syncBuiltinESMExports } = require("node:module");
const log = (...args) => console.log("measure", Date.now(), ...args);
const spawn = cp.spawn;
cp.spawn = (file, args, opts) => {
	const start = Date.now();
	const child = spawn(file, args, opts);
	if (!opts?.cwd?.includes("agent qualification")) return child;
	const kind = args.join(" ").includes("--version") ? "version" : "probe";
	log(kind, file, child.pid, "start");
	for (const event of ["exit", "close"])
		child.once(event, (code, signal) =>
			log(kind, file, child.pid, event, code, signal, Date.now() - start, "ms"),
		);
	return child;
};
for (const op of ["rm", "rename"]) {
	const orig = fs[op];
	fs[op] = async (...args) => {
		try {
			return await orig(...args);
		} catch (e) {
			if (["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
				log("lock", op, e.code, args[0]);
				const scan = cp.spawnSync(
					"powershell.exe",
					[
						"-NoProfile",
						"-Command",
						"Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*agent qualification*' -or $_.ExecutablePath -like '*agent qualification*' } | Select-Object Name,ProcessId,ParentProcessId | Format-Table | Out-String",
					],
					{ encoding: "utf8" },
				);
				log("survivors", scan.stdout, scan.status);
			}
			throw e;
		}
	};
}
syncBuiltinESMExports();
