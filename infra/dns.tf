locals {
  legacy_app_domain        = "forms4web.io"
  bitebrake_enabled        = var.bitebrake_zone_id != null
  bitebrake_old_cloudfront = "d1jdlwxxcd6zkk.cloudfront.net"
  bitebrake_public_records = {
    apex = { name = var.app_domain, type = "A" }
    www  = { name = "www.${var.app_domain}", type = "CNAME" }
  }
}

resource "aws_route53_zone" "app" {
  name    = local.legacy_app_domain
  comment = "Public DNS for Forms4Web"
}

resource "aws_route53_record" "app_ipv4" {
  zone_id = aws_route53_zone.app.zone_id
  name    = local.legacy_app_domain
  type    = "A"
  ttl     = 300
  records = [aws_eip.app.public_ip]
}

resource "aws_route53_record" "dkim" {
  count = 3

  zone_id = aws_route53_zone.app.zone_id
  name    = "${tolist(aws_sesv2_email_identity.app.dkim_signing_attributes[0].tokens)[count.index]}._domainkey.${local.legacy_app_domain}"
  type    = "CNAME"
  ttl     = 300
  records = ["${tolist(aws_sesv2_email_identity.app.dkim_signing_attributes[0].tokens)[count.index]}.dkim.amazonses.com"]
}

resource "aws_route53_record" "dmarc" {
  zone_id = aws_route53_zone.app.zone_id
  name    = "_dmarc.${local.legacy_app_domain}"
  type    = "TXT"
  ttl     = 300
  records = ["v=DMARC1; p=none"]
}

data "aws_route53_zone" "bitebrake" {
  count   = local.bitebrake_enabled ? 1 : 0
  zone_id = var.bitebrake_zone_id

  lifecycle {
    postcondition {
      condition     = trimsuffix(self.name, ".") == var.app_domain && !self.private_zone
      error_message = "The supplied zone must be the public zone for app_domain."
    }
  }
}

resource "aws_route53_record" "bitebrake_staging" {
  for_each = local.bitebrake_enabled ? {
    app    = { type = "A", target = aws_eip.app.public_ip }
    api    = { type = "A", target = aws_eip.app.public_ip }
    docs   = { type = "A", target = aws_eip.app.public_ip }
    status = { type = "CNAME", target = "statuspage.betteruptime.com." }
  } : {}

  zone_id = data.aws_route53_zone.bitebrake[0].zone_id
  name    = "${each.key}.${var.app_domain}"
  type    = each.value.type
  ttl     = 300
  records = [each.value.target]
}

# Adopt the exact existing records first. The flag switches both in place and
# restores the previous hosted site if turned off after cutover.
import {
  for_each = local.bitebrake_enabled ? local.bitebrake_public_records : {}
  to       = aws_route53_record.bitebrake_public[each.key]
  id       = "${var.bitebrake_zone_id}_${each.value.name}_${each.value.type}"
}

resource "aws_route53_record" "bitebrake_public" {
  for_each = local.bitebrake_enabled ? local.bitebrake_public_records : {}

  zone_id = data.aws_route53_zone.bitebrake[0].zone_id
  name    = each.value.name
  type    = each.value.type
  ttl = each.key == "apex" ? (
    var.enable_bitebrake_apex_cutover ? 300 : null
    ) : (
    var.enable_bitebrake_apex_cutover ? 300 : 500
  )
  records = each.key == "apex" ? (
    var.enable_bitebrake_apex_cutover ? [aws_eip.app.public_ip] : null
    ) : (
    var.enable_bitebrake_apex_cutover ? [var.app_domain] : [local.bitebrake_old_cloudfront]
  )

  dynamic "alias" {
    for_each = each.key == "apex" && !var.enable_bitebrake_apex_cutover ? [local.bitebrake_old_cloudfront] : []
    content {
      name                   = alias.value
      zone_id                = "Z2FDTNDATAQYW2"
      evaluate_target_health = false
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route53_record" "bitebrake_dkim" {
  count = local.bitebrake_enabled ? 3 : 0

  zone_id = data.aws_route53_zone.bitebrake[0].zone_id
  name    = "${tolist(aws_sesv2_email_identity.bitebrake[0].dkim_signing_attributes[0].tokens)[count.index]}._domainkey.${var.app_domain}"
  type    = "CNAME"
  ttl     = 300
  records = ["${tolist(aws_sesv2_email_identity.bitebrake[0].dkim_signing_attributes[0].tokens)[count.index]}.dkim.amazonses.com"]
}

resource "aws_route53_record" "bitebrake_dmarc" {
  count = local.bitebrake_enabled ? 1 : 0

  zone_id = data.aws_route53_zone.bitebrake[0].zone_id
  name    = "_dmarc.${var.app_domain}"
  type    = "TXT"
  ttl     = 300
  records = ["v=DMARC1; p=none"]
}
