# list the phone app as destack.app's own, so iOS returns sign-ins and passkeys to no other app
resource "cloudflare_workers_script" "mobile" {
  account_id         = local.account_id
  script_name        = "destack-mobile"
  main_module        = "worker.js"
  compatibility_date = "2026-12-01"
  content            = <<-EOT
    const association = ${jsonencode({ webcredentials = { apps = ["7LY4N7NH84.app.destack.mobile"] } })};

    export default { fetch: () => Response.json(association) };
  EOT
}

resource "cloudflare_workers_route" "mobile" {
  zone_id = cloudflare_zone.domains["destack.app"].id
  pattern = "destack.app/.well-known/apple-app-site-association"
  script  = cloudflare_workers_script.mobile.script_name
}

# list the app at the issuer, where providers such as Google return a sign-in
resource "cloudflare_workers_route" "mobile_issuer" {
  zone_id = cloudflare_zone.domains["destack.app"].id
  pattern = "universe.destack.app/.well-known/apple-app-site-association"
  script  = cloudflare_workers_script.mobile.script_name
}
