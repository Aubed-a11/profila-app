#!/usr/bin/env bash
# Déploiement Azure de Profila (mini-projet 4) : architecture hybride à 3 VM.
#
#   VM1 « edge »  : pare-feu (nftables) + passerelle NAT + reverse proxy HTTPS (Nginx, Let's Encrypt)
#                   seule VM avec une IP publique ; ports 80/443 uniquement.
#   VM2 « app »   : serveur Docker, conteneur « api » (app web + API), subnet privé.
#   VM3 « db »    : PostgreSQL 16, TLS obligatoire, subnet privé.
#
# Sécurité : NSG par subnet, routes forcées via VM1 (UDR), aucun SSH ouvert (administration
# par az vm run-command), secrets dans Key Vault (RBAC), identités managées des VM (IAM).
#
# À lancer dans Azure Cloud Shell (Bash), depuis la racine du dépôt :
#   LOCATION=francecentral bash deploy/azure/deploy.sh
# Variables facultatives : RG, LOCATION, PREFIX, REPO_URL, REPO_BRANCH, SIZE_EDGE, SIZE_APP, SIZE_DB.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_FILE="${STATE_FILE:-$HOME/.profila-deploy.env}"
# Valeurs générées au premier lancement (noms uniques), réutilisées ensuite.
# shellcheck disable=SC1090
[ -f "$STATE_FILE" ] && source "$STATE_FILE"

RG="${RG:-rg-profila}"
LOCATION="${LOCATION:-francecentral}"
PREFIX="${PREFIX:-profila}"
SUFFIX="${SUFFIX:-$(openssl rand -hex 3 | cut -c1-5)}"
REPO_URL="${REPO_URL:-https://github.com/Aubed-a11/profila-app.git}"
REPO_BRANCH="${REPO_BRANCH:-main}"
SIZE_EDGE="${SIZE_EDGE:-Standard_B1s}"
SIZE_APP="${SIZE_APP:-Standard_B1ms}"
SIZE_DB="${SIZE_DB:-Standard_B1s}"
IMAGE="${IMAGE:-Canonical:ubuntu-24_04-lts:server:latest}"
ADMIN_USER="${ADMIN_USER:-azureuser}"

VNET_CIDR="10.20.0.0/16"
EDGE_SUBNET="10.20.0.0/24";  EDGE_IP="10.20.0.4"
APP_SUBNET="10.20.1.0/24";   APP_IP="10.20.1.4"
DATA_SUBNET="10.20.2.0/24";  DB_IP="10.20.2.4"

KV_NAME="${KV_NAME:-kv-${PREFIX}-${SUFFIX}}"
DNS_LABEL="${DNS_LABEL:-${PREFIX}-${SUFFIX}}"
FQDN="${DNS_LABEL}.${LOCATION}.cloudapp.azure.com"
VNET="vnet-${PREFIX}"
TAGS="projet=mini-projet-4 application=profila"

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

save_state() {
  umask 077
  cat >"$STATE_FILE" <<EOF
RG=$RG
LOCATION=$LOCATION
PREFIX=$PREFIX
SUFFIX=$SUFFIX
KV_NAME=$KV_NAME
DNS_LABEL=$DNS_LABEL
REPO_URL=$REPO_URL
REPO_BRANCH=$REPO_BRANCH
EOF
}

# Remplace les @@VARIABLES@@ d'un modèle cloud-init.
render() {
  sed -e "s|@@FQDN@@|$FQDN|g" \
      -e "s|@@KV_NAME@@|$KV_NAME|g" \
      -e "s|@@VNET_CIDR@@|$VNET_CIDR|g" \
      -e "s|@@EDGE_SUBNET@@|$EDGE_SUBNET|g" \
      -e "s|@@APP_SUBNET@@|$APP_SUBNET|g" \
      -e "s|@@DATA_SUBNET@@|$DATA_SUBNET|g" \
      -e "s|@@APP_IP@@|$APP_IP|g" \
      -e "s|@@DB_IP@@|$DB_IP|g" \
      -e "s|@@REPO_URL@@|$REPO_URL|g" \
      -e "s|@@REPO_BRANCH@@|$REPO_BRANCH|g" \
      "$1"
}

vm_exists() { az vm show -g "$RG" -n "$1" --query id -o tsv >/dev/null 2>&1; }

wait_cloud_init() {
  log "Attente de la fin de cloud-init sur $1"
  az vm run-command invoke -g "$RG" -n "$1" --command-id RunShellScript \
    --scripts "cloud-init status --wait >/dev/null; cloud-init status --long | head -5; tail -n 3 /var/log/cloud-init-output.log" \
    --query "value[0].message" -o tsv
}

if [ "${1:-}" = "--render-only" ]; then
  # Test local : écrit les cloud-init rendus dans $2 sans rien créer sur Azure.
  out="${2:-./rendered}"; mkdir -p "$out"
  for f in edge app db; do render "$HERE/cloud-init-$f.yaml" >"$out/cloud-init-$f.yaml"; done
  echo "Rendu dans $out"
  exit 0
fi

command -v az >/dev/null || { echo "az introuvable : lancez ce script dans Azure Cloud Shell."; exit 1; }
SUB_ID=$(az account show --query id -o tsv)
ME_ID=$(az ad signed-in-user show --query id -o tsv)
save_state

log "Groupe de ressources $RG ($LOCATION)"
# shellcheck disable=SC2086
az group create -n "$RG" -l "$LOCATION" --tags $TAGS -o none

log "Réseau : VNet $VNET_CIDR et 3 subnets"
az network vnet create -g "$RG" -n "$VNET" --address-prefixes "$VNET_CIDR" -o none

log "NSG (pare-feu cloud) par subnet"
az network nsg create -g "$RG" -n nsg-edge -o none
az network nsg rule create -g "$RG" --nsg-name nsg-edge -n allow-https --priority 100 \
  --direction Inbound --access Allow --protocol Tcp --source-address-prefixes Internet \
  --destination-port-ranges 443 80 -o none
az network nsg rule create -g "$RG" --nsg-name nsg-edge -n allow-private-egress --priority 110 \
  --direction Inbound --access Allow --protocol '*' \
  --source-address-prefixes "$APP_SUBNET" "$DATA_SUBNET" --destination-port-ranges '*' -o none
az network nsg rule create -g "$RG" --nsg-name nsg-edge -n deny-vnet --priority 4000 \
  --direction Inbound --access Deny --protocol '*' --source-address-prefixes VirtualNetwork \
  --destination-port-ranges '*' -o none

az network nsg create -g "$RG" -n nsg-app -o none
az network nsg rule create -g "$RG" --nsg-name nsg-app -n allow-edge-8080 --priority 100 \
  --direction Inbound --access Allow --protocol Tcp --source-address-prefixes "$EDGE_SUBNET" \
  --destination-port-ranges 8080 -o none
az network nsg rule create -g "$RG" --nsg-name nsg-app -n deny-vnet --priority 4000 \
  --direction Inbound --access Deny --protocol '*' --source-address-prefixes VirtualNetwork \
  --destination-port-ranges '*' -o none

az network nsg create -g "$RG" -n nsg-data -o none
az network nsg rule create -g "$RG" --nsg-name nsg-data -n allow-app-5432 --priority 100 \
  --direction Inbound --access Allow --protocol Tcp --source-address-prefixes "$APP_SUBNET" \
  --destination-port-ranges 5432 -o none
az network nsg rule create -g "$RG" --nsg-name nsg-data -n deny-vnet --priority 4000 \
  --direction Inbound --access Deny --protocol '*' --source-address-prefixes VirtualNetwork \
  --destination-port-ranges '*' -o none

log "Table de routage : tout le trafic sortant des subnets privés passe par le pare-feu ($EDGE_IP)"
az network route-table create -g "$RG" -n rt-private --disable-bgp-route-propagation true -o none
az network route-table route create -g "$RG" --route-table-name rt-private -n default-via-firewall \
  --address-prefix 0.0.0.0/0 --next-hop-type VirtualAppliance --next-hop-ip-address "$EDGE_IP" -o none

az network vnet subnet create -g "$RG" --vnet-name "$VNET" -n snet-edge \
  --address-prefixes "$EDGE_SUBNET" --network-security-group nsg-edge -o none
az network vnet subnet create -g "$RG" --vnet-name "$VNET" -n snet-app \
  --address-prefixes "$APP_SUBNET" --network-security-group nsg-app --route-table rt-private -o none
az network vnet subnet create -g "$RG" --vnet-name "$VNET" -n snet-data \
  --address-prefixes "$DATA_SUBNET" --network-security-group nsg-data --route-table rt-private -o none

log "Key Vault $KV_NAME (autorisations RBAC)"
if ! az keyvault show -n "$KV_NAME" -g "$RG" -o none 2>/dev/null; then
  az keyvault create -n "$KV_NAME" -g "$RG" -l "$LOCATION" --enable-rbac-authorization true \
    --retention-days 7 -o none
fi
KV_ID=$(az keyvault show -n "$KV_NAME" -g "$RG" --query id -o tsv)
az role assignment create --assignee-object-id "$ME_ID" --assignee-principal-type User \
  --role "Key Vault Secrets Officer" --scope "$KV_ID" -o none 2>/dev/null || true

kv_set() { # kv_set <nom> (valeur lue sur l'entrée standard, jamais en argument visible)
  local value; value="$(cat)"
  for _ in $(seq 1 18); do
    if az keyvault secret set --vault-name "$KV_NAME" -n "$1" --value "$value" -o none 2>/dev/null; then return 0; fi
    sleep 10 # propagation de l'attribution de rôle
  done
  echo "Impossible d'écrire le secret $1 dans Key Vault." >&2; return 1
}

if ! az keyvault secret show --vault-name "$KV_NAME" -n db-app-password -o none 2>/dev/null; then
  log "Génération du mot de passe PostgreSQL (jamais affiché)"
  DB_PW=$(openssl rand -hex 24)
  printf '%s' "$DB_PW" | kv_set db-app-password
  printf '%s' "postgres://profila_app:${DB_PW}@${DB_IP}:5432/profila?sslmode=require" | kv_set database-url
  unset DB_PW
fi

if ! az keyvault secret show --vault-name "$KV_NAME" -n gemini-api-key -o none 2>/dev/null; then
  log "Clé Gemini (facultative, saisie masquée ; Entrée pour passer)"
  read -rsp "GEMINI_API_KEY : " GEMINI_KEY; echo
  if [ -n "$GEMINI_KEY" ]; then printf '%s' "$GEMINI_KEY" | kv_set gemini-api-key; fi
  unset GEMINI_KEY
fi

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
for f in edge app db; do render "$HERE/cloud-init-$f.yaml" >"$TMP/cloud-init-$f.yaml"; done

log "VM1 pare-feu / HTTPS (IP publique, nom $FQDN)"
if ! vm_exists vm-edge; then
  az network public-ip create -g "$RG" -n pip-edge --sku Standard --allocation-method Static \
    --dns-name "$DNS_LABEL" -o none
  az network nic create -g "$RG" -n nic-edge --vnet-name "$VNET" --subnet snet-edge \
    --private-ip-address "$EDGE_IP" --public-ip-address pip-edge --ip-forwarding true -o none
  az vm create -g "$RG" -n vm-edge --image "$IMAGE" --size "$SIZE_EDGE" --nics nic-edge \
    --admin-username "$ADMIN_USER" --generate-ssh-keys --custom-data "$TMP/cloud-init-edge.yaml" \
    --os-disk-size-gb 30 --storage-sku Standard_LRS --tags $TAGS -o none
fi
# Les VM privées sortent par VM1 : on attend qu'elle route avant de créer les autres.
wait_cloud_init vm-edge

log "VM3 base de données et VM2 serveur Docker (sans IP publique)"
if ! vm_exists vm-db; then
  az vm create -g "$RG" -n vm-db --image "$IMAGE" --size "$SIZE_DB" --vnet-name "$VNET" \
    --subnet snet-data --private-ip-address "$DB_IP" --public-ip-address "" --nsg "" \
    --admin-username "$ADMIN_USER" --generate-ssh-keys --custom-data "$TMP/cloud-init-db.yaml" \
    --assign-identity '[system]' --role "Key Vault Secrets User" --scope "$KV_ID" \
    --os-disk-size-gb 30 --storage-sku Standard_LRS --tags $TAGS -o none
fi
wait_cloud_init vm-db

if ! vm_exists vm-app; then
  az vm create -g "$RG" -n vm-app --image "$IMAGE" --size "$SIZE_APP" --vnet-name "$VNET" \
    --subnet snet-app --private-ip-address "$APP_IP" --public-ip-address "" --nsg "" \
    --admin-username "$ADMIN_USER" --generate-ssh-keys --custom-data "$TMP/cloud-init-app.yaml" \
    --assign-identity '[system]' --role "Key Vault Secrets User" --scope "$KV_ID" \
    --os-disk-size-gb 30 --storage-sku Standard_LRS --tags $TAGS -o none
fi
wait_cloud_init vm-app

log "Vérification"
for _ in $(seq 1 20); do
  if curl -sfk "https://$FQDN/healthz" >/dev/null; then break; fi
  sleep 15
done
echo "Santé  : $(curl -sk "https://$FQDN/healthz" || echo 'pas encore joignable')"
echo "Certif : $(echo | openssl s_client -connect "$FQDN:443" -servername "$FQDN" 2>/dev/null | openssl x509 -noout -issuer 2>/dev/null || echo '?')"
echo
echo "Site     : https://$FQDN"
echo "Abonnement $SUB_ID, groupe $RG, coffre $KV_NAME"
echo "Créer un compte :"
echo "  bash deploy/azure/admin.sh user:create --email vous@example.com --name \"Votre nom\""
