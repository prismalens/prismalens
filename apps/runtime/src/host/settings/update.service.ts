// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Install and restart from the app (#724) and About's update controls
 * (#1024 E). Host only, installer copies only, idle only; an install drains
 * dispatch first, and anything that goes wrong before the exit restores it.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import {
	Inject,
	Injectable,
	type OnModuleDestroy,
	type OnModuleInit,
	Optional,
} from "@nestjs/common";
import type {
	About,
	QuitCheck,
	UpdateAutoInstall,
	UpdateInstallAvailability,
	UpdateInstallStatus,
	UpdatePrefs,
} from "@prismalens/wire";
import { AgentInstallService } from "../../agents/harness/agent-install.service.js";
import type { ManagedAgentsService } from "../../agents/harness/managed-agents.service.js";
import { MANAGED_AGENTS } from "../../agents/harness/managed-agents.token.js";
import { AdmissionService } from "../../bootstrap/lifecycle/admission.service.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import * as clock from "../clock.js";
import { rm } from "../config/held-files.js";
import {
	autoInstallBlockedBy,
	effectiveUpdateChannel,
	getAppDataDir,
	homeFile,
	installChannel,
	installerArgv,
	installerDataDir,
	installerEnv,
	isNewer,
	nightlyBlockedBy,
	nightlyBlockedText,
	RESTART_EXIT_CODE,
	readWindowsUnit,
	releaseNotesFor,
	requestRestartExit,
	resolvePort,
	serviceManagerKind,
	serviceUnitPath,
	UPDATE_PATHS,
	underServiceManager,
	updateCheckDisabledBy,
	updateOwner,
	upgradeCommand,
	writeUpdateChannel,
} from "../config/index.js";
import { Logger } from "../logger/index.js";
import { AboutService, resolveLogDir } from "./about.service.js";
import {
	type HandoffConfig,
	RESULT_FILE,
	readHandoffResult,
	switchWrappers,
	systemdHandoffArgv,
	systemdHandoffUnit,
} from "./update-handoff.js";

const PREFS_KEY = "update.prefs";
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const HEALTH_DEADLINE_MS = 120_000;
const SYSTEMD_RUN_TIMEOUT_MS = 30_000;
const AUTO_CHECK_MS = 60_000;

/** A refusal the controller maps to an HTTP status. */
export class UpdateRefused extends Error {
	constructor(
		readonly code: "FORBIDDEN" | "CONFLICT" | "BAD_REQUEST",
		message: string,
	) {
		super(message);
	}
}

interface StoredPrefs {
	autoInstall: UpdateAutoInstall;
	checkForUpdates: boolean;
}

const DEFAULT_PREFS: StoredPrefs = {
	autoInstall: "notify",
	checkForUpdates: true,
};

/** About's update preferences, as stored. */
async function updatePrefs(
	prisma: Pick<PrismaService, "setting">,
): Promise<StoredPrefs> {
	const row = await prisma.setting.findUnique({ where: { key: PREFS_KEY } });
	if (!row) return DEFAULT_PREFS;
	try {
		const raw = JSON.parse(row.value) as Partial<StoredPrefs>;
		return {
			autoInstall: raw.autoInstall === "idle" ? "idle" : "notify",
			checkForUpdates: raw.checkForUpdates !== false,
		};
	} catch {
		return DEFAULT_PREFS;
	}
}

/**
 * The one gate every update lookup reads, app and agents alike: the env switches,
 * then About's Check for updates row (#1323). A caller that also uses other prefs
 * passes the snapshot it read, so one decision never mixes two saves.
 */
export function checksOnFor(
	prefs: Pick<StoredPrefs, "checkForUpdates">,
	env: NodeJS.ProcessEnv,
): boolean {
	return updateCheckDisabledBy(env) === null && prefs.checkForUpdates;
}

/** `checksOnFor` over a fresh read, for a caller that needs no other pref. */
export async function updateChecksOn(
	prisma: Pick<PrismaService, "setting">,
	env: NodeJS.ProcessEnv,
): Promise<boolean> {
	if (updateCheckDisabledBy(env) !== null) return false;
	return checksOnFor(await updatePrefs(prisma), env);
}

@Injectable()
export class UpdateService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(UpdateService.name);
	private readonly version = resolveServiceVersion();
	private status: Omit<UpdateInstallStatus, "draining" | "upgradeCommand"> = {
		phase: "idle",
		version: this.version,
	};
	private quietSince = clock.now();
	private nextAgentSweep = clock.now() + 3_600_000;
	/** Install when idle, chosen on About; held in memory, so a restart drops it. */
	private idleFor: string | null = null;
	private cutting = false;
	private timer: NodeJS.Timeout | undefined;

	// Fields rather than constructor parameters: Nest would try to inject them. Tests set them.
	env: NodeJS.ProcessEnv = process.env;
	platform: NodeJS.Platform = process.platform;
	fetchImpl: typeof fetch = fetch;
	now: () => number = clock.now;
	spawnImpl: typeof spawn = spawn;
	/** Starts Nest's ordinary shutdown; the lock hook then exits with the restart code. */
	shutdown: () => void = () => {
		clock.setTimeout(() => process.emit("SIGTERM", "SIGTERM"), 500).unref();
	};
	/** The detached handoff; its own file, run by this Node after the API is gone. */
	handoffScript = fileURLToPath(
		new URL("./update-handoff.js", import.meta.url),
	);

	constructor(
		private readonly prisma: PrismaService,
		private readonly about: AboutService,
		@Optional() private readonly admission?: AdmissionService,
		@Optional() private readonly agents?: AgentInstallService,
		@Optional()
		@Inject(MANAGED_AGENTS)
		private readonly managed?: ManagedAgentsService,
	) {}

	onModuleInit(): void {
		this.timer = clock.setInterval(
			() => void this.autoInstallTick(),
			AUTO_CHECK_MS,
		);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		clock.clearInterval(this.timer);
	}

	async prefs(): Promise<StoredPrefs> {
		return updatePrefs(this.prisma);
	}

	async setPrefs(input: UpdatePrefs, host: boolean): Promise<About> {
		if (!host)
			throw new UpdateRefused(
				"FORBIDDEN",
				"Only the owner can change updates.",
			);
		const { channel, ...rest } = input;
		if (channel) {
			// The workspace file, not the DB: `pl upgrade` reads it without the API.
			const owner = updateOwner(this.env);
			if (channel === "nightly" && nightlyBlockedBy(owner))
				throw new UpdateRefused(
					"BAD_REQUEST",
					nightlyBlockedText(owner) ?? "This copy can't follow nightly.",
				);
			writeUpdateChannel(getAppDataDir(), channel);
		}
		const next = { ...(await this.prefs()), ...rest };
		const value = JSON.stringify(next);
		await this.prisma.setting.upsert({
			where: { key: PREFS_KEY },
			update: { value, type: "json" },
			create: { key: PREFS_KEY, value, type: "json", category: "general" },
		});
		return this.aboutFor(host);
	}

	/**
	 * Drains admission first, so no turn can start between this answer and the backend's exit;
	 * the desktop stops the backend right after asking.
	 */
	async quitCheck(): Promise<QuitCheck> {
		this.admission?.drain();
		return { decision: (await this.live()) ? "busy" : "idle" };
	}

	/** A run is live: one this loop holds, or a row still marked running. */
	private async live(): Promise<boolean> {
		return (await this.liveTurns()) > 0;
	}

	private async liveTurns(): Promise<number> {
		const held = this.admission?.running() ?? 0;
		const running = await this.prisma.thread.count({
			where: { status: "running" },
		});
		return Math.max(held, running);
	}

	private inProgress(): boolean {
		return ["downloading", "verifying", "installing", "restarting"].includes(
			this.status.phase,
		);
	}

	private async availability(
		host: boolean,
		prefs: StoredPrefs,
	): Promise<UpdateInstallAvailability> {
		if (installChannel(this.env) !== "installer" || this.inOwnUnit())
			return { available: false, blockedBy: "not_installer" };
		if (!host) return { available: false, blockedBy: "not_host" };
		if (!checksOnFor(prefs, this.env))
			return { available: false, blockedBy: "disabled" };
		if (this.inProgress()) return { available: false, blockedBy: "busy" };
		const liveTurns = await this.liveTurns();
		return {
			available: true,
			...(liveTurns > 0 ? { liveTurns } : {}),
			...(this.idleFor ? { idleFor: this.idleFor } : {}),
		};
	}

	/**
	 * True as the main process of a systemd unit `pl service` didn't write: systemd kills the
	 * handoff with the unit, and nothing here knows how to start that unit again.
	 */
	private inOwnUnit(): boolean {
		return (
			this.platform === "linux" &&
			!underServiceManager(this.env) &&
			this.env.SYSTEMD_EXEC_PID === String(process.pid)
		);
	}

	/** About, with the release notes, the install verdict for this caller and the preferences. */
	async aboutFor(host: boolean, force = false): Promise<About> {
		const prefs = await this.prefs();
		const about = await this.about.get({
			checkEnabled: prefs.checkForUpdates,
			force,
		});
		// Any other offer drops the hold, so it never installs a version the person didn't pick.
		if (
			this.idleFor &&
			about.update.check === "checked" &&
			about.update.latest !== this.idleFor
		)
			this.idleFor = null;
		const notes =
			about.update.available && about.update.latest
				? await releaseNotesFor(
						getAppDataDir(),
						about.update.latest,
						this.fetchImpl,
						this.now(),
					)
				: null;
		return {
			...about,
			update: {
				...about.update,
				notes: notes?.notes ?? null,
				publishedAt: notes?.publishedAt ?? null,
				install: await this.availability(host, prefs),
			},
			autoInstall: prefs.autoInstall,
		};
	}

	getStatus(): UpdateInstallStatus {
		const channel = installChannel(this.env);
		const base = {
			...this.status,
			draining: this.admission?.draining ?? false,
			upgradeCommand: upgradeCommand(
				channel,
				this.platform,
				undefined,
				this.selectedChannel(),
				this.version,
			),
		};
		if (this.status.phase !== "idle") return base;
		// A handoff that failed after the old process exited left its verdict here.
		const result = readHandoffResult(getAppDataDir());
		if (result?.result === "failed" && isNewer(result.to, this.version))
			return {
				...base,
				phase: "failed",
				version: result.to,
				error: result.reason,
			};
		return base;
	}

	private selectedChannel() {
		return effectiveUpdateChannel(
			getAppDataDir(),
			updateOwner(this.env),
			this.env,
			this.version,
		);
	}

	/** The button's path (#724): the caller's checks, then the same install the timer uses. */
	async install(
		version: string,
		host: boolean,
		whenBusy?: "idle" | "stop",
	): Promise<UpdateInstallStatus> {
		const prefs = await this.prefs();
		const assertAvailable = async (settings: StoredPrefs) => {
			const verdict = await this.availability(host, settings);
			if (verdict.available) return;
			const message = {
				not_installer: this.inOwnUnit()
					? `PrismaLens runs in your own systemd unit, which would stop the update partway. Stop the unit, run \`${this.getStatus().upgradeCommand}\`, then start it again.`
					: "Only an installer copy installs from here; run the upgrade command instead.",
				not_host: "Only the owner can install an update.",
				disabled: "Update checks are off.",
				busy: "A run is live or an install is under way; try again once it ends.",
			}[verdict.blockedBy ?? "busy"];
			throw new UpdateRefused(
				verdict.blockedBy === "not_host" ? "FORBIDDEN" : "CONFLICT",
				message,
			);
		};
		await assertAvailable(prefs);
		const { update, updateChannel } = await this.about.get({
			checkEnabled: prefs.checkForUpdates,
		});
		if (
			update.check !== "checked" ||
			!update.available ||
			update.latest !== version
		)
			throw new UpdateRefused(
				"BAD_REQUEST",
				`${version} isn't the newer release this copy last saw.`,
			);
		await assertAvailable(await this.prefs());
		const turns = await this.liveTurns();
		// Checked after the last await, so a switch during the count can't install the old channel.
		if (updateChannel?.current !== this.selectedChannel())
			throw new UpdateRefused(
				"CONFLICT",
				"The update channel changed during the check. Check again before installing.",
			);
		const ahead = this.receiptAhead();
		if (ahead)
			throw new UpdateRefused(
				"CONFLICT",
				`The installer last installed ${ahead}, but this copy runs ${this.version}. Restart PrismaLens, or run the upgrade command from a terminal.`,
			);
		if (turns > 0 && !whenBusy)
			throw new UpdateRefused(
				"CONFLICT",
				`${turns === 1 ? "1 turn is" : `${turns} turns are`} running. Installing now stops them; each can continue once after the restart.`,
			);
		if (turns > 0 && whenBusy === "idle") {
			if (this.inProgress())
				throw new UpdateRefused("CONFLICT", "An install is already under way.");
			this.idleFor = version;
			return this.getStatus();
		}
		// Stop them and install: the exit cuts each turn, and boot recovery continues it once (#981).
		if (!this.start(version, turns > 0))
			throw new UpdateRefused("CONFLICT", "An install is already under way.");
		this.idleFor = null;
		return this.getStatus();
	}

	/** Takes back Install when idle; once the held install has begun it can't be. */
	cancelHeld(host: boolean): UpdateInstallStatus {
		if (!host)
			throw new UpdateRefused(
				"FORBIDDEN",
				"Only the owner can install an update.",
			);
		if (this.inProgress())
			throw new UpdateRefused(
				"CONFLICT",
				"The turns ended and the install has begun, so it can't be cancelled now.",
			);
		this.idleFor = null;
		return this.getStatus();
	}

	/** Checks and claims in one synchronous step: the awaits before it let a second caller in. */
	private start(version: string, cutting = false): boolean {
		if (this.inProgress()) return false;
		this.cutting = cutting;
		this.admission?.drain();
		this.status = { phase: "downloading", version };
		void this.runInstall(version);
		return true;
	}

	/** Every failure before the exit puts the `pl` wrappers back on the running version. */
	private fail(version: string, error: string): void {
		const runtimeRoot = join(
			installerDataDir(this.env, this.platform),
			"runtime",
		);
		const binDir = this.binDir();
		if (
			binDir &&
			version !== this.version &&
			existsSync(join(runtimeRoot, version))
		) {
			const back = switchWrappers(
				binDir,
				runtimeRoot,
				version,
				this.version,
				join(runtimeRoot, ".."),
			);
			if (back) error = `${error} (${back})`;
		}
		this.admission?.restore();
		this.cutting = false;
		this.status = { phase: "failed", version, error };
		this.logger.warn(`Update to ${version} failed: ${error}`);
	}

	private async runInstall(version: string): Promise<void> {
		const startedAt = this.now();
		const result = await this.runInstaller(version).catch(
			(e: Error) => e.message,
		);
		if (result !== null) return this.fail(version, result);

		const runtimeRoot = join(
			installerDataDir(this.env, this.platform),
			"runtime",
		);
		const pl = join(
			runtimeRoot,
			version,
			"bin",
			this.platform === "win32" ? "pl.cmd" : "pl",
		);
		if (!existsSync(pl))
			return this.fail(version, `The installer finished but ${pl} is missing.`);

		// Admission was drained, so only work that bypassed dispatch can be live now.
		if (!this.cutting && (await this.live()))
			return this.fail(
				version,
				`A run started during the install, so PrismaLens kept running ${this.version}.`,
			);

		this.status = { phase: "restarting", version };
		const workspaceDir = getAppDataDir();
		const managed = underServiceManager(this.env);
		const cfg: HandoffConfig = {
			pid: process.pid,
			mode: managed
				? (serviceManagerKind(this.platform) ?? "terminal")
				: "terminal",
			from: this.version,
			to: version,
			healthUrl: this.healthUrl(),
			workspaceDir,
			startedAt,
			deadlineMs: HEALTH_DEADLINE_MS,
			logPath: join(
				resolveLogDir(this.env, workspaceDir),
				"update-restart.log",
			),
			binDir: this.binDir() ?? join(runtimeRoot, "..", "bin"),
			runtimeRoot,
			upArgs: this.upArgs(),
			platform: this.platform,
			uid: process.getuid?.() ?? 0,
			serviceToken: readWindowsUnit(serviceUnitPath() ?? "")?.token,
		};
		const cfgPath = join(workspaceDir, UPDATE_PATHS.handoff);
		try {
			writeFileSync(homeFile(workspaceDir, RESULT_FILE), "{}\n");
			writeFileSync(cfgPath, JSON.stringify(cfg));
			const handoff = [process.execPath, this.handoffScript, cfgPath];
			if (cfg.mode === "systemd") {
				await this.runToEnd(systemdHandoffArgv(handoff, this.env));
			} else {
				this.spawnImpl(handoff[0], handoff.slice(1), {
					detached: true,
					stdio: "ignore",
					windowsHide: true,
				}).unref();
			}
		} catch (e) {
			if (cfg.mode === "systemd") await this.callOffHandoff(cfgPath);
			return this.fail(
				version,
				`Couldn't start the restart: ${(e as Error).message}`,
			);
		}
		this.logger.info(`Installed ${version}; restarting into it`);
		requestRestartExit(managed ? RESTART_EXIT_CODE : 0);
		this.shutdown();
	}

	/**
	 * systemd may still start a unit whose `systemd-run` gave up, and that handoff would stop this
	 * version. Without its config it exits at once; one that already read it is stopped.
	 */
	private async callOffHandoff(cfgPath: string): Promise<void> {
		await rm(cfgPath, { force: true }).catch(() => {});
		const stop = ["systemctl", "--user", "stop", systemdHandoffUnit()];
		// It fails when there is no such unit, the usual case.
		await this.runToEnd(stop).catch(() => {});
	}

	/** Rejects, with what `argv` said, unless it exits 0. */
	private runToEnd(argv: string[]): Promise<void> {
		return new Promise((resolve, reject) => {
			const child = this.spawnImpl(argv[0], argv.slice(1), {
				stdio: ["ignore", "ignore", "pipe"],
				windowsHide: true,
			});
			let said = "";
			child.stderr?.on("data", (chunk: Buffer) => {
				said = `${said}${chunk}`.slice(-1_000);
			});
			const settle = (failure?: string) => {
				clock.clearTimeout(timer);
				if (failure === undefined) return resolve();
				const last = said.trim().split("\n").at(-1);
				reject(
					new Error(`${argv[0]} ${failure}${last ? `: ${last.trim()}` : ""}`),
				);
			};
			const timer = clock.setTimeout(() => {
				child.kill();
				settle("didn't finish");
			}, SYSTEMD_RUN_TIMEOUT_MS);
			child.on("error", (error) => settle(`couldn't run (${error.message})`));
			child.on("close", (code) =>
				settle(code === 0 ? undefined : `exited with code ${code}`),
			);
		});
	}

	/** The installer for `version`, with its progress lines mapped to phases; null on success. */
	private runInstaller(version: string): Promise<string | null> {
		const argv = installerArgv(
			version,
			this.platform,
			this.env.PRISMALENS_INSTALLER_SCRIPT,
		);
		return new Promise((resolve) => {
			let child: ChildProcess;
			try {
				child = this.spawnImpl(argv[0], argv.slice(1), {
					env: {
						...installerEnv(this.env, this.platform),
						PRISMALENS_VERSION: version,
					},
					stdio: ["ignore", "pipe", "pipe"],
					windowsHide: true,
				});
			} catch (e) {
				resolve(`Couldn't run the installer: ${(e as Error).message}`);
				return;
			}
			let last = "";
			const read = (chunk: Buffer) => {
				for (const line of chunk.toString("utf8").split(/\r?\n/)) {
					const text = stripVTControlCharacters(line).trim();
					if (!text) continue;
					last = text;
					if (/verifying/i.test(text) && this.status.phase === "downloading")
						this.status = { phase: "verifying", version };
					if (/installing to/i.test(text))
						this.status = { phase: "installing", version };
				}
			};
			child.stdout?.on("data", read);
			child.stderr?.on("data", read);
			const timer = clock.setTimeout(() => {
				child.kill();
				resolve("The installer took longer than 10 minutes and was stopped.");
			}, INSTALL_TIMEOUT_MS);
			timer.unref?.();
			child.on("error", (e) => {
				clock.clearTimeout(timer);
				resolve(`Couldn't run the installer: ${e.message}`);
			});
			child.on("exit", (code) => {
				clock.clearTimeout(timer);
				resolve(
					code === 0 ? null : last || `The installer exited with code ${code}.`,
				);
			});
		});
	}

	private receipt(key: string): string | null {
		try {
			const receipt = readFileSync(
				join(installerDataDir(this.env, this.platform), "receipt"),
				"utf8",
			);
			return (
				new RegExp(`^${key}=(.+)$`, "m").exec(receipt)?.[1]?.trim() ?? null
			);
		} catch {
			return null;
		}
	}

	private binDir(): string | null {
		return this.receipt("bin_dir");
	}

	/**
	 * The installer keeps only the new runtime and the receipt's, so a receipt
	 * ahead of the running copy would let it delete the runtime this process runs from.
	 */
	private receiptAhead(): string | null {
		const recorded = this.receipt("version");
		return recorded && recorded !== this.version ? recorded : null;
	}

	private healthUrl(): string {
		const port = resolvePort(this.env, getAppDataDir());
		const host =
			this.env.PRISMALENS_HOST &&
			!["0.0.0.0", "::"].includes(this.env.PRISMALENS_HOST)
				? this.env.PRISMALENS_HOST
				: "127.0.0.1";
		const protocol =
			this.env.PRISMALENS_PROTOCOL === "https" ? "https" : "http";
		return `${protocol}://${host.includes(":") ? `[${host}]` : host}:${port}/api/instance`;
	}

	/** `pl up`'s own arguments, opened without a browser: the old page reloads itself. */
	private upArgs(): string[] {
		const args = process.argv.slice(2);
		const up =
			args[0] === "up"
				? args
				: ["up", ...args.filter((a) => a.startsWith("--"))];
		return up.includes("--no-open") ? up : [...up, "--no-open"];
	}

	private async tickPrefs() {
		return this.prefs().catch((error) => {
			this.logger.warn(`Could not read update preferences: ${String(error)}`);
			return null;
		});
	}

	/** The person's Install when idle: their version, on the first tick with no turn running. */
	private async installHeld(version: string): Promise<boolean> {
		const prefs = await this.tickPrefs();
		if (!prefs) return false;
		const { update, updateChannel } = await this.about.get({
			checkEnabled: prefs.checkForUpdates,
		});
		if (update.latest !== version || !update.available) {
			if (this.idleFor === version) this.idleFor = null;
			return false;
		}
		const now = await this.tickPrefs();
		if (!now || !checksOnFor(now, this.env)) return false;
		if (await this.live().catch(() => true)) return false;
		// The hold may have been taken back or replaced while this tick awaited.
		if (
			this.idleFor !== version ||
			updateChannel?.current !== this.selectedChannel() ||
			this.receiptAhead() ||
			!this.start(version)
		)
			return false;
		this.idleFor = null;
		this.logger.info(`Installing ${version}: the turns it waited for ended`);
		return true;
	}

	/** About's "Install automatically when idle": the same install, once quiet for 15 minutes. */
	async autoInstallTick(): Promise<boolean> {
		const now = this.now();
		if (this.agents && now >= this.nextAgentSweep) {
			this.nextAgentSweep = now + 3_600_000;
			void this.agents
				.sweep()
				.catch((error) =>
					this.logger.warn(`Could not sweep agent copies: ${String(error)}`),
				);
		}
		const prefs = await this.tickPrefs();
		if (prefs && checksOnFor(prefs, this.env))
			void this.agents
				?.refresh()
				.catch((error) =>
					this.logger.warn(`Could not refresh agent updates: ${String(error)}`),
				);
		if (prefs?.autoInstall === "idle" && checksOnFor(prefs, this.env))
			void this.managed
				?.applyWhenIdle(async () => {
					// Asked before each start: "Notify me" saved meanwhile stops the rest.
					const latest = await this.tickPrefs();
					return (
						latest?.autoInstall === "idle" && checksOnFor(latest, this.env)
					);
				})
				.catch((error) =>
					this.logger.warn(`Could not apply agent updates: ${String(error)}`),
				);
		if (await this.live().catch(() => true)) {
			this.quietSince = now;
			return false;
		}
		if (this.idleFor) return this.installHeld(this.idleFor);
		const blocked = (settings: StoredPrefs) =>
			autoInstallBlockedBy({
				preference: settings.autoInstall,
				channel: installChannel(this.env),
				available: this.about.build !== null,
				checkDisabled: !checksOnFor(settings, this.env),
				live: false,
				quietSince: this.quietSince,
				installing: this.inProgress() || this.status.phase === "failed",
				now,
			});
		if (
			!prefs ||
			blocked(prefs) !== null ||
			this.inOwnUnit() ||
			this.receiptAhead()
		)
			return false;
		const { update, updateChannel } = await this.about.get({
			checkEnabled: prefs.checkForUpdates,
		});
		if (update.check !== "checked" || !update.available || !update.latest)
			return false;
		const latestPrefs = await this.tickPrefs();
		if (await this.live().catch(() => true)) {
			this.quietSince = this.now();
			return false;
		}
		if (
			updateChannel?.current !== this.selectedChannel() ||
			!latestPrefs ||
			blocked(latestPrefs) !== null ||
			this.receiptAhead() ||
			!this.start(update.latest)
		)
			return false;
		this.logger.info(
			`Installing ${update.latest} automatically; nothing has run for 15 minutes`,
		);
		return true;
	}
}
