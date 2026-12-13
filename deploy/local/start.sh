#!/usr/bin/env bash
# Lance l'architecture locale du mini-projet 4 (Linux, macOS) : bash deploy/local/start.sh
set -euo pipefail
cd "$(dirname "$0")"
command -v docker >/dev/null || { echo "Docker introuvable."; exit 1; }

if [ ! -f .env ]; then
  echo "Premier lancement : génération des mots de passe (jamais affichés)."
  read -rsp "Clé GEMINI_API_KEY (facultative, Entrée pour passer) : " GEMINI; echo
  umask 077
  {
    echo "DB_ADMIN_PASSWORD=$(openssl rand -hex 24)"
    echo "DB_APP_PASSWORD=$(openssl rand -hex 24)"
    echo "GEMINI_API_KEY=${GEMINI}"
  } > .env
  unset GEMINI
fi

docker compose up -d --build
echo "Attente du site https://localhost:8443 ..."
for _ in $(seq 1 60); do
  curl -sfk https://localhost:8443/healthz >/dev/null && break
  sleep 3
done
curl -sfk https://localhost:8443/healthz >/dev/null || { echo "Pas de réponse : docker compose logs app"; exit 1; }

echo "Compte de démonstration :"
docker compose exec -T app node server/db/scripts/createUser.js --email demo@profila.local --name "Compte demo" --plan free || true
echo
echo "Site : https://localhost:8443 (certificat autosigné)"
echo "Assistant IA : dans la console du navigateur, localStorage.setItem('profila.userId', '<id ci-dessus>')"
echo "Arrêter : docker compose -f deploy/local/docker-compose.yml down"
