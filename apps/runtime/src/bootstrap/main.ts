// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./home-creator.js";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LIVE_CURSOR_HEADER } from "@prismalens/wire";
import compression from "compression";
import cors from "cors";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import type { Express, NextFunction, Request, Response } from "express";
import {
	clearKept,
	completePendingRestore,
	finishInstallerSwitch,
} from "../cli/upgrade-trial.js";
import {
	buildPairingUrl,
	createPairingLink,
	OPERATOR_SCOPES,
	prismaPairingStore,
	STARTUP_LINK_LABEL,
} from "../host/auth/index.js";
import * as clock from "../host/clock.js";
import {
	armForcedExitOnSecondSignal,
	disarmForcedExit,
	ensureAppDataDir,
	getConfig,
	installChannel,
	installerDataDir,
	LAUNCHER_STOP_MESSAGE,
	releaseWorkspaceLock,
	requestStop,
	resolvePort,
	restartExitCode,
	STOP_DEADLINE_MS,
	serviceOwnsWorkspace,
	updateOwner,
	WorkspaceLockedError,
} from "../host/config/index.js";
import { Logger } from "../host/logger/index.js";
import { API_GLOBAL_PREFIX } from "../shared/constants/routes.js";
import {
	isEaddrinuseError,
	portTakenText,
} from "../shared/utils/listen-error.js";
import { resolveServiceVersion } from "../shared/utils/service-version.js";
import { MigrationError, runMigrations } from "../store/migrator/index.js";
import { signalProcess } from "../threads/dispatch/process-signals.js";
import { serveHttp } from "../transport/http/app.js";
import { liveChanges } from "../transport/live/live-changes.js";
import { createCrossSiteMiddleware } from "../transport/middlewares/cross-site.middleware.js";
import { createHelmetMiddleware } from "../transport/middlewares/helmet.middleware.js";
import {
	createHostAllowlistMiddleware,
	isLoopbackBindAddress,
	plainLanRefusal,
	resolveAllowedHostnames,
} from "../transport/middlewares/host-allowlist.middleware.js";
import { createSlowDiagnostics } from "../transport/middlewares/slow-request.middleware.js";
import {
	activateUpdate,
	dataLeft,
	takeWorkspace,
	UpdateUndone,
} from "./activation.js";
import { openServices, type RunningServices } from "./services.js";
import { undoneUpdateLines, updatedFrom } from "./undone-update.js";

// Set service info for all loggers
Logger.setServiceInfo({
	name: "prismalens-api",
	version: resolveServiceVersion(),
	environment: process.env.NODE_ENV ?? "development",
});

const logger = new Logger({ context: "Bootstrap" });

/** A start that can't go on, in the words the person reads. */
class StartRefused extends Error {
	constructor(readonly lines: string[]) {
		super(lines.join(" "));
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** This start put a new version in place, so what stops it from here on leaves that version installed. */
let updated = false;
/** The stop under way. */
let stopSignal: NodeJS.Signals | null = null;

/** A step that a stop lets finish: cut halfway, it would leave the home or the port half taken. */
const step = <A>(run: () => Promise<A>) =>
	Effect.uninterruptible(Effect.promise(run));

/** Takes everything PrismaLens runs on, one after another. What it took is on its scope. */
const start = Effect.gen(function* () {
	/**
	 * PRE-BOOTSTRAP VALIDATION (Fail Fast)
	 * If a critical variable is missing, the process ends here, before anything is built.
	 */
	try {
		getConfig();
	} catch (error) {
		console.error("❌ Environment validation failed before bootstrap:");
		console.error(error.message);
		process.exit(1);
	}

	// One workspace, one process (#605 edge 5): before migrations touch the
	// database. The port goes into the lock so a launcher that finds the
	// workspace held can reach the owner instead of guessing; see the two known
	// gaps documented on `acquireWorkspaceLock`.
	// The marker is written first, even when PRISMALENS_PORT skips its port; `pl pair` reads its id (#763).
	const home = ensureAppDataDir();
	const port = resolvePort(process.env, home);
	const host = getConfig().PRISMALENS_HOST;
	// Released last, or a second `pl up` could open the database while this process still writes to it.
	yield* Effect.acquireRelease(
		takeWorkspace(home, { port, host, installOwner: updateOwner() }),
		() =>
			Effect.sync(() => {
				if (releaseWorkspaceLock())
					logger.info(
						`Workspace lock released${stopSignal ? ` on ${stopSignal}` : ""}`,
					);
			}),
		{ interruptible: true },
	);

	/**
	 * MIGRATE BEFORE ANYTHING OPENS THE DATABASE. `pl up` boots this process on
	 * an end user's machine, where the migration SQL travels inside the package
	 * and is applied programmatically (#335). A current database is a no-op.
	 */
	const migrationStart = performance.now();
	const backupFile = yield* step(async () => {
		try {
			// A rollback cut short finishes first (#766).
			if (completePendingRestore(home))
				logger.warn(
					"Finished restoring the database from an interrupted upgrade rollback.",
				);
			const migration = await runMigrations({
				log: (message) => logger.debug(message),
			});
			if (migration.status === "applied") {
				logger.info(
					`Database migrated: ${migration.applied.join(", ")}${
						migration.backupFile ? ` (backup: ${migration.backupFile})` : ""
					}`,
				);
			}
			return migration.unprovenBackup;
		} catch (error) {
			const refused = error instanceof MigrationError;
			const lines = refused
				? [`Database migration refused [${error.code}]`, error.message]
				: [`Database migration failed: ${errorMessage(error)}`];
			const version = resolveServiceVersion();
			// Another process at the database is no reason to go back.
			const undone =
				updatedFrom(home, version) !== null &&
				!(refused && error.code === "locked");
			throw new StartRefused([
				...(undone
					? undoneUpdateLines({
							home,
							version,
							reason: lines.join(": "),
							data: await dataLeft(),
						})
					: []),
				...lines,
			]);
		}
	});

	const migrationMs = performance.now() - migrationStart;
	const protocol = getConfig().PRISMALENS_PROTOCOL || "http";
	const https = protocol === "https";

	if (https) {
		const keyPath = getConfig().PRISMALENS_SSL_KEY;
		const certPath = getConfig().PRISMALENS_SSL_CERT;

		if (!keyPath || !certPath)
			throw new StartRefused([
				"PRISMALENS_PROTOCOL is https but PRISMALENS_SSL_KEY or PRISMALENS_SSL_CERT is missing.",
			]);
		const found = yield* step(() =>
			Promise.all([access(keyPath), access(certPath)]).then(
				() => true,
				() => false,
			),
		);
		if (!found)
			throw new StartRefused([
				`SSL Key or Cert file not found. Key: ${keyPath}, Cert: ${certPath}`,
			]);
	}

	const refusal = plainLanRefusal(
		host,
		https,
		process.env.PRISMALENS_LAN === "1",
	);
	if (refusal) throw new StartRefused([refusal]);

	// Building the services starts agents, schedules, recovery and cleanup, so an update commits first.
	const version = resolveServiceVersion();
	updated = yield* step(() => activateUpdate(home, version, backupFile));
	if (installChannel() === "installer")
		try {
			finishInstallerSwitch({ dataDir: installerDataDir(), version });
		} catch (error) {
			logger.warn(
				`Couldn't finish switching pl to ${version}: ${errorMessage(error)}`,
			);
		}

	const servicesStart = performance.now();
	const services = yield* openServices;

	const {
		PRISMALENS_PUBLIC_URL: publicUrl,
		PRISMALENS_CORS_ORIGIN: corsOrigins,
		PRISMALENS_ALLOWED_HOSTS: allowedHosts,
		PRISMALENS_DOMAIN: domain,
	} = getConfig();

	// Refused before anything reads it: a wildcard with credentials is a
	// vulnerability, not a configuration.
	if (corsOrigins?.trim() === "*")
		throw new StartRefused([
			'PRISMALENS_CORS_ORIGIN="*" is not allowed with credentials. ' +
				'Use specific origins like "https://example.com,https://app.example.com"',
		]);

	// Host/Origin allowlist, the DNS-rebinding defence: see the middleware for the rules.
	const { hostnames: allowedHostnames, disabled: hostCheckDisabled } =
		resolveAllowedHostnames({
			allowedHosts,
			publicUrl,
			domain,
			corsOrigins,
		});

	if (hostCheckDisabled) {
		logger.warn(
			'PRISMALENS_ALLOWED_HOSTS="*" — the Host/Origin allowlist is DISABLED. ' +
				"This re-opens the DNS-rebinding class against public routes " +
				"(pairing). Prefer listing the hostnames you actually use.",
		);
	}

	const before = (app: Express) => {
		// First, so the allowlist's own 403s carry the security headers too.
		app.use(createHelmetMiddleware({ https }));

		// The UI and JSON compressed: on a phone link the bundle's bytes are the first wait (#1101 cat 12).
		// A live event stream is never buffered for compression.
		app.use(
			compression({
				filter: (req, res) =>
					!String(req.headers.accept ?? "").includes("text/event-stream") &&
					!String(res.getHeader("Content-Type") ?? "").includes(
						"text/event-stream",
					) &&
					compression.filter(req, res),
			}),
		);

		app.use(
			createHostAllowlistMiddleware({
				allowedHostnames,
				disabled: hostCheckDisabled,
			}),
		);

		app.use(
			createCrossSiteMiddleware({
				cookieName: () => services.instanceIdentity.deviceCookie,
			}),
		);

		app.use(
			`/${API_GLOBAL_PREFIX}`,
			createSlowDiagnostics(new Logger({ context: "SlowRequest" })),
		);

		// Where the change stream stood as each API read began: a tab's first connect replays from it (#1181).
		app.use((req: Request, res: Response, next: NextFunction) => {
			if (req.path.startsWith(`/${API_GLOBAL_PREFIX}/`))
				res.setHeader(LIVE_CURSOR_HEADER, liveChanges.cursor());
			next();
		});

		// Off unless an operator asks: the app and API are one origin. An origin granted here is
		// on the Host/Origin allowlist above too, or it would be 403'd before CORS ran.
		if (corsOrigins) {
			const allowedOrigins = corsOrigins
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);

			app.use(
				cors({
					origin: allowedOrigins,
					credentials: true, // Allow cookies for dashboard authentication
					methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
					allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
				}),
			);

			logger.debug(`CORS enabled for origins: ${allowedOrigins.join(", ")}`);
		} else {
			logger.debug(
				"CORS disabled (single-origin serving). Set PRISMALENS_CORS_ORIGIN to " +
					"allow a specific external origin.",
			);
		}
	};

	// A non-loopback bind puts the app on the network. That is a supported
	// opt-in, but it must never be silent: Ollama's default-open bind is how
	// hundreds of thousands of hosts ended up internet-exposed.
	// `pl up` already printed one terminal line, so the detail goes to the log
	// file only: info sits below the quiet console's warn floor (#673).
	if (!isLoopbackBindAddress(host)) {
		const log = process.env.PRISMALENS_BIND_WARNED === "1" ? "info" : "warn";
		logger[log](
			`Binding to ${host} — PrismaLens is reachable from the network, not just this machine. ` +
				(https
					? "It serves HTTPS directly. "
					: "It serves plain HTTP with no TLS, so traffic and the session cookie cross the network in clear, " +
						"and the cookie has no Secure attribute unless PRISMALENS_PUBLIC_URL is https behind a TLS proxy. ") +
				"Keep it behind a trusted network boundary, and list the hostnames " +
				"you reach it by in PRISMALENS_ALLOWED_HOSTS.",
		);
	}

	yield* Effect.promise(() => serveHttp(services, before));
	const { server } = services.http;

	yield* step(() =>
		new Promise<void>((done, fail) => {
			server.once("error", fail);
			server.listen(port, host, () => {
				server.off("error", fail);
				done();
			});
		}).catch((error: unknown) => {
			throw isEaddrinuseError(error)
				? new StartRefused([portTakenText(port, host)])
				: error;
		}),
	);
	try {
		clearKept(home, version);
	} catch (error) {
		logger.warn(
			`Couldn't update the last update's record: ${errorMessage(error)}`,
		);
	}

	const control = process.env.PRISMALENS_DESKTOP_SMOKE_CONTROL;
	if (control && process.env.PRISMALENS_RUN_MODE === "electron") {
		const [worker] = performance.getEntriesByName("dispatch-started");
		const boot = JSON.stringify({
			pid: process.pid,
			migrationMs,
			servicesMs: performance.now() - servicesStart,
			workerReadyAt: worker && performance.timeOrigin + worker.startTime,
		});
		yield* step(() =>
			writeFile(join(control, `boot-${process.pid}.json`), boot),
		);
	}

	// The terminal's socket is an HTTP upgrade, which Express never sees (#931).
	services.terminal.attach(server);

	const protocolDisplay = https ? "https" : "http";
	const urlHost = host.includes(":") ? `[${host}]` : host;
	const readyMessage = `PrismaLens API running on ${protocolDisplay}://${urlHost}:${port} (v${resolveServiceVersion()}, data: ${ensureAppDataDir()}, logs: ${getConfig().PRISMALENS_LOG_FILE_LOCATION})`;
	logger.info(readyMessage);
	// Electron's backend spawn ignores stdout and pipes stderr (`desktop/src/backend.ts`),
	// so quiet mode emits the single ready line to stderr there without duplicating verbose output.
	if (
		process.env.PRISMALENS_RUN_MODE === "electron" &&
		getConfig().PRISMALENS_LOG_CONSOLE === "quiet"
	) {
		process.stderr.write(`INFO: ${readyMessage}\n`);
	}
	// Not awaited: it asks git about each unused copy, and `pl up` waits for this function. It never rejects.
	void services.runWorkspaces.retainFiles();

	if (process.env.NODE_ENV !== "production") {
		const frontendPort = process.env.PRISMALENS_FRONTEND_PORT ?? "3000";
		const link = yield* Effect.promise(() =>
			createPairingLink(prismaPairingStore(services.prisma), {
				label: STARTUP_LINK_LABEL,
				scopes: OPERATOR_SCOPES,
			}),
		);
		logger.info(
			`Open this machine's session: ${buildPairingUrl(`http://localhost:${frontendPort}`, link.token)}`,
		);
	}
	return services;
});

const scope = Scope.makeUnsafe();
let released: Promise<void> | undefined;

/** Gives back, in reverse, all that the start took. Each failure is told, and none keeps the rest from going. */
function release(): Promise<void> {
	released ??= Effect.runPromiseExit(Scope.close(scope, Exit.void)).then(
		async (exit) => {
			if (Exit.isSuccess(exit)) return;
			for (const reason of exit.cause.reasons)
				if (Cause.isDieReason(reason))
					// Under a failed start only a warning: `pl upgrade` quotes the last error a version printed.
					logger[stopSignal ? "error" : "warn"](
						`Shutdown failed: ${errorMessage(reason.defect)}`,
					);
			await Logger.flush();
		},
	);
	return released;
}

/**
 * One stop, from a signal or a launcher, also while PrismaLens starts: the step under way ends and
 * nothing after it begins. Then the signal comes again with nobody listening, for the 128+n exit code.
 */
async function stop(signal: NodeJS.Signals): Promise<void> {
	if (stopSignal) return;
	stopSignal = signal;
	await Effect.runPromise(Fiber.interrupt(starting));
	await release();
	disarmForcedExit();
	for (const name of STOP_SIGNALS) process.off(name, stop);
	const code = restartExitCode();
	if (code !== null) process.exit(code);
	signalProcess(process.pid, signal);
}

async function failStart(error: unknown): Promise<never> {
	// The flush may not hold the event loop open, so a drained loop must still exit 1.
	process.exitCode = 1;
	if (updated)
		logger.error(
			`PrismaLens ${resolveServiceVersion()} is installed and your data is kept, but it couldn't start. Fix the problem below, then start it again.`,
		);
	for (const line of refusalLines(error)) logger.error(line);
	clock.setTimeout(() => process.exit(1), STOP_DEADLINE_MS).unref();
	await release();
	await Logger.flush();
	process.exit(1);
}

function refusalLines(error: unknown): string[] {
	if (error instanceof StartRefused) return error.lines;
	if (!(error instanceof WorkspaceLockedError)) {
		const cause = `Startup failed: ${errorMessage(error)}`;
		if (!(error instanceof UpdateUndone)) return [cause];
		return [
			...undoneUpdateLines({
				home: ensureAppDataDir(),
				version: resolveServiceVersion(),
				reason: cause,
				data: error.data,
			}),
			cause,
		];
	}
	return [
		serviceOwnsWorkspace(ensureAppDataDir()) &&
		process.env.PRISMALENS_SERVICE !== "1"
			? `${error.message} A background service runs on this workspace: see \`pl service status\`.`
			: error.message,
	];
}

// Named one by one: a process should not catch every signal, SIGSEGV for one.
// SIGBREAK is Windows' Ctrl-Break; Windows never delivers SIGTERM.
const STOP_SIGNALS: readonly NodeJS.Signals[] = [
	"SIGTERM",
	"SIGINT",
	...(process.platform === "win32" ? (["SIGBREAK"] as const) : []),
];
for (const signal of STOP_SIGNALS) process.on(signal, stop);
// A second signal, or a stop that takes too long, exits at once: a stop that hangs can't trap someone.
armForcedExitOnSecondSignal(STOP_SIGNALS);
// A launcher's request takes a signal's path, at most once and never as the second signal (#819, #717).
process.on("message", (message) => {
	if (message === LAUNCHER_STOP_MESSAGE) requestStop("SIGTERM");
});

const starting = Effect.runFork(Scope.provide(start, scope));

/**
 * Settles once the API listens, with the services it runs; `pl up` waits on it before probing
 * readiness. A start that fails or is stopped never settles it: the process ends.
 */
export const startup: Promise<RunningServices> = Effect.runPromise(
	Fiber.await(starting),
).then((exit) => {
	if (Exit.isSuccess(exit)) return exit.value;
	return stopSignal
		? new Promise<never>(() => {})
		: failStart(Cause.squash(exit.cause));
});
