#!/usr/bin/env bash
# Builds the site and deploys it to Azure App Service, where it has an address of our choosing:
# https://aureka-veriipo.azurewebsites.net. (The Static Web App of scripts/deploy-azure.sh can only
# have the address Azure picked for it.) The same build, the same security headers and the same
# cloud OCR handler are served there by infra/appservice/server.mjs.
#
#   scripts/deploy-appservice.sh             build and deploy
#   scripts/deploy-appservice.sh --no-build  deploy the dist folder as it is
#   scripts/deploy-appservice.sh --relay-only
#                                            deploy only the server, without the site: for the app
#                                            that holds the sites' AI connection (see below)
#   scripts/deploy-appservice.sh --settings  store the cloud OCR settings on the app (once)
#   scripts/deploy-appservice.sh --claude-key FILE
#                                            store the Anthropic API key of the sites' AI connection
#                                            (claudeRelay.mjs) from a file; the key is never printed
#                                            and never on a command line
#
# Needs the Azure CLI signed in to the subscription that holds the app, Node and zip. The app and
# its resource group are named by VERIIPO_APP_NAME and VERIIPO_SWA_GROUP.
#
# The sites' AI connection runs on a second app in India, since Anthropic's API does not serve
# Azure's East Asia region: VERIIPO_APP_NAME=aureka-veriipo-ai (free plan F1, made as below in
# indiasouthcentral, without always-on). It holds the list of the app's prompts, so when the prompts
# or their limits change, deploy it before the other sites.
#
# How it deploys. The package (about 45 MB) goes to the private storage container that
# scripts/deploy-azure.sh uses, in small blocks, so a slow line is not a problem. App Service then
# fetches it itself through a read-only link that expires after an hour, and the package is
# deleted. Nothing secret is printed.
#
# The app was made once with:
#   az appservice plan create -g veriipo-rg -n aureka-veriipo-plan -l eastasia --is-linux --sku B1
#   az webapp create -g veriipo-rg -p aureka-veriipo-plan -n aureka-veriipo --runtime "NODE:24-lts"
#   az webapp update -g veriipo-rg -n aureka-veriipo --https-only true
#   az webapp config set -g veriipo-rg -n aureka-veriipo --always-on true --min-tls-version 1.2 \
#     --ftps-state Disabled --http20-enabled true --startup-file "node server.mjs"
#   az webapp config appsettings set -g veriipo-rg -n aureka-veriipo --settings SCM_DO_BUILD_DURING_DEPLOYMENT=false
# and publishing with a user name and password (FTP and the deployment site) switched off.
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${VERIIPO_APP_NAME:-aureka-veriipo}"
GROUP="${VERIIPO_SWA_GROUP:-veriipo-rg}"
# the CLI's warnings are passed on, but not the one that repeats the package's download link, whose
# signature lets anyone read the package until it expires
az() { command az "$@" 2> >(grep -v -E 'SyntaxWarning|HKEY_LOCAL_MACHINE|Deploying from URL|sig=' >&2); }

if [ "${1:-}" = "--claude-key" ]; then
  KEY_FILE="${2:-}"
  [ -f "$KEY_FILE" ] || { echo "Usage: scripts/deploy-appservice.sh --claude-key <file holding the key>" >&2; exit 1; }
  SETTINGS="$(mktemp)"
  chmod 600 "$SETTINGS"
  trap 'rm -f "$SETTINGS"' EXIT
  node -e 'const fs = require("fs"); const k = fs.readFileSync(process.argv[1], "utf8").trim(); if (!/^sk-ant-[A-Za-z0-9_-]+$/.test(k)) { console.error("The file does not hold an Anthropic API key."); process.exit(1); } fs.writeFileSync(process.argv[2], JSON.stringify([{ name: "ANTHROPIC_API_KEY", value: k, slotSetting: false }]));' "$KEY_FILE" "$SETTINGS"
  az webapp config appsettings set -n "$NAME" -g "$GROUP" --settings "@$SETTINGS" -o none
  echo "The AI connection's key is stored on $NAME (value not shown). The app restarts with it."
  exit 0
fi

if [ "${1:-}" = "--settings" ]; then
  ENV_FILE="${VERIIPO_AZURE_ENV:-$HOME/.veriipo/azure.env}"
  [ -f "$ENV_FILE" ] || { echo "No settings file at $ENV_FILE" >&2; exit 1; }
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  [ -n "${AZURE_DI_ENDPOINT:-}" ] && [ -n "${AZURE_DI_KEY:-}" ] || { echo "AZURE_DI_ENDPOINT and AZURE_DI_KEY must be set in $ENV_FILE" >&2; exit 1; }
  az webapp config appsettings set -n "$NAME" -g "$GROUP" --settings "AZURE_DI_ENDPOINT=$AZURE_DI_ENDPOINT" "AZURE_DI_KEY=$AZURE_DI_KEY" -o none
  echo "Cloud OCR settings stored on $NAME (values not shown)."
  exit 0
fi

RELAY_ONLY=""
[ "${1:-}" = "--relay-only" ] && RELAY_ONLY=1
if [ -z "$RELAY_ONLY" ]; then
  [ "${1:-}" = "--no-build" ] || npm run build
  [ -f dist/index.html ] || { echo "dist/index.html is missing: build first" >&2; exit 1; }
fi

WORK="$(mktemp -d)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BLOB="site-$NAME-$STAMP.zip"
cleanup() {
  rm -rf "$WORK"
  if [ -n "${AZURE_STORAGE_KEY:-}" ]; then
    az storage blob delete -c deploy -n "$BLOB" --only-show-errors -o none 2>/dev/null || true
  fi
}
trap cleanup EXIT

# the package: the server, its settings file and the OCR handler at the top, the site in ./site
PKG="$WORK/pkg"
mkdir -p "$PKG"
if [ -n "$RELAY_ONLY" ]; then
  # no site here: a page that points to it, so the free plan's daily data and CPU are left for the
  # AI connection
  mkdir -p "$PKG/site"
  printf '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>VeriIPO</title></head>\n<body><p>This address holds the VeriIPO sites&#39; connection to Claude. The site is at <a href="https://aureka-veriipo.azurewebsites.net">aureka-veriipo.azurewebsites.net</a>.</p></body></html>\n' > "$PKG/site/index.html"
else
  cp -R dist "$PKG/site"
  rm -f "$PKG/site/staticwebapp.config.json"
fi
cp infra/appservice/server.mjs "$PKG/server.mjs"
cp infra/appservice/claudeRelay.mjs "$PKG/claudeRelay.mjs"
cp infra/appservice/claude-prompts.json "$PKG/claude-prompts.json"
cp infra/azure/staticwebapp.config.json "$PKG/staticwebapp.config.json"
cp api/src/ocrHandler.js "$PKG/ocrHandler.js"
printf '{\n  "name": "veriipo-site",\n  "private": true,\n  "engines": { "node": ">=20" },\n  "scripts": { "start": "node server.mjs" }\n}\n' > "$PKG/package.json"
node infra/appservice/precompress.mjs "$PKG/site"
(cd "$PKG" && zip -qr "$WORK/site.zip" .)
echo "Package: $(du -h "$WORK/site.zip" | cut -f1 | tr -d ' ')"

# the storage account of scripts/deploy-azure.sh (named after the subscription and group)
SUB="$(az account show --query id -o tsv)"
STORAGE="${VERIIPO_DEPLOY_STORAGE:-veriipo$(printf '%s' "$SUB/$GROUP" | shasum | cut -c1-12)}"
az storage account show -n "$STORAGE" -g "$GROUP" -o none || { echo "No deployment storage account in $GROUP: run scripts/deploy-azure.sh once first" >&2; exit 1; }
AZURE_STORAGE_KEY="$(az storage account keys list -n "$STORAGE" -g "$GROUP" --query '[0].value' -o tsv)"
export AZURE_STORAGE_ACCOUNT="$STORAGE" AZURE_STORAGE_KEY
az storage container create -n deploy --public-access off -o none
echo "Uploading the package"
az storage blob upload -c deploy -f "$WORK/site.zip" -n "$BLOB" --overwrite --max-connections 2 --only-show-errors -o none
if date -u -v+1H +%Y-%m-%dT%H:%MZ >/dev/null 2>&1; then EXPIRY="$(date -u -v+1H +%Y-%m-%dT%H:%MZ)"; else EXPIRY="$(date -u -d '+1 hour' +%Y-%m-%dT%H:%MZ)"; fi
URL="$(az storage blob generate-sas -c deploy -n "$BLOB" --permissions r --expiry "$EXPIRY" --https-only --full-uri -o tsv)"
[ -n "$URL" ] || { echo "Could not make the link to the package" >&2; exit 1; }

echo "Deploying to $NAME"
# an app on the free plan (F1) refuses a deployment from a link: the package is then sent to it
if ! az webapp deploy -g "$GROUP" -n "$NAME" --src-url "$URL" --type zip --clean true --restart true -o none; then
  echo "Deploying from the link was refused; sending the package to the app instead"
  az webapp deploy -g "$GROUP" -n "$NAME" --src-path "$WORK/site.zip" --type zip --clean true --restart true -o none
fi

# the site must now serve this build
HOST="$(az webapp show -g "$GROUP" -n "$NAME" --query defaultHostName -o tsv)"
if [ -n "$RELAY_ONLY" ]; then
  for _ in $(seq 1 30); do
    if curl -s -m 60 "https://$HOST/api/claude/status" -H 'Origin: https://aureka-veriipo.azurewebsites.net' | grep -q '"ok":true'; then echo "Deployed to https://$HOST (the AI connection answers)"; exit 0; fi
    sleep 10
  done
  echo "The AI connection at https://$HOST does not answer yet; check the app in the Azure portal." >&2
  exit 1
fi
WANT="$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' dist/index.html | head -1)"
for _ in $(seq 1 30); do
  LIVE="$(curl -s -m 20 "https://$HOST/" | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1 || true)"
  if [ -n "$WANT" ] && [ "$LIVE" = "$WANT" ]; then echo "Deployed to https://$HOST"; exit 0; fi
  sleep 10
done
echo "The site at https://$HOST does not serve this build yet; check the app in the Azure portal." >&2
exit 1
