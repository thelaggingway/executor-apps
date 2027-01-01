#!/usr/bin/env bash
# Reproducibly build and save the zero-secret `bloodrunnerv3` InstaBox golden snapshot.
#
# Usage:
#   ./apps/bloodrunner/snapshot/build-snapshot.sh
#
# Optional environment overrides:
#   SNAPSHOT_NAME=bloodrunnerv3
#   INSTABOX_BIN=instabox
#   BLOOD_BROWSER_VERSION=v0.1.14
#   BLOODWRIGHT_COMMIT=v0.7.1
#   VCPUS=2
#   MEM_MIB=4096

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
RUNNER_FILE="${APP_DIR}/runner/blood-plan-runner.mjs"

SNAPSHOT_NAME="${SNAPSHOT_NAME:-bloodrunnerv3}"
INSTABOX_BIN="${INSTABOX_BIN:-instabox}"
BLOOD_BROWSER_VERSION="${BLOOD_BROWSER_VERSION:-v0.1.14}"
BLOODWRIGHT_COMMIT="${BLOODWRIGHT_COMMIT:-v0.7.1}"
VCPUS="${VCPUS:-2}"
MEM_MIB="${MEM_MIB:-4096}"
BUILDER_NAME="bloodrunner-build-$(date -u +%Y%m%d%H%M%S)"

if [[ ! -f "${RUNNER_FILE}" ]]; then
  echo "ERROR: Expected runner file at ${RUNNER_FILE}" >&2
  exit 1
fi

if ! command -v "${INSTABOX_BIN}" >/dev/null 2>&1; then
  echo "ERROR: InstaBox CLI '${INSTABOX_BIN}' not found in PATH." >&2
  exit 1
fi

cleanup() {
  echo "==> Cleaning up builder VM '${BUILDER_NAME}'..."
  "${INSTABOX_BIN}" rm --yes "${BUILDER_NAME}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "==> Creating zero-secret builder VM '${BUILDER_NAME}' (${VCPUS} vCPU / ${MEM_MIB} MiB, minimal template)..."
"${INSTABOX_BIN}" create \
  --name "${BUILDER_NAME}" \
  --template minimal \
  --vcpus "${VCPUS}" \
  --mem-mib "${MEM_MIB}" \
  --no-vault \
  --secrets none \
  --delete-after 30m

echo "==> Installing system dependencies, blood-browser (${BLOOD_BROWSER_VERSION}), bloodwright (${BLOODWRIGHT_COMMIT}), and Playwright Chromium..."
"${INSTABOX_BIN}" exec "${BUILDER_NAME}" --stdin --timeout 600 --stream -- bash -s "${BLOOD_BROWSER_VERSION}" "${BLOODWRIGHT_COMMIT}" <<'REMOTE_SETUP'
set -euo pipefail

BLOOD_BROWSER_VERSION="$1"
BLOODWRIGHT_COMMIT="$2"

export DEBIAN_FRONTEND=noninteractive

sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \
  ca-certificates curl git gzip poppler-utils python3 python3-pip python3-venv

# 1. Install blood-browser with SHA-256 verification
ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) ASSET="blood-browser-linux-x64.gz" ;;
  aarch64|arm64) ASSET="blood-browser-linux-arm64.gz" ;;
  *) echo "Unsupported arch: ${ARCH}" >&2; exit 1 ;;
esac

BASE_URL="https://github.com/context-dot-dev/blood-browser/releases/download/${BLOOD_BROWSER_VERSION}"
TMP_BB="$(mktemp -d)"
curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_BB}/${ASSET}"
curl -fsSL "${BASE_URL}/SHA256SUMS" -o "${TMP_BB}/SHA256SUMS"
(cd "${TMP_BB}" && grep "  ${ASSET}\$" SHA256SUMS | sha256sum -c -)
gzip -dc "${TMP_BB}/${ASSET}" | sudo tee /usr/local/bin/blood-browser >/dev/null
sudo chmod 0755 /usr/local/bin/blood-browser
rm -rf "${TMP_BB}"

# 2. Prepare /opt/blood-runner
sudo mkdir -p /opt/blood-runner/src /opt/blood-runner/runner /opt/blood-runner/pw-browsers /opt/blood-runner/venv
sudo chown -R "$(id -u):$(id -g)" /opt/blood-runner

# 3. Clone & build bloodwright (Node + Python) at pinned commit
git clone --quiet https://github.com/raihankhan-rk/bloodwright.git /opt/blood-runner/src/bloodwright
git -C /opt/blood-runner/src/bloodwright checkout --quiet "${BLOODWRIGHT_COMMIT}"

cd /opt/blood-runner/src/bloodwright/packages/bloodwright
npm install --no-audit --no-fund
chmod +x /opt/blood-runner/src/bloodwright/packages/bloodwright/cli.js
sudo ln -sfn /opt/blood-runner/src/bloodwright/packages/bloodwright/cli.js /usr/local/bin/bloodwright

python3 -m venv /opt/blood-runner/venv
/opt/blood-runner/venv/bin/pip install --quiet --upgrade pip
/opt/blood-runner/venv/bin/pip install --quiet "/opt/blood-runner/src/bloodwright/python[playwright]"

# 4. Install Playwright Chromium + OS deps and symlink to /usr/local/bin
export PLAYWRIGHT_BROWSERS_PATH=/opt/blood-runner/pw-browsers
/opt/blood-runner/venv/bin/playwright install chromium
sudo env PLAYWRIGHT_BROWSERS_PATH=/opt/blood-runner/pw-browsers \
  /opt/blood-runner/venv/bin/playwright install-deps chromium

CHROME_BIN="$(find /opt/blood-runner/pw-browsers -type f \( -name chrome -o -name headless_shell \) | grep '/chrome$' | head -n 1)"
if [[ -z "${CHROME_BIN}" ]]; then
  echo "ERROR: Could not locate Playwright Chromium binary under /opt/blood-runner/pw-browsers" >&2
  exit 1
fi
sudo ln -sfn "${CHROME_BIN}" /usr/local/bin/chromium
sudo ln -sfn "${CHROME_BIN}" /usr/local/bin/google-chrome

# 5. Wire runner package.json (bloodwright-core local link + playwright peer) & profile env
cat > /opt/blood-runner/runner/package.json <<'PKG'
{
  "name": "blood-plan-runner",
  "private": true,
  "type": "module",
  "dependencies": {
    "bloodwright-core": "file:/opt/blood-runner/src/bloodwright/packages/bloodwright",
    "playwright": "^1.66.1"
  }
}
PKG
cd /opt/blood-runner/runner
npm install --omit=dev --no-audit --no-fund

sudo tee /etc/profile.d/blood-runner.sh >/dev/null <<'PROFILE'
export PLAYWRIGHT_BROWSERS_PATH=/opt/blood-runner/pw-browsers
export NODE_PATH=/opt/blood-runner/src/bloodwright/packages/bloodwright/node_modules:/opt/blood-runner/src/bloodwright/packages
export PATH=/opt/blood-runner/venv/bin:/usr/local/bin:$PATH
PROFILE
sudo chmod 0644 /etc/profile.d/blood-runner.sh

# Clean apt caches to keep snapshot lean
sudo apt-get clean
sudo rm -rf /var/lib/apt/lists/*
REMOTE_SETUP

echo "==> Uploading version-controlled blood-plan-runner.mjs into /opt/blood-runner/runner/..."
"${INSTABOX_BIN}" exec "${BUILDER_NAME}" --stdin -- bash -lc \
  'cat > /opt/blood-runner/runner/blood-plan-runner.mjs && chmod 0755 /opt/blood-runner/runner/blood-plan-runner.mjs && sudo ln -sfn /opt/blood-runner/runner/blood-plan-runner.mjs /usr/local/bin/blood-plan-runner' \
  < "${RUNNER_FILE}"

echo "==> Running in-VM smoke checks..."
"${INSTABOX_BIN}" exec "${BUILDER_NAME}" --timeout 180 -- bash -lc '
set -euo pipefail
source /etc/profile.d/blood-runner.sh
blood-browser --version
bloodwright --help | head -n 1
chromium --version
pdftotext -v 2>&1 | head -n 1
/opt/blood-runner/venv/bin/python -c "import bloodwright; print(\"python bloodwright OK\")"
blood-plan-runner version
blood-plan-runner html2doc <<JSON
{"format":"pdf","outDir":"/tmp/br-selftest","items":[{"name":"ok","html":"<h1>Bloodrunner OK</h1>"}]}
JSON
test -s /tmp/br-selftest/000_ok.pdf
rm -rf /tmp/br-selftest
echo "ALL_SMOKE_CHECKS_PASSED"
'

DESCRIPTION="Bloodrunner v2.1.0: blood-browser ${BLOOD_BROWSER_VERSION} + bloodwright (${BLOODWRIGHT_COMMIT}, Node/Python) + Playwright Chromium + poppler pdftotext + blood-plan-runner v2.1.0 (${VCPUS}vCPU/${MEM_MIB}MiB zero secrets)"

echo "==> Saving snapshot '${SNAPSHOT_NAME}'..."
"${INSTABOX_BIN}" snapshot save "${BUILDER_NAME}" \
  --name "${SNAPSHOT_NAME}" \
  --description "${DESCRIPTION}"

echo "==> Snapshot '${SNAPSHOT_NAME}' is ready! Builder VM will be deleted automatically."
