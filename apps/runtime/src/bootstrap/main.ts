// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./home-creator.js";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEVICE_KEY_HEADER, LIVE_CURSOR_HEADER } from "@prismalens/wire";
import compression from "compression";
import cors from "cors";
import type { Express, NextFunction, Request, Response } from "express";
import { clearKept, completePendingRestore } from "../cli/upgrade-trial.js";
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
	LAUNCHER_STOP_MESSAGE,
	markWorkspaceStarted,
	portTakenText,
	releaseWorkspaceLock,
	requestStop,
	resolvePort,
	STOP_DEADLINE_MS,
	serviceOwnsWorkspace,
	stopExitCode,
	updateOwner,
	WorkspaceLockedError,
} from "../host/config/index.js";
import { Logger } from "../host/logger/index.js";
import { API_GLOBAL_PREFIX } from "../shared/constants/routes.js";
import { isEaddrinuseError } from "../shared/utils/listen-error.js";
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
import { activateUpdate, CommittedError, takeWorkspace } from "./activation.js";
import { buildRuntime, failureLines, type Runtime } from "./services.js";

// Set service info for all loggers
Logger.setServiceInfo({
	name: "prismalens-api",
	version: resolveServiceVersion(),
	environment: process.env.NODE_ENV ?? "development",
});

/**
 * A launcher's stop request (#819, #717) takes a signal's path once those are listened
 * for, at most once and never as a forcing second signal; before that, exit, and
 * the lock's `exit` listener releases it.
 */
let stopSignalsArmed = false;
process.on("message", (message) => {
	if (message !== LAUNCHER_STOP_MESSAGE) return;
	if (stopSignalsArmed) requestStop("SIGTERM");
	else process.exit(143);
});

// Named one by one: a process should not catch every signal, SIGSEGV for one.
// SIGBREAK is Windows' Ctrl-Break; Windows never delivers SIGTERM.
const STOP_SIGNALS: readonly NodeJS.Signals[] = [
	"SIGTERM",
	"SIGINT",
	...(process.platform === "win32" ? (["SIGBREAK"] as const) : []),
];

const logger = new Logger({ context: "Bootstrap" });
let runtime: Runtime | undefined;
/** This start moved the home to this version, which stays whatever fails after it. */
let updated = false;
/** The stop under way: a start that is still running goes no further, and never returns. */
let ending: Promise<never> | undefined;

function onStopSignal(signal: NodeJS.Signals): void {
	ending ??= shutDown(signal);
}

/**
 * The lock comes off last, or a second `pl up` could open the database while this process still
 * writes to it (#605 edge 5). Then the signal comes again with nobody listening, which gives the
 * conventional 128+n code; Node runs no `exit` listener for that.
 */
async function shutDown(signal: NodeJS.Signals): Promise<never> {
	let failed = false;
	await runtime?.close().catch((error: unknown) => {
		failed = true;
		for (const line of failureLines(error)) logger.error(line);
	});
	if (releaseWorkspaceLock())
		logger.info(`Workspace lock released on ${signal}`);
	await Logger.flush();
	// Otherwise the signal below would count as a second one, which forces an exit.
	disarmForcedExit();
	const code = stopExitCode(failed);
	if (code !== null) process.exit(code);
	for (const each of STOP_SIGNALS) process.off(each, onStopSignal);
	signalProcess(process.pid, signal);
	return new Promise<never>(() => {});
}

/** Ends a start that can't go on. What it built is closed first, so the next start finds a clean stop. */
async function exitWithError(...messages: string[]): Promise<never> {
	// The flush may not hold the event loop open, so a drained loop must still exit 1.
	process.exitCode = 1;
	// The reason goes last: `pl upgrade` quotes the last error a version printed.
	if (updated)
		logger.error(
			`PrismaLens ${resolveServiceVersion()} is installed and your data is kept, but it couldn't start. Fix the problem below, then start it again.`,
		);
	for (const message of messages) logger.error(message);
	clock.setTimeout(() => process.exit(1), STOP_DEADLINE_MS).unref();
	await runtime?.close().catch((error: unknown) => {
		for (const line of failureLines(error)) logger.warn(line);
	});
	await Logger.flush();
	process.exit(1);
}

const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function bootstrap(): Promise<Runtime> {
	/**
	 * PRE-BOOTSTRAP VALIDATION (Fail Fast)
	 * If a critical variable is missing, the process ends here, before anything is built.
	 */
	try {
		getConfig();
	} catch (error) {
		console.error("❌ Environment validation failed before bootstrap:");
		console.error(errorMessage(error));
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
	try {
		await takeWorkspace(home, { port, host, installOwner: updateOwner() });
	} catch (error) {
		if (!(error instanceof WorkspaceLockedError)) throw error;
		await exitWithError(
			serviceOwnsWorkspace(home) && process.env.PRISMALENS_SERVICE !== "1"
				? `${error.message} A background service runs on this workspace: see \`pl service status\`.`
				: error.message,
		);
	}

	// A setting that stops this start is refused before the migration, so the version before it can still run.
	const protocol = getConfig().PRISMALENS_PROTOCOL || "http";
	const https = protocol === "https";

	if (https) {
		const keyPath = getConfig().PRISMALENS_SSL_KEY;
		const certPath = getConfig().PRISMALENS_SSL_CERT;

		if (!keyPath || !certPath) {
			await exitWithError(
				"PRISMALENS_PROTOCOL is https but PRISMALENS_SSL_KEY or PRISMALENS_SSL_CERT is missing.",
			);
		} else if (!(await exists(keyPath)) || !(await exists(certPath))) {
			await exitWithError(
				`SSL Key or Cert file not found. Key: ${keyPath}, Cert: ${certPath}`,
			);
		}
	}

	const refusal = plainLanRefusal(
		host,
		https,
		process.env.PRISMALENS_LAN === "1",
	);
	if (refusal) {
		await exitWithError(refusal);
	}

	const {
		PRISMALENS_PUBLIC_URL: publicUrl,
		PRISMALENS_CORS_ORIGIN: corsOrigins,
	} = getConfig();

	// Refused before anything reads it: a wildcard with credentials is a
	// vulnerability, not a configuration.
	if (corsOrigins?.trim() === "*") {
		await exitWithError(
			'PRISMALENS_CORS_ORIGIN="*" is not allowed with credentials. ' +
				'Use specific origins like "https://example.com,https://app.example.com"',
		);
	}

	// Host/Origin allowlist, the DNS-rebinding defence: see the middleware for the rules.
	const { hostnames: allowedHostnames, disabled: hostCheckDisabled } =
		resolveAllowedHostnames({
			allowedHosts: getConfig().PRISMALENS_ALLOWED_HOSTS,
			publicUrl,
			domain: getConfig().PRISMALENS_DOMAIN,
			corsOrigins,
		});

	if (hostCheckDisabled) {
		logger.warn(
			'PRISMALENS_ALLOWED_HOSTS="*" — the Host/Origin allowlist is DISABLED. ' +
				"This re-opens the DNS-rebinding class against public routes " +
				"(pairing). Prefer listing the hostnames you actually use.",
		);
	}

	/**
	 * MIGRATE BEFORE ANYTHING OPENS THE DATABASE. `pl up` boots this process on
	 * an end user's machine, where the migration SQL travels inside the package
	 * and is applied programmatically (#335). A current database is a no-op.
	 */
	const migrationStart = performance.now();
	let backupFile: string | null = null;
	try {
		// A rollback cut short finishes first (#766).
		if (completePendingRestore(home))
			logger.warn(
				"Finished restoring the database from an interrupted upgrade rollback.",
			);
		const migration = await runMigrations({
			log: (message) => logger.debug(message),
		});
		backupFile = migration.unprovenBackup;
		if (migration.status === "applied") {
			logger.info(
				`Database migrated: ${migration.applied.join(", ")}${
					migration.backupFile ? ` (backup: ${migration.backupFile})` : ""
				}`,
			);
		}
	} catch (error) {
		if (error instanceof MigrationError) {
			await exitWithError(
				`Database migration refused [${error.code}]`,
				error.message,
			);
		}
		await exitWithError(
			`Database migration failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const migrationMs = performance.now() - migrationStart;

	// Building the services starts agents, schedules, recovery and cleanup, so an update commits first.
	const version = resolveServiceVersion();
	try {
		updated = await activateUpdate(home, version, backupFile);
		// Left as starting, it would keep every later launcher waiting, so a failure ends this start.
		markWorkspaceStarted();
	} catch (error) {
		updated ||= error instanceof CommittedError;
		await exitWithError(`Startup failed: ${errorMessage(error)}`);
	}

	for (const signal of STOP_SIGNALS) process.on(signal, onStopSignal);
	// A second signal while the first is still being handled exits immediately,
	// so a shutdown that hangs cannot trap someone at the terminal.
	armForcedExitOnSecondSignal(STOP_SIGNALS);
	stopSignalsArmed = true;

	const servicesStart = performance.now();
	runtime = await buildRuntime();
	if (ending) return ending;
	await runtime.start();
	if (ending) return ending;
	const { services } = runtime;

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
					allowedHeaders: [
						"Content-Type",
						"Authorization",
						"X-Requested-With",
						DEVICE_KEY_HEADER,
					],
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

	await serveHttp(services, before);
	if (ending) return ending;
	const { server } = services.http;

	// Catch EADDRINUSE to print a clear error and exit 1 without stack trace (#237).
	try {
		await new Promise<void>((done, fail) => {
			server.once("error", fail);
			server.listen(port, host, () => {
				server.off("error", fail);
				done();
			});
		});
	} catch (error: unknown) {
		if (isEaddrinuseError(error))
			await exitWithError(portTakenText(port, host));
		throw error;
	}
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
		await writeFile(
			join(control, `boot-${process.pid}.json`),
			JSON.stringify({
				pid: process.pid,
				migrationMs,
				servicesMs: performance.now() - servicesStart,
				workerReadyAt: worker && performance.timeOrigin + worker.startTime,
			}),
		);
	}

	if (ending) return ending;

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
		const link = await createPairingLink(prismaPairingStore(services.prisma), {
			label: STARTUP_LINK_LABEL,
			scopes: OPERATOR_SCOPES,
		});
		logger.info(
			`Open this machine's session: ${buildPairingUrl(`http://localhost:${frontendPort}`, link.token)}`,
		);
	}
	return runtime;
}

/**
 * Settles once the API listens, with what it runs; `pl up` waits on it before probing
 * readiness. A start that fails or is stopped never settles it: the process ends.
 */
export const startup = bootstrap().catch((error: unknown) =>
	// A stop takes the database away from what the start still does: that is no failure.
	ending ? ending : exitWithError(`Startup failed: ${errorMessage(error)}`),
);
