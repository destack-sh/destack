# read the AWS region this server runs in for Secrets Manager calls
data "aws_region" "current" {}

# look up the subnet's availability zone so the persistent EBS data volume stays co-located
data "aws_subnet" "target" {
  id = var.subnet_id
}

# latest Ubuntu 24.04 LTS ARM64 image from Canonical
data "aws_ami" "ubuntu_arm64" {
  most_recent = true
  owners      = ["099720109477"]

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-arm64-server-*"]
  }

  filter {
    name   = "architecture"
    values = ["arm64"]
  }
}

# grant the server an EC2 IAM role with SSM access and its scoped S3/SES policy
data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "server" {
  name               = var.name
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

# grant the server only the minimal Session Manager permissions (zero ssm:GetParameter*)
data "aws_iam_policy_document" "session_manager" {
  statement {
    sid = "SessionManagerMessages"
    actions = [
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
  statement {
    sid = "Ec2MessagesHeartbeat"
    actions = [
      "ec2messages:AcknowledgeMessage",
      "ec2messages:DeleteMessage",
      "ec2messages:FailMessage",
      "ec2messages:GetEndpoint",
      "ec2messages:GetMessages",
      "ec2messages:SendReply",
    ]
    resources = ["*"]
  }
  statement {
    sid       = "SystemsManagerRegistration"
    actions   = ["ssm:UpdateInstanceInformation"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "session_manager" {
  name   = "session-manager"
  role   = aws_iam_role.server.id
  policy = data.aws_iam_policy_document.session_manager.json
}

# create an empty per-role Secrets Manager shell populated outside OpenTofu (zero secrets in state)
resource "aws_secretsmanager_secret" "server" {
  name                    = "${var.name}-secrets"
  recovery_window_in_days = var.is_protected ? 30 : 0
  tags                    = { Name = "${var.name}-secrets", Role = var.role }

  lifecycle {
    prevent_destroy = var.is_protected
  }
}

data "aws_iam_policy_document" "secrets" {
  statement {
    sid       = "ReadOwnSecret"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.server.arn]
  }
}

resource "aws_iam_role_policy" "secrets" {
  name   = "secrets"
  role   = aws_iam_role.server.id
  policy = data.aws_iam_policy_document.secrets.json
}

resource "aws_iam_role_policy" "server" {
  name   = "runtime"
  role   = aws_iam_role.server.id
  policy = var.policy
}

resource "aws_iam_instance_profile" "server" {
  name = var.name
  role = aws_iam_role.server.name
}

# keep SQLite databases on a dedicated encrypted gp3 EBS volume that survives instance replacement
resource "aws_ebs_volume" "data" {
  availability_zone = data.aws_subnet.target.availability_zone
  size              = var.data_volume_gb
  type              = "gp3"
  encrypted         = true
  tags              = { Name = "${var.name}-data" }

  lifecycle {
    prevent_destroy = var.is_protected
  }
}

locals {
  data_volume_id = aws_ebs_volume.data.id
}

# run a Graviton ARM64 instance managed through SSM, mounting the EBS volume at /var/lib/destack
resource "aws_instance" "server" {
  ami                                  = data.aws_ami.ubuntu_arm64.id
  instance_type                        = var.instance_type
  subnet_id                            = var.subnet_id
  vpc_security_group_ids               = [var.security_group_id]
  iam_instance_profile                 = aws_iam_instance_profile.server.name
  associate_public_ip_address          = true
  instance_initiated_shutdown_behavior = var.shutdown_after_hours > 0 ? "terminate" : "stop"

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 20
    encrypted   = true
  }

  user_data = <<-EOF
    #!/bin/bash
    # schedule optional dead-man shutdown first so any later setup failure still terminates the trial instance
    if [ "${var.shutdown_after_hours}" -gt 0 ]; then
      shutdown -h "+$((${var.shutdown_after_hours} * 60))" || true
    fi

    set -euo pipefail

    # install sandbox, build, and git runtime tools and allow user namespaces for bwrap alone
    apt-get update -y
    DEBIAN_FRONTEND=noninteractive apt-get install -y bubblewrap socat ripgrep git
    printf 'abi <abi/4.0>,\ninclude <tunables/global>\n\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n' > /etc/apparmor.d/bwrap
    apparmor_parser -r /etc/apparmor.d/bwrap

    # create system user and directories
    id -u destack >/dev/null 2>&1 || useradd --system --home-dir /var/lib/destack --shell /usr/sbin/nologin destack
    mkdir -p /var/lib/destack /etc/destack /opt/destack

    # wait for the specific attached persistent EBS volume by its AWS volume ID
    VOL_ID="${replace(local.data_volume_id, "-", "")}"
    DATA_DEV="/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_$VOL_ID"
    for _ in $(seq 1 60); do
      [ -b "$DATA_DEV" ] && break
      sleep 1
    done
    if [ ! -b "$DATA_DEV" ]; then
      echo "persistent EBS data volume $DATA_DEV did not attach within 60 s" >&2
      exit 1
    fi

    # verify the device is readable before probing; format only when blkid -p exits 2 on a readable disk
    dd if="$DATA_DEV" of=/dev/null bs=512 count=1 status=none
    set +e
    blkid -p "$DATA_DEV" >/dev/null 2>&1
    BLKID_STATUS=$?
    set -e
    if [ "$BLKID_STATUS" -eq 2 ]; then
      mkfs.ext4 -L destack-data "$DATA_DEV"
    elif [ "$BLKID_STATUS" -ne 0 ]; then
      echo "blkid -p failed on $DATA_DEV with status $BLKID_STATUS" >&2
      exit 1
    fi
    UUID=$(blkid -s UUID -o value "$DATA_DEV")
    grep -q "$UUID" /etc/fstab || echo "UUID=$UUID /var/lib/destack ext4 defaults,noatime 0 2" >> /etc/fstab
    mountpoint -q /var/lib/destack || mount /var/lib/destack

    chown -R destack:destack /var/lib/destack /opt/destack
    chown root:destack /etc/destack
    chmod 700 /var/lib/destack
    chmod 750 /etc/destack

    # install the AWS RDS CA bundle into the system trust store for the universe server
    if [ "${var.role}" = "universe" ]; then
      curl -fsSL "https://truststore.pki.rds.amazonaws.com/${data.aws_region.current.region}/${data.aws_region.current.region}-bundle.pem" -o /usr/local/share/ca-certificates/aws-rds.crt
      update-ca-certificates
    fi

    # install the origin pull CA certificate so replaced servers trust only it
    printf '%s' "${base64encode(var.origin_pull_ca_pem)}" | base64 -d > /etc/destack/cloudflare-origin-pull-ca.pem
    chown root:destack /etc/destack/cloudflare-origin-pull-ca.pem
    chmod 644 /etc/destack/cloudflare-origin-pull-ca.pem

    # install the first signed destack binary into /opt/destack (SystemdService owns the unit on deploy)
    curl -fsSL https://download.destack.sh/install.sh | DESTACK_INSTALL_DIRECTORY=/opt/destack sh
  EOF

  tags = {
    Name = var.name
    Role = var.role
  }

  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

# allow SSM deploy only through this single-parameter document (no free shell commands)
resource "aws_ssm_document" "deploy" {
  name            = "${var.name}-deploy"
  document_type   = "Command"
  document_format = "YAML"
  content = yamlencode({
    schemaVersion = "2.2"
    description   = "Deploy the signed Destack binary for one role"
    parameters = {
      role = {
        type          = "String"
        allowedValues = ["machine", "universe"]
        description   = "Destack service role to deploy"
      }
    }
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "deploy"
      inputs = {
        runCommand = ["/opt/destack/current/bin/destack self deploy {{ role }}"]
      }
    }]
  })
}

resource "aws_volume_attachment" "data" {
  device_name = "/dev/sdf"
  volume_id   = local.data_volume_id
  instance_id = aws_instance.server.id
}

# keep a fixed public IPv4 address across instance stops and starts
resource "aws_eip" "server" {
  domain   = "vpc"
  instance = aws_instance.server.id
  tags     = { Name = var.name }
}
