#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [[ $# -ne 2 ]]; then
  fail "Usage: $0 NEW_ENV_FILE LOCAL_TUNNEL_PORT"
fi

destination=$1
port=$2
[[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port < 65536 )) || fail "Choose a valid local tunnel port."
[[ ! -e $destination && ! -L $destination ]] || fail "The destination file already exists."
for command in aws terraform psql curl python3; do
  command -v "$command" >/dev/null || fail "Install $command before running this command."
done

directory=$(cd -- "$(dirname -- "$0")" && pwd)
host=$(terraform -chdir="$directory" output -raw postgres_address)
secret=$(terraform -chdir="$directory" output -raw postgres_master_secret_arn)
[[ $host =~ ^forms4web-postgres\.[a-z0-9.\-]+\.rds\.amazonaws\.com$ ]] || fail "Unexpected Forms4Web RDS hostname."
[[ $secret =~ ^arn:aws:secretsmanager:([a-z0-9-]+):([0-9]{12}):secret: ]] || fail "Unexpected RDS secret reference."
region=${BASH_REMATCH[1]}
account=${BASH_REMATCH[2]}
export AWS_PAGER=""
verified=$(aws --profile personal --region "$region" sts get-caller-identity --query Account --output text)
[[ $verified == "$account" ]] || fail "The personal profile does not match the Terraform deployment."

work=$(mktemp -d /tmp/forms4web-database.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
curl --fail --silent --show-error --retry 2 --connect-timeout 10 --max-time 30 \
  "https://truststore.pki.rds.amazonaws.com/$region/$region-bundle.pem" > "$work/ca.pem"
grep -q -- '-----BEGIN CERTIFICATE-----' "$work/ca.pem" || fail "Could not load the AWS RDS CA bundle."
aws --profile personal --region "$region" secretsmanager get-secret-value --secret-id "$secret" \
  --query SecretString --output text > "$work/admin.json"

python3 - "$work" "$host" "$port" <<'PY'
import base64
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import sys

directory, host, port = sys.argv[1:]
work = Path(directory)
admin = json.loads((work / "admin.json").read_text())
if admin["username"] != "forms4web_admin":
    sys.exit("Unexpected RDS administrator identity.")

def passfile(user, password, path):
    if not password or any(ch in password for ch in "\0\r\n"):
        sys.exit("The database password has an unsupported character.")
    escaped = password.replace("\\", "\\\\").replace(":", "\\:")
    path.write_text(f"{host}:{port}:forms4web:{user}:{escaped}\n")

password = secrets.token_urlsafe(36)
salt = secrets.token_bytes(16)
salted = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 4096)
client = hmac.digest(salted, b"Client Key", "sha256")
stored = hashlib.sha256(client).digest()
server = hmac.digest(salted, b"Server Key", "sha256")
encode = lambda data: base64.b64encode(data).decode("ascii")
verifier = f"SCRAM-SHA-256$4096:{encode(salt)}${encode(stored)}:{encode(server)}"

passfile("forms4web_admin", admin["password"], work / "admin.pgpass")
passfile("forms4web_app", password, work / "app.pgpass")
(work / "admin.json").unlink()
(work / "create.sql").write_text(f"""
BEGIN;
CREATE ROLE forms4web_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{verifier}';
REVOKE ALL ON DATABASE forms4web FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE forms4web TO forms4web_app;
CREATE SCHEMA forms4web;
GRANT USAGE, CREATE ON SCHEMA forms4web TO forms4web_app;
ALTER ROLE forms4web_app IN DATABASE forms4web SET search_path TO forms4web;
COMMIT;
""")
(work / "deployment.env").write_text(
    f"DATABASE_URL=postgresql://forms4web_app:{password}@{host}:5432/forms4web"
    "?sslmode=verify-full&sslrootcert=/etc/forms4web/rds-ca.pem\n"
)
PY

connect() {
  local user=$1 pass_file=$2
  shift 2
  env -i PATH="$PATH" PGPASSFILE="$work/$pass_file" psql -X -w -qAt -v ON_ERROR_STOP=1 \
    "host=$host hostaddr=127.0.0.1 port=$port dbname=forms4web user=$user sslmode=verify-full sslrootcert=$work/ca.pem connect_timeout=5 options=-cstatement_timeout=10000" "$@"
}

role_check="SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'forms4web_app'"
if ! existing=$(connect forms4web_admin admin.pgpass -c "$role_check" 2>"$work/psql.error"); then
  fail "Could not connect with verified TLS. Open the Forms4Web RDS Session Manager tunnel on port $port."
fi
[[ -z $existing ]] || fail "The application role already exists. Use the existing credential or rotate it explicitly."

if ! (set -o noclobber; cat "$work/deployment.env" > "$destination"); then
  fail "Could not create the database environment file without overwriting it."
fi
if ! connect forms4web_admin admin.pgpass -f "$work/create.sql" >"$work/psql.out" 2>"$work/psql.error"; then
  if existing=$(connect forms4web_admin admin.pgpass -c "$role_check" 2>"$work/psql.error") && [[ -z $existing ]]; then
    rm -f -- "$destination"
    fail "Database bootstrap failed and the application role was not created."
  fi
  fail "Database bootstrap could not confirm commit. Keep the private environment file while checking the application role."
fi

test_query="SELECT (current_schema() = 'forms4web' AND pg_catalog.has_schema_privilege(current_user, 'forms4web', 'CREATE'))::int"
if ! proven=$(connect forms4web_app app.pgpass -c "$test_query" 2>"$work/psql.error") || [[ $proven != 1 ]]; then
  fail "The role was created but verification failed. Preserve the private environment file while checking the role."
fi
printf 'Created and verified the application database role. The connection URL is in %s.\n' "$destination"
