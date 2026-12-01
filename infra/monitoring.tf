data "aws_partition" "monitoring" {}

resource "aws_sns_topic" "operations" {
  name = "${local.name}-operations"
}

data "aws_iam_policy_document" "operations_topic" {
  statement {
    sid = "AccountManagement"
    actions = [
      "sns:AddPermission", "sns:DeleteTopic", "sns:GetTopicAttributes",
      "sns:ListSubscriptionsByTopic", "sns:Publish", "sns:Receive",
      "sns:RemovePermission", "sns:SetTopicAttributes", "sns:Subscribe",
    ]
    resources = [aws_sns_topic.operations.arn]

    principals {
      type        = "AWS"
      identifiers = ["arn:${data.aws_partition.monitoring.partition}:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  statement {
    sid       = "BudgetNotificationsFromThisAccount"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.operations.arn]

    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:${data.aws_partition.monitoring.partition}:budgets::${data.aws_caller_identity.current.account_id}:*"]
    }
  }

  statement {
    sid       = "ProjectCloudWatchAlarms"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.operations.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:${data.aws_partition.monitoring.partition}:cloudwatch:${var.aws_region}:${data.aws_caller_identity.current.account_id}:alarm:${local.name}-*"]
    }
  }
}

resource "aws_sns_topic_policy" "operations" {
  arn    = aws_sns_topic.operations.arn
  policy = data.aws_iam_policy_document.operations_topic.json
}

resource "aws_sns_topic_subscription" "operations_email" {
  count = var.alert_email == null || var.alert_email == "" ? 0 : 1

  topic_arn = aws_sns_topic.operations.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

resource "aws_budgets_budget" "project" {
  name         = "${local.name}-monthly"
  account_id   = data.aws_caller_identity.current.account_id
  budget_type  = "COST"
  limit_amount = "60"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # Activate the Project user-defined cost allocation tag in AWS Billing.
  cost_filter {
    name   = "TagKeyValue"
    values = [format("user:Project$%s", local.name)]
  }

  dynamic "notification" {
    for_each = [
      { kind = "ACTUAL", type = "PERCENTAGE", threshold = 80 },
      { kind = "ACTUAL", type = "PERCENTAGE", threshold = 100 },
      { kind = "FORECASTED", type = "PERCENTAGE", threshold = 100 },
      { kind = "ACTUAL", type = "ABSOLUTE_VALUE", threshold = 85 },
      { kind = "ACTUAL", type = "ABSOLUTE_VALUE", threshold = 100 },
    ]
    content {
      comparison_operator       = "GREATER_THAN"
      notification_type         = notification.value.kind
      threshold_type            = notification.value.type
      threshold                 = notification.value.threshold
      subscriber_sns_topic_arns = [aws_sns_topic.operations.arn]
    }
  }

  depends_on = [aws_sns_topic_policy.operations]
}

locals {
  operations_alarms = {
    app-status = {
      description = "The EC2 application host failed a status check."
      namespace   = "AWS/EC2"
      metric      = "StatusCheckFailed"
      dimensions  = { InstanceId = aws_instance.app.id }
      statistic   = "Maximum"
      comparison  = "GreaterThanOrEqualToThreshold"
      threshold   = 1
      period      = 300
      periods     = 2
    }
    app-network-out-hour = {
      description = "The EC2 host sent more than 512 MiB in an hour. Review transfer volume and its source."
      namespace   = "AWS/EC2"
      metric      = "NetworkOut"
      dimensions  = { InstanceId = aws_instance.app.id }
      statistic   = "Sum"
      comparison  = "GreaterThanThreshold"
      threshold   = 512 * 1024 * 1024
      period      = 3600
      periods     = 1
    }
    app-network-out-day = {
      description = "The EC2 host sent more than 6 GiB in a day. Review whether traffic will fit the monthly budget."
      namespace   = "AWS/EC2"
      metric      = "NetworkOut"
      dimensions  = { InstanceId = aws_instance.app.id }
      statistic   = "Sum"
      comparison  = "GreaterThanThreshold"
      threshold   = 6 * 1024 * 1024 * 1024
      period      = 86400
      periods     = 1
    }
    postgres-storage = {
      description = "PostgreSQL has less than 5 GiB of free storage."
      namespace   = "AWS/RDS"
      metric      = "FreeStorageSpace"
      dimensions  = { DBInstanceIdentifier = aws_db_instance.postgres.identifier }
      statistic   = "Minimum"
      comparison  = "LessThanThreshold"
      threshold   = 5 * 1024 * 1024 * 1024
      period      = 300
      periods     = 2
    }
    postgres-cpu-credits = {
      description = "PostgreSQL is running below 15 burst CPU credits."
      namespace   = "AWS/RDS"
      metric      = "CPUCreditBalance"
      dimensions  = { DBInstanceIdentifier = aws_db_instance.postgres.identifier }
      statistic   = "Minimum"
      comparison  = "LessThanThreshold"
      threshold   = 15
      period      = 300
      periods     = 3
    }
    postgres-cpu-credits-charged = {
      description = "RDS charged surplus CPU credits. Review the sustained database workload and the instance size."
      namespace   = "AWS/RDS"
      metric      = "CPUSurplusCreditsCharged"
      dimensions  = { DBInstanceIdentifier = aws_db_instance.postgres.identifier }
      statistic   = "Sum"
      comparison  = "GreaterThanThreshold"
      threshold   = 0
      period      = 3600
      periods     = 1
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "operations" {
  for_each = local.operations_alarms

  alarm_name          = "${local.name}-${each.key}"
  alarm_description   = each.value.description
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  dimensions          = each.value.dimensions
  statistic           = each.value.statistic
  comparison_operator = each.value.comparison
  threshold           = each.value.threshold
  period              = each.value.period
  evaluation_periods  = each.value.periods
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.operations.arn]

  depends_on = [aws_sns_topic_policy.operations]
}

resource "aws_ssm_document" "application_health" {
  name            = "${local.name}-install-application-health"
  document_type   = "Command"
  document_format = "JSON"

  content = jsonencode({
    schemaVersion = "2.2"
    description   = "Install the Forms4Web health metric timer on the app host."
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "installHealthTimer"
      inputs = {
        timeoutSeconds = "90"
        runCommand = [<<-SCRIPT
          set -eu
          umask 022
          base64 -d > /usr/local/sbin/forms4web-application-health <<'MONITOR'
          ${filebase64("${path.module}/host/application-health.sh")}
          MONITOR
          chmod 0755 /usr/local/sbin/forms4web-application-health

          cat >/etc/systemd/system/forms4web-application-health.service <<'SERVICE'
          [Unit]
          Description=Publish Forms4Web application health to CloudWatch
          After=docker.service network-online.target

          [Service]
          Type=oneshot
          ExecStart=/usr/local/sbin/forms4web-application-health
          TimeoutStartSec=50s
          SERVICE

          cat >/etc/systemd/system/forms4web-application-health.timer <<'TIMER'
          [Unit]
          Description=Check Forms4Web application health every two minutes

          [Timer]
          OnBootSec=30s
          OnUnitActiveSec=2min
          AccuracySec=10s

          [Install]
          WantedBy=timers.target
          TIMER

          systemctl daemon-reload
          systemctl enable --now forms4web-application-health.timer
        SCRIPT
        ]
      }
    }]
  })
}

resource "aws_ssm_association" "application_health" {
  name             = aws_ssm_document.application_health.name
  association_name = "${local.name}-application-health"
  document_version = aws_ssm_document.application_health.latest_version

  targets {
    key    = "InstanceIds"
    values = [aws_instance.app.id]
  }

  depends_on = [aws_iam_role_policy.app, aws_iam_role_policy_attachment.app_ssm]
}

resource "aws_cloudwatch_metric_alarm" "application_health" {
  alarm_name          = "${local.name}-application-health"
  alarm_description   = "The local API, reverse proxy or a worker is unhealthy, or the host stopped reporting."
  namespace           = "Forms4Web/Production"
  metric_name         = "ApplicationHealthy"
  unit                = "Count"
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.operations.arn]

  depends_on = [aws_sns_topic_policy.operations]
}
