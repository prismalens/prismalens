// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import {
	NewScheduleAction,
	SchedulesSection,
} from "@/components/schedules/SchedulesSection";
import { Hint } from "@/components/shared/Hint";

export function TriggersSettings() {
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
			<Link
				className="inline-flex h-8 shrink-0 items-center self-start px-1 text-body text-accent hover:underline"
				to="/alerts"
				data-testid="automation-alerts"
			>
				Received alerts
			</Link>
		</div>
	);
}
