// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import { useEffect } from "react";
import { useCheckHarness } from "@/lib/api/hooks";
import type { LoginHarness } from "./agent-choice";
import { factsOfModel } from "./run-choices";

/** Models this page already asked about; one that did not answer isn't asked again. */
const asked = new Set<string>();

/**
 * Reads what `model` offers when no check has yet, so its effort and speed show as they are. The
 * check opens a session and sends no prompt; an agent with no background check stays unread.
 */
export function useModelFacts(
	harness: LoginHarness | undefined,
	model: string,
	when: boolean,
) {
	const { mutate } = useCheckHarness();
	const id = harness?.id as HarnessId | undefined;
	const instance = harness?.agentInstance ?? null;
	const unread =
		when &&
		!!model &&
		!!id &&
		harness?.checked?.outcome === "answers-acp" &&
		!!HARNESS_REGISTRY[id]?.fastModeOption &&
		!factsOfModel(harness, model);
	useEffect(() => {
		if (!unread || !id) return;
		const key = JSON.stringify([id, instance, model]);
		if (asked.has(key)) return;
		asked.add(key);
		mutate({
			id,
			model,
			background: true,
			...(instance ? { agentInstance: instance } : {}),
		});
	}, [unread, id, instance, model, mutate]);
}
