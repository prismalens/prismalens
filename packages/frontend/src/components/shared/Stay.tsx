// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ComponentProps,
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";

/** `--dur-fast`: how long what left is still drawn. */
export const LEAVE_MS = 150;

/** Whether what holds a thing already stood when the thing came. */
const Standing = createContext<RefObject<boolean>>({ current: false });

/** Holds things that arrive one by one: what it brings itself does not enter a second time. */
export function Holds({ children }: { children: ReactNode }) {
	const stands = useRef(false);
	useEffect(() => {
		stands.current = true;
	}, []);
	return <Standing value={stands}>{children}</Standing>;
}

/** A row that fades in when it comes after its holder. It takes its whole place at once. */
export function Arrive(p: ComponentProps<"div">) {
	const stands = useContext(Standing);
	const [cls] = useState(() => (stands.current ? "fade-come" : undefined));
	return <div {...p} className={cn(cls, p.className)} />;
}

/** `node` as last shown, and for how long: what left is still drawn for its fade. */
export function usePresence(show: boolean, node: ReactNode) {
	const last = useRef(node);
	if (show) last.current = node;
	const [away, setAway] = useState(!show);
	const [came, setCame] = useState(!show);
	useEffect(() => {
		if (show) {
			setAway(false);
			return;
		}
		setCame(true);
		const id = window.setTimeout(() => setAway(true), LEAVE_MS);
		return () => window.clearTimeout(id);
	}, [show]);
	return {
		gone: !show && away,
		leaving: !show,
		node: last.current,
		motion: show ? came && "fade-come" : "fade-go",
	};
}

/**
 * What comes and goes in a place that is kept for it: it fades, and nothing beside it moves.
 * On its way out it is out of reach. There from the start, it does not enter.
 */
export function Stay({
	show,
	className,
	children,
}: {
	show: boolean;
	className?: string;
	children: ReactNode;
}) {
	const p = usePresence(show, children);
	if (p.gone) return null;
	return (
		<span inert={p.leaving} className={cn("flex min-w-0", p.motion, className)}>
			{p.node}
		</span>
	);
}

/** One mark gives way to the next in the same place; `pop` for a mark that says work ended. */
export function Swap({
	is,
	pop = false,
	children,
}: {
	/** Names the mark: another name is another mark. */
	is: string;
	pop?: boolean;
	children: ReactNode;
}) {
	const [now, setNow] = useState({ is, node: children, changed: false });
	const [old, setOld] = useState<{ is: string; node: ReactNode } | null>(null);
	if (now.is !== is) {
		setOld(now);
		setNow({ is, node: children, changed: true });
	}
	useEffect(() => {
		if (!old) return;
		const id = window.setTimeout(() => setOld(null), LEAVE_MS);
		return () => window.clearTimeout(id);
	}, [old]);
	return (
		<span className="relative inline-flex shrink-0">
			{old && old.is !== is && (
				<span key={old.is} inert className="fade-go absolute inset-0 flex">
					{old.node}
				</span>
			)}
			<span
				key={is}
				className={cn("flex", now.changed && (pop ? "tick-pop" : "fade-come"))}
			>
				{children}
			</span>
		</span>
	);
}

/** A count on a chip or a line: a digit that changes gives way, the others stand. */
export function Count({ children }: { children: string }) {
	const drawn = useRef(false);
	useEffect(() => {
		drawn.current = true;
	}, []);
	return (
		<span>
			{[...children].map((c, i) => (
				<Digit key={`${children.length - i}${c}`} fresh={drawn.current}>
					{c}
				</Digit>
			))}
		</span>
	);
}

function Digit({ fresh, children }: { fresh: boolean; children: string }) {
	const [cls] = useState(fresh ? "digit-come" : undefined);
	return <span className={cls}>{children}</span>;
}
