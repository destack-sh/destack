data "aws_caller_identity" "current" {}

# keep the region's blobs, buckets, git and SQLite copies in one S3 bucket in the region
resource "aws_s3_bucket" "region" {
  bucket        = var.bucket_name
  force_destroy = !var.is_protected

  lifecycle {
    prevent_destroy = var.is_protected
  }
}

locals {
  bucket_id     = aws_s3_bucket.region.id
  bucket_arn    = aws_s3_bucket.region.arn
  bucket_name   = aws_s3_bucket.region.bucket
  bucket_region = aws_s3_bucket.region.region
}

resource "aws_s3_bucket_versioning" "region" {
  bucket = local.bucket_id
  versioning_configuration {
    status = "Enabled"
  }
}

# expire noncurrent versions: 7 days for archives/, 30 days for blobs/buckets/git, keys/* forever
resource "aws_s3_bucket_lifecycle_configuration" "region" {
  bucket     = local.bucket_id
  depends_on = [aws_s3_bucket_versioning.region]

  rule {
    id     = "expire-noncurrent-archives"
    status = "Enabled"

    filter {
      prefix = "archives/"
    }

    noncurrent_version_expiration {
      noncurrent_days = 7
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  dynamic "rule" {
    for_each = toset(["blobs/", "buckets/", "git/"])
    content {
      id     = "expire-noncurrent-${replace(rule.value, "/", "")}"
      status = "Enabled"

      filter {
        prefix = rule.value
      }

      noncurrent_version_expiration {
        noncurrent_days = 30
      }

      abort_incomplete_multipart_upload {
        days_after_initiation = 7
      }
    }
  }
}

resource "aws_s3_bucket_public_access_block" "region" {
  bucket                  = local.bucket_id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "region" {
  bucket = local.bucket_id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

module "kms" {
  source    = "../kms"
  operators = var.kms_operators
  name      = var.name
  owner     = "region ${var.region}"
  principals = [
    for index in range(var.server_count) :
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${index == 0 ? var.name : "${var.name}-${index + 1}"}"
  ]
  deletion_window_in_days = var.deletion_window_in_days
  is_alias_enabled        = var.is_protected
  is_protected            = var.is_protected
}

data "aws_iam_policy_document" "server" {
  statement {
    sid     = "RegionDataObjects"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
    resources = [
      "${local.bucket_arn}/archives/*",
      "${local.bucket_arn}/blobs/*",
      "${local.bucket_arn}/buckets/*",
      "${local.bucket_arn}/git/*",
    ]
  }
  statement {
    sid       = "RegionKeyringRead"
    actions   = ["s3:GetObject"]
    resources = ["${local.bucket_arn}/keys/*"]
  }
  statement {
    sid       = "RegionKeyringCreateOnce"
    actions   = ["s3:PutObject"]
    resources = ["${local.bucket_arn}/keys/*"]
    condition {
      test     = "StringEquals"
      variable = "s3:if-none-match"
      values   = ["*"]
    }
  }
  statement {
    sid       = "RegionKeyringDenyDelete"
    effect    = "Deny"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion"]
    resources = ["${local.bucket_arn}/keys/*"]
  }
  statement {
    sid       = "RegionBucket"
    actions   = ["s3:ListBucket", "s3:ListBucketMultipartUploads"]
    resources = [local.bucket_arn]
  }
  statement {
    sid       = "RegionKms"
    actions   = ["kms:Decrypt", "kms:GenerateDataKeyWithoutPlaintext"]
    resources = [module.kms.key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:owner"
      values   = ["region ${var.region}"]
    }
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
  source                = "../network"
  name                  = var.name
  cloudflare_ipv4_cidrs = var.cloudflare_ipv4_cidrs
  cloudflare_ipv6_cidrs = var.cloudflare_ipv6_cidrs
}

# keep the first production server address when moving to count-indexed servers
moved {
  from = module.server
  to   = module.server[0]
}

module "server" {
  count                = var.server_count
  source               = "../server"
  name                 = count.index == 0 ? var.name : "${var.name}-${count.index + 1}"
  role                 = "server"
  instance_type        = var.server_instance_type
  subnet_id            = module.network.subnet_ids[count.index % length(module.network.subnet_ids)]
  security_group_id    = module.network.security_group_id
  data_volume_gb       = var.data_volume_gb
  policy               = data.aws_iam_policy_document.server.json
  is_protected         = var.is_protected
  shutdown_after_hours = var.shutdown_after_hours
  origin_pull_ca_pem   = var.origin_pull_ca_pem
}
