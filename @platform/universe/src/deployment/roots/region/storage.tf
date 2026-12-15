# keep the bucket the residency root created under its region name
moved {
  from = cloudflare_r2_bucket.residency
  to   = cloudflare_r2_bucket.region
}

# keep the region's data in one bucket in its jurisdiction
resource "cloudflare_r2_bucket" "region" {
  account_id    = var.account_id
  name          = "destack-${var.environment}-${var.region}"
  jurisdiction  = var.jurisdiction
  storage_class = "Standard"

  lifecycle {
    prevent_destroy = true
  }
}

# refuse deleting a locked pack for its class's days after upload
resource "cloudflare_r2_bucket_lock" "region" {
  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.region.name
  jurisdiction = var.jurisdiction
  rules = [for days in var.lock_days : {
    id        = "locked-${days}d"
    enabled   = true
    prefix    = "locked/${days}d/"
    condition = { type = "Age", max_age_seconds = days * 86400 }
  }]
}

# delete locked packs a day after their lock ends, and abort uploads after R2's default of a week
resource "cloudflare_r2_bucket_lifecycle" "region" {
  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.region.name
  jurisdiction = var.jurisdiction
  rules = concat(
    [for days in var.lock_days : {
      id         = "expire-locked-${days}d"
      enabled    = true
      conditions = { prefix = "locked/${days}d/" }
      delete_objects_transition = {
        condition = { type = "Age", max_age = (days + 1) * 86400 }
      }
    }],
    [{
      id         = "abort-uploads"
      enabled    = true
      conditions = { prefix = "" }
      abort_multipart_uploads_transition = {
        condition = { type = "Age", max_age = 604800 }
      }
    }],
  )
}
