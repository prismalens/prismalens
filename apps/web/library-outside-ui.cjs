// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Files outside components/ui that still import a behaviour library, relative to apps/web.
// The list only shrinks: a file leaves when it moves onto a part in components/ui, and
// import-rules.cjs refuses an entry that no longer imports one.
module.exports = [
	"src/components/kit/Menu.tsx",
	"src/components/kit/MenuImpl.tsx",
	"src/components/kit/PickerList.tsx",
	"src/components/kit/Popover.tsx",
	"src/components/kit/PopoverImpl.tsx",
	"src/components/kit/Surface.tsx",
	"src/components/kit/SurfaceMenus.tsx",
	"src/components/kit/Tabs.tsx",
];
