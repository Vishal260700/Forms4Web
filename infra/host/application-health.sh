#!/bin/bash
set -euo pipefail

source /etc/forms4web/host.env
export AWS_MAX_ATTEMPTS=2 AWS_PAGER="" AWS_RETRY_MODE=standard

healthy=1
if ! curl --fail --silent --head --max-time 3 http://127.0.0.1:8787/api/health >/dev/null; then
  echo "Forms4Web API failed its readiness check." >&2
  healthy=0
fi

for role in delivery analytics cleanup; do
  status=$(timeout 3 docker inspect --format '{{.State.Health.Status}}' "forms4web-$role" 2>/dev/null) || status=unavailable
  if [[ "$status" != healthy ]]; then
    echo "Forms4Web $role worker is $status." >&2
    healthy=0
  fi
done

if [[ "$(timeout 3 docker inspect --format '{{.State.Running}}' forms4web-caddy 2>/dev/null)" != true ]]; then
  echo "Forms4Web reverse proxy is unavailable." >&2
  healthy=0
fi

aws cloudwatch put-metric-data --region "$AWS_REGION" --cli-connect-timeout 5 --cli-read-timeout 10 \
  --namespace Forms4Web/Production --metric-name ApplicationHealthy --value "$healthy" --unit Count
