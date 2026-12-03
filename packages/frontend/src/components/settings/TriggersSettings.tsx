// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { AlertsBlank } from "@/components/alerts/AlertsBlank";
import {
	NewScheduleAction,
	SchedulesSection,
} from "@/components/schedules/SchedulesSection";
import { Hint } from "@/components/shared/Hint";
import { Loading, Problem } from "@/components/shared/State";
import { useLastDelivery } from "@/lib/api/hooks/use-webhooks-orpc";
import { formatDayClock } from "@/lib/format-time";

/** Settings → Triggers (#1020): schedules, webhooks and alert sources, before any is set up. */
export function TriggersSettings() {
	const delivery = useLastDelivery();
	const last = delivery.data;
	const now = Date.now();
	return (
		<div className="flex flex-col gap-6" data-testid="automation-page">
			<section aria-labelledby="auto-schedules" className="flex flex-col gap-2">
				<div className="flex items-center gap-1.5">
					{/* The section's one line is its heading's hint, not a ? button (#1101 budget). */}
					<Hint label="The agent runs a prompt on a timetable.">
						<h2
							id="auto-schedules"
							// biome-ignore lint/a11y/noNoninteractiveTabindex: focusable only to show its hint.
							tabIndex={0}
							aria-description="The agent runs a prompt on a timetable."
							className="cursor-help rounded-sm text-heading outline-none focus-visible:ring-2 focus-visible:ring-accent"
						>
							Schedules
						</h2>
					</Hint>
					<span className="ml-auto">
						<NewScheduleAction />
					</span>
				</div>
				<SchedulesSection />
			</section>
			<section aria-labelledby="auto-alerts" className="flex flex-col gap-2">
				<div className="flex items-center gap-1.5">
					{/* The section's one line is its heading's hint, not a ? button (#1101 budget). */}
					<Hint label="Each alert or event starts a thread.">
						<h2
							id="auto-alerts"
							// biome-ignore lint/a11y/noNoninteractiveTabindex: focusable only to show its hint.
							tabIndex={0}
							aria-description="Each alert or event starts a thread."
							className="cursor-help rounded-sm text-heading outline-none focus-visible:ring-2 focus-visible:ring-accent"
						>
							Alerts and webhooks
						</h2>
					</Hint>
					<Link
						to="/alerts"
						data-testid="automation-alerts"
						className="ml-auto inline-flex h-8 items-center px-1 text-body text-accent hover:underline"
					>
						Received alerts
					</Link>
				</div>
				{/* The address and token sit behind one disclosure, received or not (#1101 budget). */}
				<div className="flex flex-col gap-1">
					{delivery.isPending ? (
						<Loading rows={1} className="w-40 py-0" />
					) : delivery.isError && !last ? (
						// A failed read says nothing about deliveries, so it never reads as none.
						<Problem
							text="Couldn't read deliveries."
							onRetry={() => void delivery.refetch()}
						/>
					) : last ? (
						<p
							className="flex items-center gap-2 text-body text-text-1"
							data-testid="auto-receiving"
						>
							Last delivery {formatDayClock(last.at, now)}
							<span className="text-text-3 tabular-nums">
								{last.accepted} accepted
							</span>
						</p>
					) : (
						<p className="text-body text-text-3" data-testid="auto-nothing-yet">
							Nothing received yet
						</p>
					)}
					<details className="text-body text-text-2">
						<summary className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-control px-1 text-text-2 transition-colors duration-(--dur-instant) hover:text-text-1 [&::-webkit-details-marker]:hidden">
							<ChevronRight
								aria-hidden
								className="size-3.5 transition-transform duration-150 [details[open]_&]:rotate-90"
							/>
							Webhook address
						</summary>
						<AlertsBlank compact />
					</details>
				</div>
			</section>
		</div>
	);
}
