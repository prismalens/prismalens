// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createFileRoute, redirect } from "@tanstack/react-router";
import { Welcome } from "@/components/welcome/Welcome";
import { readOperator } from "@/hooks/use-operator";

/** First run's one-time screen, outside the app's frame; a device that is not paired pairs first. */
export const Route = createFileRoute("/welcome")({
	ssr: false,
	beforeLoad: async ({ context }) => {
		const whoami = await readOperator(context.queryClient);
		if (!whoami.via) throw redirect({ to: "/pair" });
	},
	component: Welcome,
});
