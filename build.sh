#!/bin/sh
# Runs the tests and builds dist/battery-watch_<version>_all.deb
set -eu
cd "$(dirname "$0")"
version=$(python3 -c 'import json; print(json.load(open("extension/metadata.json"))["version-name"])')
python3 -B tests/test_helpers.py
python3 -B tests/test_translations.py
if command -v node >/dev/null; then node --test tests/*.test.mjs >/dev/null; fi

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
chmod 755 "$root"
ext="$root/usr/share/gnome-shell/extensions/battery-watch@battery-watch"
install -d "$ext" "$root/DEBIAN" dist
install -m 644 extension/* "$ext/"
python3 po/compile.py "$ext/locale"
install -D -m 755 -t "$root/usr/lib/battery-watch" helper/*
install -D -m 644 -t "$root/usr/lib/systemd/system" systemd/battery-watch.service
install -D -m 644 -t "$root/usr/lib/systemd/user" systemd/battery-watch-history.service
install -D -m 644 -t "$root/usr/share/applications" io.github.atelay.BatteryWatch.desktop
install -D -m 644 -t "$root/etc/xdg/autostart" autostart/battery-watch-enable.desktop
install -D -m 644 README.md "$root/usr/share/doc/battery-watch/README.md"
install -m 644 LICENSE "$root/usr/share/doc/battery-watch/copyright"
size=$(du -sk "$root" | cut -f1)
sed "s/@VERSION@/$version/; s/@SIZE@/$size/" debian/control > "$root/DEBIAN/control"
install -m 644 debian/conffiles "$root/DEBIAN/"
install -m 755 debian/postinst debian/prerm debian/postrm "$root/DEBIAN/"
dpkg-deb --root-owner-group --build "$root" "dist/battery-watch_${version}_all.deb"
