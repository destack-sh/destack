# forget the old residency layout's database certificate without deleting it, which Cloudflare refuses
removed {
  from = cloudflare_mtls_certificate.database

  lifecycle {
    destroy = false
  }
}
