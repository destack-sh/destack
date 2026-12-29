# route destack.app, *.destack.space, and *.destack.computer to the EU server by default, or all three to the Cloudflare Load Balancer via edge_balancer
locals {
  edge_record = var.edge_balancer != "" ? {
    type    = "CNAME"
    content = var.edge_balancer
    } : var.edge_origin != "" ? {
    type    = "A"
    content = var.edge_origin
    } : {
    type    = "AAAA"
    content = "100::"
  }

  edge = {
    "destack.app"        = "destack.app"
    "*.destack.space"    = "destack.space"
    "*.destack.computer" = "destack.computer"
  }
}

resource "cloudflare_dns_record" "edge" {
  for_each = local.edge
  zone_id  = cloudflare_zone.domains[each.value].id
  name     = each.key
  type     = local.edge_record.type
  content  = local.edge_record.content
  proxied  = true
  ttl      = 1
}

resource "cloudflare_dns_record" "universe" {
  count   = var.universe_origin != "" ? 1 : 0
  zone_id = cloudflare_zone.domains["destack.app"].id
  name    = "universe.destack.app"
  type    = "A"
  content = var.universe_origin
  proxied = true
  ttl     = 1
}

moved {
  from = cloudflare_dns_record.edge["destack.computer"]
  to   = cloudflare_dns_record.edge["*.destack.computer"]
}

moved {
  from = cloudflare_dns_record.edge["destack.space"]
  to   = cloudflare_dns_record.edge["*.destack.space"]
}
