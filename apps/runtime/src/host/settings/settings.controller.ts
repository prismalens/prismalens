// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import { type SharedSet, settingsContract } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import {
	AgentSetupError,
	type AgentSetupService,
} from "../../agents/harness/agent-setup.service.js";
import {
	type HarnessService,
	HarnessSettingsError,
} from "../../agents/harness/harness.service.js";
import type { HarnessRefreshService } from "../../agents/harness/harness-refresh.service.js";
import {
	editorCommand,
	launch,
} from "../../projects/run-workspaces/editors.js";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { writes } from "../../transport/http/throttle.js";
import { requireHostOwner } from "../access/host.js";
import { isOwner, requireOwner } from "../access/owner.js";
import { getAppDataDir } from "../config/index.js";
import { Logger } from "../logger/index.js";
import type { PreviewsService } from "../previews/previews.service.js";
import type { TelemetryService } from "../telemetry/telemetry.service.js";
import type { DiagnosticsService } from "./diagnostics.service.js";
import { ActiveRunsError, type SettingsService } from "./settings.service.js";
import { UpdateRefused, type UpdateService } from "./update.service.js";

/** A setup refusal as the API answers it. */
async function setupErrors<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof AgentSetupError)
			throw new ORPCError(error.code, { message: error.message });
		throw error;
	}
}

export class SettingsController {
	static readonly http: HttpFace<SettingsController> = {
		throttle: writes,
		routes: {
			about: contract,
			update: contract,
			telemetry: contract,
			danger: contract,
			harnesses: contract,
			setToolServerAgents: contract,
			toolServerDefinition: contract,
			agentSetupRoutes: contract,
		},
	};

	constructor(
		private readonly settingsService: SettingsService,
		private readonly harnessService: HarnessService,
		private readonly telemetryService: TelemetryService,
		private readonly updateService: UpdateService,
		private readonly diagnosticsService: DiagnosticsService,
		private readonly refresh: HarnessRefreshService,
		private readonly agentSetup: AgentSetupService,
		private readonly previews?: PreviewsService,
	) {}

	/** Settings → About (#717), with the update verdict for this caller (#724) */
	about() {
		return {
			get: implement(settingsContract.about.get).handler(({ context }) =>
				this.updateService.aboutFor(isOwner(context.request)),
			),
			diagnostics: implement(settingsContract.about.diagnostics).handler(
				async ({ context }) => {
					requireOwner(context.request, "Only the owner can run diagnostics.");
					return this.diagnosticsService.run();
				},
			),
			logMark: implement(settingsContract.about.logMark).handler(
				async ({ input, context }) => {
					requireOwner(context.request, "Only the owner can mark the log.");
					Logger.mark(`Log mark ${input.mark}`);
					if (!(await Logger.flush()))
						throw new ORPCError("SERVICE_UNAVAILABLE", {
							message: "The log file can't be written.",
						});
					return { written: true as const };
				},
			),
			openFolder: implement(settingsContract.about.openFolder).handler(
				async ({ context }) => {
					requireHostOwner(context.request);
					// The server's own folder, never a path from the caller.
					const [command, args] = editorCommand(
						"system",
						getAppDataDir(),
						undefined,
						{
							platform: process.platform,
						},
					);
					return { opened: await launch(command, args) };
				},
			),
		};
	}

	/** Check now, Install and restart, and the update preferences (#724, #1024 E) */
	update() {
		const refusals = async <T>(work: () => Promise<T>): Promise<T> => {
			try {
				return await work();
			} catch (error) {
				if (error instanceof UpdateRefused)
					throw new ORPCError(error.code, { message: error.message });
				throw error;
			}
		};
		return {
			// Check now makes the server call out, so it is the host's to ask, like install (#724).
			check: implement(settingsContract.update.check).handler(
				async ({ context }) => {
					requireOwner(
						context.request,
						"Only the owner can check for updates.",
					);
					return this.updateService.aboutFor(true, true);
				},
			),
			install: implement(settingsContract.update.install).handler(
				({ input, context }) =>
					refusals(() =>
						this.updateService.install(
							input.version,
							isOwner(context.request),
							input.whenBusy,
						),
					),
			),
			cancelHeld: implement(settingsContract.update.cancelHeld).handler(
				({ context }) =>
					refusals(async () =>
						this.updateService.cancelHeld(isOwner(context.request)),
					),
			),
			status: implement(settingsContract.update.status).handler(() =>
				this.updateService.getStatus(),
			),
			quitCheck: implement(settingsContract.update.quitCheck).handler(
				async ({ context }) => {
					requireOwner(
						context.request,
						"Only the owner's app can ask before quitting.",
					);
					return this.updateService.quitCheck();
				},
			),
			prefs: implement(settingsContract.update.prefs).handler(
				({ input, context }) =>
					refusals(() =>
						this.updateService.setPrefs(input, isOwner(context.request)),
					),
			),
		};
	}

	/** Usage telemetry, off until the user chooses (#1459) */
	telemetry() {
		return {
			get: implement(settingsContract.telemetry.get).handler(() =>
				this.telemetryService.getSettings(),
			),
			update: implement(settingsContract.telemetry.update).handler(
				({ input, context }) => {
					requireOwner(
						context.request,
						"Only the owner can change usage data.",
					);
					return this.telemetryService.update(input);
				},
			),
		};
	}

	/**
	 * A fast, friendly refusal before the work starts. It is not the guard: the
	 * reset transaction repeats the check, because a run can be claimed between
	 * this count and the deletes (#662 review). {@link runReset} maps that.
	 */
	private async refuseWhileRunning(): Promise<void> {
		const active = await this.settingsService.activeRunCount();
		if (active > 0) {
			throw new ORPCError("CONFLICT", {
				message: new ActiveRunsError(active).message,
			});
		}
	}

	/** Run a reset, turning a mid-transaction refusal into the same CONFLICT. */
	private async runReset<T>(reset: () => Promise<T>): Promise<T> {
		try {
			return await reset();
		} catch (error) {
			if (error instanceof ActiveRunsError) {
				throw new ORPCError("CONFLICT", { message: error.message });
			}
			throw error;
		}
	}

	/**
	 * Implement danger zone routes
	 */
	danger() {
		return {
			resetData: implement(settingsContract.danger.resetData).handler(
				async ({ input, context }) => {
					requireOwner(context.request, "Only the owner can reset data.");
					if (input.confirmation !== "RESET") {
						throw new ORPCError("BAD_REQUEST", {
							message: "Confirmation required",
						});
					}
					await this.refuseWhileRunning();
					return this.runReset(() => this.settingsService.resetData());
				},
			),

			factoryReset: implement(settingsContract.danger.factoryReset).handler(
				async ({ input, context }) => {
					requireOwner(context.request, "Only the owner can reset PrismaLens.");
					if (input.confirmation !== "FACTORY RESET") {
						throw new ORPCError("BAD_REQUEST", {
							message: "Confirmation required",
						});
					}
					await this.refuseWhileRunning();
					const reset = () => this.settingsService.factoryReset();
					const { previews } = this;
					if (!previews) return this.runReset(reset);
					const done = await this.runReset(() => previews.whileWiping(reset));
					const stillRunning = (await previews.list())
						.filter((p) => p.problem === "not_stopped")
						.map((p) => p.label);
					return stillRunning.length ? { ...done, stillRunning } : done;
				},
			),
		};
	}

	/**
	 * Implement harness status routes
	 */
	harnesses() {
		return {
			getHarnesses: implement(settingsContract.harnesses.getHarnesses).handler(
				async () => {
					return this.harnessService.getStatus();
				},
			),
			getSettings: implement(settingsContract.harnesses.getSettings).handler(
				async ({ context }) => ({
					...(await this.harnessService.getSettings()),
					canEditRuntime: isOwner(context.request),
				}),
			),
			updateSettings: implement(
				settingsContract.harnesses.updateSettings,
			).handler(async ({ input, context }) => {
				if (input.agentSource || input.ownAdapter)
					requireHostOwner(context.request);
				const host = isOwner(context.request);
				try {
					const saved = await this.harnessService.updateSettings(input, {
						host,
					});
					return { ...saved, canEditRuntime: host };
				} catch (error) {
					if (error instanceof HarnessSettingsError)
						throw new ORPCError(error.code, { message: error.message });
					throw error;
				}
			}),
			checkHarness: implement(settingsContract.harnesses.checkHarness).handler(
				async ({ input }) => {
					const id = input.id as HarnessId;
					if (!input.background)
						try {
							return await this.harnessService.check(id, {
								instance: input.agentInstance ?? null,
								...(input.model ? { model: input.model } : {}),
							});
						} catch (error) {
							if (error instanceof HarnessSettingsError)
								throw new ORPCError(error.code, { message: error.message });
							throw error;
						}
					try {
						return await this.harnessService.backgroundCheck(
							id,
							input.agentInstance ?? null,
							input.model,
						);
					} catch (error) {
						if (error instanceof HarnessSettingsError)
							throw new ORPCError("PRECONDITION_FAILED", {
								message: error.message,
							});
						throw error;
					}
				},
			),
			checkAllHarnesses: implement(
				settingsContract.harnesses.checkAllHarnesses,
			).handler(async () => this.refresh.checkAll()),
			createInstance: implement(
				settingsContract.harnesses.createInstance,
			).handler(async ({ input, context }) => {
				requireOwner(context.request);
				try {
					return await this.harnessService.createInstance(
						input.harness as HarnessId,
						input.label,
					);
				} catch (error) {
					if (error instanceof HarnessSettingsError)
						throw new ORPCError(error.code, { message: error.message });
					throw error;
				}
			}),
		};
	}

	setToolServerAgents() {
		return implement(settingsContract.toolServers.setAgents).handler(
			({ input, context }) => {
				requireOwner(context.request);
				return setupErrors(async () =>
					this.agentSetup.showServer(
						await this.agentSetup.setServerAgents(input.name, input.agents),
						context.request,
					),
				);
			},
		);
	}

	/** This computer only: an argument nobody marked secret can still hold a key. */
	toolServerDefinition() {
		return implement(settingsContract.toolServers.definition).handler(
			({ input, context }) => {
				requireHostOwner(context.request);
				return setupErrors(() => this.agentSetup.serverDefinition(input.name));
			},
		);
	}

	/**
	 * What loads, and the PrismaLens set (#1180 §3.1, §3.3). Approving, previewing and revealing
	 * answer only the host's own local session, never a paired device.
	 */
	agentSetupRoutes() {
		const c = settingsContract.agentSetup;
		const s = this.agentSetup;
		const shown = (
			context: { request: unknown },
			run: () => Promise<SharedSet>,
		) => setupErrors(async () => s.show(await run(), context.request));
		return {
			loadout: implement(c.loadout).handler(({ input }) =>
				setupErrors(() => s.loadout(input)),
			),
			sharedSet: implement(c.sharedSet).handler(({ context }) =>
				shown(context, () => s.sharedSet()),
			),
			updateSharedSet: implement(c.updateSharedSet).handler(
				({ input, context }) => {
					requireOwner(context.request);
					return shown(context, () => s.updateSharedSet(input));
				},
			),
			approveSharedServer: implement(c.approveSharedServer).handler(
				({ input, context }) => {
					requireHostOwner(context.request);
					return shown(context, () => s.approveSharedServer(input));
				},
			),
			removeSharedServer: implement(c.removeSharedServer).handler(
				({ input, context }) => {
					requireOwner(context.request);
					return shown(context, () => s.removeSharedServer(input.name));
				},
			),
			setSharedMembership: implement(c.setSharedMembership).handler(
				({ input, context }) => {
					requireOwner(context.request);
					return shown(context, () => s.setMembership(input.id, input.member));
				},
			),
			sharedSources: implement(c.sharedSources).handler(() =>
				s.sharedSources(),
			),
			previewSharedServer: implement(c.previewSharedServer).handler(
				({ input, context }) => {
					requireHostOwner(context.request);
					return setupErrors(() => s.preview(input));
				},
			),
			revealSharedServerRow: implement(c.revealSharedServerRow).handler(
				({ input, context }) => {
					requireHostOwner(context.request);
					return setupErrors(() => s.reveal(input));
				},
			),
		};
	}
}
