module "kms" {
  source    = "../../modules/kms"
  operators = var.kms_operators
  name      = "destack-${var.environment}-universe"
  owner     = "universe"
  principal = module.server.role_arn
}
