# forget the old Cloudflare mTLS certificate without deleting it
removed {
  from = cloudflare_mtls_certificate.database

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
