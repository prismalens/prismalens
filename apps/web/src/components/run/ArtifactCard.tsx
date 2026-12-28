// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Artifact } from "@prismalens/wire";
import { fitsArtifactHtml } from "@prismalens/wire/schemas";
import { Download, Maximize2, PanelRight } from "lucide-react";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Block } from "@/components/kit/Block";
import { artifactSourceBlock } from "@/components/run/artifact.blocks";
import { Hint } from "@/components/shared/Hint";
import { Problem } from "@/components/shared/State";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { saveHtml } from "@/lib/download";
import { formatClock } from "@/lib/format-time";
import {
	frameDoc,
	leftOutText,
	pageFileName,
	pageScheme,
	type StaticPage,
	savedPage,
	staticPage,
} from "@/lib/static-page";
import { cn } from "@/lib/utils";

const root = () => document.documentElement;

function watchTheme(notify: () => void) {
	const mo = new MutationObserver(notify);
	mo.observe(root(), { attributes: true, attributeFilter: ["class"] });
	return () => mo.disconnect();
}

const isDark = () => root().classList.contains("dark");

/** The app's theme for a saved file, which cannot see the app's variables. */
function savedTheme() {
	const css = getComputedStyle(root());
	const pick = (name: string, fallback: string) =>
		css.getPropertyValue(name).trim() || fallback;
	const dark = isDark();
	const style = `<style>:root{color-scheme:${dark ? "dark" : "light"}}body{background:${pick("--surface-2", dark ? "#1e1e22" : "#fff")};color:${pick("--text-1", dark ? "#f2f2f4" : "#1a1a1d")}}</style>`;
	return { dark, style };
}

/** Null while the page cannot be drawn. */
export function drawable(html: string): StaticPage | null {
	if (!html.trim() || !fitsArtifactHtml(html)) return null;
	return staticPage(html);
}

const TOO_BIG = "This page is empty or too large to draw.";
const NOT_SAVED = "Couldn’t save this page. Try again, or pick another folder.";

export const ICON_BUTTON =
	"flex size-7 shrink-0 items-center justify-center rounded-control text-text-2 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1";

/** `sandbox=""` around a cleaned page: no scripts, no same-origin, no links, nothing fetched. */
export function PageFrame({
	title,
	page,
	className,
	testId,
}: {
	title: string;
	page: StaticPage | null;
	className: string;
	testId: string;
}) {
	const dark = useSyncExternalStore(watchTheme, isDark, () => false);
	if (page === null) return <Problem text={TOO_BIG} />;
	const leftOut = leftOutText(page);
	return (
		<>
			<iframe
				sandbox=""
				srcDoc={frameDoc(page)}
				title={title}
				className={cn("w-full rounded-control border-0", className)}
				style={{
					colorScheme: pageScheme(page, dark),
					backgroundColor: "Canvas",
				}}
				data-testid={testId}
			/>
			{leftOut && (
				<p className="text-meta text-text-3" data-testid="artifact-left-out">
					{leftOut}
				</p>
			)}
		</>
	);
}

/** A step's page: the same frame, cleaned from its own HTML. */
export function DrawnPage({ html, title }: { html: string; title: string }) {
	const page = useMemo(() => drawable(html), [html]);
	return (
		<PageFrame title={title} page={page} className="h-72" testId="step-page" />
	);
}

export function SaveButton({
	title,
	onSave,
}: {
	title: string;
	onSave: () => void;
}) {
	return (
		<Hint label="Save as HTML">
			<button
				type="button"
				aria-label={`Save ${title} as HTML`}
				onClick={onSave}
				className={ICON_BUTTON}
				data-testid="artifact-save"
			>
				<Download className="size-4" aria-hidden />
			</button>
		</Hint>
	);
}

/** The page as drawn, and a save that reports a failure where the page shows. */
export function usePageSave(artifact: Artifact) {
	const [failed, setFailed] = useState(false);
	const saving = useRef(false);
	const page = useMemo(() => drawable(artifact.html), [artifact.html]);
	const save = async () => {
		// A second picker over an open one is an error, not a second save.
		if (!page || saving.current) return;
		saving.current = true;
		setFailed(false);
		try {
			await saveHtml(
				pageFileName(artifact.title),
				savedPage(artifact.title, page, savedTheme()),
			);
		} catch {
			setFailed(true);
		} finally {
			saving.current = false;
		}
	};
	const problem = failed && (
		<Problem text={NOT_SAVED} onRetry={() => void save()} />
	);
	return { page, save: () => void save(), problem };
}

/**
 * A page the agent published, in the run where it was published (#871). The
 * app's CSP allows only a srcdoc frame; scripts never run in it.
 */
export function ArtifactCard({
	artifact,
	onOpenBeside,
}: {
	artifact: Artifact;
	/** Opens this page in the panel beside the chat; absent where there is no panel. */
	onOpenBeside?: (opener: HTMLElement) => void;
}) {
	const [larger, setLarger] = useState(false);
	const { page, save, problem } = usePageSave(artifact);
	return (
		<li
			className="rounded-pool bg-surface-2 px-3 pt-2.5 pb-3"
			data-testid="artifact-card"
		>
			<Block
				spec={artifactSourceBlock}
				data={{ html: artifact.html }}
				className="flex flex-col gap-1.5"
			>
				{(chrome) => (
					<>
						<div className="flex min-w-0 items-center gap-3">
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="truncate font-semibold">{artifact.title}</span>
								<span className="text-meta text-text-3">
									Published at {formatClock(artifact.at)}.
								</span>
							</span>
							{page && <SaveButton title={artifact.title} onSave={save} />}
							{page && onOpenBeside && (
								<Hint label="Open beside the chat">
									<button
										type="button"
										aria-label={`Open ${artifact.title} beside the chat`}
										onClick={(e) => onOpenBeside(e.currentTarget)}
										className={ICON_BUTTON}
										data-testid="artifact-open-beside"
									>
										<PanelRight className="size-4" aria-hidden />
									</button>
								</Hint>
							)}
							{page && (
								<Hint label="Open larger">
									<button
										type="button"
										aria-label={`Open ${artifact.title} larger`}
										onClick={() => setLarger(true)}
										className={ICON_BUTTON}
										data-testid="artifact-open"
									>
										<Maximize2 className="size-4" aria-hidden />
									</button>
								</Hint>
							)}
							{chrome}
						</div>
						<PageFrame
							title={artifact.title}
							page={page}
							className="h-80"
							testId="artifact-frame"
						/>
						{!larger && problem}
						<Dialog open={larger} onOpenChange={setLarger}>
							<DialogContent
								size="xl"
								aria-describedby={undefined}
								data-testid="artifact-preview"
							>
								<DialogHeader>
									<div className="flex items-center gap-2 pr-10">
										<DialogTitle className="min-w-0 flex-1">
											{artifact.title}
										</DialogTitle>
										<SaveButton title={artifact.title} onSave={save} />
									</div>
								</DialogHeader>
								<PageFrame
									title={artifact.title}
									page={page}
									className="h-[min(70vh,calc(80dvh-11rem))]"
									testId="artifact-frame-larger"
								/>
								{problem}
							</DialogContent>
						</Dialog>
					</>
				)}
			</Block>
		</li>
	);
}
