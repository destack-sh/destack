# let the universe server keep files and send mail
data "aws_caller_identity" "current" {}

data "cloudflare_ip_ranges" "cloudflare" {}

data "aws_iam_policy_document" "server" {
  statement {
    sid       = "Files"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
    resources = ["${aws_s3_bucket.files.arn}/*"]
  }
  statement {
    sid       = "FileListing"
    actions   = ["s3:ListBucket", "s3:ListBucketMultipartUploads"]
    resources = [aws_s3_bucket.files.arn]
  }
  statement {
    sid       = "Metrics"
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["Destack"]
    }
  }
  statement {
    sid     = "Mail"
    actions = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = [
      "arn:aws:ses:${var.mail_region}:${data.aws_caller_identity.current.account_id}:identity/destack.app",
      "arn:aws:ses:${var.mail_region}:${data.aws_caller_identity.current.account_id}:configuration-set/destack-mail",
    ]
  }
}

module "network" {
  source                = "../../modules/network"
  name                  = "destack-${var.environment}-universe"
  cloudflare_ipv4_cidrs = data.cloudflare_ip_ranges.cloudflare.ipv4_cidrs
  cloudflare_ipv6_cidrs = data.cloudflare_ip_ranges.cloudflare.ipv6_cidrs
}

module "server" {
  source                        = "../../modules/server"
  name                          = "destack-${var.environment}-universe"
  role                          = "universe"
  instance_type                 = var.server_instance_type
  subnet_id                     = module.network.subnet_ids[0]
  security_group_id             = module.network.security_group_id
  data_volume_gb                = var.data_volume_gb
  policy                        = data.aws_iam_policy_document.server.json
  cloudflare_origin_pull_ca_pem = var.cloudflare_origin_pull_ca_pem
}
