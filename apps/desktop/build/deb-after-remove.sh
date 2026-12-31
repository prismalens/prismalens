#!/bin/bash
# Only a removal or purge unloads the profile: an upgrade keeps the running app's sandbox (#1239 (a)).
case "$1" in
  remove|purge) ;;
  *) exit 0 ;;
esac

APPARMOR_PROFILE_DEST='/etc/apparmor.d/prismalens-app'
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
