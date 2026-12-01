data "aws_partition" "host" {}

data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

resource "aws_ecr_repository" "app" {
  name                 = local.name
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  repository = aws_ecr_repository.app.name
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Expire untagged build artifacts after three days."
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 3
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Retain the latest eight images."
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 8
        }
        action = { type = "expire" }
      }
    ]
  })
}

locals {
  app_config_arn = "arn:${data.aws_partition.host.partition}:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${local.app_config_path}"
}

resource "aws_iam_role" "app" {
  name = "${local.name}-host"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "app_ssm" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:${data.aws_partition.host.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "app" {
  name = "${local.name}-release"
  role = aws_iam_role.app.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "RegistryAuthentication"
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Sid      = "ReadApplicationImage"
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
        Resource = aws_ecr_repository.app.arn
      },
      {
        Sid      = "ReadApplicationConfiguration"
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = local.app_config_arn
      },
      {
        Sid      = "PublishApplicationHealth"
        Effect   = "Allow"
        Action   = "cloudwatch:PutMetricData"
        Resource = "*"
        Condition = {
          StringEquals = { "cloudwatch:namespace" = "Forms4Web/Production" }
        }
      },
      {
        Sid         = "PreventOtherParameterReads"
        Effect      = "Deny"
        Action      = ["ssm:GetParameter", "ssm:GetParameters"]
        NotResource = local.app_config_arn
      },
      {
        Sid      = "PreventParameterHistoryAndTreeReads"
        Effect   = "Deny"
        Action   = ["ssm:GetParameterHistory", "ssm:GetParametersByPath"]
        Resource = "*"
      }
    ]
  })
}

resource "aws_iam_instance_profile" "app" {
  name = "${local.name}-host"
  role = aws_iam_role.app.name
}

resource "aws_instance" "app" {
  ami                         = data.aws_ssm_parameter.al2023_arm.value
  instance_type               = "t4g.medium"
  subnet_id                   = aws_subnet.app.id
  vpc_security_group_ids      = [aws_security_group.app.id]
  iam_instance_profile        = aws_iam_instance_profile.app.name
  associate_public_ip_address = false
  monitoring                  = false

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = var.enable_workspace_identity ? 2 : 1
    instance_metadata_tags      = "disabled"
  }

  credit_specification {
    cpu_credits = "standard"
  }

  root_block_device {
    encrypted             = true
    volume_size           = 24
    volume_type           = "gp3"
    delete_on_termination = true
  }

  user_data_base64 = base64gzip(templatefile("${path.module}/host/bootstrap.sh.tftpl", {
    aws_region      = var.aws_region
    app_config_path = local.app_config_path
    repository_url  = aws_ecr_repository.app.repository_url
    release_script  = filebase64("${path.module}/host/release.sh")
    caddy_image     = "docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
  }))
  user_data_replace_on_change = true

  # The AMI pointer changes independently of a release. The instance API also
  # reports an attached EIP as a public IP even when launch auto-assignment was off.
  # Systems Manager updates the release launcher on the running host.
  lifecycle {
    ignore_changes = [ami, associate_public_ip_address, user_data_base64]
  }

  tags        = { Name = local.name }
  volume_tags = { Name = "${local.name}-root", Project = local.name }

  depends_on = [
    aws_iam_role_policy_attachment.app_ssm,
    aws_iam_role_policy.app,
    aws_route_table_association.app,
    aws_vpc_security_group_egress_rule.app_public,
  ]
}

resource "aws_ssm_document" "release_launcher" {
  name            = "${local.name}-install-release-launcher"
  document_type   = "Command"
  document_format = "JSON"

  content = jsonencode({
    schemaVersion = "2.2"
    description   = "Install the current Forms4Web release command on the application host."
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "installReleaseLauncher"
      inputs = {
        timeoutSeconds = "120"
        runCommand = [<<-SCRIPT
          set -eu
          umask 077
          temporary=$(mktemp /usr/local/sbin/forms4web-release.XXXXXX)
          trap 'rm -f "$temporary"' EXIT
          base64 -d > "$temporary" <<'LAUNCHER'
          ${filebase64("${path.module}/host/release.sh")}
          LAUNCHER
          bash -n "$temporary"
          chmod 0700 "$temporary"
          mv "$temporary" /usr/local/sbin/forms4web-release
        SCRIPT
        ]
      }
    }]
  })
}

resource "aws_ssm_association" "release_launcher" {
  name             = aws_ssm_document.release_launcher.name
  association_name = "${local.name}-release-launcher"
  document_version = aws_ssm_document.release_launcher.latest_version

  targets {
    key    = "InstanceIds"
    values = [aws_instance.app.id]
  }

  depends_on = [aws_iam_role_policy_attachment.app_ssm]
}

resource "aws_eip" "app" {
  domain = "vpc"
  tags   = { Name = local.name }
}

resource "aws_eip_association" "app" {
  instance_id   = aws_instance.app.id
  allocation_id = aws_eip.app.id
  depends_on    = [aws_internet_gateway.app]
}
