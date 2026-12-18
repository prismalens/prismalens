// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createContext, useContext } from "react";
import { toast } from "@/hooks/use-toast";
import { compose } from "@/lib/compose";
import { getErrorMessage } from "@/lib/get-error-message";

export const SendTurn = createContext<
	((text: string) => Promise<unknown>) | null
>(null);

export function agentRequest(
	send: React.ContextType<typeof SendTurn>,
	edit = compose,
) {
	return (text: string, editFirst = false) => {
		if (editFirst || !send) return edit(text);
		void send(text).catch((error: unknown) => {
			toast({
				title: "Message not sent",
				description: getErrorMessage(error),
				variant: "destructive",
			});
		});
	};
}

export function useAgentRequest(edit = compose) {
	return agentRequest(useContext(SendTurn), edit);
}
