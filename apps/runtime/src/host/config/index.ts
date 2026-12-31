// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * apps/runtime/src/host/config
 *
 * Centralized configuration management for PrismaLens monorepo.
 *
 * ## Available Exports
 *
 * ### Environment Configuration (this module)
 * - `getConfig()` - Validated environment variables
 * - `validateConfig()` - Config validation without caching
 * - Environment schemas (globalSchema, databaseSchema, etc.)
 *
 */

import { z } from "zod";

export * from "@prismalens/wire/config/agent-compat";
export {
	type ComponentId,
	type ManagedAgent,
	type ManagedComponent,
	managedComponents,
} from "@prismalens/wire/config/providers/harness";

import {
	databaseSchema,
	deploymentSchema,
	dispatchSchema,
	globalSchema,
	loggingSchema,
} from "./env/index.js";
import { ensureAppDataDir, getAppDataDir } from "./utils/app-data.js";
import { buildDatabaseUrl } from "./utils/database-url.js";
import {
	generateEncryptionKey,
	getOrCreateAuthSecret,
	getOrCreateEncryptionKey,
} from "./utils/encryption-key.js";

export {
	existingEncryptionKey,
	getOrCreateVapidKeys,
	type SecretNotice,
	setSecretNotice,
} from "./utils/encryption-key.js";

import { lazySchema } from "@prismalens/wire/config/lazy-schema";
import { SecretEnvVars } from "./utils/secrets.js";

export { isWindowsMountPath, isWsl } from "@prismalens/wire/config/wsl";
// Re-export env readers and all env schemas
export * from "./env/index.js";
export type {
	AutoReadiness,
	HarnessSelection,
	HarnessSelectionFailure,
	HarnessSelectionInput,
	HarnessStatus,
	PathScanOptions,
} from "./harness-selection.js";
export {
	AUTO_READINESS_ORDER,
	isOnPath,
	listHarnessStatus,
	resolveHarnessSelection,
	resolveOnPath,
	windowsInstallOnPath,
} from "./harness-selection.js";
export {
	type InstalledService,
	installedService,
	LAUNCHD_LABEL,
	loadLaunchdAgent,
	parseServiceUnit,
	readWindowsUnit,
	type ServiceManagerKind,
	SYSTEMD_UNIT_NAME,
	serviceManagerKind,
	serviceOwnsWorkspace,
	serviceUnitPath,
} from "./utils/background-service.js";
export { acquireBrowserLock, BROWSER_LOCK_FILE } from "./utils/browser-lock.js";
export {
	channelOfPath,
	type DiagnosticCheck,
	type DiagnosticGitRun,
	type DiagnosticsInput,
	gitChecks,
	installsCheck,
	nodeCheck,
	pathCheck,
	runDiagnostics,
	serviceCheck,
	type VersionRun,
	workspaceCheck,
} from "./utils/diagnostics.js";
export { SECRET_DIRECTORY_PREFIX } from "./utils/home-clean.js";
export type { HomeRefusalKind } from "./utils/home-errors.js";
export {
	DEFAULT_PORT,
	damagedHomeMessage,
	fileHomeMessage,
	foreignHomeMessage,
	HOME_FILE,
	HOME_FORMAT,
	type HomeMarker,
	type HomeState,
	inspectHome,
	installedHomeMessage,
	LEGACY_ENTRIES,
	legacyHomeMessage,
	newerHomeMessage,
	openHome,
	parseMarker,
	readHomeMarker,
	resolvePort,
	setAsideHome,
	setAsideName,
	setHomeCreator,
} from "./utils/home-marker.js";
export {
	devHome,
	type HomePaths,
	HomePathsError,
	type HomePathsOptions,
	HomeRefusedError,
	homePaths,
	inside,
	overlapMessage,
	RETIRED_WORKSPACE_VAR,
	relativeHomeMessage,
	retiredWorkspaceMessage,
	sourceCheckout,
	TEST_HOME_MESSAGE,
	testRootMessage,
} from "./utils/home-paths.js";
export {
	BACKUPS_DIR,
	backupsNewestFirst,
	capServiceLog,
	cleanHome,
	DATABASE_FILE,
	deleteRunData,
	homeFile,
	homeTree,
	type RunClass,
	retainHomeFiles,
	SERVICE_LOG_CAP,
	STAGED_RESTORE_FILE,
	UPDATE_PATHS,
} from "./utils/home-tree.js";
export {
	appUpgradeCommand,
	INSTALL_CHANNELS,
	type InstallChannel,
	installChannel,
	installedManagerPackage,
	installerDataDir,
	installOwnerEntry,
	managerPackage,
	managerSwitchCommand,
	stampedAppOwner,
	uninstallCommand,
	updateActionFor,
	updateActionText,
	upgradeCommand,
} from "./utils/install-channel.js";
export { withoutLogFields } from "./utils/log-line.js";
export {
	NODE_PATCH_FLOORS,
	nodeVersionProblem,
} from "./utils/node-version.js";
export { MOVE_SERVICE, portTakenText } from "./utils/port-taken.js";
export {
	linuxStartTicks,
	ownProcessStart,
	type ProcessStart,
	processStart,
	sameProcess,
} from "./utils/process-start.js";
export {
	requestRestartExit,
	restartExitCode,
	stopExitCode,
} from "./utils/restart-exit.js";
export type { SecretEnvVar } from "./utils/secrets.js";
// Re-export secret constants
export {
	FILE_SUFFIX,
	SecretEnvVars,
	SecretFiles,
	secretPath,
} from "./utils/secrets.js";
export { SERVER_API_VERSION } from "./utils/server-api-version.js";
export {
	APP_OWNERS,
	type AppOwner,
	appOwnerOf,
	effectiveUpdateChannel,
	installedUpdateChannel,
	isAppOwner,
	isNightlyBuild,
	isUpdateChannel,
	leavingNightlyNote,
	NIGHTLY_BLOCKS,
	type NightlyBlock,
	nightlyBlockedBy,
	nightlyBlockedText,
	readUpdateChannel,
	UPDATE_CHANNELS,
	type UpdateChannel,
	type UpdateOwner,
	updateOwner,
	writeUpdateChannel,
} from "./utils/update-channel.js";
export {
	type AgentReleaseCache,
	DESKTOP_BROWSER,
	DESKTOP_UPDATE_CHECK,
	doNotTrack,
	fetchLatestVersion,
	fetchNpmLatest,
	isExactVersion,
	isNewer,
	isStale,
	type LatestLookup,
	lookupLatestVersion,
	RELEASES_URL,
	readCache,
	refreshAgentReleases,
	refreshUpdateCache,
	releaseReadiness,
	releaseReady,
	type UpdateCheckCache,
	updateCheckDisabledBy,
	writeCache,
} from "./utils/update-check.js";
export {
	AUTO_INSTALL_QUIET_MS,
	type AutoInstallFacts,
	autoInstallBlockedBy,
	installerArgv,
	installerEnv,
	RESTART_EXIT_CODE,
	type ReleaseNotes,
	readReleaseNotes,
	releaseNotesFor,
	sanitiseReleaseNotes,
	underServiceManager,
} from "./utils/update-install.js";
export {
	compareVersions,
	isNightlyVersion,
	isOlder,
	isReleaseVersion,
	parseVersion,
} from "./utils/version-order.js";
export { icacls, windowsUser } from "./utils/windows-acl.js";
export { resolveWindowsPowerShell } from "./utils/windows-powershell.js";
export {
	acquireWorkspaceLock,
	armForcedExitOnSecondSignal,
	disarmForcedExit,
	LAUNCHER_STOP_MESSAGE,
	LEGACY_LOCK_FILE,
	markWorkspaceStarted,
	readLockFileState,
	readWorkspaceLock,
	readWorkspaceLockState,
	releaseWorkspaceLock,
	requestStop,
	STOP_DEADLINE_MS,
	WORKSPACE_LOCK_FILE,
	WorkspaceLockedError,
	type WorkspaceLockOwner,
	type WorkspaceLockState,
} from "./utils/workspace-lock.js";
// Re-export app data utilities
// Re-export encryption key and secret utilities
export {
	ensureAppDataDir,
	generateEncryptionKey,
	getAppDataDir,
	getOrCreateAuthSecret,
	getOrCreateEncryptionKey,
};

/**
 * Composed global configuration schema.
 * Merges all domain-specific schemas into a single validated config.
 */
const baseConfigSchema = /* @__PURE__ */ lazySchema(() =>
	globalSchema
		.merge(deploymentSchema)
		.merge(databaseSchema)
		.merge(dispatchSchema)
		.merge(loggingSchema)
		.extend({
			PRISMALENS_DB_URL: z
				.string()
				.describe("Computed database connection URL"),
		}),
);

/**
 * Type-safe global configuration.
 */
export type GlobalConfig = z.infer<typeof baseConfigSchema>;

// Cached config instance
let _config: GlobalConfig | null = null;

/**
 * Get validated global configuration.
 * Validates all environment variables against schemas, computes database URL, and caches the result.
 *
 * @throws {Error} If validation fails with details about invalid/missing vars
 * @returns Validated configuration object with computed DATABASE_URL
 */
export function getConfig(): GlobalConfig {
	if (!_config) {
		// Resolve secrets before Zod validation (auto-generate and persist if not set)
		if (!process.env[SecretEnvVars.ENCRYPTION_KEY]) {
			process.env[SecretEnvVars.ENCRYPTION_KEY] = getOrCreateEncryptionKey();
		}
		if (!process.env[SecretEnvVars.AUTH_SECRET]) {
			process.env[SecretEnvVars.AUTH_SECRET] = getOrCreateAuthSecret();
		}

		const result = baseConfigSchema
			.omit({ PRISMALENS_DB_URL: true })
			.safeParse(process.env);

		if (!result.success) {
			console.error("\n❌ Configuration validation failed:\n");
			result.error.issues.forEach((issue) => {
				const path = issue.path.join(".");
				console.error(`  • ${path}: ${issue.message}`);
			});
			console.error("\n");
			throw new Error("Invalid configuration. Check environment variables.");
		}

		const baseConfig = result.data;

		// Compute database URL based on configuration
		const databaseUrl = buildDatabaseUrl(baseConfig);

		// Combine base config with computed database URL
		_config = {
			...baseConfig,
			PRISMALENS_DB_URL: databaseUrl,
		};
	}

	return _config;
}

export type EnvironmentVariables = z.infer<typeof baseConfigSchema>;

/**
 * Reset cached global config. Useful for testing.
 */
export function resetConfig(): void {
	_config = null;
}
export {
	askSupervisor,
	endTaskByName,
	missingProgram,
	parseWindowsUnit,
	pipeProof,
	proofMatches,
	querySupervisor,
	reinstallCommand,
	removeTask,
	renderTaskEnv,
	restartTask,
	type SupervisorReply,
	type SupervisorStatus,
	servicePipe,
	startTask,
	stopTask,
	system32,
	TASK_RETRY_MINUTES,
	type TaskDeps,
	taskState,
	type WindowsServiceUnit,
	writeTaskFiles,
} from "./utils/windows-service.js";
