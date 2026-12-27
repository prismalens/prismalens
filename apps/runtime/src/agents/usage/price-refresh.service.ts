// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Keeps the built-in price list current: once it is over a day old, a plain download of
 * models.dev in the background, at start and while the app runs. A download that fails or holds
 * no price changes nothing and is tried again an hour later.
 */
import {
	Injectable,
	type OnApplicationBootstrap,
	type OnModuleDestroy,
} from "@nestjs/common";
import { listPricesOf, MODELS_DEV_URL } from "@prismalens/wire/config/harness";
import * as clock from "../../host/clock.js";
import { updateCheckDisabledBy } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { readPriceList, storePriceList, withPrices } from "./price-list.js";

const TICK_MS = 60 * 60_000;
const STALE_MS = 24 * 60 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

@Injectable()
export class PriceRefreshService
	implements OnApplicationBootstrap, OnModuleDestroy
{
	private readonly logger = new Logger(PriceRefreshService.name);
	private timer: ReturnType<typeof clock.setInterval> | null = null;
	private running: Promise<void> | null = null;

	constructor(private readonly prisma: PrismaService) {}

	onApplicationBootstrap(): void {
		if (process.env.NODE_ENV === "test") return;
		this.timer = clock.setInterval(() => void this.refresh(), TICK_MS);
		this.timer.unref?.();
		void this.refresh();
	}

	onModuleDestroy(): void {
		if (this.timer) clock.clearInterval(this.timer);
		this.timer = null;
	}

	/** Never rejects, and never runs twice at once. */
	refresh(): Promise<void> {
		this.running ??= this.refreshOnce()
			.catch((e) =>
				this.logger.debug(`Kept the price list as it was: ${String(e)}`),
			)
			.finally(() => {
				this.running = null;
			});
		return this.running;
	}

	private async refreshOnce(): Promise<void> {
		const list = await readPriceList(this.prisma);
		// Stored even when nothing is downloaded, so a later release's prices join this one's.
		await storePriceList(this.prisma, list);
		if (clock.now() - Date.parse(list.readAt) <= STALE_MS) return;
		if (updateCheckDisabledBy(process.env)) return;
		const res = await fetch(MODELS_DEV_URL, {
			signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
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
