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
import { PrismaLensMark } from "@/components/icons/prismalens-mark";
import { MutationError } from "@/components/shared/MutationError";
import { RingTick } from "@/components/shared/RingTick";
import { Row } from "@/components/shared/Row";
import { TitleBarStrip } from "@/components/TitleBarStrip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { operatorQueryOptions, useOperator } from "@/hooks/use-operator";
import { usePageTitle } from "@/hooks/use-page-title";
import { pairingName } from "@/lib/device-name";
import { useHost } from "@/lib/host/session";
import { linkToken, pastedToken } from "@/lib/pairing-link";
import { ownError } from "@/lib/save-errors";
import { storeTerminalKey, terminalKey } from "@/lib/terminal/key";

export const Route = createFileRoute("/pair")({
	ssr: false,
	component: PairPage,
});

function PairPage() {
	const { client, orpc } = useHost();
	usePageTitle("Pair this device");
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [token, setToken] = useState<string | null>(null);
	const operator = useOperator();
	const attempted = useRef<string | null>(null);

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
			if (data.terminalKey) storeTerminalKey(data.terminalKey);
			await queryClient.invalidateQueries({
				queryKey: operatorQueryOptions(queryClient).queryKey,
			});
			navigate({ to: "/" });
		},
	});

	useEffect(() => {
		// Keyed on the token, so a new link pasted after a failed one is redeemed.
		if (!token || operator.isPending || attempted.current === token) return;
		attempted.current = token;
		// `pl up` prints a fresh link on every start. A browser that already
		// holds this machine's session leaves it unused rather than pairing twice.
		if (operator.managesPairing) {
			// A host browser paired before the terminal existed, or that lost its
			// key, spends this link on the key instead of pairing again (#931).
			if (!terminalKey()) {
				void ownError(
					"Quiet: a terminal asks for the key itself",
					client.terminal.claimKey({ token }),
				)
					.then(({ key }) => storeTerminalKey(key))
					.catch(() => {})
					.finally(() => navigate({ to: "/" }));
				return;
			}
			navigate({ to: "/" });
			return;
		}
		void (async () => {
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
		setToken(pasted);
	};

	return (
		<PairView
			token={token}
			operatorReason={operator.reason}
			redeem={redeem}
			onPaste={pair}
		/>
	);
}

type LinkProblem = "used" | "expired" | "invalid";

function linkProblem(error: unknown): LinkProblem | null {
	const reason = (error as { data?: { reason?: unknown } } | null)?.data
		?.reason;
	return reason === "used" || reason === "expired" || reason === "invalid"
		? reason
		: null;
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
				<Shell title="Device revoked">
					<p className="mt-2 text-body text-text-2">
						This device was revoked on the machine running PrismaLens. Ask for a
						new pairing link.
					</p>
					<PasteALink onToken={onPaste} />
					<GetANewOne />
				</Shell>
			);
		}
		return (
			<Shell title="Nothing to pair">
				<p className="mt-2 text-body text-text-2">
					This page opens a pairing link, and none came with it.
				</p>
				<PasteALink onToken={onPaste} />
				<GetANewOne />
			</Shell>
		);
	}

	if (redeem.isError) {
		const problem = linkProblem(redeem.error);
		return (
			<Shell title={problem ? PROBLEM_TITLE[problem] : "Could not pair"}>
				{problem ? (
					<p className="mt-2 text-body text-text-2" data-testid="pair-problem">
						A pairing link works once, for 15 minutes.
					</p>
				) : (
					<MutationError error={redeem.error} className="mt-3" />
				)}
				<PasteALink onToken={onPaste} />
				<GetANewOne />
			</Shell>
		);
	}

	return (
		<Shell title="Pairing this device">
			<p className="mt-2 flex items-center gap-2 text-body text-text-2">
				<RingTick state="busy" />
				Pairing
			</p>
		</Shell>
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
			<label htmlFor={id} className="text-body font-medium text-text-1">
				Paste a pairing link
			</label>
			<div className="mt-2 flex items-center gap-2">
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
					aria-describedby={wrong ? `${id}-wrong` : undefined}
					data-testid="pair-paste-input"
				/>
				<Button type="submit" disabled={!text.trim()}>
					Pair
				</Button>
			</div>
			{wrong && (
				<p
					id={`${id}-wrong`}
					role="alert"
					className="mt-2 text-meta text-danger"
					data-testid="pair-paste-wrong"
				>
					That isn't a pairing link.
				</p>
			)}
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

function Shell({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<div className="fixed inset-0 overflow-y-auto bg-canvas px-6 desktop:pt-(--header-h)">
			<TitleBarStrip />
			<div className="mx-auto flex min-h-full w-full max-w-sm flex-col justify-center py-8">
				<div className="mb-6 flex items-center gap-2.5 text-body font-semibold">
					<PrismaLensMark className="size-[18px]" />
					PrismaLens
				</div>
				<h1 className="text-display">{title}</h1>
				{children}
			</div>
		</div>
	);
}
