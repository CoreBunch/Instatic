#!/bin/bash
# Offline bootstrap. Acquire this file and the public key independently of the payload.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 077
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# = 3 || $# = 4 ]] || die 'Usage: bash install.sh SITE VERSION RELEASE_DIR [PRIVATE_POSTGRES_URL_FILE]'
site=$1
version=$2
dir=$3
if [[ -v INSTATIC_INSTALL_OPERATION ]]; then
  [[ $INSTATIC_INSTALL_OPERATION =~ ^[0-9a-f]{32}$ ]] || die 'Invalid installation ID.'
fi
if [[ -v INSTATIC_PROJECT_KEY_STDIN ]]; then
  [[ $INSTATIC_PROJECT_KEY_STDIN = 1 && -v INSTATIC_INSTALL_OPERATION ]] || die 'Private copy requires an installation ID.'
fi
[[ $site = --upgrade-cli || $site =~ ^[a-z][a-z0-9-]{0,22}$ ]] || die 'Invalid site ID.'
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9]+([.-][a-zA-Z0-9]+)*)?$ && ${#version} -le 64 ]] || die 'Invalid release version.'
[[ $EUID = 0 && $(uname -s) = Linux ]] || die 'Run as root on the target Linux server.'
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) die 'Unsupported CPU.' ;;
esac
[[ -d $dir && $dir = /* ]] || die 'Use an absolute release directory.'
[[ $# = 3 || $4 = /* ]] || die 'Use an absolute private database configuration path.'
[[ -x /usr/bin/restic ]] || die 'Install the distribution restic package for encrypted backups.'
if [[ $# = 4 ]]; then
  for tool in /usr/bin/psql /usr/bin/pg_dump /usr/bin/pg_restore; do
    [[ -x $tool ]] || die 'Install PostgreSQL client tools compatible with your database.'
  done
fi
trusted() {
  [[ ! -L "$1" && $(stat -c %u -- "$1") = 0 && -z $(find "$1" -maxdepth 0 -perm /022 -print) ]] || die "Unsafe owner or permissions: $1"
}
key=/etc/instatic/release.pub
[[ -f $key ]] || die 'Install the independently authenticated release key at /etc/instatic/release.pub first.'
for folder in /etc /etc/instatic /usr /usr/local /usr/local/bin /run; do
  [[ -d $folder ]] || die "Missing directory: $folder"
  trusted "$folder"
done
trusted "$key"
[[ $(openssl pkey -pubin -in "$key" -text -noout | head -1) = 'ED25519 Public-Key:' ]] || die 'Expected an Ed25519 public key.'
name=instatic-cli-$version-linux-$arch
list=instatic-cli-$version-checksums.txt
temp=$(mktemp -d /usr/local/bin/.instatic.XXXXXXXX)
trap 'rm -f -- "$temp/cli" "$temp/list" "$temp/sig"; rmdir -- "$temp"' EXIT
copyBounded() {
  [[ -f "$1" && ! -L "$1" ]] || die 'Missing or unsafe release input.'
  head -c "$(($3+1))" -- "$1" > "$2"
  [[ -s "$2" && $(stat -c %s -- "$2") -le $3 ]] || die 'Unexpected release input size.'
}
copyBounded "$dir/$list" "$temp/list" 65536
copyBounded "$dir/$list.sig" "$temp/sig" 64
openssl pkeyutl -verify -rawin -pubin -inkey "$key" -sigfile "$temp/sig" -in "$temp/list" >/dev/null || die 'Untrusted CLI release.'
copyBounded "$dir/$name" "$temp/cli" 268435456
digest=$(sha256sum "$temp/cli" | cut -d' ' -f1)
awk -v name="$name" -v hash="$digest" '$2==name {n++; if($0==hash "  " name) ok++} END {exit !(n==1 && ok==1)}' "$temp/list" || die 'CLI verification failed.'
chmod 0755 "$temp/cli"
if [[ $site = --upgrade-cli ]]; then
  "$temp/cli" upgrade-cli "$version" "$dir" </dev/null
  exit
fi
"$temp/cli" install-cli "$version" "$dir" </dev/null
dest=/usr/local/bin/instatic
if [[ -v INSTATIC_INSTALL_OPERATION ]]; then
  "$dest" install "$site" "$version" "$dir" "${@:4}" --operation "$INSTATIC_INSTALL_OPERATION"
else
  "$dest" install "$site" "$version" "$dir" "${@:4}"
  "$dest" backup init "$site"
fi
printf '%s\n' "Keep a separate secure copy of /etc/instatic/backup-keys/$site. Local backups cannot survive host loss."
printf '%s\n' "Use instatic health $site to check owner setup. Claim an empty site privately before connecting a domain."
