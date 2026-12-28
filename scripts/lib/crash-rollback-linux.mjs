// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// crash-rollback-proof.mjs on Linux: install.sh, a systemd user service, /proc, signals and
// crash-trap.c preloaded into every program.
import { spawn } from "node:child_process";
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { disposableUserRefusal } from "./service-proof-log.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALLER = resolve(HERE, "../install/install.sh");
const UNIT = "prismalens.service";
const WRAPPERS = ["pl", "prismalens"];

export function system(proof) {
	const { work, home, traps, temp, saved, settings, must, check, until } =
		proof;
	const shims = join(work, "shims");
	const library = join(work, "crash-trap.so");
	const dataRoot = join(homedir(), ".local", "share", "prismalens");
	const binDir = join(homedir(), ".local", "bin");
	const bin = join(binDir, "pl");
	const trapEnv = { LD_PRELOAD: library, CRASH_TRAPS: traps, TMPDIR: temp };
	/** For this script's own commands, which no trap and no crash may reach. */
	const plainEnv = {
		HOME: homedir(),
		PATH: `${shims}:/usr/bin:/bin:/usr/sbin:/sbin`,
		SHELL: "/bin/bash",
		XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
		TMPDIR: temp,
		...settings,
	};
	const run = (file, args, env = {}) =>
		proof.run(file, args, { env: { ...plainEnv, ...env } });
	const systemctl = (...args) => run("systemctl", ["--user", ...args]);

	/** Everything this proof started, by the trap folder in its environment. */
	function processes() {
		const mine = [];
		for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
			try {
				if (
					readFileSync(`/proc/${pid}/environ`, "utf8").includes(
						`CRASH_TRAPS=${traps}\0`,
					)
				)
					mine.push({
						pid: Number(pid),
						command: readFileSync(`/proc/${pid}/cmdline`, "utf8")
							.replaceAll("\0", " ")
							.trim(),
					});
			} catch {
				// Gone, or another user's.
			}
		}
		return mine;
	}

	/** Gone, or a zombie with no thread left: one still exiting can hold its files open. */
	function closed(pid) {
		try {
			return (
				readdirSync(`/proc/${pid}/task`).length <= 1 &&
				/\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))
			);
		} catch {
			return true;
		}
	}

	return {
		dataRoot,
		binDir,
		nodeFile: "node/bin/node",
		slow: 1,
		wrapperFile: (name) => name,
		wrapperGlob: (name) => `*/.local/bin/${name}`,
		cases: () => [],
		processes,
		isServer: ({ command }) => / up( |$)/.test(command),
		programOf: (pid) => readlinkSync(`/proc/${pid}/exe`),
		copy: (from, to) => must("cp", ["-a", from, to]),
		pl: (...args) => run(bin, args),

		refusal: () =>
			disposableUserRefusal({
				env: process.env,
				uid: process.getuid?.(),
				exists: (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })),
				systemctl: (...args) => systemctl(...args),
			}),

		prepare() {
			const source = join(HERE, "crash-trap.c");
			const flags = ["-shared", "-fPIC", "-O2", "-Wall"];
			must("cc", [...flags, "-o", library, source, "-ldl"]);
			mkdirSync(binDir, { recursive: true });
			mkdirSync(shims);
			// The release's own command fetches the installer from the website; this gives it this commit's.
			writeFileSync(
				join(shims, "curl"),
				`#!/bin/sh\nfor url; do :; done\n[ "$url" = https://prismalens.io/install.sh ] && exec /bin/cat '${INSTALLER}'\nexec /usr/bin/curl "$@"\n`,
				{ mode: 0o755 },
			);
			// The installer copies from a file:// base: this one stops partway through the archive.
			writeFileSync(
				join(shims, "cp"),
				`#!/bin/sh\nif [ -f '${traps}/download' ]; then\n\tcase "$1" in *.tar.gz)\n\t\thead -c 20000000 "$1" >"$2"\n\t\techo $$ >'${traps}/reached.download'\n\t\texec sleep 900\n\t\t;;\n\tesac\nfi\nexec /bin/cp "$@"\n`,
				{ mode: 0o755 },
			);
		},

		install: (version) =>
			must("sh", [INSTALLER, "--version", version, "--no-modify-path"], {
				env: plainEnv,
			}),

		goBackCommand: (version) =>
			`curl -fsSL https://prismalens.io/install.sh | PRISMALENS_ALLOW_DOWNGRADE=1 sh -s -- --version ${version}`,
		// The address answers with this commit's installer, through the shim for curl.
		shell: (command) => must("bash", ["-c", command], { env: plainEnv }),

		background(args) {
			const out = openSync(proof.outputLog, "a");
			const child = spawn(bin, args, {
				env: { ...plainEnv, ...trapEnv },
				detached: true,
				stdio: ["ignore", out, out],
			});
			closeSync(out);
			return {
				child,
				exit: new Promise((done) => {
					child.on("exit", (code, signal) => done(code ?? signal));
					child.on("error", (error) => done(error.message));
				}),
			};
		},

		async stop(started) {
			started.child.kill("SIGTERM");
			await started.exit;
		},

		saveInstall() {
			must("cp", ["-a", dataRoot, join(saved, "install")]);
			mkdirSync(join(saved, "bin"));
			for (const name of WRAPPERS)
				must("cp", ["-a", join(binDir, name), join(saved, "bin")]);
		},

		restoreInstall() {
			for (const path of [dataRoot, `${dataRoot}.lock`])
				rmSync(path, { recursive: true, force: true });
			for (const name of readdirSync(binDir))
				if (/^(pl|prismalens)/.test(name)) rmSync(join(binDir, name));
			// The runtime is only ever moved or deleted, so its files can be shared.
			must("cp", ["-al", join(saved, "install"), dataRoot]);
			rmSync(join(dataRoot, "receipt"));
			must("cp", ["-a", join(saved, "install/receipt"), dataRoot]);
			for (const name of WRAPPERS)
				must("cp", ["-a", join(saved, "bin", name), binDir]);
		},

		async killAll() {
			const signal = (name) => {
				for (const { pid } of processes())
					try {
						process.kill(pid, name);
					} catch {
						// It ended meanwhile.
					}
			};
			const all = new Set(processes().map(({ pid }) => pid));
			signal("SIGSTOP");
			await until("every process has ended", () => {
				for (const { pid } of processes()) all.add(pid);
				signal("SIGKILL");
				return processes().length === 0 && [...all].every(closed);
			});
			if (!proof.service) return;
			systemctl("stop", UNIT);
			systemctl("reset-failed");
		},

		installService() {
			const set = Object.entries(trapEnv).map(
				([key, value]) => `${key}=${value}`,
			);
			must("systemctl", ["--user", "set-environment", ...set], {
				env: plainEnv,
			});
			must(
				bin,
				["service", "install", "--port", String(proof.port), "--home", home],
				{ env: { ...plainEnv, ...trapEnv } },
			);
		},
		arm() {},

		async startService() {
			systemctl("reset-failed", UNIT);
			const started = systemctl("start", UNIT);
			check(started.code === 0, `systemctl start: ${started.out}`);
		},

		serviceRefuses: (version) =>
			until(
				`systemd gives up on ${version}`,
				() =>
					systemctl("show", "-p", "ActiveState", "--value", UNIT).out.trim() ===
					"failed",
				{ ms: 180_000 },
			),

		clean() {
			if (proof.service) {
				if (existsSync(bin)) run(bin, ["service", "uninstall"]);
				systemctl("unset-environment", ...Object.keys(trapEnv));
			}
			for (const path of [
				dataRoot,
				`${dataRoot}.lock`,
				bin,
				join(binDir, "prismalens"),
			])
				rmSync(path, { recursive: true, force: true });
		},
	};
}
