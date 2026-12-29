#!/bin/bash
# Linux paketleri: packaging/linux/build.sh <yayım klasörü> <sürüm> <çıktı klasörü>
set -euo pipefail
publish=$1 version=$2 out=$3
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Debian / Ubuntu / Mint: çift tıklayınca yazılım merkezi kurar, WebKitGTK'yı da getirir
root=$work/deb
install -d "$root/DEBIAN" "$root/opt" "$root/usr/bin" "$root/usr/share/applications" "$root/usr/share/icons/hicolor/256x256/apps"
cp -r "$publish" "$root/opt/dbZ"
find "$root/opt/dbZ" -type d -exec chmod 755 {} + -o -type f -exec chmod 644 {} +
chmod 755 "$root/opt/dbZ/dbZ"
ln -s /opt/dbZ/dbZ "$root/usr/bin/dbz"
install -m 644 "$here/dbz.desktop" "$root/usr/share/applications/dbz.desktop"
install -m 644 "$publish/dbZ.png" "$root/usr/share/icons/hicolor/256x256/apps/dbz.png"
cat > "$root/DEBIAN/control" <<CONTROL
Package: dbz
Version: $version
Architecture: amd64
Maintainer: dbZ <noreply@github.com>
Homepage: https://github.com/AlihanYesil/DbZ
Section: database
Priority: optional
Installed-Size: $(du -sk "$root/opt" | cut -f1)
Depends: libc6 (>= 2.38), libstdc++6 (>= 13), libwebkit2gtk-4.1-0, libnotify4, libsecret-1-0, zlib1g
Recommends: gnome-keyring | kwalletmanager
Description: Desktop database client
 SQL Server, PostgreSQL, MySQL / MariaDB, SQLite, Oracle, MongoDB and Redis.
CONTROL
dpkg-deb --root-owner-group -Zxz --build "$root" "$out/dbZ-$version-linux-x64.deb"

# diğer dağıtımlar: açıp ./dbZ çalıştırılır
mkdir "$work/tar"
cp -r "$root/opt/dbZ" "$work/tar/dbZ"
tar -C "$work/tar" --owner=0 --group=0 -czf "$out/dbZ-$version-linux-x64.tar.gz" dbZ
