// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The readiness check, `probeAgent`'s ACP handshake (#630, #916): behind the
 * Settings Check button, once per installed agent at boot, and before a run
 * when no recent "ready" is remembered (#673 w9). Never on a Settings visit:
 * `getStatus` (PATH presence only) runs there.
 */
import { Injectable } from "@nestjs/common";
import type { LaunchPolicy } from "@prismalens/agent-host";
import {
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import type { HarnessProbeResult } from "@prismalens/wire/schemas";
import * as clock from "../../host/clock.js";
import type { HarnessLaunch } from "../../host/config/harness-selection.js";
import { Logger } from "../../host/logger/index.js";
import { probeHarness } from "../engine/index.js";
import { configStamp } from "./agent-config.js";
import { HarnessModelsService } from "./harness-models.service.js";

@Injectable()
export class HarnessProbeService {
	private readonly logger = new Logger(HarnessProbeService.name);
	/** Per instance key, the start number of the last published probe; an older result never publishes (#1171). */
	private readonly published = new Map<string, number>();
	/** The same, per instance key and model, so checks of two models in flight both keep their options. */
	private readonly publishedOptions = new Map<string, number>();

	constructor(private readonly models: HarnessModelsService) {}

	/**
	 * `runtime`: the agent's stored env, floor, binary path and arguments from Settings (#907, #817).
	 * `guard`: the runtime key the probe ran under; a result is kept only while it is still current (#1171).
	 */
	async check(
		id: HarnessId,
		runtime?: {
			env: Record<string, string>;
			policy?: LaunchPolicy;
			binaryPath?: string;
			launch?: HarnessLaunch;
			launchArgs?: string[];
			instanceHome?: string;
		},
		guard?: { key: string; current: () => string | null },
		/** The caller's start number, taken before it read the runtime; absent publishes as the newest. */
		seq?: number,
		/**
		 * `requireIsolation`: a background pass or Check all throws `CheckNotIsolatedError` rather than launch un-isolated (#1180 R1).
		 * `key`: the instance key the result is kept under (#1398); absent is the harness's external login.
		 */
		opts: {
			requireIsolation?: boolean;
			key?: string;
			nonInteractive?: boolean;
			/** Also read the options this model offers. */
			model?: string;
			/** The agent's model config files, stamped before the launch and kept with the list it reads. */
			configPaths?: string[];
		} = {},
	): Promise<HarnessProbeResult> {
		const key = opts.key ?? id;
		const order = seq ?? (this.published.get(key) ?? 0) + 1;
		const gen = this.models.configGeneration(key);
		const config = opts.configPaths
			? await configStamp(opts.configPaths)
			: undefined;
		const probed = await probeHarness(id, {
			...(opts.nonInteractive ? { nonInteractive: true } : {}),
			...(opts.requireIsolation ? { requireIsolation: true } : {}),
			...(opts.model ? { model: opts.model } : {}),
			...(runtime ? { env: runtime.env } : {}),
			...(runtime?.instanceHome ? { instanceHome: runtime.instanceHome } : {}),
			...(runtime?.policy ? { policy: runtime.policy } : {}),
			...(runtime?.binaryPath ? { binaryPath: runtime.binaryPath } : {}),
			...(runtime?.launch ? { launch: runtime.launch } : {}),
			...(runtime?.launchArgs ? { launchArgs: runtime.launchArgs } : {}),
		});
		const now = guard?.current();
		const sameRuntime = !guard || now === guard.key;
		// `null` is an instance removed while its check ran.
		if (!sameRuntime && now !== null)
			this.logger.info(
				`${HARNESS_REGISTRY[id].label}: a readiness check's result was not kept, because the agent's program or settings read differently after it`,
			);
		const current = sameRuntime && order > (this.published.get(key) ?? 0);
		if (current) this.published.set(key, order);
		const fresh =
			config === undefined || !this.models.staleConfig(key, config, gen);
		if (current && fresh && config !== undefined)
			this.models.rememberConfig(key, config);
		if (current && fresh && probed.outcome === "answers-acp")
			this.models.remember(key, probed.models, config, probed.modelsNote);
		// The handshake passes signed out; the agent's own push says so (w8-9).
		const result: typeof probed =
			probed.outcome === "answers-acp" && probed.signedOut === true
				? { ...probed, outcome: "sign-in-needed", detail: "sign in needed" }
				: probed;
		const effort = result.effort
			? {
					id: result.effort.id,
					values: result.effort.values,
					default: result.effort.default,
				}
			: null;
		const prev = this.models.checked(key);
		// A hang after a pass keeps the pass, with the try beside it (#1171).
		const hungAfterPass =
			prev?.outcome === "answers-acp" && result.outcome === "no-answer";
		if (current && hungAfterPass)
			this.models.keepWithTry(key, {
				at: clock.date().toISOString(),
				outcome: result.outcome,
				detail: result.detail,
			});
		// Every outcome, so a run can be refused before it starts (#673 w9).
		else if (current)
			this.models.rememberCheck(
				key,
				{
					outcome: result.outcome,
					detail: result.detail,
					version: result.version ?? null,
					...(result.adapterPath ? { adapterPath: result.adapterPath } : {}),
					companionVersion: result.companionVersion ?? null,
					servedModel: result.servedModel ?? null,
					...(result.fastModel ? { fastModel: result.fastModel } : {}),
					effort,
					modes: result.modes ?? null,
					efforts: result.efforts ?? null,
					images: result.images === true,
					...(result.mcpHttp !== undefined ? { mcpHttp: result.mcpHttp } : {}),
					sandbox: result.sandbox ?? null,
					account: result.account ?? null,
					...(result.signInMethods
						? { signInMethods: result.signInMethods }
						: {}),
					...(result.providers !== undefined
						? { providers: result.providers }
						: {}),
				},
				guard?.key,
			);
		if (sameRuntime) this.publishOptions(key, order, probed, config);
		return {
			id: result.id,
			...(key !== id ? { agentInstance: key } : {}),
			outcome: result.outcome,
			detail: result.detail,
			hard: result.hard,
			version: result.version ?? null,
			...(result.adapterPath ? { adapterPath: result.adapterPath } : {}),
			companionVersion: result.companionVersion ?? null,
			...(result.models?.length ? { models: result.models } : {}),
			account: result.account ?? null,
			...(result.signInMethods ? { signInMethods: result.signInMethods } : {}),
			...(result.providers !== undefined
				? { providers: result.providers }
				: {}),
			...(result.outcome === "answers-acp"
				? {
						servedModel: result.servedModel ?? null,
						effort,
						modes: result.modes ?? null,
						efforts: result.efforts ?? null,
						images: result.images === true,
						sandbox: result.sandbox ?? null,
					}
				: {}),
			...(result.modelOptions ? { modelOptions: result.modelOptions } : {}),
			...(result.modelCheck ? { modelCheck: result.modelCheck } : {}),
		};
	}

	private publishOptions(
		key: string,
		order: number,
		probed: Awaited<ReturnType<typeof probeHarness>>,
		config?: string,
	): void {
		const newest = (model: string) => {
			const slot = JSON.stringify([key, model]);
			if (order <= (this.publishedOptions.get(slot) ?? 0)) return false;
			this.publishedOptions.set(slot, order);
			return true;
		};
		const refused = probed.modelCheck;
		if (
			(refused?.outcome === "refused" ||
				refused?.outcome === "no-model-option") &&
			newest(refused.model)
		)
			this.models.unconfirmOptions(key, { model: refused.model });
		const read = Object.entries(probed.modelOptions ?? {}).filter(([model]) =>
			newest(model),
		);
		if (read.length)
			this.models.rememberOptions(key, Object.fromEntries(read), {
				version: probed.version ?? null,
				companionVersion: probed.companionVersion ?? null,
				...(config === undefined ? {} : { config }),
			});
	}
}
