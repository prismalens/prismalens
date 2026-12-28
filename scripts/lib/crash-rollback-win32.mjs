// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// crash-rollback-proof.mjs on Windows: install.ps1, the Task Scheduler service, and
// crash-trap-windows.c in every Node and Windows PowerShell. Killing a process here leaves its
// children running, and a file that is open can't be replaced or deleted.
import { spawn } from "node:child_process";
import {
	closeSync,
	cpSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launcherCommand } from "./launcher-mirror.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALLER = resolve(HERE, "../install/install.ps1");
const SYSTEM32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
/** What the product's commands fetch from the website, and this commit's own instead. */
const ADDRESS = "irm https://prismalens.io/install.ps1";
const FROM_DISK = `Get-Content -Raw -LiteralPath '${INSTALLER}'`;
const POWERSHELL = join(SYSTEM32, "WindowsPowerShell/v1.0/powershell.exe");
const SCHTASKS = join(SYSTEM32, "schtasks.exe");
const GONE = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };

export function system(proof) {
	const { work, home, traps, temp, saved, settings, must, check, until } =
		proof;
	const local = process.env.LOCALAPPDATA ?? "";
	const dataRoot = join(local, "prismalens");
	const binDir = join(dataRoot, "bin");
	const bin = join(binDir, "pl.cmd");
	const unitFile = join(local, "prismalens-service", "service.json");
	const library = join(work, "crash-trap.dll");
	const tool = join(work, "crash-processes.exe");
	const preload = join(work, "preload.cjs");
	const trapEnv = {
		CRASH_TRAPS: traps,
		TEMP: temp,
		TMP: temp,
		NODE_OPTIONS: `--require ${JSON.stringify(preload.replaceAll("\\", "/"))}`,
		// Windows PowerShell loads a .NET profiler by path from these three.
		COR_ENABLE_PROFILING: "1",
		COR_PROFILER: "{6f1b7a52-0c1e-4a63-9a0e-3d1f5b8c2a01}",
		COR_PROFILER_PATH: library,
	};
	/** A person's own environment: without what CI and this script's parents add. */
	const plainEnv = {
		...Object.fromEntries(
			Object.entries(process.env).filter(
				([key]) =>
					!/^(CI|GITHUB_.*|RUNNER_.*|ACTIONS_.*|NODE_OPTIONS|PSMODULEPATH|TE?MP)$/i.test(
						key,
					),
			),
		),
		TEMP: temp,
		TMP: temp,
		...settings,
	};
	const pl = (args, env = plainEnv) => {
		const { command, args: rest, shell } = launcherCommand(bin, args);
		return proof.run(command, rest, { env, shell });
	};
	const plOk = (...args) => {
		const r = pl(args);
		check(r.code === 0, `pl ${args.join(" ")}: ${r.out.slice(-1_500)}`);
	};
	const schtasks = (...args) => proof.run(SCHTASKS, args);
	const task = () => JSON.parse(readFileSync(unitFile, "utf8")).task;
	const tag = `CRASH_TRAPS=${traps}`;

	/** This proof's processes: by the trap folder in their environment, or the install in their command. */
	const processes = () =>
		must(tool, ["list", tag, dataRoot])
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [pid, program, command] = line.trim().split("\t");
				return { pid: Number(pid), program, command: command ?? "" };
			});

	/** Whether the task would run at the next sign-in. */
	const enabled = () => {
		const xml = schtasks("/Query", "/TN", task(), "/XML");
		check(xml.code === 0, `schtasks /Query: ${xml.out}`);
		return !/<Settings>[\s\S]*<Enabled>false<\/Enabled>[\s\S]*<\/Settings>/.test(
			xml.out.replaceAll("\0", ""),
		);
	};

	/** A run asked for while the last one is still ending is ignored, so it is asked again. */
	async function runTask() {
		let asked = 0;
		await until(
			"the task starts PrismaLens",
			() => {
				if (processes().some(({ program }) => /\\node\.exe$/i.test(program)))
					return true;
				if (Date.now() - asked < 5_000) return false;
				asked = Date.now();
				const started = schtasks("/Run", "/TN", task());
				check(started.code === 0, `schtasks /Run: ${started.out}`);
				return false;
			},
			{ ms: 60_000 },
		);
	}

	return {
		dataRoot,
		binDir,
		nodeFile: "node/node.exe",
		slow: 2,
		wrapperFile: (name) => `${name}.cmd`,
		wrapperGlob: (name) => `*/prismalens/bin/${name}.cmd`,
		// The installer copies from a file:// base; this is its second write to the staged archive.
		download: {
			id: "download",
			op: "write",
			exe: "*/powershell.exe",
			path: "*/pl-install-*/prismalens-*.zip",
			side: "after",
			nth: 2,
			action: "stop",
			once: true,
		},
		processes,
		isServer: ({ program, command }) =>
			/\\(cmd|conhost)\.exe$/i.test(program) ||
			/"? "?(up|service"? "?run)"?( |$)/.test(command),
		programOf: (pid) =>
			resolve(processes().find((p) => p.pid === pid)?.program ?? "nothing"),
		copy: (from, to) => cpSync(from, to, { recursive: true }),
		pl: (...args) => pl(args),

		cases: ({ wrapperWrite, receipt, install, newDies, old, next }) => [
			{ id: "wrapper-write", traps: [wrapperWrite], power: true, expect: old },
			{ id: "receipt", traps: [receipt], power: true, expect: next },
			// Only the program that started the installer dies; Node's own children end with it.
			{ id: "parent-dies", traps: [install], parentDies: true, expect: old },
			...(proof.service
				? []
				: [{ id: "held", traps: [newDies], held: true, expect: old }]),
		],

		refusal() {
			const { env } = process;
			if (env.Y4_SCRATCH_SERVICE_USER !== "1")
				return "Y4_SCRATCH_SERVICE_USER=1 is not set (a disposable CI account only)";
			if (
				env.GITHUB_ACTIONS !== "true" ||
				env.RUNNER_ENVIRONMENT !== "github-hosted"
			)
				return "this is not a GitHub-hosted runner";
			if (!local) return "LOCALAPPDATA is not set";
			const found = [
				join(env.USERPROFILE ?? "", ".prismalens"),
				dirname(unitFile),
			].find((path) => existsSync(path));
			if (found) return `${found} already exists`;
			if (/PrismaLens/i.test(schtasks("/Query", "/FO", "CSV", "/NH").out))
				return "a PrismaLens task already exists";
		},

		prepare() {
			const gcc = [
				"C:\\mingw64\\bin\\gcc.exe",
				"C:\\Strawberry\\c\\bin\\gcc.exe",
			].find((path) => existsSync(path));
			check(gcc, "this runner has no gcc");
			const env = { ...process.env, PATH: `${dirname(gcc)};${SYSTEM32}` };
			const compile = (...args) =>
				must(gcc, ["-O2", "-Wall", "-Wextra", "-static", ...args], {
					env,
				});
			compile(
				...["-shared", "-o", library],
				join(HERE, "crash-trap-windows.c"),
			);
			compile(
				...["-municode", "-o", tool],
				join(HERE, "crash-processes-windows.c"),
			);
			// The release's own command fetches the installer from the website; this gives it this commit's.
			writeFileSync(
				preload,
				`try {
	process.dlopen({ exports: {} }, ${JSON.stringify(library)});
} catch (error) {
	if (!/self-register/.test(error.message)) throw error;
}
const childProcess = require("node:child_process");
for (const name of ["spawn", "spawnSync"]) {
	const real = childProcess[name];
	childProcess[name] = (file, args, ...rest) =>
		real(file, Array.isArray(args) ? args.map((a) => String(a).replace(${JSON.stringify(ADDRESS)}, ${JSON.stringify(FROM_DISK)})) : args, ...rest);
}
require("node:module").syncBuiltinESMExports();
`,
			);
		},

		install: (version) =>
			must(
				POWERSHELL,
				[
					...["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", INSTALLER],
					...["-Version", version, "-NoModifyPath", "-NoDesktop"],
				],
				{ env: plainEnv, timeout: 600_000 },
			),

		goBackCommand: (version) =>
			`$env:PRISMALENS_ALLOW_DOWNGRADE = '1'; & ([scriptblock]::Create((irm https://prismalens.io/install.ps1))) -Version ${version}`,
		shell(command) {
			const local = command.replace(ADDRESS, FROM_DISK);
			check(local !== command, `no installer address in: ${command}`);
			must(POWERSHELL, ["-NoProfile", "-Command", local], {
				env: plainEnv,
				timeout: 600_000,
			});
		},

		background(args) {
			const out = openSync(proof.outputLog, "a");
			const { command, args: rest, shell } = launcherCommand(bin, args);
			const child = spawn(command, rest, {
				env: { ...plainEnv, ...trapEnv },
				shell,
				// Not detached: without a console, cmd.exe gives Node a new one and its output goes there.
				windowsHide: true,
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

		stop: () => must(tool, ["kill", tag, dataRoot]),

		saveInstall: () =>
			cpSync(dataRoot, join(saved, "install"), { recursive: true }),

		/** The old runtime is only ever moved or deleted whole, so one that is there is used again. */
		restoreInstall(version) {
			mkdirSync(join(dataRoot, "runtime"), { recursive: true });
			for (const name of readdirSync(join(dataRoot, "runtime")))
				if (name !== version) rmSync(join(dataRoot, "runtime", name), GONE);
			rmSync(`${dataRoot}.install-lock`, GONE);
			for (const name of readdirSync(dataRoot))
				if (name !== "runtime") rmSync(join(dataRoot, name), GONE);
			for (const name of readdirSync(join(saved, "install")))
				if (name !== "runtime" || !existsSync(join(dataRoot, name, version)))
					cpSync(join(saved, "install", name), join(dataRoot, name), {
						recursive: true,
					});
		},

		killAll() {
			must(tool, ["kill", tag, dataRoot]);
			if (proof.service && existsSync(unitFile))
				schtasks("/End", "/TN", task());
		},

		/** Ends `pl <command>`'s own process, lets what it froze go on, and waits for that to end. */
		async killParent(command) {
			const parent = processes().find(
				(p) =>
					/\\node\.exe$/i.test(p.program) &&
					new RegExp(`"? "?${command}"?( |$)`).test(p.command),
			);
			check(parent, `no pl ${command} to end: ${JSON.stringify(processes())}`);
			process.kill(parent.pid, "SIGKILL");
			await until("it is gone", () =>
				processes().every(({ pid }) => pid !== parent.pid),
			);
			must(tool, ["resume", tag, dataRoot]);
			await until(
				"the installer has ended",
				() =>
					!processes().some(({ program }) =>
						/\\(powershell|tar)\.exe$/i.test(program),
					),
				{ ms: 300_000, detail: () => JSON.stringify(processes()) },
			);
		},

		/** Another program has the database open and lets nobody replace or delete it, as a viewer may. */
		async hold(file) {
			const holder = spawn(
				POWERSHELL,
				[
					"-NoProfile",
					"-Command",
					`$f = [IO.File]::Open('${file}', 'Open', 'Read', 'ReadWrite'); 'held'; Start-Sleep 1800`,
				],
				{
					env: plainEnv,
					windowsHide: true,
					stdio: ["ignore", "pipe", "inherit"],
				},
			);
			let said = "";
			holder.stdout.on("data", (chunk) => {
				said += chunk;
			});
			await until("the database is held", () => said.includes("held"));
			return () => holder.kill("SIGKILL");
		},

		installService: () =>
			plOk("service", "install", "--port", String(proof.port), "--home", home),

		/** The task has no environment of its own, so the service file carries the trap to the app. */
		arm() {
			plOk("service", "stop");
			const unit = JSON.parse(readFileSync(unitFile, "utf8"));
			Object.assign(unit.env, trapEnv);
			writeFileSync(unitFile, JSON.stringify(unit, null, 2));
		},

		/** Signing in runs the task, unless the crash left it disabled; then only the person can. */
		async startService(first) {
			if (first) {
				const xml = join(dirname(unitFile), "task.xml");
				must(SCHTASKS, ["/Create", "/XML", xml, "/TN", task(), "/F"]);
			} else if (!enabled()) {
				pl(["service", "start"]);
				return "the task was left disabled, so the service would not start at the next sign-in";
			}
			await runTask();
		},

		/** The supervisor never gives up; it waits longer before each start. */
		serviceRefuses: (version) => {
			const log = join(home, "logs", "service.log");
			const refusals = () =>
				(existsSync(log) ? readFileSync(log, "utf8") : "").split(
					"PrismaLens exited (1)",
				).length - 1;
			const before = refusals();
			return until(`${version} refuses twice`, () => refusals() >= before + 2, {
				ms: 180_000,
				detail: () => JSON.stringify(processes()),
			});
		},

		clean() {
			if (existsSync(unitFile)) {
				const name = task();
				pl(["service", "uninstall"]);
				schtasks("/Delete", "/TN", name, "/F");
				rmSync(dirname(unitFile), GONE);
			}
			rmSync(dataRoot, GONE);
			rmSync(`${dataRoot}.install-lock`, GONE);
		},
	};
}
