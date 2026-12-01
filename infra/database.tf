resource "aws_db_subnet_group" "postgres" {
  name        = "${local.name}-postgres"
  description = "Private Forms4Web RDS subnets"
  subnet_ids  = [for subnet in aws_subnet.database : subnet.id]

  tags = { Name = "${local.name}-postgres" }
}

resource "aws_db_parameter_group" "postgres" {
  name        = "${local.name}-postgres16"
  family      = "postgres16"
  description = "Forms4Web PostgreSQL 16 requires TLS"

  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "pending-reboot"
  }
}

resource "aws_db_instance" "postgres" {
  identifier = "${local.name}-postgres"
  engine     = "postgres"
  # Stay on major version 16 while accepting RDS-managed minor updates.
  engine_version              = "16"
  auto_minor_version_upgrade  = true
  allow_major_version_upgrade = false
  instance_class              = "db.t4g.micro"

  db_name                     = "forms4web"
  username                    = "forms4web_admin"
  manage_master_user_password = true
  port                        = 5432
  publicly_accessible         = false
  db_subnet_group_name        = aws_db_subnet_group.postgres.name
  vpc_security_group_ids      = [aws_security_group.database.id]
  parameter_group_name        = aws_db_parameter_group.postgres.name
  # The two private subnets support RDS placement requirements. Keep the
  # single running instance in the app AZ to limit data transfer charges.
  availability_zone = aws_subnet.app.availability_zone
  multi_az          = false

  storage_type          = "gp3"
  storage_encrypted     = true
  allocated_storage     = 20
  max_allocated_storage = 40

  backup_retention_period   = 7
  backup_window             = "20:00-20:30"
  maintenance_window        = "sun:21:00-sun:21:30"
  copy_tags_to_snapshot     = true
  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "${local.name}-postgres-final"

  performance_insights_enabled = false
  monitoring_interval          = 0

  tags = { Name = "${local.name}-postgres" }
}
