variable "enable_workspace_identity" {
  description = "Provision the Forms4Web Cognito directory and the branded invitation reply address."
  type        = bool
  default     = false
}

variable "existing_ses_receipt_rule_set" {
  description = "Name of the active SES receipt rule set if this region already receives mail."
  type        = string
  default     = null
}

locals {
  auth_domain    = "auth.${var.app_domain}"
  auth_zone_id   = local.bitebrake_enabled ? data.aws_route53_zone.bitebrake[0].zone_id : aws_route53_zone.app.zone_id
  invite_reply   = "invitations@${local.auth_domain}"
  receipt_prefix = "invitations/"
  receipt_name   = "forms4web-invitation-replies"
  receipt_set    = var.existing_ses_receipt_rule_set != null ? var.existing_ses_receipt_rule_set : "forms4web-auth"
  receipt_arn    = "arn:${data.aws_partition.host.partition}:ses:${var.aws_region}:${data.aws_caller_identity.current.account_id}:receipt-rule-set/${local.receipt_set}:receipt-rule/${local.receipt_name}"
}

resource "aws_cognito_user_pool" "workspace" {
  count = var.enable_workspace_identity ? 1 : 0

  name                = "forms4web-workspaces"
  user_pool_tier      = "ESSENTIALS"
  deletion_protection = "ACTIVE"

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  sign_in_policy {
    allowed_first_auth_factors = ["PASSWORD", "EMAIL_OTP"]
  }

  username_configuration {
    case_sensitive = false
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }

  email_configuration {
    email_sending_account  = "DEVELOPER"
    source_arn             = (local.bitebrake_enabled ? aws_sesv2_email_identity.bitebrake[0] : aws_sesv2_email_identity.app).arn
    from_email_address     = "Forms4Web <no-reply@${var.app_domain}>"
    reply_to_email_address = local.invite_reply
  }
}

resource "aws_acm_certificate" "auth" {
  count = var.enable_workspace_identity ? 1 : 0

  region            = "us-east-1"
  domain_name       = local.auth_domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "auth_certificate" {
  count = var.enable_workspace_identity ? 1 : 0

  zone_id = local.auth_zone_id
  name    = one(aws_acm_certificate.auth[0].domain_validation_options).resource_record_name
  type    = one(aws_acm_certificate.auth[0].domain_validation_options).resource_record_type
  records = [one(aws_acm_certificate.auth[0].domain_validation_options).resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "auth" {
  count = var.enable_workspace_identity ? 1 : 0

  region                  = "us-east-1"
  certificate_arn         = aws_acm_certificate.auth[0].arn
  validation_record_fqdns = [aws_route53_record.auth_certificate[0].fqdn]
}

resource "aws_cognito_user_pool_domain" "auth" {
  count = var.enable_workspace_identity ? 1 : 0

  domain                = local.auth_domain
  user_pool_id          = aws_cognito_user_pool.workspace[0].id
  certificate_arn       = aws_acm_certificate_validation.auth[0].certificate_arn
  managed_login_version = 2
}

resource "aws_route53_record" "auth" {
  count = var.enable_workspace_identity ? 1 : 0

  zone_id = local.auth_zone_id
  name    = local.auth_domain
  type    = "A"
  alias {
    name                   = aws_cognito_user_pool_domain.auth[0].cloudfront_distribution
    zone_id                = aws_cognito_user_pool_domain.auth[0].cloudfront_distribution_zone_id
    evaluate_target_health = false
  }
}

resource "aws_iam_role_policy" "workspace_directory" {
  count = var.enable_workspace_identity ? 1 : 0

  name = "forms4web-workspace-directory"
  role = aws_iam_role.app.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "cognito-idp:AdminAddUserToGroup", "cognito-idp:AdminCreateUser", "cognito-idp:AdminDeleteUser",
        "cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminGetUser",
        "cognito-idp:AdminListGroupsForUser", "cognito-idp:AdminRemoveUserFromGroup",
        "cognito-idp:AdminUpdateUserAttributes", "cognito-idp:CreateGroup", "cognito-idp:DeleteGroup",
        "cognito-idp:GetGroup", "cognito-idp:UpdateGroup"
      ]
      Resource = aws_cognito_user_pool.workspace[0].arn
    }]
  })
}

resource "aws_s3_bucket" "invitation_replies" {
  count = var.enable_workspace_identity ? 1 : 0

  bucket = "forms4web-invitation-replies-${data.aws_caller_identity.current.account_id}-${var.aws_region}"
}

resource "aws_s3_bucket_public_access_block" "invitation_replies" {
  count = var.enable_workspace_identity ? 1 : 0

  bucket                  = aws_s3_bucket.invitation_replies[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "invitation_replies" {
  count = var.enable_workspace_identity ? 1 : 0

  bucket = aws_s3_bucket.invitation_replies[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "invitation_replies" {
  count = var.enable_workspace_identity ? 1 : 0

  bucket = aws_s3_bucket.invitation_replies[0].id
  rule {
    id     = "expire-invitation-replies"
    status = "Enabled"
    filter {
      prefix = local.receipt_prefix
    }
    expiration {
      days = 30
    }
  }
}

resource "aws_s3_bucket_policy" "invitation_replies" {
  count = var.enable_workspace_identity ? 1 : 0

  bucket = aws_s3_bucket.invitation_replies[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ses.amazonaws.com" }
      Action    = "s3:PutObject"
      Resource  = "${aws_s3_bucket.invitation_replies[0].arn}/${local.receipt_prefix}*"
      Condition = {
        StringEquals = { "AWS:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnEquals    = { "AWS:SourceArn" = local.receipt_arn }
      }
    }]
  })
  depends_on = [aws_s3_bucket_public_access_block.invitation_replies]
}

resource "aws_ses_receipt_rule_set" "auth" {
  count = var.enable_workspace_identity && var.existing_ses_receipt_rule_set == null ? 1 : 0

  rule_set_name = local.receipt_set
}

resource "aws_ses_receipt_rule" "invitation_replies" {
  count = var.enable_workspace_identity ? 1 : 0

  rule_set_name = var.existing_ses_receipt_rule_set != null ? var.existing_ses_receipt_rule_set : aws_ses_receipt_rule_set.auth[0].rule_set_name
  name          = local.receipt_name
  recipients    = [local.invite_reply]
  enabled       = true
  scan_enabled  = true
  tls_policy    = "Optional"

  s3_action {
    bucket_name       = aws_s3_bucket.invitation_replies[0].id
    object_key_prefix = local.receipt_prefix
    position          = 1
  }
  stop_action {
    scope    = "RuleSet"
    position = 2
  }

  depends_on = [aws_s3_bucket_policy.invitation_replies]
}

resource "aws_ses_active_receipt_rule_set" "auth" {
  count = var.enable_workspace_identity && var.existing_ses_receipt_rule_set == null ? 1 : 0

  rule_set_name = aws_ses_receipt_rule_set.auth[0].rule_set_name
  depends_on    = [aws_ses_receipt_rule.invitation_replies]
}

resource "aws_route53_record" "auth_mx" {
  count = var.enable_workspace_identity ? 1 : 0

  zone_id    = local.auth_zone_id
  name       = local.auth_domain
  type       = "MX"
  records    = ["10 inbound-smtp.${var.aws_region}.amazonaws.com."]
  ttl        = 300
  depends_on = [aws_ses_receipt_rule.invitation_replies, aws_ses_active_receipt_rule_set.auth]
}

output "workspace_identity_runtime" {
  description = "Non-secret runtime keys for Cognito workspace sync and reply routing."
  value = var.enable_workspace_identity ? {
    COGNITO_USER_POOL_ID = aws_cognito_user_pool.workspace[0].id
    INVITATION_REPLY_TO  = local.invite_reply
  } : null
}

output "workspace_invitation_replies_bucket" {
  description = "Private S3 bucket for mail received at the invitation reply address."
  value       = var.enable_workspace_identity ? aws_s3_bucket.invitation_replies[0].id : null
}
