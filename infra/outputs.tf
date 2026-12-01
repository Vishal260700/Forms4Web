output "app_instance_id" {
  description = "SSM-managed application instance."
  value       = aws_instance.app.id
}

output "app_public_ip" {
  description = "Elastic IPv4 address for the application's DNS record."
  value       = aws_eip.app.public_ip
}

output "ecr_repository" {
  description = "Repository for immutable Forms4Web releases."
  value       = aws_ecr_repository.app.repository_url
}

output "postgres_address" {
  description = "Private RDS hostname for the application database URL."
  value       = aws_db_instance.postgres.address
}

output "postgres_master_secret_arn" {
  description = "Secrets Manager reference for database provisioning and recovery."
  value       = aws_db_instance.postgres.master_user_secret[0].secret_arn
}

output "dns_records" {
  description = "Expected public website, service and SES records after cutover."
  value = concat([{
    name  = var.app_domain
    type  = "A"
    value = aws_eip.app.public_ip
    }], [for token in(local.bitebrake_enabled ? aws_sesv2_email_identity.bitebrake[0] : aws_sesv2_email_identity.app).dkim_signing_attributes[0].tokens : {
    name  = "${token}._domainkey.${var.app_domain}"
    type  = "CNAME"
    value = "${token}.dkim.amazonses.com"
    }], [for record in values(aws_route53_record.bitebrake_staging) : {
    name  = record.name
    type  = record.type
    value = one(record.records)
  }])
}

output "staging_web_hosts" {
  description = "Bitebrake staging hostnames pointing at the application instance."
  value       = [for record in values(aws_route53_record.bitebrake_staging) : record.name if record.type == "A"]
}

output "domain_nameservers" {
  description = "Nameservers of the authoritative Route 53 zone."
  value       = local.bitebrake_enabled ? data.aws_route53_zone.bitebrake[0].name_servers : aws_route53_zone.app.name_servers
}

output "smtp_user" {
  description = "IAM user for SES SMTP. Keep its access key and derived SMTP password outside Terraform."
  value       = aws_iam_user.smtp.name
}
