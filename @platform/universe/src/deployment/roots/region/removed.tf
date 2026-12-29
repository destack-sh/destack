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
