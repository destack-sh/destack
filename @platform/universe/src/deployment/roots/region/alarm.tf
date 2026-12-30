# email operator via CloudWatch Alarms and SNS when the server, disk or space copies degrade
resource "aws_sns_topic" "alarm" {
  name = "destack-${var.environment}-alarm-${var.region}"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alarm.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

moved {
  from = aws_cloudwatch_metric_alarm.server_status
  to   = aws_cloudwatch_metric_alarm.server_status["0"]
}

resource "aws_cloudwatch_metric_alarm" "server_status" {
  for_each            = { for index, id in module.region.server_instance_ids : tostring(index) => id }
  alarm_name          = each.key == "0" ? "destack-${var.environment}-${var.region}-server-status" : "destack-${var.environment}-${var.region}-server-${tonumber(each.key) + 1}-status"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 2
  metric_name         = "StatusCheckFailed"
  namespace           = "AWS/EC2"
  period              = 60
  statistic           = "Maximum"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_description   = "Regional server failed EC2 status checks."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    InstanceId = each.value
  }
}

resource "aws_cloudwatch_metric_alarm" "memory_used" {
  alarm_name          = "destack-${var.environment}-${var.region}-memory-used"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 5
  metric_name         = "MemoryUsedPercent"
  namespace           = "Destack"
  period              = 60
  statistic           = "Maximum"
  threshold           = 85
  treat_missing_data  = "breaching"
  alarm_description   = "Regional server memory usage exceeded 85% or server stopped reporting (emitted only once ready, so crash-loops alarm after 5 minutes)."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    Region = var.region
  }
}

resource "aws_cloudwatch_metric_alarm" "oldest_archive_age" {
  alarm_name          = "destack-${var.environment}-${var.region}-oldest-archive-age"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 5
  metric_name         = "OldestArchiveAgeSeconds"
  namespace           = "Destack"
  period              = 60
  statistic           = "Maximum"
  threshold           = 300
  treat_missing_data  = "breaching"
  alarm_description   = "Regional space archive age exceeded 300 s or server stopped reporting."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    Region = var.region
  }
}

resource "aws_cloudwatch_metric_alarm" "disk_used" {
  alarm_name          = "destack-${var.environment}-${var.region}-disk-used"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 5
  metric_name         = "DiskUsedPercent"
  namespace           = "Destack"
  period              = 60
  statistic           = "Maximum"
  threshold           = 80
  treat_missing_data  = "breaching"
  alarm_description   = "Regional data volume exceeded 80% usage or server stopped reporting."
  alarm_actions       = [aws_sns_topic.alarm.arn]
  ok_actions          = [aws_sns_topic.alarm.arn]

  dimensions = {
    Region = var.region
  }
}
