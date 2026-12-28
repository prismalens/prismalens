// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	NewScheduleAction,
	SchedulesSection,
} from "@/components/schedules/SchedulesSection";
import { PageActions } from "./PageTop";

export function TriggersSettings() {
	return (
		<div data-testid="automation-page">
			<PageActions>
				<NewScheduleAction />
			</PageActions>
			<SchedulesSection />
		</div>
	);
}
