#!/usr/bin/env bash
# Prepare a fresh Ubuntu 24.04 server. Run once, as root, from /opt/backup-host.
# Starts nothing: production goes online with switch-on.sh only.
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ca-certificates curl age jq rclone unattended-upgrades

# Docker's own repository: env_file "format: raw" needs Compose 2.30 or later.
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update -q
apt-get install -yq docker-ce docker-ce-cli containerd.io docker-compose-plugin
systemctl enable --now docker

chmod 700 secrets ./*.sh
echo "Ready. Next: fill secrets/ (README, step 3)."
