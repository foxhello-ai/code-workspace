#!/bin/sh
# One-time Linux provisioning. This deliberately does NOT edit or reload sshd.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
LC_ALL=C
export LC_ALL
umask 077
fail() { echo "$1" >&2; exit 1; }
[ "$#" -eq 2 ] || fail 'Usage: sudo sh install-ssh-guard.sh /srv/projects /path/to/reader.pub'
[ "$(uname -s)" = Linux ] && [ "$(id -u)" = 0 ] || fail 'Run as root on Linux only.'
base=$(CDPATH= cd -P "$(dirname "$0")" && pwd -P)
root=$1
case "$root" in /|*[!A-Za-z0-9_./-]*|*/.git/*|*/.ssh/*|*/.git|*/.ssh) fail 'Unsafe project root.';; esac
[ -d "$root" ] && [ "$(realpath -e -- "$root")" = "$root" ] || fail 'Use an absolute physical project path.'
[ -x /usr/bin/git ] && [ -x /usr/bin/python3 ] || fail 'Install Git and Python 3 first.'
[ -f "$base/code-workspace-ssh-guard.py" ] && [ -f "$base/code-workspace-sshd.conf" ] || fail 'Missing guard files.'
[ -x /usr/sbin/nologin ] || fail 'Missing /usr/sbin/nologin.'
getent passwd cw-readonly >/dev/null && fail 'Existing account: refusing to take it over.'
for file in /var/lib/cw-readonly /etc/ssh/cw-readonly.keys /etc/ssh/cw-readonly.match /usr/local/libexec/code-workspace-ssh-guard.py; do
    [ ! -e "$file" ] && [ ! -L "$file" ] || fail "Refusing to overwrite $file"
done
# Accept exactly one plain public key, never client-supplied authorized_keys options.
key=$(awk 'NR == 1 && $1 == "ssh-ed25519" && $2 ~ /^[A-Za-z0-9+\/=]+$/ { key=$1 " " $2 }
           END { if (NR != 1 || !key) exit 1; print key }' < "$2") || fail 'Expected one Ed25519 public key.'
printf '%s\n' "$key" | ssh-keygen -lf - >/dev/null || fail 'Invalid public key.'
useradd --system --no-create-home --home-dir /var/lib/cw-readonly --shell /usr/sbin/nologin cw-readonly
install -d -o root -g root -m 0755 /var/lib/cw-readonly
[ -d /usr/local/libexec ] || install -d -o root -g root -m 0755 /usr/local/libexec
install -o root -g root -m 0755 "$base/code-workspace-ssh-guard.py" /usr/local/libexec/code-workspace-ssh-guard.py
sed "s|/srv/projects|$root|g" "$base/code-workspace-sshd.conf" > /etc/ssh/cw-readonly.match
printf 'restrict,command="/usr/local/libexec/code-workspace-ssh-guard.py %s" %s\n' "$root" "$key" > /etc/ssh/cw-readonly.keys
# sshd reads this public key file under the account UID. Only root may write it.
chmod 0644 /etc/ssh/cw-readonly.keys
printf '%s\n' 'Prepared cw-readonly with nologin. No sshd changes were made.' \
  'Verify read-only access, review /etc/ssh/cw-readonly.match, then follow docs/remote-ssh-git-migration.md §11.'
