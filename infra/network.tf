data "aws_availability_zones" "available" {
  state = "available"

  filter {
    name   = "zone-type"
    values = ["availability-zone"]
  }
}

locals {
  database_availability_zones = slice(sort(data.aws_availability_zones.available.names), 0, 2)
  create_vpc                  = var.existing_vpc_id == null
  network_id                  = local.create_vpc ? aws_vpc.main[0].id : data.aws_vpc.shared[0].id
  internet_gateway_id         = local.create_vpc ? aws_internet_gateway.app[0].id : data.aws_internet_gateway.shared[0].id
  subnet_range                = local.create_vpc ? var.vpc_cidr : var.existing_vpc_subnet_range
  subnet_bits                 = local.create_vpc ? 4 : 3
}

data "aws_vpc" "shared" {
  count = local.create_vpc ? 0 : 1
  id    = var.existing_vpc_id
}

data "aws_internet_gateway" "shared" {
  count = local.create_vpc ? 0 : 1
  filter {
    name   = "attachment.vpc-id"
    values = [data.aws_vpc.shared[0].id]
  }
}

resource "aws_vpc" "main" {
  count                = local.create_vpc ? 1 : 0
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = local.name }
}

resource "aws_internet_gateway" "app" {
  count  = local.create_vpc ? 1 : 0
  vpc_id = local.network_id

  tags = { Name = "${local.name}-app" }
}

resource "aws_subnet" "app" {
  vpc_id            = local.network_id
  availability_zone = local.database_availability_zones[0]
  cidr_block        = cidrsubnet(local.subnet_range, local.subnet_bits, 0)

  tags = { Name = "${local.name}-app" }
}

resource "aws_subnet" "database" {
  for_each = toset(local.database_availability_zones)

  vpc_id            = local.network_id
  availability_zone = each.key
  cidr_block        = cidrsubnet(local.subnet_range, local.subnet_bits, 1 + index(local.database_availability_zones, each.key))

  tags = { Name = "${local.name}-database-${each.key}" }
}

resource "aws_route_table" "app" {
  vpc_id = local.network_id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = local.internet_gateway_id
  }

  tags = { Name = "${local.name}-app" }
}

resource "aws_route_table_association" "app" {
  subnet_id      = aws_subnet.app.id
  route_table_id = aws_route_table.app.id
}

resource "aws_route_table" "database" {
  vpc_id = local.network_id

  tags = { Name = "${local.name}-database" }
}

resource "aws_route_table_association" "database" {
  for_each = aws_subnet.database

  subnet_id      = each.value.id
  route_table_id = aws_route_table.database.id
}

resource "aws_security_group" "app" {
  name        = "${local.name}-app"
  description = "Forms4Web app host"
  vpc_id      = local.network_id

  tags = { Name = "${local.name}-app" }
}

resource "aws_security_group" "database" {
  name        = "${local.name}-database"
  description = "Private Forms4Web RDS instance"
  vpc_id      = local.network_id

  tags = { Name = "${local.name}-database" }
}

resource "aws_vpc_security_group_ingress_rule" "web" {
  for_each = var.enable_public_ingress ? toset(["80", "443"]) : toset([])

  security_group_id = aws_security_group.app.id
  description       = each.key == "443" ? "Public HTTPS" : "ACME and HTTP redirects"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
}

resource "aws_vpc_security_group_egress_rule" "app_public" {
  for_each = toset(["80", "443", "465", "587"])

  security_group_id = aws_security_group.app.id
  description       = "Package repositories, HTTPS APIs, or SMTP submission"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
}

resource "aws_vpc_security_group_egress_rule" "app_database" {
  security_group_id            = aws_security_group.app.id
  referenced_security_group_id = aws_security_group.database.id
  description                  = "App to private PostgreSQL"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "database_app" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.app.id
  description                  = "PostgreSQL from the application security group"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
