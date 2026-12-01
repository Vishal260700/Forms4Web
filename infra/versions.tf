terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    profile      = "personal"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region              = var.aws_region
  profile             = "personal"
  allowed_account_ids = [var.personal_account_id]

  default_tags {
    tags = {
      Project     = "forms4web"
      Environment = "production"
      ManagedBy   = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  name            = "forms4web"
  app_config_path = "/forms4web/production/config"
}
