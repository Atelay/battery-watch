#!/bin/sh
# Installs the latest Battery Watch release, or updates to it:
#   wget -qO- https://raw.githubusercontent.com/Atelay/battery-watch/main/install.sh | sh
set -eu

die() {
    echo "Battery Watch: $*" >&2
    exit 1
}

# The whole script is a function, so a partly downloaded file runs nothing.
main() {
    [ "$(id -u)" -ne 0 ] || die "run this as your regular user, it calls sudo itself."
    command -v apt-get >/dev/null || die "apt is required (Ubuntu 23.10 or newer)."
    command -v gnome-shell >/dev/null || die "GNOME Shell is required."

    api=https://api.github.com/repos/Atelay/battery-watch/releases/latest
    url=$(wget -qO- "$api" | grep -o 'https://[^"]*_all\.deb' | head -n 1) || true
    [ -n "$url" ] || die "the latest release is unavailable, check the connection."

    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    chmod 755 "$tmp"    # apt reads the package as its own user
    echo "Downloading $url"
    wget -qO "$tmp/battery-watch.deb" "$url" || die "the download failed."
    chmod 644 "$tmp/battery-watch.deb"
    sudo apt-get install -y "$tmp/battery-watch.deb"
    /usr/lib/battery-watch/battery-watch-enable

    if [ "${XDG_SESSION_TYPE:-}" = x11 ]; then
        echo
        echo "Your session runs on X11, so there is a quicker way than logging out:"
        echo "press Alt+F2, type r and press Enter. Your apps stay open."
    fi
}

main
