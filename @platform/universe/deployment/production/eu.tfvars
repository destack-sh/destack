environment = "production"
region      = "eu"
machine     = "eu-central"
mail_region = "eu-central-2"
alarm_email = "florian@symbol.industries"


kms_operators = [
  "arn:aws:iam::903685415634:role/aws-reserved/sso.amazonaws.com/AWSReservedSSO_destack-platform-operator_*",
  "arn:aws:iam::903685415634:role/aws-reserved/sso.amazonaws.com/AWSReservedSSO_AdministratorAccess_*",
]
