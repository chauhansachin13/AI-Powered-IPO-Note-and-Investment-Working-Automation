#!/usr/bin/env bash
# Builds the site and deploys it, with its one server function (api/: cloud OCR), to Azure Static
# Web Apps on the Free plan.
#
#   scripts/deploy-azure.sh             build and deploy
#   scripts/deploy-azure.sh --no-build  deploy the dist folder as it is
#   scripts/deploy-azure.sh --settings  store the cloud OCR settings on the app (once)
#
# Needs the Azure CLI signed in to the subscription that holds the Static Web App, Node and zip.
# The app and its resource group are named by VERIIPO_SWA_NAME and VERIIPO_SWA_GROUP.
#
# How it deploys. The site with its reference case is a 45 MB package. Azure's own upload client
# (swa deploy) sends it in one request and gives up after about 100 seconds, which a home
# connection does not always make; it then starts again until its five-minute upload link expires.
# (The zipdeploy operation of Microsoft.Web/staticSites, which would fetch the package from a
# link, answers 405 on this plan.) So the upload is done from inside Azure:
#   1. the two packages (site and function) go to a private storage container, which takes an
#      upload in small blocks, so a slow line is not a problem;
#   2. a one-off container in the same resource group fetches them through read-only links that
#      expire after an hour, and runs swa deploy from there, next to the service;
#   3. the container and the packages are deleted.
# The deployment token and the links are passed to the container as secure values; nothing secret
# is printed. A run costs a fraction of a cent (about two minutes of one small container).
#
# The function reads the address and key of the Document Intelligence resource from the app's
# settings (AZURE_DI_ENDPOINT, AZURE_DI_KEY). --settings copies them there from ~/.veriipo/azure.env
# (a private file outside the repository).
set -euo pipefail
cd "$(dirname "$0")/.."

NAME="${VERIIPO_SWA_NAME:-veriipo}"
GROUP="${VERIIPO_SWA_GROUP:-veriipo-rg}"
SWA_CLI="@azure/static-web-apps-cli@2.1.0"
IMAGE="mcr.microsoft.com/devcontainers/javascript-node:20-bookworm"
az() { command az "$@" 2> >(grep -v -E 'SyntaxWarning|HKEY_LOCAL_MACHINE' >&2); }

if [ "${1:-}" = "--settings" ]; then
  ENV_FILE="${VERIIPO_AZURE_ENV:-$HOME/.veriipo/azure.env}"
  [ -f "$ENV_FILE" ] || { echo "No settings file at $ENV_FILE" >&2; exit 1; }
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  [ -n "${AZURE_DI_ENDPOINT:-}" ] && [ -n "${AZURE_DI_KEY:-}" ] || { echo "AZURE_DI_ENDPOINT and AZURE_DI_KEY must be set in $ENV_FILE" >&2; exit 1; }
  az staticwebapp appsettings set -n "$NAME" -g "$GROUP" --setting-names "AZURE_DI_ENDPOINT=$AZURE_DI_ENDPOINT" "AZURE_DI_KEY=$AZURE_DI_KEY" -o none
  echo "Cloud OCR settings stored on $NAME (values not shown)."
  exit 0
fi

[ "${1:-}" = "--no-build" ] || npm run build
[ -f dist/index.html ] || { echo "dist/index.html is missing: build first" >&2; exit 1; }
cp infra/azure/staticwebapp.config.json dist/staticwebapp.config.json
(cd api && npm install --omit=dev --no-audit --no-fund --silent)

WORK="$(mktemp -d)"
CG=""
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
cleanup() {
  rm -rf "$WORK"
  [ -z "$CG" ] || az container delete -g "$GROUP" -n "$CG" --yes -o none 2>/dev/null || true
  if [ -n "${AZURE_STORAGE_KEY:-}" ]; then
    az storage blob delete -c deploy -n "app-$STAMP.zip" --only-show-errors -o none 2>/dev/null || true
    az storage blob delete -c deploy -n "api-$STAMP.zip" --only-show-errors -o none 2>/dev/null || true
  fi
}
trap cleanup EXIT

(cd dist && zip -qr "$WORK/app.zip" .)
(cd api && zip -qr "$WORK/api.zip" . -x '.funcignore' -x 'local.settings.json')
echo "Packages: site $(du -h "$WORK/app.zip" | cut -f1 | tr -d ' '), function $(du -h "$WORK/api.zip" | cut -f1 | tr -d ' ')"

# 1. the packages go to a private container; the storage account is named after the subscription
#    and group, so the next run finds it again
SUB="$(az account show --query id -o tsv)"
LOCATION="$(az staticwebapp show -n "$NAME" -g "$GROUP" --query location -o tsv | tr -d ' ' | tr '[:upper:]' '[:lower:]')"
STORAGE="${VERIIPO_DEPLOY_STORAGE:-veriipo$(printf '%s' "$SUB/$GROUP" | shasum | cut -c1-12)}"
if ! az storage account show -n "$STORAGE" -g "$GROUP" -o none 2>/dev/null; then
  echo "Creating the storage account for deployment packages"
  az storage account create -n "$STORAGE" -g "$GROUP" -l "$LOCATION" --sku Standard_LRS --kind StorageV2 --min-tls-version TLS1_2 --allow-blob-public-access false --tags project=veriipo purpose=deploy-packages -o none
fi
AZURE_STORAGE_KEY="$(az storage account keys list -n "$STORAGE" -g "$GROUP" --query '[0].value' -o tsv)"
export AZURE_STORAGE_ACCOUNT="$STORAGE" AZURE_STORAGE_KEY
az storage container create -n deploy --public-access off -o none
echo "Uploading the packages"
az storage blob upload -c deploy -f "$WORK/app.zip" -n "app-$STAMP.zip" --overwrite --max-connections 2 --only-show-errors -o none
az storage blob upload -c deploy -f "$WORK/api.zip" -n "api-$STAMP.zip" --overwrite --only-show-errors -o none
if date -u -v+1H +%Y-%m-%dT%H:%MZ >/dev/null 2>&1; then EXPIRY="$(date -u -v+1H +%Y-%m-%dT%H:%MZ)"; else EXPIRY="$(date -u -d '+1 hour' +%Y-%m-%dT%H:%MZ)"; fi
APP_URL="$(az storage blob generate-sas -c deploy -n "app-$STAMP.zip" --permissions r --expiry "$EXPIRY" --https-only --full-uri -o tsv)"
API_URL="$(az storage blob generate-sas -c deploy -n "api-$STAMP.zip" --permissions r --expiry "$EXPIRY" --https-only --full-uri -o tsv)"
TOKEN="$(az staticwebapp secrets list -n "$NAME" -g "$GROUP" --query properties.apiKey -o tsv)"
[ -n "$APP_URL" ] && [ -n "$API_URL" ] && [ -n "$TOKEN" ] || { echo "Could not prepare the links or the deployment token" >&2; exit 1; }

# 2. a one-off container fetches the packages and runs the upload client from inside Azure
RUN='set -e; cd /tmp; curl -sSf -o app.zip "$APP_URL"; curl -sSf -o api.zip "$API_URL"; mkdir -p site/app site/api; unzip -q app.zip -d site/app; unzip -q api.zip -d site/api; cd site; npx --yes '"$SWA_CLI"' deploy ./app --api-location ./api --api-language node --api-version 20 --env production'
CG="veriipo-deploy-$(date -u +%H%M%S)"
echo "Deploying from a one-off container ($CG)"
az container create -g "$GROUP" -n "$CG" --image "$IMAGE" --os-type Linux --cpu 1 --memory 2 --restart-policy Never \
  --environment-variables DEPLOY_SCRIPT="$RUN" \
  --secure-environment-variables SWA_CLI_DEPLOYMENT_TOKEN="$TOKEN" APP_URL="$APP_URL" API_URL="$API_URL" \
  --command-line "bash -c 'eval \"\$DEPLOY_SCRIPT\"'" -o none
STATE=""; CODE=""
for _ in $(seq 1 90); do
  sleep 10
  STATE="$(az container show -g "$GROUP" -n "$CG" --query "containers[0].instanceView.currentState.state" -o tsv 2>/dev/null || true)"
  CODE="$(az container show -g "$GROUP" -n "$CG" --query "containers[0].instanceView.currentState.exitCode" -o tsv 2>/dev/null || true)"
  [ "$STATE" != "Terminated" ] || break
done
az container logs -g "$GROUP" -n "$CG" 2>/dev/null | sed $'s/\x1b\\[[0-9;]*m//g' | grep -v -E 'sig=|^$' | tail -8 || true
[ "$STATE" = "Terminated" ] && [ "$CODE" = "0" ] || { echo "The deploy container ended in state ${STATE:-unknown}, exit ${CODE:-none}" >&2; exit 1; }

# 3. the site must now serve this build (the container and the packages are removed on exit)
HOST="$(az staticwebapp show -n "$NAME" -g "$GROUP" --query defaultHostname -o tsv)"
WANT="$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' dist/index.html | head -1)"
for _ in $(seq 1 30); do
  LIVE="$(curl -s -m 20 "https://$HOST/" | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1 || true)"
  if [ -n "$WANT" ] && [ "$LIVE" = "$WANT" ]; then echo "Deployed to https://$HOST"; exit 0; fi
  sleep 10
done
echo "The site at https://$HOST does not serve this build yet; check the deployment in the Azure portal." >&2
exit 1
