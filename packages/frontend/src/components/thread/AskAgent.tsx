// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Button } from "@/components/ui/button";
import { useAgentRequest } from "./send-turn";

export function AskAgent({
	text,
	label,
	testId,
	edit,
}: {
	text: string;
	label: string;
	testId: string;
	edit?: (text: string) => void;
}) {
	const ask = useAgentRequest(edit);
	return (
		<>
			<Button
				type="button"
				size="sm"
				variant="text"
				data-testid={testId}
				onClick={() => ask(text)}
			>
				{label}
			</Button>
			<Button
				type="button"
				size="sm"
				variant="text"
				onClick={() => ask(text, true)}
			>
				Edit first
			</Button>
		</>
	);
}
