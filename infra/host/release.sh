#!/bin/bash
set -Eeuo pipefail
umask 077
export AWS_PAGER=""
export AWS_DEFAULT_OUTPUT=text
export AWS_RETRY_MODE=standard

state=/var/lib/forms4web
if [[ $EUID -ne 0 || ! -f /etc/forms4web/host-ready || $# -ne 1 ]]; then
  echo "Run as root after bootstrap: forms4web-release ECR_IMAGE_DIGEST|--rollback" >&2
  exit 1
fi
source /etc/forms4web/host.env
exec 9>/run/forms4web-release.lock
if ! flock -n 9; then
  echo "Another Forms4Web release is running." >&2
  exit 1
fi

work=$(mktemp -d /run/forms4web-release.XXXXXX)
export DOCKER_CONFIG="$work/docker"
trap 'rm -rf "$work"' EXIT
mkdir "$DOCKER_CONFIG"

valid_image() {
  local image=$1
  [[ "$image" == "$APP_REPOSITORY"@sha256:* && "${image##*@}" =~ ^sha256:[a-f0-9]{64}$ ]]
}

read_image() {
  local path=$1 image
  [[ -s "$path" ]] || return 1
  IFS= read -r image < "$path" || return 1
  valid_image "$image" || return 1
  printf '%s\n' "$image"
}

current=$(read_image "$state/current.image" || true)
previous=$(read_image "$state/previous.image" || true)
if [[ "$1" == "--rollback" ]]; then
  if [[ -z "$previous" || ! -s "$state/previous.env" ]]; then
    echo "No verified previous Forms4Web release is available." >&2
    exit 1
  fi
  requested=$previous
  install -m 0600 "$state/previous.env" "$work/application.env"
else
  requested=$1
  if ! valid_image "$requested"; then
    echo "Provide an image digest from the Forms4Web ECR repository." >&2
    exit 1
  fi
  aws ssm get-parameter --region "$AWS_REGION" --name "$APP_CONFIG_PATH" --with-decryption \
    --query 'Parameter.Value' --output text > "$work/application.env"
fi

if ! docker image inspect "$requested" >/dev/null 2>&1; then
  registry=${APP_REPOSITORY%%/*}
  aws ecr get-login-password --region "$AWS_REGION" \
    | docker login --username AWS --password-stdin "$registry" >/dev/null
  docker pull "$requested" >/dev/null
fi
if ! docker image inspect "$CADDY_IMAGE" >/dev/null 2>&1; then
  docker pull "$CADDY_IMAGE" >/dev/null
fi

configured_hosts() {
  docker run --rm --network none --env-file "$2" -e NODE_ENV=production -e RUNTIME_ROLE=api \
    "$1" node --input-type=module -e '
      import { loadConfig } from "./src/config.js";
      try {
        const config = loadConfig();
        const origins = [config.origin, process.env.PUBLIC_ORIGIN || config.origin,
          process.env.PUBLIC_API_ORIGIN || config.origin].map(value => new URL(value));
        const database = new URL(config.DATABASE_URL);
        const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
        const hostname = new RegExp("^(?=.{1,253}$)(?:" + label + "\\.)+[a-z][a-z0-9-]{1,62}$");
        if (origins.some(origin => origin.protocol !== "https:" || origin.port || !hostname.test(origin.hostname) ||
              origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash) ||
            database.searchParams.get("sslmode") !== "verify-full" ||
            database.searchParams.get("sslrootcert") !== "/etc/forms4web/rds-ca.pem" ||
            database.searchParams.has("uselibpqcompat")) process.exit(1);
        const [app, site, api] = origins.map(origin => origin.hostname);
        if (app !== site && (app !== "app." + site || api !== "api." + site)) process.exit(1);
        console.log([app, site, api, ...(app !== site && config.DOCS_DIST ? ["docs." + site] : [])].join(" "));
      } catch { process.exitCode = 1; }
    '
}

if ! hosts=$(configured_hosts "$requested" "$work/application.env"); then
  echo "Production configuration requires public HTTPS hostnames and verified RDS TLS." >&2
  exit 1
fi

stop_stack() {
  local containers=(forms4web-api forms4web-delivery forms4web-analytics forms4web-cleanup forms4web-caddy)
  docker stop --time 90 "${containers[@]}" >/dev/null 2>&1 || true
  docker rm -f "${containers[@]}" >/dev/null 2>&1 || true
}

write_proxy_config() {
  local app_host site_host api_host docs_host
  read -r app_host site_host api_host docs_host <<<"$1"
  cat > "$work/Caddyfile" <<EOF || return 1
(forms4web_proxy) {
	request_body {
		max_size 34MB
	}
	encode zstd gzip
	reverse_proxy 127.0.0.1:8787
}
$app_host {
	import forms4web_proxy
}
EOF
  if [[ -n "$docs_host" ]]; then
    cat >> "$work/Caddyfile" <<EOF
$docs_host {
	encode zstd gzip
	reverse_proxy 127.0.0.1:8787
}
EOF
  fi
  if [[ "$app_host" == "$site_host" ]]; then
    return 0
  fi
  cat >> "$work/Caddyfile" <<EOF
$site_host {
	@app path /app /app/*
	redir @app https://$app_host{uri} 308
	import forms4web_proxy
}
www.$site_host {
	redir https://$site_host{uri} 308
}
$api_host {
	@api path /api/health /api/submit /api/submit/* /api/v1 /api/v1/* /v1 /v1/* /api/billing/webhook /api/telegram/webhook /client/upload.js
	handle @api {
		import forms4web_proxy
	}
	handle {
		respond 404
	}
}
EOF
}

start_stack() {
  local image=$1 configuration=$2 hostnames=$3 role memory
  write_proxy_config "$hostnames" || return 1
  chmod 0644 "$work/Caddyfile" || return 1
  docker run --rm --network none --entrypoint caddy \
    --mount "type=bind,source=$work/Caddyfile,target=/etc/caddy/Caddyfile,readonly" \
    "$CADDY_IMAGE" validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || return 1
  stop_stack
  for role in api delivery analytics cleanup; do
    local ports=()
    case "$role" in
      api) memory=1536m; ports=(-p 127.0.0.1:8787:8787) ;;
      delivery) memory=640m ;;
      analytics|cleanup) memory=320m ;;
    esac
    docker run -d --name "forms4web-$role" --restart unless-stopped --stop-timeout 90 \
      --security-opt=no-new-privileges --memory "$memory" --memory-swap "$memory" \
      --log-driver local --log-opt max-size=8m --log-opt max-file=3 \
      --env-file "$configuration" -e NODE_ENV=production -e "RUNTIME_ROLE=$role" \
      -e HOST=0.0.0.0 -e PORT=8787 -e TRUST_PROXY=1 \
      --mount type=bind,source=/etc/forms4web/rds-ca.pem,target=/etc/forms4web/rds-ca.pem,readonly \
      "${ports[@]}" "$image" >/dev/null || return 1
  done

  install -m 0644 "$work/Caddyfile" "$state/Caddyfile" || return 1
  docker run -d --name forms4web-caddy --restart unless-stopped --stop-timeout 20 \
    --network host --security-opt=no-new-privileges --memory 128m --memory-swap 128m \
    --log-driver local --log-opt max-size=8m --log-opt max-file=3 \
    --mount "type=bind,source=$state/Caddyfile,target=/etc/caddy/Caddyfile,readonly" \
    --mount type=volume,source=forms4web-caddy-data,target=/data \
    --mount type=volume,source=forms4web-caddy-config,target=/config \
    "$CADDY_IMAGE" >/dev/null || return 1
}

verify_stack() {
  local attempt app_host site_host api_host docs_host
  read -r app_host site_host api_host docs_host <<<"$1"
  for attempt in $(seq 1 24); do
    if curl --fail --silent --head --max-time 2 http://127.0.0.1:8787/api/health >/dev/null &&
      { [[ -z "$docs_host" ]] || curl --fail --silent --head --max-time 2 -H "Host: $docs_host" http://127.0.0.1:8787/ >/dev/null; } &&
      [[ "$(docker inspect --format '{{.State.Running}}' forms4web-caddy 2>/dev/null)" == "true" ]] &&
      [[ "$(docker inspect --format '{{.State.Health.Status}}' forms4web-delivery 2>/dev/null)" == "healthy" ]] &&
      [[ "$(docker inspect --format '{{.State.Health.Status}}' forms4web-analytics 2>/dev/null)" == "healthy" ]] &&
      [[ "$(docker inspect --format '{{.State.Health.Status}}' forms4web-cleanup 2>/dev/null)" == "healthy" ]]; then
      return 0
    fi
    sleep 5
  done
  return 1
}

if ! (start_stack "$requested" "$work/application.env" "$hosts" && verify_stack "$hosts"); then
  echo "The new release did not pass local health checks." >&2
  if [[ -n "$current" && -s "$state/current.env" ]] &&
    old_hosts=$(configured_hosts "$current" "$state/current.env") &&
    (start_stack "$current" "$state/current.env" "$old_hosts" && verify_stack "$old_hosts"); then
    echo "The last verified release is running." >&2
  else
    stop_stack
    echo "Application containers were stopped." >&2
  fi
  exit 1
fi

if [[ -n "$current" && -s "$state/current.env" ]]; then
  install -m 0600 "$state/current.env" "$state/previous.env"
  printf '%s\n' "$current" > "$state/previous.image"
fi
install -m 0600 "$work/application.env" "$state/current.env"
printf '%s\n' "$requested" > "$state/current.image"
if [[ -n "$previous" && "$previous" != "$requested" && "$previous" != "$current" ]]; then
  docker image rm "$previous" >/dev/null 2>&1 || true
fi
echo "Forms4Web release passed local API and worker health checks."
