// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createFileRoute, notFound } from "@tanstack/react-router";
import { SignInPage } from "@/components/apps/SignInPage";

/** Outside the sign-in gate: the browser an app opens may not be paired. */
export const Route = createFileRoute("/connect/$address/requests/$id")({
	ssr: false,
	beforeLoad: ({ params: { address } }) => {
		if (address !== "local" && address !== "https") throw notFound();
	},
	component: function ConnectPage() {
		const { address, id } = Route.useParams();
		return (
			<SignInPage address={address === "https" ? "https" : "local"} id={id} />
		);
	},
});
