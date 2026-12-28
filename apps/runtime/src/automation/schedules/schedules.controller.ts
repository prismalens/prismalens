// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import { SCHEDULE_VIEW_ONLY, schedulesContract } from "@prismalens/wire";
import type { Request } from "express";
import { mayOperate, requireOperate } from "../../host/access/owner.js";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { ScheduleError, type SchedulesService } from "./schedules.service.js";

/** Every device reads; one that may start threads writes. Answers its id. */
const writer = (request: Request): string | null => {
	requireOperate(request, SCHEDULE_VIEW_ONLY);
	return request.operator?.device.id ?? null;
};

async function mapped<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof ScheduleError)
			throw new ORPCError(error.code, { message: error.message });
		throw error;
	}
}

export class SchedulesController {
	static readonly http: HttpFace<SchedulesController> = {
		routes: { routes: contract },
	};

	constructor(private readonly schedules: SchedulesService) {}

	routes() {
		const access = (request: Request) => ({
			canEdit: mayOperate(request),
		});
		return {
			list: implement(schedulesContract.list).handler(async ({ context }) => ({
				...access(context.request),
				...(await this.schedules.list()),
			})),
			get: implement(schedulesContract.get).handler(({ input, context }) =>
				mapped(async () => ({
					...access(context.request),
					...(await this.schedules.get(input.id, input.cursor, input.limit)),
				})),
			),
			messages: implement(schedulesContract.messages).handler(({ input }) =>
				mapped(() => this.schedules.messages(input.id, input)),
			),
			preview: implement(schedulesContract.preview).handler(({ input }) =>
				this.schedules.preview(input.recurrence),
			),
			create: implement(schedulesContract.create).handler(
				async ({ input, context }) => {
					const device = writer(context.request);
					return mapped(() => this.schedules.create(input, device));
				},
			),
			update: implement(schedulesContract.update).handler(
				async ({ input, context }) => {
					const device = writer(context.request);
					return mapped(() =>
						this.schedules.update(
							input.id,
							input.revision,
							input.schedule,
							device,
							undefined,
							input.revoke,
						),
					);
				},
			),
			setEnabled: implement(schedulesContract.setEnabled).handler(
				async ({ input, context }) => {
					const device = writer(context.request);
					return mapped(() =>
						this.schedules.setEnabled(input.id, input.enabled, device),
					);
				},
			),
			runNow: implement(schedulesContract.runNow).handler(
				async ({ input, context }) => {
					const device = writer(context.request);
					return mapped(() => this.schedules.runNow(input.id, device));
				},
			),
			moveThreadSchedule: implement(
				schedulesContract.moveThreadSchedule,
			).handler(async ({ input, context }) => {
				writer(context.request);
				return mapped(() =>
					this.schedules.moveThreadSchedule(input.jobId, input.threadId),
				);
			}),
			updateThreadSchedule: implement(
				schedulesContract.updateThreadSchedule,
			).handler(async ({ input, context }) => {
				writer(context.request);
				const { jobId, ...changes } = input;
				return mapped(() =>
					this.schedules.updateThreadSchedule(jobId, changes),
				);
			}),
			removeThreadSchedule: implement(
				schedulesContract.removeThreadSchedule,
			).handler(async ({ input, context }) => {
				writer(context.request);
				return mapped(() => this.schedules.removeThreadSchedule(input.jobId));
			}),
			remove: implement(schedulesContract.remove).handler(
				async ({ input, context }) => {
					const device = writer(context.request);
					return mapped(() => this.schedules.remove(input.id, device));
				},
			),
			restore: implement(schedulesContract.restore).handler(
				async ({ input, context }) => {
					const device = writer(context.request);
					return mapped(() => this.schedules.restore(input.undo, device));
				},
			),
		};
	}
}
