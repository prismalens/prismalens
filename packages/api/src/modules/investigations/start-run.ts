// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	DispatchService,
	InvestigationJobData,
} from "../../infrastructure/dispatch/dispatch.service.js";
import type { InvestigationsService } from "./investigations.service.js";

export async function startRun(
	investigations: InvestigationsService,
	dispatch: DispatchService,
	input: Parameters<InvestigationsService["startOrGet"]>[0],
	job: Omit<InvestigationJobData, "threadId" | "incidentId">,
): Promise<
	Awaited<ReturnType<InvestigationsService["startOrGet"]>> & {
		jobId: string | null;
	}
> {
	let jobId: string | null = null;
	const result = await investigations.startOrGet({
		...input,
		onCreate: async (tx, threadId) => {
			await input.onCreate?.(tx, threadId);
			jobId = await dispatch.admitInvestigationJob(tx, {
				...job,
				incidentId: input.incidentId,
				threadId,
			});
			if (!jobId) throw new Error("Run admission returned no job id");
		},
	});
	if (result.created) dispatch.startAdmitted(result.investigation.id);
	return { ...result, jobId };
}
