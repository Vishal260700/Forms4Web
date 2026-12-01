resource "aws_sesv2_email_identity" "app" {
  email_identity = local.legacy_app_domain
}

resource "aws_sesv2_email_identity" "bitebrake" {
  count          = local.bitebrake_enabled ? 1 : 0
  email_identity = var.app_domain
}

resource "aws_iam_user" "smtp" {
  name = "${local.name}-smtp"
  path = "/forms4web/"
}

resource "aws_iam_user_policy" "smtp" {
  name = "send-from-forms4web"
  user = aws_iam_user.smtp.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [for identity in concat([aws_sesv2_email_identity.app], tolist(aws_sesv2_email_identity.bitebrake)) : {
      Effect   = "Allow"
      Action   = "ses:SendRawEmail"
      Resource = identity.arn
      Condition = {
        StringEquals = { "ses:FromAddress" = "no-reply@${identity.email_identity}" }
      }
    }]
  })
}
