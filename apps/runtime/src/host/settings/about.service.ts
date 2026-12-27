// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Settings → About (#717). The server refreshes the update check itself, so an
 * install run as a service or opened from another device still learns about a
 * release; `pl up`'s terminal notice only reaches an interactive terminal.
 */

import { randomUUID } from "node:crypto";
import { on } from "node:events";
import { release as osRelease, type as osType } from "node:os";
import { join } from "node:path";
import { Injectable } from "@nestjs/common";
import {
	appOwnerOf,
	appUpgradeCommand,
	BACKUPS_DIR,
	backupsNewestFirst,
	DESKTOP_UPDATE_CHECK,
	effectiveUpdateChannel,
	getAppDataDir,
	installChannel,
	installedService,
	installOwnerEntry,
	isNewer,
	isNightlyBuild,
	isStale,
	isUpdateChannel,
	leavingNightlyNote,
	managerPackage,
	nightlyBlockedBy,
	nightlyBlockedText,
	RELEASES_URL,
	readCache,
	refreshUpdateCache,
	type UpdateChannel,
	type UpdateCheckCache,
	uninstallCommand,
	updateActionFor,
	updateActionText,
	updateCheckDisabledBy,
	updateOwner,
	upgradeCommand,
} from "@prismalens/config";
import type { About } from "@prismalens/contracts";
import {
	resolveServiceBuild,
	resolveServiceVersion,
} from "../../shared/utils/service-version.js";
import * as clock from "../clock.js";

/** Where `pl up` writes its logs: `PRISMALENS_LOG_FILE_LOCATION`, else the workspace's `logs`. */
export function resolveLogDir(
	env: NodeJS.ProcessEnv,
	workspaceDir: string,
): string {
	return env.PRISMALENS_LOG_FILE_LOCATION || join(workspaceDir, "logs");
}

/** The newest backup in `data/backups`, by the time in its name. */
export function latestBackup(workspaceDir: string): string | null {
	return backupsNewestFirst(join(workspaceDir, BACKUPS_DIR))[0]?.name ?? null;
}

async function checkWithDesktop(
	channel: UpdateChannel,
	manual: boolean,
): Promise<string | null | undefined> {
	const id = randomUUID();
	const messages = on(process, "message", {
		signal: AbortSignal.timeout(manual ? 20_000 : 15_000),
	});
	try {
		process.send?.({ kind: DESKTOP_UPDATE_CHECK, id, channel }, () => {});
		for await (const [reply] of messages) {
			if (reply?.kind === DESKTOP_UPDATE_CHECK && reply.id === id)
				return typeof reply.latest === "string" || reply.latest === null
					? reply.latest
					: undefined;
		}
	} catch {
		return undefined;
	} finally {
		await messages.return?.();
	}
	return undefined;
}

@Injectable()
export class AboutService {
	private readonly version = resolveServiceVersion();
	/** Stamped at pack time; null when run from a source checkout, which no release replaces. */
	build: string | null = resolveServiceBuild();
	/** One refresh at a time, for one channel: the cache file holds one channel's answer. */
	private refreshing: {
		channel: UpdateChannel;
		nightlyOnly: boolean;
		manual: boolean;
		done: Promise<UpdateCheckCache>;
	} | null = null;
	private readonly desktopCache = new Map<UpdateChannel, UpdateCheckCache>();

	// Fields rather than constructor parameters: Nest would try to inject them. Tests set them.
	env: NodeJS.ProcessEnv = process.env;
	fetchImpl: typeof fetch = fetch;
	now: () => number = clock.now;

	/** Joins a pending refresh for `channel`; a pending one for the other channel is let finish first. */
	private async refresh(
		workspaceDir: string,
		channel: UpdateChannel,
		nightlyOnly: boolean,
		desktop: boolean,
		manual: boolean,
	): Promise<UpdateCheckCache> {
		while (
			this.refreshing &&
			(this.refreshing.channel !== channel ||
				this.refreshing.nightlyOnly !== nightlyOnly ||
				(manual && !this.refreshing.manual))
		)
			await this.refreshing.done;
		if (!this.refreshing) {
			const refresh = desktop
				? checkWithDesktop(channel, manual).then((latest) => {
						const cache: UpdateCheckCache = {
							checkedAt: this.now(),
							channel,
							latest: latest ?? null,
							check: latest === undefined ? "failed" : "checked",
						};
						this.desktopCache.set(channel, cache);
						return cache;
					})
				: refreshUpdateCache(
						workspaceDir,
						this.fetchImpl,
						this.now(),
						channel,
						nightlyOnly,
						manual ? "manual" : "background",
					);
			const done = refresh.finally(() => {
				if (this.refreshing?.done === done) this.refreshing = null;
			});
			this.refreshing = { channel, nightlyOnly, manual, done };
		}
		return this.refreshing.done;
	}

	/**
	 * `checkEnabled` is About's "Check for updates" row; `force` is Check now,
	 * which asks GitHub whatever the cache's age.
	 */
	async get(
		opts: { checkEnabled?: boolean; force?: boolean } = {},
	): Promise<About> {
		const workspaceDir = getAppDataDir();
		const channel = installChannel(this.env);
		const desktop =
			channel === "electron" && this.env.PRISMALENS_DESKTOP_UPDATE_IPC === "1";
		const owner = updateOwner(this.env);
		const disabledBy = updateCheckDisabledBy(this.env);
		const checking =
			owner !== "dev" && !disabledBy && opts.checkEnabled !== false;
		const updateChannel = effectiveUpdateChannel(
			workspaceDir,
			owner,
			this.env,
			this.version,
		);
		const nightlyOnly =
			updateChannel === "nightly" && !!managerPackage(owner, "nightly");

		let cache = checking
			? desktop
				? (this.desktopCache.get(updateChannel) ?? null)
				: readCache(workspaceDir, updateChannel, nightlyOnly)
			: null;
		if (checking && (opts.force || isStale(cache, this.now()))) {
			cache = await this.refresh(
				workspaceDir,
				updateChannel,
				nightlyOnly,
				desktop,
				opts.force === true,
			);
		}
		const check = !checking
			? "disabled"
			: (cache?.check ??
				(cache?.recheckAt ? "pending" : cache?.latest ? "checked" : "failed"));
		const latest = cache?.latest ?? null;
		const available =
			latest !== null && this.build !== null && isNewer(latest, this.version);
		const updateAction = updateActionFor(
			channel,
			owner,
			process.platform,
			channel === "electron" && available ? (latest ?? undefined) : undefined,
			updateChannel,
			this.version,
		);
		const envChannel = this.env.PRISMALENS_UPDATE_CHANNEL?.trim().toLowerCase();
		return {
			version: this.version,
			channel,
			ownerLabel: installOwnerEntry(owner).label,
			updateAction,
			updateInstruction: updateActionText(updateAction),
			build: this.build,
			workspaceDir,
			latestBackup: latestBackup(workspaceDir),
			update: {
				check,
				latest,
				available,
				checkedAt: cache ? new Date(cache.checkedAt).toISOString() : null,
				disabledBy,
				releaseNotesUrl: latest ? `${RELEASES_URL}/tag/v${latest}` : null,
				feed: this.env.PRISMALENS_UPDATE_FEED?.trim() || null,
			},
			upgradeCommand:
				channel === "electron"
					? appUpgradeCommand(
							appOwnerOf(this.env),
							process.platform,
							available ? (latest ?? undefined) : undefined,
							updateChannel,
							this.version,
						)
					: upgradeCommand(
							channel,
							process.platform,
							undefined,
							updateChannel,
							this.version,
						),
			uninstallCommand: installedService()
				? `pl service uninstall && ${uninstallCommand(channel)}`
				: uninstallCommand(channel),
			logsDir: resolveLogDir(this.env, workspaceDir),
			runtime: {
				node: process.version,
				os: `${osType()} ${osRelease()}`,
				platform: process.platform,
				arch: process.arch,
			},
			checkForUpdates: opts.checkEnabled !== false,
			updateChannel: {
				current: updateChannel,
				fromEnv: isUpdateChannel(envChannel),
				nightlyBlockedBy: nightlyBlockedBy(owner),
				nightlyBlockedText: nightlyBlockedText(owner),
				nightlyBuild: isNightlyBuild(this.version),
				leavingNightly:
					updateChannel === "stable"
						? leavingNightlyNote(this.version, latest)
						: null,
			},
		};
	}
}
