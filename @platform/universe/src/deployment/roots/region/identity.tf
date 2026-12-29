# provision the region's bucket, KMS key, network, IAM role and server via the shared region module
data "cloudflare_ip_ranges" "cloudflare" {}

module "region" {
  source                        = "../../modules/region"
  name                          = "destack-${var.environment}-machine-${var.region}"
  bucket_name                   = "destack-${var.environment}-region-${var.region}"
  region                        = var.region
  kms_operators                 = var.kms_operators
  mail_region                   = var.mail_region
  server_instance_type          = var.server_instance_type
  data_volume_gb                = var.data_volume_gb
  cloudflare_ipv4_cidrs         = data.cloudflare_ip_ranges.cloudflare.ipv4_cidrs
  cloudflare_ipv6_cidrs         = data.cloudflare_ip_ranges.cloudflare.ipv6_cidrs
  cloudflare_origin_pull_ca_pem = var.cloudflare_origin_pull_ca_pem
  is_protected                  = true
  deletion_window_in_days       = 30
}
