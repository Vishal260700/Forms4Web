# Forms4Web on AWS

This Terraform stack uses the `personal` AWS CLI profile in `us-east-1`. It runs the API, delivery, analytics, and cleanup containers on a Graviton EC2 host. A private PostgreSQL 16 RDS instance holds the inbox, durable queues, and rollups. Both run in the same Availability Zone. RDS has seven days of point-in-time recovery. ECR stores immutable releases, Route 53 hosts DNS, SES sends mail, and Systems Manager manages the host. The host has no SSH ingress. HTTP and HTTPS open only after launch configuration.

Terraform can create a dedicated VPC. If the account's VPC quota is full, set `existing_vpc_id` and an unused `existing_vpc_subnet_range` in the personal account. Terraform creates its own app and database subnets, route tables, and security groups. Review a migration plan before changing the VPC for an existing database.

## Monthly cost

On-demand US East rates, calculated at 730 hours per month, as of December 1, 2026.

| Item | Estimated monthly USD |
| --- | ---: |
| EC2 `t4g.medium` at $0.0336/hour | $24.53 |
| EC2 encrypted gp3 disk, 24 GiB | $1.92 |
| RDS `db.t4g.micro` Single-AZ at $0.016/hour | $11.68 |
| RDS encrypted gp3 disk, 20–40 GiB | $2.30–$4.60 |
| One public IPv4 address | $3.65 |
| RDS-managed administrator secret | $0.40 |
| Route 53 hosted zone | $0.50 |
| Fixed subtotal | **$44.98–$47.28** |

Budget about **$47–$51/month before tax** at low volume, including 10,000 SES recipient deliveries, modest attachment email volume, CloudWatch monitoring, and small ECR and Terraform state storage. The application health metric, alarm, and publishing requests add about $0.62 per month before free allowances. Region rates, taxes, data transfer, request volume, and RDS CPU credits can raise the total. Domain registration is a separate annual expense. [EC2](https://aws.amazon.com/ec2/pricing/on-demand/) · [EBS](https://aws.amazon.com/ebs/pricing/) · [RDS](https://aws.amazon.com/rds/postgresql/pricing/) · [IPv4](https://aws.amazon.com/vpc/pricing/) · [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) · [Route 53](https://aws.amazon.com/route53/pricing/) · [SES](https://aws.amazon.com/ses/pricing/) · [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)

The stack fixes the host count, uses standard EC2 CPU credits, caps RDS disk autoscaling at 40 GiB, and expires old ECR images. It uses one IPv4 address and no load balancer or NAT gateway. The database and API are both single-AZ. Recover the host from Terraform and an ECR release or use RDS point-in-time recovery after a database failure.

The production runtime allows 80,000 notification recipients, 20,000 transactional recipients, and 25 GB of estimated encoded attachments per UTC month. Workers reserve capacity in PostgreSQL before each SMTP attempt, including retries. At the current SES à la carte rates, the limits allow about $13 in recipient and attachment charges. When attachment capacity runs out, notification emails link to files in the inbox. When notification recipient capacity runs out, failed email delivery is recorded and submissions remain in the inbox. Other delivery integrations continue processing. Use `ops-status` to read usage by category before raising a limit. [SES pricing](https://aws.amazon.com/ses/pricing/)

The $60 project budget filters costs tagged `Project=forms4web`. Confirm the SNS subscription email and activate `Project` as a cost allocation tag in AWS Billing. Alerts fire at $48, $60, $85, and $100 actual spend, plus a $60 forecast. Review the low RDS CPU credit alarm promptly because RDS T4g surplus credits are billed. AWS budget data can lag and alerts cannot enforce a spending cap. [AWS cost allocation tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html) · [AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)

CloudWatch also alerts when the app host sends more than 512 MiB in an hour or 6 GiB in a day, and when RDS records any billed surplus CPU credits in an hour. EC2's network metric includes private RDS traffic and is an early warning for total host traffic. Check Cost Explorer for the billed internet transfer. These three alarms add about $0.30 per month before free allowances. [EC2 network metrics](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/viewing_metrics_with_cloudwatch.html) · [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/)

## Terraform state and deployment

The configuration requires Terraform 1.10 or later and the AWS CLI. Both Terraform roots allowlist the account ID supplied from `aws --profile personal sts get-caller-identity`. Use a private, encrypted, versioned S3 bucket with S3-based locking for application state.

```sh
export TF_VAR_personal_account_id="$(aws --profile personal sts get-caller-identity --query Account --output text)"
terraform -chdir=infra/state init
terraform -chdir=infra/state plan -out=bootstrap.tfplan
terraform -chdir=infra/state apply bootstrap.tfplan
terraform -chdir=infra/state output -raw bucket
```

Copy `terraform.tfvars.example` to `production.auto.tfvars` and set the personal account ID, region, hostname, and alert address. Leave `enable_public_ingress=false` until DNS and the first release are ready. Use an ignored `production.backend.hcl` with the bucket printed above and the deployment account.

```hcl
bucket              = "forms4web-tfstate-000000000000-us-east-1"
key                 = "production/terraform.tfstate"
region              = "us-east-1"
allowed_account_ids = ["000000000000"]
```

```sh
terraform -chdir=infra init -backend-config=production.backend.hcl
terraform -chdir=infra fmt -check -recursive
terraform -chdir=infra validate
terraform -chdir=infra plan -out=production.tfplan
terraform -chdir=infra apply production.tfplan
```

Keep the ignored state-bootstrap `terraform.tfstate` in a private backup. Terraform does not hold plaintext runtime credentials. Review replacement plans before applying infrastructure changes. A host bootstrap change replaces the sole EC2 host, which interrupts service until the release is restored.

## DNS, database, and runtime configuration

The temporary production domain is `bitebrake.com`. Terraform uses its existing Route 53 zone for the website, dashboard, API, Docusaurus docs, Better Stack status page, and SES DKIM records. Set `bitebrake_zone_id` to that public zone ID. The `enable_bitebrake_apex_cutover` flag moves only the apex and `www` between the Forms4Web host and the original Amplify distribution.

After registering `forms4web.io`, delegate it at the registrar to the nameservers of its Terraform-managed Route 53 zone. Verify public DNS and SES before switching ingress and update the provider callback URLs before enabling sign-in or billing on the new domain. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) · [SES domain identity](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html)

Install the AWS Session Manager plugin for local operator access. Start a private tunnel from the workstation to RDS through the app host.

```sh
forms4web_instance="$(terraform -chdir=infra output -raw app_instance_id)"
forms4web_database="$(terraform -chdir=infra output -raw postgres_address)"
aws --profile personal --region us-east-1 ssm start-session \
  --target "$forms4web_instance" --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "host=$forms4web_database,portNumber=5432,localPortNumber=15432"
```

In another terminal, create the restricted runtime database login and encrypted Parameter Store configuration. Use a private, ignored dotenv file. The second command creates a scoped SES SMTP key and keeps runtime secrets out of Terraform.

```sh
infra/bootstrap-database.sh infra/.env.database 15432
infra/configure-runtime.sh infra/.env.database support-inbox@example.com
```

Retain a secure recovery copy of the data encryption key. Preserve that key, the auth secret, and the database URL when changing deployment settings. Set Forms4Web-specific provider settings in the SecureString parameter `/forms4web/production/config`. Keep runtime configuration out of SSM Run Command and Terraform variables. [Backend provider configuration](../backend/README.md#stripe)

Put the settings for one or more providers in a private `infra/.env.providers` file with mode `0600`. Use the names in `backend/.env.example`, with one unquoted `NAME=value` assignment per line. Validate the merged configuration before saving it.

```sh
node infra/configure-providers.mjs infra/.env.providers
node infra/configure-providers.mjs infra/.env.providers --apply
```

The command verifies the personal AWS account against Terraform, accepts only supported provider settings, and prints the Parameter Store version. Run it from a checkout with the backend dependencies installed. Coordinate changes with the operator of any other credential update. Redeploy the current verified image to load the new settings. Verify each provider handshake after deployment. Stripe requires a live key, signing secret, and live Price IDs from the same account.

## Workspace identity and invitation mail

Set `enable_workspace_identity = true` for the production stack. The stack creates the Cognito directory and its HTTPS domain at `auth.bitebrake.com`. Configure the running app with the two non-secret keys from `terraform output -json workspace_identity_runtime` using the provider configuration command above. The delivery worker uses the EC2 instance role for Cognito. The existing sign-in endpoints continue to verify the account and issue the workspace session.

The directory syncs verified accounts and workspace groups through the durable delivery queue. Existing accounts sync on their next sign-in, and workspace changes trigger additional syncs. Workspace roles, seat limits and form editing permissions are enforced by the application. Cognito limits a pool to 10,000 groups and an account to 100 group memberships, so monitor those limits as the workspace directory grows.

Invitation email uses the existing SES sending identity. Replies to `invitations@auth.bitebrake.com` are delivered to the private bucket named by `workspace_invitation_replies_bucket`, under `invitations/`. The bucket expires replies after 30 days. Operators with S3 access can read the archived messages. If the region already has an active receipt rule set, set `existing_ses_receipt_rule_set` to its name so the new recipient rule shares that rule set.

## Recover PostgreSQL

RDS retains seven days of automated backups. Use the `personal` AWS profile to read `LatestRestorableTime` from `forms4web-postgres` and choose a UTC recovery time before the incident. Restore to a new instance with the existing private subnet group, database security group, and PostgreSQL parameter group. Verify that RDS reports the restored instance as encrypted and private. [RDS point-in-time recovery](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html)

From the application host, use the restricted application login and `sslmode=verify-full` to make a read-only connection to the restored hostname. Verify the migration history, permissions on the `forms4web` schema, and worker checkpoints up to the recovery time. Check that stored submissions can be read with the deployment’s data encryption key when restored records are available.

For a live recovery, pause submissions and workers before switching the database hostname in Parameter Store. Retain the original database, configuration, and encryption key while validating the recovered release. Check submissions and delivery records newer than the chosen recovery time. Reconcile pending jobs with the provider before restarting delivery. A point-in-time restore can make an already delivered job appear pending again.

Reconcile Terraform with the selected database and review the plan before restoring traffic. Verify `/api/health`, sign-in, a controlled submission, and the worker queues. Delete temporary rehearsal instances and their temporary backups after recording the results.

The December 1, 2026 rehearsal restored PostgreSQL 16.13 to 01:13:49 UTC. The read-only probe passed about 12 minutes after the restore request. It verified TLS, eight core tables, and five worker checkpoints. The current release migrated the restored schema from version 5 to 7 and retained all five checkpoints.

## Release and verify

The existing app host serves the static Docusaurus build over HTTPS on `docs.bitebrake.com`. Set `VITE_FORMS4WEB_DOCS_URL` and `VITE_FORMS4WEB_BETTER_STACK_URL` when building the release. Leave a variable unset to serve the built-in route from the website. The default UserJot project serves the Forms4Web feedback board. To switch projects, set `VITE_FORMS4WEB_USERJOT_PROJECT_ID` and `VITE_FORMS4WEB_USERJOT_URL`. Build and release a new image when these values change. [Forms4Web feedback board](https://forms4web.userjot.com/feedback)

From the repository root, build and push an ARM64 image, then print the release command for its immutable digest.

```sh
(
  set -e
  forms4web_region=us-east-1
  forms4web_repository=$(terraform -chdir=infra output -raw ecr_repository)
  forms4web_registry=${forms4web_repository%%/*}
  forms4web_tag="release-$(date -u +%Y%m%dT%H%M%SZ)"

  aws --profile personal --region "$forms4web_region" ecr get-login-password \
    | docker login --username AWS --password-stdin "$forms4web_registry"
  docker buildx build --platform linux/arm64 \
    --build-arg VITE_FORMS4WEB_PUBLIC_ORIGIN=https://bitebrake.com \
    --build-arg VITE_FORMS4WEB_APP_ORIGIN=https://app.bitebrake.com \
    --build-arg VITE_FORMS4WEB_API_ORIGIN=https://api.bitebrake.com \
    --build-arg VITE_FORMS4WEB_BETTER_STACK_URL=https://status.bitebrake.com \
    --build-arg VITE_FORMS4WEB_DOCS_URL=https://docs.bitebrake.com \
    --build-arg "VITE_FORMS4WEB_USERJOT_PROJECT_ID=${VITE_FORMS4WEB_USERJOT_PROJECT_ID:-}" \
    --build-arg "VITE_FORMS4WEB_USERJOT_URL=${VITE_FORMS4WEB_USERJOT_URL:-}" \
    --tag "$forms4web_repository:$forms4web_tag" --push .

  forms4web_digest=$(aws --profile personal --region "$forms4web_region" ecr describe-images \
    --repository-name "${forms4web_repository#*/}" --image-ids "imageTag=$forms4web_tag" \
    --query 'imageDetails[0].imageDigest' --output text)
  printf '/usr/local/sbin/forms4web-release %s@%s\n' "$forms4web_repository" "$forms4web_digest"
)
```

Use Systems Manager Run Command on the application instance to run the printed command. It checks local API readiness and each worker before recording the release. A failed health check restarts the prior verified release when available. If the command is interrupted by a reboot or cancellation, rerun it with the desired image digest. Use `/usr/local/sbin/forms4web-release --rollback` to select the previous image and its saved configuration.

Run `python3 infra/check-launch.py` before enabling public ingress. It checks DNS delegation, the website address, and SES verification against the personal AWS deployment. After those checks pass, apply `enable_public_ingress=true` and run `python3 infra/check-launch.py --public` to verify HTTPS and API readiness. Verify email-code sign-in, a form submission, inbox delivery, and the relevant provider handshakes. Inspect worker progress using `docker exec forms4web-api node src/ops-status.js` from the host.

The `forms4web-application-health` alarm reports when two five-minute periods lack a successful local API, reverse proxy, and worker check. Systems Manager installs the two-minute check on the app host. Inspect failures on the host with `journalctl -u forms4web-application-health.service`, then check the affected container and its logs. Use an external HTTPS monitor after launch to detect DNS and TLS failures.

Check the website's `/docs`, `/docs/installation`, and `/status` paths for HTTP `302` redirects. Open the destinations to verify that each serves public content over HTTPS. Open the app's `/feedback` page and verify its link to the UserJot board.

```sh
curl -fsS https://api.bitebrake.com/api/health
curl -fsSI https://app.bitebrake.com/app/login https://status.bitebrake.com/
curl -fsSI https://docs.bitebrake.com/ https://docs.bitebrake.com/installation
```
