#!/bin/bash
# Run a published 1.1.0 site through this release on a real, disposable host,
# with visitors on it all the time. It changes the whole machine: CI only.
#   sudo update.sh RELEASES SOURCE_OF_1.1.0 BUN
set -Eeuo pipefail
[[ ${CI:-} = true && $EUID = 0 ]] || { echo 'Run as root on a disposable CI machine.'; exit 1; }
releases=$1 source=$2 bun=$3
here=$(cd "$(dirname "$0")" && pwd)
site=shop.example.org
config=/etc/instatic/sites/shop
data=/var/lib/instatic/sites/shop
work=$(mktemp -d)
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

say() { printf '\n== %s\n' "$*"; }
fail() {
  trap - ERR
  echo "FAILED: $*"
  cat "$work/error" 2>/dev/null || true
  ls -la $config /var/lib/instatic/hold /var/lib/instatic/updates || true
  systemctl status --no-pager 'instatic*' | tail -60 || true
  journalctl --no-pager -n 120 -u 'instatic*' || true
  exit 1
}
trap 'fail "line $LINENO"' ERR
visitors() { rm -f "$work/stop"; "$bun" "$here/traffic.ts" $site "$work/stop" "${1:-0}" > "$work/traffic" & traffic=$!; sleep 2; }
settle() { sleep 1; touch "$work/stop"; wait $traffic || { cat "$work/traffic"; fail "visitors noticed: $1"; }; echo "$1: $(cat "$work/traffic")"; }
version() { instatic health shop | grep -q "\"version\":\"$1\"" || fail "expected version $1"; }
database() { setpriv --reuid=inst-shop --regid=inst-shop --clear-groups sqlite3 $data/site.db "$1"; }
settled() {
  [[ ! -e $config/update.json && ! -e $config/update-hold && ! -e /var/lib/instatic/hold/shop ]] || fail 'update not settled'
  [[ $(systemctl is-active instatic-shop) = active ]] || fail 'site not active'
  [[ $(curl -sk -o /dev/null -w '%{http_code}' --resolve $site:443:127.0.0.1 https://$site/health) = 200 ]] || fail 'site not reachable'
}
exports() { ls /var/backups/instatic-exports/shop 2>/dev/null || true; }
# Write to the live site after its backup, but before the switch.
# A terminal that closes signals the tool and every command it runs.
hang_up() { for _ in 1 2 3 4 5; do kill -HUP -- -$1 2>/dev/null || true; sleep 0.1; done; }
late() {
  local before after
  before=$(exports | wc -l)
  (while after=$(exports | wc -l); ((after <= before)); do sleep 0.1; done
   database "INSERT INTO visitor VALUES('$1')") & writer=$!
}
kept() { [[ $(database "SELECT count(*) FROM visitor WHERE name='$1'") = 1 ]] || fail "lost the write '$1'"; }

say 'Prepare the host'
chmod go-w /opt /usr/local /usr/local/bin
install -d -m 755 /etc/instatic
install -m 644 "$releases/release.pub" /etc/instatic/release.pub
chown -R root:root "$releases" "$source"
chmod -R go-w "$releases" "$source"
useradd --system --user-group --no-create-home --home-dir /var/lib/instatic.proxy --shell /usr/sbin/nologin \
  --comment 'Instatic proxy' instatic-web
# The web server finds a certificate in its store and asks nobody for one.
store=/var/lib/instatic.proxy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/$site
install -d -m 700 /var/lib/instatic.proxy
mkdir -p $store
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 -subj "/CN=$site" \
  -addext "subjectAltName=DNS:$site" -keyout $store/$site.key -out $store/$site.crt 2>/dev/null
echo "{\"sans\":[\"$site\"],\"issuer_data\":{}}" > $store/$site.json
chown -R instatic-web:instatic-web /var/lib/instatic.proxy

say 'Install 1.1.0 and publish its site'
bash "$source/tools/server-cli/install.sh" shop 1.1.0 "$releases/1.1.0"
password=$(openssl rand -hex 16)
echo "{\"siteName\":\"Shop\",\"email\":\"owner@example.org\",\"password\":\"$password\"}" | instatic claim shop
"$bun" "$here/attach.ts" "$source" shop $site
database 'CREATE TABLE visitor(name TEXT)'
version 1.1.0
settled
cmp /etc/instatic/Caddyfile "$here/../fixtures/v1.1.0/Caddyfile.one"
cmp /etc/systemd/system/instatic-shop.service.d/instatic-proxy.conf "$here/../fixtures/v1.1.0/instatic-proxy.conf"

say 'Upgrade the tool with the 1.1.0 tool itself, which needs a second run'
# Loads another web server configuration, which can reset a connection.
visitors 3
instatic upgrade-cli 1.1.90 "$releases/1.1.90"
if instatic restart shop 2> "$work/error"; then fail 'expected a half upgraded host'; fi
grep -q 'once more' "$work/error"
instatic upgrade-cli 1.1.90 "$releases/1.1.90"
settle 'tool upgrade'
grep -q lb_retry_match /etc/instatic/Caddyfile
[[ $(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "Host: www.$site" http://127.0.0.1/a) = "307 https://$site/a" ]]

say 'Restart with visitors. This first one still has open 1.1.0 connections'
instatic restart shop
visitors
instatic restart shop
# A closed terminal must not leave the visitors outside.
setsid instatic restart shop & restart=$!
sleep 0.7
hang_up $restart
wait $restart
settle 'two restarts'
settled

say 'Update to this release'
visitors
late first
setsid instatic update shop 1.1.90 "$releases/1.1.90" & tool=$!
until [[ -e $config/update-hold ]] || ! kill -0 $tool; do sleep 0.02; done
hang_up $tool
wait $tool
wait $writer
settle 'update'
version 1.1.90
kept first
settled

say 'A version that breaks on the live site returns by itself'
unused=$(exports)
visitors
late second
if instatic update shop 1.1.91 "$releases/1.1.91" 2> "$work/error"; then fail 'expected a failed update'; fi
grep -q 'The site is back on 1.1.90' "$work/error" || fail 'unexpected error'
wait $writer
settle 'failed update'
version 1.1.90
kept second
settled
grep -q 1.1.91 $config/rejected-update.json
[[ $(exports) = "$unused" ]] || fail 'left an unused export'

say 'The tool dies and the machine loses /run while the new version is still private'
late third
instatic update shop 1.1.91 "$releases/1.1.91" & tool=$!
until [[ -e /var/lib/instatic/hold/shop && ! -e $config/update-hold ]]; do sleep 0.02; done
kill -9 $tool
wait $tool || true
wait $writer
systemctl kill -s KILL instatic-shop || true
systemctl stop instatic-shop || true
systemctl start --no-block instatic-shop
systemctl start instatic.recovery
version 1.1.90
kept third
settled

say 'A version that breaks after visitors reached it returns to the export'
instatic update shop 1.1.91 "$releases/1.1.91" & tool=$!
until [[ -e /var/lib/instatic/hold/shop && ! -e $config/update-hold ]]; do sleep 0.02; done
kill -9 $tool
wait $tool || true
rm /var/lib/instatic/hold/shop
confirm=$(instatic update-recover-check shop | sed -E 's/.*"confirm":"([0-9a-f]+)".*/\1/')
instatic update-recover shop --replace "$confirm"
[[ ! -e /var/lib/instatic/updates/instatic-shop ]] || fail 'left a copy of the database'
version 1.1.90
kept third
settled

say 'Move the web server to a replaced file'
visitors 3
NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --reinstall caddy > /dev/null
systemctl start instatic.renewal
journalctl --no-pager -u instatic.renewal | grep -q 'web server' || fail 'nothing renewed'
settle 'web server renewal'

say 'Back up again, and accept the backup'
instatic backup create shop
instatic backup verify shop
say 'All done'
