# keep the existing production KMS key and alias when moving into module.region
moved {
  from = module.kms
  to   = module.region.module.kms
}

# replicate the regional KMS key inside the jurisdiction
resource "aws_kms_replica_key" "root" {
  provider                = aws.replica
  description             = "The replica of the root keys of destack-${var.environment}-machine-${var.region}."
  primary_key_arn         = module.region.kms_key_arn
  deletion_window_in_days = 30
  policy                  = module.region.kms_policy
  tags                    = { "destack-root" = "destack-${var.environment}-machine-${var.region}" }

  lifecycle {
    prevent_destroy = true
  }
}
