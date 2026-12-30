# forget the old residency layout's database certificate without deleting it, which Cloudflare refuses
removed {
  from = cloudflare_mtls_certificate.database

  lifecycle {
    destroy = false
  }
}

# forget the retired R2 bucket without deleting any existing objects
removed {
  from = cloudflare_r2_bucket.region

  lifecycle {
    destroy = false
  }
}

# forget the IAM user of the old Worker without deleting it
removed {
  from = module.worker.aws_iam_access_key.worker

  lifecycle {
    destroy = false
  }
}

removed {
  from = module.worker.aws_iam_user.worker

  lifecycle {
    destroy = false
  }
}

removed {
  from = module.worker.aws_iam_user_policy.worker

  lifecycle {
    destroy = false
  }
}
