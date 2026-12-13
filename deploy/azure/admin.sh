#!/usr/bin/env bash
# Administration sans SSH (az vm run-command, contrôlé par Azure RBAC).
#   bash deploy/azure/admin.sh user:create --email x@example.com [--name "Nom"] [--plan free|pro]
#   bash deploy/azure/admin.sh user:set-plan --email x@example.com --plan pro
#   bash deploy/azure/admin.sh user:usage --email x@example.com
#   bash deploy/azure/admin.sh update        # déploie la dernière version de la branche
#   bash deploy/azure/admin.sh status        # état des 3 VM et du conteneur
#   bash deploy/azure/admin.sh stop | start  # désalloue / redémarre les VM (économise le crédit)
#   bash deploy/azure/admin.sh destroy       # supprime TOUT le groupe de ressources
set -euo pipefail
STATE_FILE="${STATE_FILE:-$HOME/.profila-deploy.env}"
# shellcheck disable=SC1090
source "$STATE_FILE"
VMS=(vm-edge vm-db vm-app)
COMPOSE="docker compose -f /opt/profila/deploy/docker-compose.prod.yml"

run_app() {
  az vm run-command invoke -g "$RG" -n vm-app --command-id RunShellScript --scripts "$1" \
    --query "value[0].message" -o tsv | sed -n '/\[stdout\]/,/\[stderr\]/p' | sed '1d;$d'
}

quote() { local out=""; for a in "$@"; do out+=" $(printf '%q' "$a")"; done; printf '%s' "$out"; }

cmd="${1:-}"; shift || true
case "$cmd" in
  user:create|user:set-plan|user:usage)
    run_app "cd /opt/profila && $COMPOSE exec -T api npm run -s $cmd --$(quote "$@")" ;;
  update)
    run_app "/usr/local/sbin/profila-update.sh 2>&1 | tail -n 5" ;;
  status)
    az vm list -g "$RG" -d --query "[].{VM:name, etat:powerState, ip_privee:privateIps, ip_publique:publicIps}" -o table
    run_app "cd /opt/profila && $COMPOSE ps --format 'table {{.Name}}\t{{.Status}}'" ;;
  stop)
    for v in "${VMS[@]}"; do az vm deallocate -g "$RG" -n "$v" --no-wait; done
    echo "Désallocation lancée (plus de facturation de calcul ; disques et IP restent facturés)." ;;
  start)
    # Le pare-feu d'abord : les VM privées sortent par lui.
    for v in "${VMS[@]}"; do az vm start -g "$RG" -n "$v"; done ;;
  destroy)
    read -rp "Supprimer définitivement le groupe $RG et toutes ses données ? Tapez $RG pour confirmer : " ok
    [ "$ok" = "$RG" ] && az group delete -n "$RG" --yes --no-wait && rm -f "$STATE_FILE" && echo "Suppression lancée." ;;
  *)
    sed -n '2,10p' "$0"; exit 1 ;;
esac
