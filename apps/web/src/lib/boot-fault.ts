// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How long the app's first scripts may take before the page says so; a late load still opens it. */
export const BOOT_DEADLINE_MS = 30_000;

/**
 * Swaps the boot frame's loading rows for `boot-fault.html` when one of the first scripts cannot
 * be fetched, or the app has not drawn by the deadline: no module is there to say it. A script
 * that arrives later still draws the app, which removes `#boot` and this notice with it.
 */
export const BOOT_FAULT_SCRIPT = `(function(){try{
var show=function(){var b=document.getElementById('boot'),t=document.getElementById('boot-fault');if(!b||!t)return;
var had=b.contains(document.activeElement);b.replaceChildren(t.content);
var r=b.querySelector('[data-testid=fault-retry]');r.addEventListener('click',function(){location.reload();});if(had)r.focus();};
var fail=function(){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show);else show();};
document.addEventListener('error',function(e){var s=e.target;if(s&&s.tagName==='SCRIPT'&&s.type==='module')fail();},true);
setTimeout(fail,${BOOT_DEADLINE_MS});}catch(_){}})();`;
