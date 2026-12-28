// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { listPricesOf, MODELS_DEV_URL } from "@prismalens/wire/config/harness";
import * as Effect from "effect/Effect";
import * as clock from "../../host/clock.js";
import { updateCheckDisabledBy } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
/**
 * Keeps the built-in price list current: once it is over a day old, a plain download of
 * models.dev in the background, at start and while the app runs. A download that fails or holds
 * no price changes nothing and is tried again an hour later.
 */
import { every } from "../engine/wait.js";
import { readPriceList, storePriceList, withPrices } from "./price-list.js";

const TICK_MS = 60 * 60_000;
const STALE_MS = 24 * 60 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export class PriceRefreshService {
	private readonly logger = new Logger(PriceRefreshService.name);

	constructor(private readonly prisma: PrismaService) {}

	readonly lifetime = Effect.suspend(() =>
		process.env.NODE_ENV === "test"
			? Effect.void
			: every(
					TICK_MS,
					(stopping) => this.refresh(stopping),
					(e) =>
						this.logger.debug(`Kept the price list as it was: ${String(e)}`),
					{ first: 0 },
				),
	);

	async refresh(stopping?: AbortSignal): Promise<void> {
		const list = await readPriceList(this.prisma);
		// Stored even when nothing is downloaded, so a later release's prices join this one's.
		await storePriceList(this.prisma, list);
		if (clock.now() - Date.parse(list.readAt) <= STALE_MS) return;
		if (updateCheckDisabledBy(process.env)) return;
		const res = await fetch(MODELS_DEV_URL, {
			signal: AbortSignal.any([
				AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
				...(stopping ? [stopping] : []),
			]),
		});
		if (!res.ok) throw new Error(`models.dev answered ${res.status}`);
		const prices = listPricesOf(await res.json());
		if (!prices) throw new Error("models.dev's answer holds no price");
		await storePriceList(
			this.prisma,
			withPrices(list, prices, clock.date().toISOString()),
		);
	}
}
