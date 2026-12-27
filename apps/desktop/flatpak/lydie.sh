#!/bin/sh
# Every instance of the app shares this directory, so Electron's single-instance lock (a socket
# under TMPDIR) finds the running Lydie and a second start hands it its folder or link.
export TMPDIR="$XDG_RUNTIME_DIR/app/$FLATPAK_ID"
exec zypak-wrapper /app/lydie/lydie "$@"
