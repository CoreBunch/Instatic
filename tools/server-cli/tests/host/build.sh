#!/bin/bash
# Build the releases that update.sh installs. Needs the native architecture,
# a built dist/ and the published assets of release 1.1.0.
#   build.sh OUTPUT_DIRECTORY
set -euo pipefail
out=$1
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
case $(uname -m) in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) exit 1 ;; esac
mkdir -p "$out"
openssl genpkey -algorithm ed25519 -out "$out/key.pem"
openssl pkey -in "$out/key.pem" -pubout -out "$out/release.pub"

# The release that hosts run today. A key made for this test signs it again.
mkdir "$out/1.1.0"
for name in instatic-cli-1.1.0-checksums.txt instatic-cli-1.1.0-linux-$arch \
  instatic-server-1.1.0-checksums.txt instatic-server-1.1.0-linux-$arch.tar.gz; do
  curl -fsSL --retry 3 -o "$out/1.1.0/$name" "https://github.com/CoreBunch/Instatic/releases/download/v1.1.0/$name"
done
(cd "$out/1.1.0" && sha256sum --check --ignore-missing instatic-*-checksums.txt)

cd "$root"
cp package.json "$out/package.json"
trap 'cp "$out/package.json" "$root/package.json"' EXIT
# 1.1.90 is this source tree. 1.1.91 passes its rehearsal and breaks on the live site.
for version in 1.1.90 1.1.91; do
  sed -i "s/^  \"version\": .*/  \"version\": \"$version\",/" package.json
  bun scripts/build-server-artifact.ts linux-$arch
  mkdir "$out/$version"
  (cd tools/server-cli && bun build src/cli.ts --compile --define "INSTATIC_CLI_RELEASE=\"$version\"" \
    --outfile "$out/$version/instatic-cli-$version-linux-$arch")
  cp .tmp/server-artifacts/instatic-server-$version-linux-$arch.tar.gz "$out/$version/"
done

cd "$out/1.1.91"
name=instatic-server-1.1.91-linux-$arch
tar -xzf $name.tar.gz
mv $name/instatic-server $name/instatic-server.real
cat > $name/instatic-server <<'X'
#!/usr/bin/dash
case "$INSTATIC_SOCKET" in
  /run/instatic-shop/*) echo broken > /var/lib/instatic/sites/shop/site.db; exit 1 ;;
esac
exec "${0%/*}/instatic-server.real" "$@"
X
chmod 755 $name/instatic-server
tar -czf $name.tar.gz $name
rm -r $name

for version in 1.1.90 1.1.91; do
  cd "$out/$version"
  for kind in cli server; do sha256sum instatic-$kind-* > list && mv list instatic-$kind-$version-checksums.txt; done
done
for list in "$out"/1.1.*/*-checksums.txt; do
  openssl pkeyutl -sign -rawin -inkey "$out/key.pem" -in "$list" -out "$list.sig"
done
