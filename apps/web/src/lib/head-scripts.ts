// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Relative imports only: vite.config.ts loads this file, and `@/` does not resolve there.
import { FONT_COOKIE, SYSTEM_FONT_STACK } from "./appearance.ts";
import { BOOT_FAULT_SCRIPT } from "./boot-fault.ts";
import { EARLY_KEYS_SCRIPT } from "./early-keys.ts";
import { EARLY_FETCH_SCRIPT } from "./first-paint.ts";
import { FRAMELESS, MANAGING } from "./managing.ts";
import { DEFAULT_THEME, SYSTEM_DARK, THEME_COOKIE } from "./theme.ts";

/**
 * Stamps the theme, the sidebar's side, the desktop frame and the font on `<html>` before
 * anything is drawn: the HTML is one static file that knows nothing of this visitor.
 */
export const PRE_PAINT = `(function(){try{
var g=function(n){var m=document.cookie.match(new RegExp('(^|; )'+n+'=([^;]*)'));return m?decodeURIComponent(m[2]):null;};
var e=document.documentElement;
var c=g(${JSON.stringify(THEME_COOKIE)});var t=c==='light'?'light':c==='system'?(window.matchMedia(${JSON.stringify(SYSTEM_DARK)}).matches?'dark':'light'):${JSON.stringify(DEFAULT_THEME)};
e.classList.remove('light','dark');e.classList.add(t);
if(${MANAGING}.test(location.pathname))e.setAttribute('data-managing','');
if(${FRAMELESS}.test(location.pathname))e.setAttribute('data-frameless','');
var d=window.prismalensDesktop;if(d)e.setAttribute('data-desktop',d.platform);
try{var l=JSON.parse(localStorage.getItem('pl.layout')||'{}');var b=l.sidebar||(l.sidebarFolded?'folded':'full');if(b==='folded')e.setAttribute('data-sidebar-folded','');if(b==='hidden')e.setAttribute('data-sidebar-hidden','');}catch(_){}
if(g(${JSON.stringify(FONT_COOKIE)})==='system'){e.style.setProperty('--font-sans',${JSON.stringify(SYSTEM_FONT_STACK)});e.setAttribute('data-font','system');}
}catch(_){}})();`;

/** In the order the HTML runs them, before any module. */
export const HEAD_SCRIPTS: readonly string[] = [
	EARLY_FETCH_SCRIPT,
	PRE_PAINT,
	EARLY_KEYS_SCRIPT,
	BOOT_FAULT_SCRIPT,
];
