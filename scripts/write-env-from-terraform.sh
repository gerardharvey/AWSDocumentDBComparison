#!/usr/bin/env bash
# Writes .env from `terraform output -json` and .env.example.
# Connection strings come from Terraform; JWT and user passwords are generated locally.
# Usage: scripts/write-env-from-terraform.sh [--force] [--laptop]
#   --force   overwrite an existing .env
#   --laptop  for an app on a developer laptop (development only, never for benchmarks):
#             DocumentDB through the SSM tunnel on localhost and a small connection pool
set -euo pipefail

FORCE=0
LAPTOP=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --laptop) LAPTOP=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TF_DIR="$ROOT/infra/terraform/envs/poc"
ENV_FILE="$ROOT/.env"

for tool in terraform jq openssl awk; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done

if [[ -e "$ENV_FILE" && "$FORCE" -ne 1 ]]; then
  echo ".env already exists. Re-run with --force to overwrite it." >&2
  exit 1
fi

OUT="$(terraform -chdir="$TF_DIR" output -json)"
if [[ "$(jq 'length' <<<"$OUT")" -eq 0 ]]; then
  echo "No Terraform outputs found. Has the stack been applied?" >&2
  exit 1
fi

umask 077
TMP="$(mktemp)"
trap 'rm -f "$TMP" "$TMP.new"' EXIT
cp "$ROOT/.env.example" "$TMP"

# Values go through the environment so special characters are never interpreted by awk.
set_kv() {
  KEY="$1" VAL="$2" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VAL"] }
    index($0, k "=") == 1 { print k "=" v; next }
    { print }
  ' "$TMP" >"$TMP.new" && mv "$TMP.new" "$TMP"
}

tf() { jq -r ".$1.value" <<<"$OUT"; }
secret() { openssl rand -base64 36 | tr -d '/+=\n' | cut -c1-24; }

set_kv MONGODB_URI "$(tf mongodb_uri)"
if [[ "$LAPTOP" -eq 1 ]]; then
  set_kv DOCUMENTDB_URI "$(tf documentdb_uri_laptop)"
  set_kv DB_MAX_POOL_SIZE 10
else
  set_kv DOCUMENTDB_URI "$(tf documentdb_uri)"
fi
set_kv MONGODB_DB "$(tf mongodb_db)"
set_kv DOCUMENTDB_DB "$(tf documentdb_db)"
set_kv REPORT_MONGODB_SPEC "$(tf report_mongodb_spec)"
set_kv REPORT_DOCUMENTDB_SPEC "$(tf report_documentdb_spec)"
set_kv JWT_SECRET "$(openssl rand -hex 32)"
set_kv ADMIN_PASSWORD "$(secret)"
set_kv BENCH_USER_PASSWORD "$(secret)"

mv "$TMP" "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "Wrote $ENV_FILE (mode 600). It contains credentials: do not commit or share it."
if [[ "$LAPTOP" -eq 1 ]]; then
  echo "Laptop mode: start the DocumentDB tunnel in another terminal and keep it open while the app runs:"
  echo "  $(tf documentdb_tunnel_command)"
  echo "Download the AWS CA bundle to the path in DOCUMENTDB_TLS_CA_FILE, and make sure your public IP is in laptop_cidrs for Atlas."
  echo "Do not use laptop runs for benchmark comparisons."
fi
echo "Remember: terraform destroy when testing is finished (stack expires $(tf expires_on))."
