// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export {
	type ActionCtx,
	type ActionDef,
	type ActionId,
	defineAction,
	defineSurface,
	type SurfaceCtx,
	type SurfaceDef,
	type SurfaceId,
} from "@/lib/actions/actions";
export {
	activeEntries,
	activeSurface,
	allActions,
	allSurfaces,
	onActiveSurface,
	runAction,
	setActionKeys,
} from "@/lib/actions/registry";
export {
	MARKS,
	type MarkId,
	markLook,
	type Reach,
	reachOf,
} from "@/lib/marks";
export { relTime, spanWord } from "@/lib/rel-time";
/** The Wave 2 design kit: one component per job (pattern sheet, #1101). */
export { Aside, type AsideEntry } from "./Aside";
export { DetailsDock } from "./DetailsDock";
export { dockFor } from "./details";
export { Help } from "./Help";
export { ListCard, ListGrid } from "./ListCard";
export { Mark } from "./Mark";
export {
	ContextMenu,
	commandEntries,
	isMenuKey,
	Menu,
	type MenuEntry,
	orderEntries,
} from "./Menu";
export { Picker, type PickerOption } from "./Picker";
export {
	KitPopover,
	POPOVER_WIDTH,
	type PopoverFamily,
} from "./Popover";
export {
	RAIL_WINDOW,
	Rail,
	type RailBreak,
	type RailItem,
	type RailTurnState,
	railWindow,
} from "./Rail";
export {
	Status,
	type StatusKind,
	statusIcon,
	statusShort,
	statusText,
	statusTint,
	statusWord,
} from "./Status";
export { Strip, StripAction } from "./Strip";
export { Surface, SurfaceMore } from "./Surface";
export { type TabItem, TabPanel, Tabs } from "./Tabs";
export { Text } from "./Text";
export { Time } from "./Time";
export {
	TOOL_LINE,
	type ToolCall,
	ToolGroup,
	ToolLine,
	ToolLineChevron,
} from "./ToolLine";
