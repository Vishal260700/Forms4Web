#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
export AWS_PAGER=""

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

[[ $# -eq 2 ]] || die "Usage: configure-runtime.sh DATABASE_ENV SUPPORT_INBOX"
for command in aws terraform python3; do
  command -v "$command" >/dev/null || die "Install $command before configuring the runtime."
done

database_env=$1
support_inbox=$2
directory=$(cd -- "$(dirname -- "$0")" && pwd)
reference=$(terraform -chdir="$directory" output -raw postgres_master_secret_arn)
[[ $reference =~ ^arn:aws:secretsmanager:([a-z0-9-]+):([0-9]{12}):secret: ]] || die "Unexpected database account reference."
region=${BASH_REMATCH[1]}
account=${BASH_REMATCH[2]}
domain=$(terraform -chdir="$directory" output -json dns_records | python3 -c 'import json, sys; print(next(row["name"] for row in json.load(sys.stdin) if row["type"] == "A"))')
web_hosts=$(terraform -chdir="$directory" output -json staging_web_hosts)
user=$(terraform -chdir="$directory" output -raw smtp_user)
[[ $user == forms4web-smtp ]] || die "Unexpected SMTP user."
aws_personal() { aws --profile personal --region "$region" "$@"; }
[[ $(aws_personal sts get-caller-identity --query Account --output text) == "$account" ]] || die "The personal AWS account does not match this deployment."

workspace=$(mktemp -d /tmp/forms4web-runtime.XXXXXXXX)
trap 'rm -rf -- "$workspace"' EXIT
parameter=/forms4web/production/config
if aws_personal ssm get-parameter --name "$parameter" --query 'Parameter.Name' --output text > /dev/null 2>"$workspace/lookup.error"; then
  die "The runtime configuration exists. Preserve the current keys when updating it."
fi
grep -q 'ParameterNotFound' "$workspace/lookup.error" || die "Could not check whether the runtime configuration exists."
[[ $(aws_personal iam list-access-keys --user-name "$user" --query 'length(AccessKeyMetadata)' --output text) == 0 ]] ||
  die "The SMTP user already has a key. Use its existing credentials or rotate the key explicitly."

python3 - "$database_env" "$support_inbox" "$domain" "$web_hosts" "$workspace/base.env" <<'PY'
import base64
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
from urllib.parse import parse_qs, urlsplit

source, inbox, domain, web_hosts, output = sys.argv[1:]
database = Path(source)
info = database.lstat()
if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
    sys.exit("The database environment file must be a private file owned by the caller.")
content = database.read_text().rstrip("\n")
if "\n" in content or "\r" in content or not content.startswith("DATABASE_URL="):
    sys.exit("Expected one DATABASE_URL entry from bootstrap-database.sh.")
url = urlsplit(content.removeprefix("DATABASE_URL="))
parameters = parse_qs(url.query)
if (url.scheme != "postgresql" or not url.hostname or not url.hostname.endswith(".rds.amazonaws.com")
    or url.username != "forms4web_app" or url.path != "/forms4web"
    or parameters.get("sslmode") != ["verify-full"]
    or parameters.get("sslrootcert") != ["/etc/forms4web/rds-ca.pem"]):
    sys.exit("Expected a verified-TLS application database URL.")
if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,63}", domain) or not re.fullmatch(r"[^\s@=]+@[^\s@=]+\.[^\s@=]+", inbox):
    sys.exit("Provide a valid application hostname and support inbox.")
app_host = f"app.{domain}"
api_host = f"api.{domain}"
hosts = set(json.loads(web_hosts))
origins = [f"APP_ORIGIN=https://{domain}"]
if {app_host, api_host} <= hosts:
    origins = [f"APP_ORIGIN=https://{app_host}", f"PUBLIC_ORIGIN=https://{domain}", f"PUBLIC_API_ORIGIN=https://{api_host}"]

data_key = base64.b64encode(secrets.token_bytes(32)).decode("ascii")
lines = [content, *origins, f"SUPPORT_EMAIL={inbox}", f"AUTH_SECRET={secrets.token_hex(32)}",
         f"DATA_ENCRYPTION_KEY={data_key}", "DATABASE_POOL_SIZE=4", "GLOBAL_ATTACHMENT_STORAGE_BYTES=10000000000",
         "SMTP_MONTHLY_NOTIFICATION_RECIPIENTS=80000", "SMTP_MONTHLY_TRANSACTIONAL_RECIPIENTS=20000",
         "SMTP_MONTHLY_ATTACHMENT_BYTES=25000000000"]
Path(output).write_text("\n".join(lines) + "\n")
PY

aws_personal iam create-access-key --user-name "$user" --output json > "$workspace/iam-key.json"
python3 - "$workspace" "$parameter" "$region" "$domain" <<'PY'
import base64
import hashlib
import hmac
import json
from pathlib import Path
import sys

directory, parameter, region, domain = sys.argv[1:]
work = Path(directory)
key = json.loads((work / "iam-key.json").read_text())["AccessKey"]

# AWS SES derives a region-specific SMTP password from the IAM secret.
signing_key = ("AWS4" + key["SecretAccessKey"]).encode()
for element in ("11111111", region, "ses", "aws4_request", "SendRawEmail"):
    signing_key = hmac.digest(signing_key, element.encode(), hashlib.sha256)
smtp_password = base64.b64encode(b"\x04" + signing_key).decode("ascii")
entries = (work / "base.env").read_text() + "\n".join([
    f"SMTP_HOST=email-smtp.{region}.amazonaws.com", "SMTP_PORT=587",
    f"SMTP_USER={key['AccessKeyId']}", f"SMTP_PASSWORD={smtp_password}", f"SMTP_FROM=no-reply@{domain}", "",
])
(work / "put.json").write_text(json.dumps({"Name": parameter, "Type": "SecureString", "Tier": "Standard", "Value": entries}))
PY

if ! aws_personal ssm put-parameter --cli-input-json "file://$workspace/put.json" --query Version --output text > /dev/null; then
  if ! aws_personal ssm get-parameter --name "$parameter" --query 'Parameter.Name' --output text > /dev/null 2>"$workspace/lookup.error" &&
    grep -q 'ParameterNotFound' "$workspace/lookup.error"; then
    key_id=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["AccessKey"]["AccessKeyId"])' < "$workspace/iam-key.json")
    aws_personal iam delete-access-key --user-name "$user" --access-key-id "$key_id"
  fi
  die "Could not store the runtime configuration. Check Parameter Store and the SMTP user before retrying."
fi
printf 'Stored the Forms4Web runtime configuration in Parameter Store.\n'
