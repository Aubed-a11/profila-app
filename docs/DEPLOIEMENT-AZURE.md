# Déploiement sécurisé sur Azure (mini-projet 4)

Déploiement de Profila dans le cloud Microsoft Azure avec une architecture hybride à trois machines
virtuelles : les VM portent l'infrastructure (réseau segmenté, pare-feu, base de données), Docker porte
l'application (app web et API). Tout est créé par un seul script, `deploy/azure/deploy.sh`.

## Architecture

```text
                Internet
                    |  443 (HTTPS) / 80 (redirection)
        +-----------v------------+   snet-edge 10.20.0.0/24   NSG nsg-edge
        | VM1 vm-edge            |   seule IP publique
        | pare-feu nftables      |   Nginx TLS (Let's Encrypt), limitation de débit
        | NAT sortant + routeur  |
        +-----------+------------+
                    | 8080 (HTTP privé)
        +-----------v------------+   snet-app 10.20.1.0/24    NSG nsg-app, route 0.0.0.0/0 -> VM1
        | VM2 vm-app             |   pas d'IP publique
        | Docker : conteneur api |   app web + /api/gemini, quotas par utilisateur
        +-----------+------------+
                    | 5432 (PostgreSQL, TLS obligatoire)
        +-----------v------------+   snet-data 10.20.2.0/24   NSG nsg-data, route 0.0.0.0/0 -> VM1
        | VM3 vm-db              |   pas d'IP publique
        | PostgreSQL 16          |
        +------------------------+

   Azure Key Vault (RBAC) <- identités managées de VM2 et VM3 (rôle Key Vault Secrets User)
```

| VM | Taille par défaut | Rôle |
|---|---|---|
| `vm-edge` | Standard_B1s | Pare-feu, passerelle NAT des subnets privés, reverse proxy HTTPS |
| `vm-app` | Standard_B1ms | Serveur Docker (build et exécution du conteneur `api`) |
| `vm-db` | Standard_B1s | PostgreSQL 16 |

## Dimension sécurité

### HTTPS (SSL/TLS)

- Certificat Let's Encrypt pour le nom gratuit `<label>.<région>.cloudapp.azure.com`, renouvelé
  automatiquement (`certbot.timer`). Certificat autosigné provisoire si Let's Encrypt est indisponible.
- TLS 1.2 et 1.3 uniquement, HSTS, redirection systématique de HTTP vers HTTPS.
- Entre VM2 et VM3 : PostgreSQL en `hostssl` uniquement (`sslmode=require`), chiffrement obligatoire.

### Pare-feu (Security Groups et VM pare-feu)

Deux niveaux de filtrage :

1. **NSG Azure par subnet** (pare-feu cloud) :

   | NSG | Entrant autorisé | Reste du VNet |
   |---|---|---|
   | `nsg-edge` | 80 et 443 depuis Internet ; trafic sortant des subnets privés (à router) | refusé |
   | `nsg-app` | 8080 depuis `snet-edge` uniquement | refusé |
   | `nsg-data` | 5432 depuis `snet-app` uniquement | refusé |

   Aucune règle SSH : le port 22 n'est ouvert nulle part.

2. **VM1 pare-feu** (nftables, rôle tenu par pfSense dans le schéma du cours) :
   politique par défaut `drop` en entrée et en transit ; seules les sorties HTTP/HTTPS et NTP des
   subnets privés sont routées (NAT) vers Internet ; limitation des nouvelles connexions ; journalisation
   des paquets refusés. Une table de routage (UDR) force `0.0.0.0/0` des subnets privés vers VM1 :
   VM2 et VM3 n'ont aucun autre chemin vers Internet. VM2 et VM3 ont aussi leur propre pare-feu local.

Nginx limite en plus les requêtes par IP (5/s sur l'API, 30/s sur le site) et la taille des corps (1 Mo).

### IAM et contrôle d'accès

- **Azure RBAC** : l'administration des VM passe par `az vm run-command` (aucun accès SSH),
  donc par les rôles Azure de l'utilisateur ; les membres de l'équipe reçoivent un rôle sur le
  groupe de ressources (voir plus bas).
- **Identités managées** : VM2 et VM3 lisent leurs secrets dans Key Vault avec leur identité système
  et le seul rôle `Key Vault Secrets User`, limité à ce coffre. Aucun secret dans le code, l'image
  Docker, les cloud-init ou les variables de la VM.
- **Key Vault** : `database-url`, `db-app-password` (généré aléatoirement, jamais affiché) et
  `gemini-api-key` (saisie masquée). Autorisations en mode RBAC.
- **PostgreSQL** : rôle applicatif `profila_app` sans privilège superuser, limité à la base `profila`.
- **Application** : comptes utilisateurs avec plan (`free`, `pro`) et quota hebdomadaire de l'IA ;
  sans compte, l'API IA répond `401` (voir [COMPTES-UTILISATEURS.md](COMPTES-UTILISATEURS.md)).
- **Conteneur** : utilisateur non root, système de fichiers en lecture seule, toutes les capacités
  Linux retirées, `no-new-privileges`, port publié uniquement sur l'IP privée.

## Déployer

Prérequis : un abonnement Azure (Azure for Students convient), le dépôt poussé sur GitHub.

1. Ouvrir **Azure Cloud Shell** (Bash) depuis le portail.
2. Récupérer le dépôt et lancer le script :

   ```bash
   git clone -b main https://github.com/Aubed-a11/profila-app.git && cd profila-app
   LOCATION=francecentral bash deploy/azure/deploy.sh
   ```

   Le script demande la clé Gemini (saisie masquée, facultative). Il crée environ 20 ressources
   puis affiche l'URL `https://...cloudapp.azure.com`. Durée : 15 à 25 minutes.
   Les noms générés sont conservés dans `~/.profila-deploy.env` : relancer le script reprend là où
   il s'est arrêté.

3. Créer un compte :

   ```bash
   bash deploy/azure/admin.sh user:create --email vous@example.com --name "Votre nom"
   ```

   Puis, sur le site, dans la console du navigateur :
   `localStorage.setItem('profila.userId', '<id affiché>')`.

## Administrer

| Commande | Effet |
|---|---|
| `bash deploy/azure/admin.sh status` | État des 3 VM et du conteneur |
| `bash deploy/azure/admin.sh update` | Déploie la dernière version de la branche (git, build, migrations) |
| `bash deploy/azure/admin.sh user:usage --email ...` | Usage de la semaine et quota |
| `bash deploy/azure/admin.sh user:set-plan --email ... --plan pro` | Changement de plan |
| `bash deploy/azure/admin.sh stop` / `start` | Désalloue / redémarre les VM |
| `bash deploy/azure/admin.sh destroy` | Supprime tout le groupe de ressources (confirmation demandée) |

Changer la clé Gemini :
`az keyvault secret set --vault-name <coffre> -n gemini-api-key --value "<clé>"` puis `admin.sh update`.

Donner accès à un membre de l'équipe (lecture seule sur le projet) :
`az role assignment create --assignee <email> --role Reader --resource-group rg-profila`.

## Coûts (crédit Azure for Students)

Ordre de grandeur, VM allumées en continu : deux B1s et une B1ms, trois disques de 30 Go, une IP
publique statique et Key Vault, soit environ 35 à 45 USD par mois. Désallouer les VM après chaque
démonstration (`admin.sh stop`) ne laisse que les disques et l'IP (quelques USD par mois) ; `destroy`
supprime tout.

## Vérifications effectuées avant déploiement

- Serveur de production (`server/prodServer.js`) : tests Vitest (fichiers statiques, traversée de
  répertoire, routes SPA, API, corps trop volumineux).
- Image : installation `npm ci --omit=dev` puis migrations, création de compte et service HTTP
  contre un vrai PostgreSQL 16.
- Cloud-init : schémas validés (`cloud-init schema`) ; règles nftables vérifiées (`nft -c`) ;
  configuration Nginx 1.24 vérifiée (`nginx -t`) ; scripts vérifiés (`shellcheck`, `bash -n`).
- Chaîne complète en local : Nginx HTTPS devant le conteneur, redirection, HSTS, `401` sans compte,
  `403` pour une origine étrangère, `429` de la limitation Nginx.

## Version locale gratuite (démonstration sans abonnement cloud)

La même architecture tourne sur un PC avec Docker Desktop, sans aucun compte cloud :

| Conteneur | Rôle (équivalent Azure) | Réseaux |
|---|---|---|
| `edge` | VM1 : point d'entrée HTTPS, limitation de débit, seul port exposé (`127.0.0.1:8443`) | `public`, `dmz` |
| `app` | VM2 : app web + API, aucun port publié, lecture seule, sans capacités Linux | `dmz`, `data` |
| `db` | VM3 : PostgreSQL 16, TLS obligatoire (`hostssl`), rôle sans superuser | `data` (interne, sans Internet) |

Le réseau `data` est interne : la base n'a aucun accès à Internet et n'est joignable que par `app`.
Les mots de passe sont générés aléatoirement au premier lancement dans `deploy/local/.env` (ignoré par Git).

Lancement en une commande, depuis la racine du dépôt :

```powershell
powershell -ExecutionPolicy Bypass -File deploy\local\start.ps1
```

(Linux ou macOS : `bash deploy/local/start.sh`.) Le script construit l'image, démarre les trois
conteneurs, crée le compte `demo@profila.local`, puis ouvre https://localhost:8443 (certificat
autosigné : accepter l'avertissement du navigateur).

Arrêt : `docker compose -f deploy/local/docker-compose.yml down` (données conservées),
ou `down -v` pour tout effacer.
