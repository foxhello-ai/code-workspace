#!/usr/bin/env sh
set -eu

export LC_ALL=C
export LANG=C

REPOSITORY="${CODE_WORKSPACE_RELEASE_REPOSITORY:-foxhello-ai/code-workspace}"
DOWNLOAD_BASE="${CODE_WORKSPACE_RELEASE_DOWNLOAD_BASE:-https://github.com}"
APP_HOME="${CODE_WORKSPACE_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/code-workspace}"
BIN_DIR="${CODE_WORKSPACE_BIN_DIR:-$HOME/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/code-workspace"
CONFIG_FILE="$CONFIG_DIR/config.env"
VERSION_REQUEST="${CODE_WORKSPACE_VERSION:-latest}"
INSTALL_HOST="${HOST:-127.0.0.1}"
INSTALL_PORT="${PORT:-43110}"
tag="latest"

fail() {
  echo "安装失败：$*" >&2
  exit 1
}

download_release_file() {
  download_attempt=1
  while :; do
    # Sequential release downloads do not need HTTP/2. Some proxies fail its
    # framing, and curl's default --retry does not retry errors 16/18/92.
    if download_http_status="$(curl --http1.1 -fsSL --connect-timeout 15 --max-time 600 \
      --write-out '%{http_code}' -o "$2.part" "$1")"; then
      mv "$2.part" "$2"
      return $?
    else
      download_status=$?
    fi
    rm -f "$2.part"
    case "$download_status:$download_http_status" in
      5:*|6:*|7:*|16:*|18:*|28:*|35:*|52:*|55:*|56:*|92:*|22:408|22:429|22:500|22:502|22:503|22:504) ;;
      *) return "$download_status" ;;
    esac
    [ "$download_attempt" -lt 4 ] || return "$download_status"
    echo "下载连接失败（curl $download_status，HTTP $download_http_status），正在重试（$download_attempt/3）…" >&2
    download_attempt=$((download_attempt + 1))
    sleep 1
  done
}

command -v curl >/dev/null 2>&1 || fail "需要 curl。"
command -v tar >/dev/null 2>&1 || fail "需要 tar。"
command -v node >/dev/null 2>&1 || fail "需要 Node.js 22 或更高版本。"
command -v git >/dev/null 2>&1 || fail "需要 Git 2.39 或更高版本。"

node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
case "$node_major" in ''|*[!0-9]*) fail "无法识别 Node.js 版本。" ;; esac
[ "$node_major" -ge 22 ] || fail "需要 Node.js 22 或更高版本，当前版本为 $(node --version)。"
node -e 'const match = process.argv[1].match(/git version (\d+)\.(\d+)/); process.exit(match && (Number(match[1]) > 2 || Number(match[1]) === 2 && Number(match[2]) >= 39) ? 0 : 1);' "$(git --version)" || fail "需要 Git 2.39 或更高版本。"

if [ "$VERSION_REQUEST" = "latest" ]; then
  expected_version=""
  archive_name="code-workspace-latest.tar.gz"
  release_base="$DOWNLOAD_BASE/$REPOSITORY/releases/latest/download"
else
  tag="${VERSION_REQUEST#v}"
  tag="v$tag"
  expected_version="${tag#v}"
  archive_name="code-workspace-$expected_version.tar.gz"
  release_base="$DOWNLOAD_BASE/$REPOSITORY/releases/download/$tag"
fi

temporary_dir="$(mktemp -d)"
trap 'rm -rf "$temporary_dir"' EXIT HUP INT TERM
archive_path="$temporary_dir/$archive_name"
checksum_path="$archive_path.sha256"

download_release_file "$release_base/$archive_name" "$archive_path" || fail "下载发布包失败：$tag"
download_release_file "$release_base/$archive_name.sha256" "$checksum_path" || fail "下载校验文件失败：$tag"

expected_checksum="$(awk 'NF { print $1; exit }' "$checksum_path")"
case "$expected_checksum" in
  ????????*) ;;
  *) fail "发布包校验文件格式无效。" ;;
esac
if command -v sha256sum >/dev/null 2>&1; then
  actual_checksum="$(sha256sum "$archive_path" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual_checksum="$(shasum -a 256 "$archive_path" | awk '{print $1}')"
else
  fail "需要 sha256sum 或 shasum 用于校验发布包。"
fi
[ "$expected_checksum" = "$actual_checksum" ] || fail "发布包 SHA-256 校验失败。"

tar -xzf "$archive_path" -C "$temporary_dir"
[ -f "$temporary_dir/code-workspace/dist/server/server/index.js" ] || fail "发布包内容不完整。"
version="$(node -e 'const fs = require("node:fs"); const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).version; process.stdout.write(typeof value === "string" ? value : "");' "$temporary_dir/code-workspace/package.json" 2>/dev/null || true)"
[ -n "$version" ] || fail "发布包中缺少有效版本号。"
[ -z "$expected_version" ] || [ "$version" = "$expected_version" ] || fail "发布包版本与请求版本不一致。"

target_dir="$APP_HOME/versions/$version"
mkdir -p "$APP_HOME/versions" "$BIN_DIR" "$CONFIG_DIR"
if [ ! -d "$target_dir" ]; then
  mv "$temporary_dir/code-workspace" "$target_dir"
fi
# Carry the previous two asset manifests into the inactive release before the
# service is stopped. Old tabs keep their exact URLs after upgrade or rollback.
web_release_tool="$target_dir/bin/web-release.mjs"
if [ ! -f "$web_release_tool" ]; then web_release_tool="$APP_HOME/current/bin/web-release.mjs"; fi
if [ -f "$web_release_tool" ] && [ -f "$target_dir/dist/web/index.html" ]; then
  node "$web_release_tool" inherit "$APP_HOME/current/dist/web" "$target_dir/dist/web"
fi
# Stop the managed process while current still points to its original installation.
# Updating the symlink alone does not replace the code already loaded by Node.js.
if [ -x "$APP_HOME/current/bin/code-workspace" ]; then
  "$APP_HOME/current/bin/code-workspace" stop
fi
# Rename a prepared symlink instead of unlinking the active pointer first.
current_link="$APP_HOME/.current-$$"
ln -s "$target_dir" "$current_link"
node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$current_link" "$APP_HOME/current"
ln -sfn "$APP_HOME/current/bin/code-workspace" "$BIN_DIR/code-workspace"
chmod +x "$target_dir/bin/code-workspace"

if [ ! -f "$CONFIG_FILE" ]; then
  password="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("base64url"))')"
  umask 077
  cat > "$CONFIG_FILE" <<EOF
HOST=$INSTALL_HOST
PORT=$INSTALL_PORT
APP_PASSWORD=$password
REMOTE_GIT_ALLOW_REMOTE_MANAGEMENT=false
EOF
fi

"$BIN_DIR/code-workspace" start

echo "安装完成：http://127.0.0.1:$INSTALL_PORT"
echo "配置文件：$CONFIG_FILE"
echo "访问密码：$(sed -n 's/^APP_PASSWORD=//p' "$CONFIG_FILE" | head -n 1)"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "将 $BIN_DIR 加入 PATH 后，可直接使用：code-workspace status" ;;
esac
