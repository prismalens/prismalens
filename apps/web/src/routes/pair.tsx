// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The page a pairing link opens. The token rides in the URL
 * fragment, so it never reaches a server log. The page reads it, drops it
 * from the address bar and redeems it at once: no
 * form, no click. The device's name is the link's label, else its model, else
 * its browser. What is left on screen is only what went wrong, a field for a
 * link that could not be opened here, and the two ways to get a new one.
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Field } from "@/components/settings/Field";
import { MutationError } from "@/components/shared/MutationError";
import { RingTick } from "@/components/shared/RingTick";
import { Row } from "@/components/shared/Row";
import { OuterPage } from "@/components/shell/OuterPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { operatorQueryOptions, useOperator } from "@/hooks/use-operator";
import { usePageTitle } from "@/hooks/use-page-title";
import { client, orpc } from "@/lib/api/orpc-client";
import { deviceKey, storeDeviceKey } from "@/lib/device-key";
import { pairingName } from "@/lib/device-name";
import { linkToken, pastedToken } from "@/lib/pairing-link";
import { ownError } from "@/lib/save-errors";
import { storeTerminalKey, terminalKey } from "@/lib/terminal/key";

export const Route = createFileRoute("/pair")({
	component: PairPage,
});

function PairPage() {
	usePageTitle("Pair this device");
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [token, setToken] = useState<string | null>(null);
	const operator = useOperator();
	const attempted = useRef<string | null>(null);
	const [stopped, setStopped] = useState<Error | null>(null);

	useEffect(() => {
		const readFragment = () => {
			const fragment = window.location.hash.replace(/^#/, "");
			// A second run (StrictMode in dev) finds the fragment already dropped and
			// must keep the token the first run read.
			setToken((read) => fragment || read || "");
			// The token is a one-time secret: drop it from the address bar at once.
			if (fragment) history.replaceState(null, "", window.location.pathname);
		};
		readFragment();
		// A link pasted into a tab already on /pair changes only the fragment: no reload.
		window.addEventListener("hashchange", readFragment);
		return () => window.removeEventListener("hashchange", readFragment);
	}, []);

	const redeem = useMutation({
		...orpc.pairing.redeem.mutationOptions({
			meta: { ownError: "The pairing page says why" },
		}),
		onSuccess: async (data) => {
			storeDeviceKey(data.deviceKey);
			if (data.terminalKey) storeTerminalKey(data.terminalKey);
			await queryClient.invalidateQueries({
				queryKey: operatorQueryOptions().queryKey,
			});
			navigate({ to: "/" });
		},
	});

	useEffect(() => {
		// Keyed on the token, so a new link pasted after a failed one is redeemed.
		if (!token || operator.isPending || attempted.current === token) return;
		attempted.current = token;
		void (async () => {
			// `pl up` prints a fresh link on every start. A browser that already
			// holds this machine's session leaves it unused rather than pairing twice.
			if (operator.managesPairing) {
				// One that lacks either key spends the link on both (#931).
				let refused: unknown = null;
				if (!terminalKey() || !deviceKey())
					refused = await ownError(
						"The pairing page says why",
						client.terminal.claimKey({ token }),
					).then(
						(keys) => {
							storeTerminalKey(keys.key);
							storeDeviceKey(keys.deviceKey);
							return null;
						},
						(error: unknown) => error,
					);
				if (deviceKey()) {
					navigate({ to: "/" });
					return;
				}
				const why = claimStops(refused);
				setStopped(why);
				if (why) return;
			}
			const name =
				typeof navigator === "undefined"
					? undefined
					: await pairingName(navigator);
			redeem.mutate({ token, name });
		})();
	}, [token, operator.isPending, operator.managesPairing, navigate, redeem]);

	const pair = (pasted: string) => {
		// The same link can be tried again, after a failure that wasn't the link's.
		attempted.current = null;
		redeem.reset();
		setStopped(null);
		setToken(pasted);
	};

	return (
		<PairView
			token={token}
			operatorReason={operator.reason}
			redeem={stopped ? { isError: true, error: stopped } : redeem}
			onPaste={pair}
		/>
	);
}

type LinkProblem = "used" | "expired" | "invalid";

const reasonOf = (error: unknown): unknown =>
	(error as { data?: { reason?: unknown } } | null)?.data?.reason;

function linkProblem(error: unknown): LinkProblem | null {
	const reason = reasonOf(error);
	return reason === "used" || reason === "expired" || reason === "invalid"
		? reason
		: null;
}

/**
 * Why a browser that manages pairing stops instead of pairing anew, after its claim was refused:
 * a device's link would take its access away. Null for an operator's link, opened away from the host.
 */
export function claimStops(refused: unknown): Error | null {
	const reason = reasonOf(refused);
	if (reason === "not-host") return null;
	const error = refused instanceof Error ? refused : new Error(String(refused));
	// Not an operator's link, which may still be a good one for the device it was made for.
	return reason === "invalid" ? new Error(error.message) : error;
}

const PROBLEM_TITLE: Record<LinkProblem, string> = {
	used: "This link has been used.",
	expired: "This link has expired.",
	invalid: "This link is not valid.",
};

export function PairView({
	token,
	operatorReason,
	redeem,
	onPaste,
}: {
	token: string | null;
	operatorReason?: string | null;
	redeem: { isError: boolean; error: Error | null | undefined };
	onPaste: (token: string) => void;
}) {
	if (token === null) return null;

	if (!token) {
		if (operatorReason === "revoked") {
			return (
				<OuterPage title="Device revoked">
					<p className="mt-2 text-body text-text-2">
						This device was revoked on the machine running PrismaLens. Ask for a
						new pairing link.
					</p>
					<PasteALink onToken={onPaste} />
					<GetANewOne />
				</OuterPage>
			);
		}
		return (
			<OuterPage title="Nothing to pair">
				<p className="mt-2 text-body text-text-2">
					This page opens a pairing link, and none came with it.
				</p>
				<PasteALink onToken={onPaste} />
				<GetANewOne />
			</OuterPage>
		);
	}

	if (redeem.isError) {
		const problem = linkProblem(redeem.error);
		return (
			<OuterPage title={problem ? PROBLEM_TITLE[problem] : "Could not pair"}>
				{problem ? (
					<p className="mt-2 text-body text-text-2" data-testid="pair-problem">
						A pairing link works once, for 15 minutes.
					</p>
				) : (
					<MutationError error={redeem.error} className="mt-3" />
				)}
				<PasteALink onToken={onPaste} />
				<GetANewOne />
			</OuterPage>
		);
	}

	return (
		<OuterPage title="Pairing this device">
			<p className="mt-2 flex items-center gap-2 text-body text-text-2">
				<RingTick state="busy" />
				Pairing
			</p>
		</OuterPage>
	);
}

/** Where a link can't be opened, such as an app on an iPhone's Home Screen, it is pasted. */
function PasteALink({ onToken }: { onToken: (token: string) => void }) {
	const id = useId();
	const [text, setText] = useState("");
	const [wrong, setWrong] = useState(false);
	const submit = (e: FormEvent) => {
		e.preventDefault();
		const token = pastedToken(text);
		if (token) onToken(token);
		else setWrong(true);
	};
	return (
		<form className="mt-6" onSubmit={submit} data-testid="pair-paste">
			<Field
				label="Paste a pairing link"
				htmlFor={id}
				error={wrong && "That isn't a pairing link."}
			>
				{(describedBy) => (
					<div className="flex items-center gap-2">
						<Input
							id={id}
							className="min-w-0 flex-1"
							value={text}
							onChange={(e) => {
								setText(e.target.value);
								setWrong(false);
							}}
							onPaste={(e) => {
								const token = linkToken(e.clipboardData.getData("text"));
								if (!token) return;
								e.preventDefault();
								onToken(token);
							}}
							autoComplete="off"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							enterKeyHint="go"
							aria-invalid={wrong || undefined}
							aria-describedby={describedBy}
							data-testid="pair-paste-input"
						/>
						<Button type="submit" disabled={!text.trim()}>
							Pair
						</Button>
					</div>
				)}
			</Field>
		</form>
	);
}

/** The two ways to get a link, said once on every page that needs one. */
function GetANewOne() {
	return (
		<section className="mt-8" data-testid="pair-get-new">
			<h2 className="mb-2 text-heading">Get a new one</h2>
			<div>
				<Row label="On the machine running PrismaLens, open Settings, Devices, and press Create a link." />
				<Row
					label={
						<>
							Or run <code>pl pair --tailscale</code> there and open the link it
							prints on this device.
						</>
					}
				/>
			</div>
		</section>
	);
}
