// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import type { Event } from "@prismalens/database";
import { PrismaService } from "../../core/prisma/prisma.service.js";

export type { Event };

export type EventWithAlert = Event & {
	alert?: {
		id: string;
		title: string;
		status: string;
		severity: string;
	} | null;
};

@Injectable()
export class EventsService {
	constructor(private readonly prisma: PrismaService) {}

	/**
	 * Find event by ID
	 */
	async findById(id: string): Promise<EventWithAlert | null> {
		return this.prisma.event.findUnique({
			where: { id },
			include: {
				alert: {
					select: {
						id: true,
						title: true,
						status: true,
						severity: true,
					},
				},
			},
		});
	}

	/**
	 * Find events by alert ID
	 */
	async findByAlertId(alertId: string): Promise<Event[]> {
		return this.prisma.event.findMany({
			where: { alertId },
			orderBy: { receivedAt: "desc" },
		});
	}

	/**
	 * Find all events with optional filters
	 */
	async findAll(options?: {
		source?: string;
		eventType?: string;
		processed?: boolean;
		limit?: number;
		offset?: number;
	}): Promise<EventWithAlert[]> {
		return this.prisma.event.findMany({
			where: {
				...(options?.source && { source: options.source }),
				...(options?.eventType && { eventType: options.eventType }),
				...(options?.processed !== undefined && {
					processed: options.processed,
				}),
			},
			include: {
				alert: {
					select: {
						id: true,
						title: true,
						status: true,
						severity: true,
					},
				},
			},
			orderBy: { receivedAt: "desc" },
			take: options?.limit,
			skip: options?.offset,
		});
	}
}
