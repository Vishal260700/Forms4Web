variable "personal_account_id" {
  description = "Account ID returned by aws --profile personal sts get-caller-identity."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.personal_account_id))
    error_message = "Set the 12-digit account ID for the personal profile."
  }
}

variable "aws_region" {
  description = "Region for application infrastructure."
  type        = string
  default     = "us-east-1"
}

variable "vpc_cidr" {
  description = "Address range for the dedicated application VPC."
  type        = string
  default     = "10.42.0.0/16"

  validation {
    condition     = can(cidrnetmask(var.vpc_cidr)) && can(regex("^[0-9.]+/(1[6-9]|2[0-4])$", var.vpc_cidr))
    error_message = "Choose an IPv4 VPC range between /16 and /24."
  }
}

variable "existing_vpc_id" {
  description = "Optional personal-account VPC for dedicated Forms4Web subnets when the regional VPC quota is full."
  type        = string
  default     = null

  validation {
    condition     = var.existing_vpc_id == null || can(regex("^vpc-[a-f0-9]+$", var.existing_vpc_id))
    error_message = "Provide an existing VPC ID or leave this unset."
  }
}

variable "existing_vpc_subnet_range" {
  description = "Unused IPv4 /21 within the existing VPC, partitioned into Forms4Web-only /24 subnets."
  type        = string
  default     = "172.31.224.0/21"

  validation {
    condition     = can(cidrnetmask(var.existing_vpc_subnet_range)) && can(regex("^[0-9.]+/21$", var.existing_vpc_subnet_range))
    error_message = "Choose an unused IPv4 /21 within the selected VPC."
  }
}

variable "enable_public_ingress" {
  description = "Open HTTP and HTTPS after the release and its DNS record are ready."
  type        = bool
  default     = false
}

variable "app_domain" {
  description = "Public HTTPS hostname and SES sending domain."
  type        = string
  default     = "forms4web.io"

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.app_domain))
    error_message = "Use a lowercase DNS hostname without a scheme or trailing dot."
  }
}

variable "bitebrake_zone_id" {
  description = "ID of the existing public Bitebrake Route 53 hosted zone."
  type        = string
  default     = null

  validation {
    condition     = var.bitebrake_zone_id == null || (var.app_domain == "bitebrake.com" && can(regex("^Z[A-Z0-9]+$", var.bitebrake_zone_id)))
    error_message = "Use the existing public Route 53 zone ID with app_domain set to bitebrake.com."
  }
}

variable "enable_bitebrake_apex_cutover" {
  description = "Route the existing Bitebrake apex and www to the Forms4Web release."
  type        = bool
  default     = false

  validation {
    condition     = !var.enable_bitebrake_apex_cutover || (var.bitebrake_zone_id != null && var.enable_public_ingress)
    error_message = "Bitebrake cutover requires its existing public zone and HTTPS ingress."
  }
}

variable "alert_email" {
  description = "Optional verified recipient for project budget and infrastructure alerts."
  type        = string
  default     = null

  validation {
    condition     = var.alert_email == null || can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alert_email))
    error_message = "Set an email address or leave this unset."
  }
}
