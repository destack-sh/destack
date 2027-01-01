# find the servers' fixed addresses, which fails for a missing server
data "aws_eip" "edge" {
  region = "eu-central-1"
  tags   = { Name = "destack-production-machine-eu" }
}

data "aws_eip" "universe" {
  region = "eu-central-2"
  tags   = { Name = "destack-production-universe" }
}

# route destack.app, *.destack.space, and *.destack.computer to the EU server by default, or all three to the Cloudflare Load Balancer via edge_balancer
locals {
  edge_record = var.edge_balancer != "" ? {
    type    = "CNAME"
    content = var.edge_balancer
    } : {
    type    = "A"
    content = data.aws_eip.edge.public_ip
  }

  edge = {
    "destack.app"        = "destack.app"
    "*.destack.space"    = "destack.space"
    "*.destack.computer" = "destack.computer"
  }

  edge_zones = toset(["destack.app", "destack.space", "destack.computer"])
}

# enforce strict Origin CA verification and Authenticated Origin Pulls mTLS on all serving zones
resource "cloudflare_zone_setting" "edge_ssl" {
  for_each   = local.edge_zones
  zone_id    = cloudflare_zone.domains[each.key].id
  setting_id = "ssl"
  value      = "strict"
}

resource "cloudflare_zone_setting" "edge_origin_pull" {
  for_each   = local.edge_zones
  zone_id    = cloudflare_zone.domains[each.key].id
  setting_id = "tls_client_auth"
  value      = "on"
}

# leave browsers the cache lifetime our servers send
resource "cloudflare_zone_setting" "edge_cache" {
  for_each   = local.edge_zones
  zone_id    = cloudflare_zone.domains[each.key].id
  setting_id = "browser_cache_ttl"
  value      = 0
}

# enable zone-level custom Authenticated Origin Pulls before uploading our client certificate
resource "cloudflare_authenticated_origin_pulls_settings" "edge" {
  for_each = local.edge_zones
  zone_id  = cloudflare_zone.domains[each.key].id
  enabled  = true
}

# upload our per-zone client certificate for Authenticated Origin Pulls
resource "cloudflare_authenticated_origin_pulls_certificate" "edge" {
  for_each    = local.edge_zones
  zone_id     = cloudflare_zone.domains[each.key].id
  certificate = var.origin_pull_certificate
  private_key = var.origin_pull_private_key

  depends_on = [cloudflare_authenticated_origin_pulls_settings.edge]
}

resource "cloudflare_dns_record" "edge" {
  for_each = local.edge
  zone_id  = cloudflare_zone.domains[each.value].id
  name     = each.key
  type     = local.edge_record.type
  content  = local.edge_record.content
  proxied  = true
  ttl      = 1

  depends_on = [
    cloudflare_zone_setting.edge_ssl,
    cloudflare_zone_setting.edge_origin_pull,
  ]
}

resource "cloudflare_dns_record" "universe" {
  zone_id = cloudflare_zone.domains["destack.app"].id
  name    = "universe.destack.app"
  type    = "A"
  content = data.aws_eip.universe.public_ip
  proxied = true
  ttl     = 1

  depends_on = [
    cloudflare_zone_setting.edge_ssl,
    cloudflare_zone_setting.edge_origin_pull,
  ]
}

moved {
  from = cloudflare_dns_record.edge["destack.computer"]
  to   = cloudflare_dns_record.edge["*.destack.computer"]
}

moved {
  from = cloudflare_dns_record.edge["destack.space"]
  to   = cloudflare_dns_record.edge["*.destack.space"]
}

moved {
  from = cloudflare_dns_record.universe[0]
  to   = cloudflare_dns_record.universe
}
