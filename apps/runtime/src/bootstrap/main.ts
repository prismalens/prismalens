// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./home-creator.js";
import * as fs from "node:fs";
import { join } from "node:path";
import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { LIVE_CURSOR_HEADER } from "@prismalens/wire";
import compression from "compression";
import type { NextFunction, Request, Response } from "express";
import { clearKept, completePendingRestore } from "../cli/upgrade-trial.js";
import { InstanceIdentity } from "../host/access/instance-identity.js";
import {
	buildPairingUrl,
	createPairingLink,
	OPERATOR_SCOPES,
	prismaPairingStore,
	STARTUP_LINK_LABEL,
} from "../host/auth/index.js";
import {
	armForcedExitOnSecondSignal,
	ensureAppDataDir,
	getConfig,
	LAUNCHER_STOP_MESSAGE,
	requestStop,
	resolvePort,
	serviceOwnsWorkspace,
	updateOwner,
	WorkspaceLockedError,
} from "../host/config/index.js";
import { Logger } from "../host/logger/index.js";
import { LoggerService } from "../host/logger/integrations/nestjs/index.js";
import { RunWorkspacesService } from "../projects/run-workspaces/run-workspaces.service.js";
import {
	API_GLOBAL_PREFIX,
	API_GLOBAL_PREFIX_EXCLUDE,
	API_ROUTE_OPTIONS,
} from "../shared/constants/routes.js";
import {
	isEaddrinuseError,
	portTakenText,
} from "../shared/utils/listen-error.js";
import { resolveServiceVersion } from "../shared/utils/service-version.js";
import { MigrationError, runMigrations } from "../store/migrator/index.js";
import { PrismaService } from "../store/prisma/prisma.service.js";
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
import { TerminalService } from "../transport/terminal/terminal.service.js";
import { activateUpdate, takeWorkspace } from "./activation.js";
import { AppModule } from "./app.module.js";

// Set service info for all loggers
Logger.setServiceInfo({
	name: "prismalens-api",
	version: resolveServiceVersion(),
	environment: process.env.NODE_ENV ?? "development",
});

/**
 * A launcher's stop request (#819, #717) takes a signal's path once Nest's hooks are
 * armed, at most once and never as a forcing second signal; before that, exit, and
 * the lock's `exit` listener releases it.
 */
let shutdownHooksArmed = false;
process.on("message", (message) => {
	if (message !== LAUNCHER_STOP_MESSAGE) return;
	if (shutdownHooksArmed) requestStop("SIGTERM");
	else process.exit(143);
});

async function exitWithError(
	logger: Logger,
	...messages: string[]
): Promise<never> {
	// The flush may not hold the event loop open, so a drained loop must still exit 1.
	process.exitCode = 1;
	for (const message of messages) logger.error(message);
	await Logger.flush();
	process.exit(1);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function bootstrap() {
	/**
	 * PRE-BOOTSTRAP VALIDATION (Fail Fast)
	 * This runs BEFORE NestJS even starts. If a critical variable is missing,
	 * the process crashes here without wasting memory on the Nest container.
	 */
	try {
		getConfig();
	} catch (error) {
		console.error("❌ Environment validation failed before bootstrap:");
		console.error(error.message);
		process.exit(1);
	}

	const logger = new Logger({ context: "Bootstrap" });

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
			logger,
			serviceOwnsWorkspace(home) && process.env.PRISMALENS_SERVICE !== "1"
				? `${error.message} A background service runs on this workspace: see \`pl service status\`.`
				: error.message,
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
		backupFile = migration.backupFile;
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
				logger,
				`Database migration refused [${error.code}]`,
				error.message,
			);
		}
		await exitWithError(
			logger,
			`Database migration failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const migrationMs = performance.now() - migrationStart;
	// Create an initial context to read config before creating the full app (optional pattern)
	// or just use process.env here if we want to bootstrap create method options.
	// However, pure Nest approach is passing httpsOptions to factory.
	// Let's read env vars directly for bootstrap config to keep it simple and robust
	// as ConfigService isn't available until App is created.

	const protocol = getConfig().PRISMALENS_PROTOCOL || "http";
	let httpsOptions: { key: Buffer; cert: Buffer } | undefined;

	if (protocol === "https") {
		const keyPath = getConfig().PRISMALENS_SSL_KEY;
		const certPath = getConfig().PRISMALENS_SSL_CERT;

		if (keyPath && certPath) {
			if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
				httpsOptions = {
					key: fs.readFileSync(keyPath),
					cert: fs.readFileSync(certPath),
				};
			} else {
				await exitWithError(
					logger,
					`SSL Key or Cert file not found. Key: ${keyPath}, Cert: ${certPath}`,
				);
			}
		} else {
			await exitWithError(
				logger,
				"PRISMALENS_PROTOCOL is https but PRISMALENS_SSL_KEY or PRISMALENS_SSL_CERT is missing.",
			);
		}
	}

	const refusal = plainLanRefusal(
		host,
		Boolean(httpsOptions),
		process.env.PRISMALENS_LAN === "1",
	);
	if (refusal) {
		await exitWithError(logger, refusal);
	}

	// Building the services starts agents, schedules, recovery and cleanup, so an update commits first.
	const version = resolveServiceVersion();
	let updated = false;
	try {
		updated = await activateUpdate(home, version, backupFile);
	} catch (error) {
		await exitWithError(logger, `Startup failed: ${errorMessage(error)}`);
	}
	// The reason goes last: `pl upgrade` quotes the last error a version printed.
	const failStart = (reason: string) =>
		exitWithError(
			logger,
			...(updated
				? [
						`PrismaLens ${version} is installed and your data is kept, but it couldn't start. Fix the problem below, then start it again.`,
					]
				: []),
			reason,
		);

	const nestStart = performance.now();
	const app = await NestFactory.create(AppModule, {
		httpsOptions,
		bodyParser: false, // Required for oRPC to handle body parsing
		// Set at creation so a provider that fails to construct reaches the log file;
		// abortOnError off lets that record flush before the exit.
		logger: new LoggerService(),
		abortOnError: false,
		// A browser holding an event stream open would otherwise keep close() waiting forever (walk f20).
		forceCloseConnections: true,
		...API_ROUTE_OPTIONS,
	}).catch((error: unknown) =>
		failStart(`Startup failed: ${errorMessage(error)}`),
	);

	const configService = app.get(ConfigService);

	// Load encrypted LLM credentials from DB into process.env

	const publicUrl = configService.get<string>("PRISMALENS_PUBLIC_URL");
	const corsOrigins = configService.get<string>("PRISMALENS_CORS_ORIGIN");

	// Refused before anything reads it: a wildcard with credentials is a
	// vulnerability, not a configuration.
	if (corsOrigins?.trim() === "*") {
		await failStart(
			'PRISMALENS_CORS_ORIGIN="*" is not allowed with credentials. ' +
				'Use specific origins like "https://example.com,https://app.example.com"',
		);
	}

	// Security response headers. Registered first so every response carries
	// them — including the allowlist's own 403s, which would otherwise leak
	// `X-Powered-By` and ship without a CSP.
	app.use(createHelmetMiddleware({ https: Boolean(httpsOptions) }));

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

	// Host/Origin allowlist — DNS-rebinding defence. Runs before any guard,
	// pipe, route or static asset sees the request; helmet ahead of it only
	// sets response headers. See the middleware for the rules.
	const { hostnames: allowedHostnames, disabled: hostCheckDisabled } =
		resolveAllowedHostnames({
			allowedHosts: configService.get<string>("PRISMALENS_ALLOWED_HOSTS"),
			publicUrl,
			domain: configService.get<string>("PRISMALENS_DOMAIN"),
			corsOrigins,
		});

	if (hostCheckDisabled) {
		logger.warn(
			'PRISMALENS_ALLOWED_HOSTS="*" — the Host/Origin allowlist is DISABLED. ' +
				"This re-opens the DNS-rebinding class against public routes " +
				"(pairing). Prefer listing the hostnames you actually use.",
		);
	}

	app.use(
		createHostAllowlistMiddleware({
			allowedHostnames,
			disabled: hostCheckDisabled,
		}),
	);

	const instance = app.get(InstanceIdentity);
	app.use(
		createCrossSiteMiddleware({
			cookieName: () => instance.deviceCookie,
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

	// Cross-origin access to the API is OFF unless an operator asks for it.
	// The app serves the SPA and the API from one origin, so the
	// browser never makes a cross-origin call to these routes — in dev the Vite
	// server proxies `/api` rather than fetching it cross-origin.
	// Whatever is granted here is also on the Host/Origin allowlist above, or
	// the grant would be 403'd before CORS ever ran.
	if (corsOrigins) {
		const allowedOrigins = corsOrigins
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);

		app.enableCors({
			origin: allowedOrigins,
			credentials: true, // Allow cookies for dashboard authentication
			methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
			allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
		});

		logger.debug(`CORS enabled for origins: ${allowedOrigins.join(", ")}`);
	} else {
		logger.debug(
			"CORS disabled (single-origin serving). Set PRISMALENS_CORS_ORIGIN to " +
				"allow a specific external origin.",
		);
	}

	// Global validation pipe
	app.useGlobalPipes(
		new ValidationPipe({
			whitelist: true,
			transform: true,
			forbidNonWhitelisted: true,
		}),
	);

	// API prefix
	app.setGlobalPrefix(API_GLOBAL_PREFIX, {
		exclude: API_GLOBAL_PREFIX_EXCLUDE,
	});

	// A non-loopback bind puts the app on the network. That is a supported
	// opt-in, but it must never be silent: Ollama's default-open bind is how
	// hundreds of thousands of hosts ended up internet-exposed.
	// `pl up` already printed one terminal line, so the detail goes to the log
	// file only: info sits below the quiet console's warn floor (#673).
	if (!isLoopbackBindAddress(host)) {
		const log = process.env.PRISMALENS_BIND_WARNED === "1" ? "info" : "warn";
		logger[log](
			`Binding to ${host} — PrismaLens is reachable from the network, not just this machine. ` +
				(httpsOptions
					? "It serves HTTPS directly. "
					: "It serves plain HTTP with no TLS, so traffic and the session cookie cross the network in clear, " +
						"and the cookie has no Secure attribute unless PRISMALENS_PUBLIC_URL is https behind a TLS proxy. ") +
				"Keep it behind a trusted network boundary, and list the hostnames " +
				"you reach it by in PRISMALENS_ALLOWED_HOSTS.",
		);
	}

	/**
	 * An ordinary stop releases the workspace lock (#605 edge 5).
	 *
	 * Node does not run `exit` listeners for a signal-terminated process, so
	 * before this every Ctrl-C and every `systemctl stop` left the lock file
	 * behind and the next boot had to reclaim it as stale. Nest's own shutdown
	 * hooks are the path: they run `onApplicationShutdown` — where
	 * `WorkspaceLockShutdownService` releases the lock, last, after the app has
	 * closed — and then re-raise the signal with no listener attached, so the
	 * process exits with the conventional 128+n code rather than 0.
	 *
	 * The signal list is explicit. Nest's default is all eleven of its
	 * `ShutdownSignal` values, which includes `SIGILL`, `SIGBUS`, `SIGFPE` and
	 * `SIGSEGV` — signals a process should not be catching. `SIGBREAK` is
	 * Windows' Ctrl-Break; `SIGTERM` is never delivered there but registering
	 * for it is harmless, so there is no platform branch beyond that.
	 */
	const stopSignals: NodeJS.Signals[] = [
		"SIGTERM",
		"SIGINT",
		...(process.platform === "win32" ? (["SIGBREAK"] as const) : []),
	];
	app.enableShutdownHooks(stopSignals);
	// A second signal while the first is still being handled exits immediately,
	// so a shutdown that hangs cannot trap someone at the terminal. Disarmed by
	// the shutdown hook just before Nest re-raises.
	armForcedExitOnSecondSignal(stopSignals);
	shutdownHooksArmed = true;

	// Catch EADDRINUSE to print a clear error and exit 1 without stack trace (#237).
	try {
		await app.listen(port, host);
	} catch (error: unknown) {
		await failStart(
			isEaddrinuseError(error)
				? portTakenText(port, host)
				: `Startup failed: ${errorMessage(error)}`,
		);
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
		fs.writeFileSync(
			join(control, `boot-${process.pid}.json`),
			JSON.stringify({
				pid: process.pid,
				migrationMs,
				nestMs: performance.now() - nestStart,
				workerReadyAt: worker && performance.timeOrigin + worker.startTime,
			}),
		);
	}

	// The terminal's socket is an HTTP upgrade, which Express never sees (#931).
	app.get(TerminalService).attach(app.getHttpServer());

	const protocolDisplay = httpsOptions ? "https" : "http";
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
	void app.get(RunWorkspacesService).retainFiles();

	if (process.env.NODE_ENV !== "production") {
		const frontendPort = process.env.PRISMALENS_FRONTEND_PORT ?? "3000";
		const link = await createPairingLink(
			prismaPairingStore(app.get(PrismaService)),
			{ label: STARTUP_LINK_LABEL, scopes: OPERATOR_SCOPES },
		);
		logger.info(
			`Open this machine's session: ${buildPairingUrl(`http://localhost:${frontendPort}`, link.token)}`,
		);
	}
}

/** Settles once the API listens; `pl up` waits on it before probing readiness. */
export const startup = bootstrap();
