// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The page a connecting app opens: the owner answers it here, any other browser shows a code. */
import type { SignInView, ToolClientRequest } from "@prismalens/contracts";
import { type ReactNode, useEffect } from "react";
import { Read } from "@/components/kit/Read";
import { Mono } from "@/components/shared/Mono";
import { Ring } from "@/components/shared/Ring";
import { Loading } from "@/components/shared/State";
import { OuterPage } from "@/components/shell/OuterPage";
import { usePageTitle } from "@/hooks/use-page-title";
import { useToolClientSignIn } from "@/lib/api/hooks/use-tool-clients-orpc";
import { useRead } from "@/lib/api/read";
import { Answer } from "./Answer";
import { AppMark } from "./AppParts";
import { useProjectList } from "./Limits";

const TITLE = "Connect an app";

function titleOf(view: SignInView): string {
	switch (view.view) {
		case "answer":
			return `Allow ${view.request.name}?`;
		case "wait":
			return `Allow ${view.name}?`;
		case "continue":
			return view.allowed
				? `${view.name} is allowed`
				: `${view.name} is refused`;
		case "connected":
			return `${view.name} is connected`;
		case "ended":
			return "This request ended";
	}
}

const kindOf = (view: SignInView) =>
	view.view === "answer"
		? view.request.kind
		: view.view === "ended"
			? null
			: view.kind;

const Line = ({ children }: { children: ReactNode }) => (
	<p className="text-body text-text-2">{children}</p>
);
const Busy = ({ children }: { children: ReactNode }) => (
	<p role="status" className="flex items-center gap-2 text-body text-text-2">
		<Ring />
		{children}
	</p>
);

function Body({
	view,
	renderAnswer,
}: {
	view: SignInView;
	renderAnswer: (request: ToolClientRequest) => ReactNode;
}) {
	switch (view.view) {
		case "answer":
			return (
				<>
					<Line>
						Only if you just started this, through{" "}
						<span className="text-text-1">{view.request.through}</span>. Its
						sign-in goes back to{" "}
						<span className="text-text-1">{view.request.returnsTo}</span>.
					</Line>
					{renderAnswer(view.request)}
				</>
			);
		case "wait":
			return (
				<>
					<Line>
						Answer in PrismaLens, under Settings, Connected apps. It asks for
						this code.
					</Line>
					<p
						className="flex items-baseline justify-between rounded-control bg-surface-3 px-3 py-2"
						data-testid="sign-in-code"
					>
						<span className="text-body text-text-2">Code</span>
						<Mono className="text-title text-text-1 tabular-nums">
							{`${view.code.slice(0, 3)} ${view.code.slice(3)}`}
						</Mono>
					</p>
					<Busy>Waiting for your answer</Busy>
				</>
			);
		case "continue":
			return <Busy>Going back to the app</Busy>;
		case "connected":
			return <Line>You can close this tab.</Line>;
		case "ended":
			return <Line>Start again from the app.</Line>;
	}
}

/** The page as read; `null` while nothing is known yet. */
export function SignInPageView({
	view,
	children,
	renderAnswer,
}: {
	view: SignInView | null;
	/** In place of the view: still loading, or why it could not be read. */
	children?: ReactNode;
	renderAnswer: (request: ToolClientRequest) => ReactNode;
}) {
	const kind = view && kindOf(view);
	return (
		<OuterPage
			title={view ? titleOf(view) : TITLE}
			mark={kind && <AppMark kind={kind} className="mb-3" />}
		>
			<div className="mt-2 flex flex-col gap-4" data-testid="sign-in-page">
				{view && <Body view={view} renderAnswer={renderAnswer} />}
				{children}
			</div>
		</OuterPage>
	);
}

/** The projects are the owner's to read, so only the answer asks for them. */
function PageAnswer({
	request,
	onSettled,
}: {
	request: ToolClientRequest;
	onSettled: () => void;
}) {
	return (
		<Answer
			request={request}
			list={useProjectList()}
			page
			onSettled={onSettled}
		/>
	);
}

/** A full page load: the address is the server's, not one of this app's pages. */
const leaveTo = (to: string) => window.location.replace(to);

export function SignInPage({
	address,
	id,
	leave = leaveTo,
}: {
	address: "local" | "https";
	id: string;
	leave?: (to: string) => void;
}) {
	usePageTitle(TITLE);
	const query = useToolClientSignIn(address, id);
	const read = useRead("request", query);
	const view = read.status === "ready" ? read.data : null;
	const next = view?.view === "continue" ? view.continueTo : null;
	useEffect(() => {
		if (next) leave(next);
	}, [next, leave]);
	return (
		<SignInPageView
			view={view}
			renderAnswer={(request) => (
				<PageAnswer
					key={request.id}
					request={request}
					onSettled={() => void query.refetch()}
				/>
			)}
		>
			<Read
				read={read}
				failed="Could not read this request"
				empty={null}
				loading={<Loading rows={3} />}
			>
				{() => null}
			</Read>
		</SignInPageView>
	);
}
