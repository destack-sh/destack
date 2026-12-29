# email operator via CloudWatch Alarms and SNS when the universe server or disk degrades
resource "aws_sns_topic" "alarm" {
  name = "destack-${var.environment}-alarm-universe"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alarm.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

resource "aws_cloudwatch_metric_alarm" "server_status" {
  alarm_name          = "destack-${var.environment}-universe-server-status"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 2
  metric_name         = "StatusCheckFailed"
  namespace           = "AWS/EC2"
  period              = 60
  statistic           = "Maximum"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_description   = "Universe server failed EC2 status checks."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    InstanceId = module.server.instance_id
  }
}

resource "aws_cloudwatch_metric_alarm" "disk_used" {
  alarm_name          = "destack-${var.environment}-universe-disk-used"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 5
  metric_name         = "DiskUsedPercent"
  namespace           = "Destack"
  period              = 60
  statistic           = "Maximum"
  threshold           = 80
  treat_missing_data  = "breaching"
  alarm_description   = "Universe data volume exceeded 80% usage or server stopped reporting."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    Region = "universe"
  }
}

resource "aws_cloudwatch_metric_alarm" "memory_used" {
  alarm_name          = "destack-${var.environment}-universe-memory-used"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 5
  metric_name         = "MemoryUsedPercent"
  namespace           = "Destack"
  period              = 60
  statistic           = "Maximum"
  threshold           = 85
  treat_missing_data  = "breaching"
  alarm_description   = "Universe server memory usage exceeded 85% or server stopped reporting (emitted only once ready, so crash-loops alarm after 5 minutes)."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    Region = "universe"
  }
}

resource "aws_cloudwatch_metric_alarm" "database_storage" {
  alarm_name          = "destack-${var.environment}-universe-database-storage"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = 3
  metric_name         = "FreeStorageSpace"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 2147483648
  treat_missing_data  = "breaching"
  alarm_description   = "Universe RDS PostgreSQL free storage dropped below 2 GiB."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    DBInstanceIdentifier = module.database.instance_id
  }
}
