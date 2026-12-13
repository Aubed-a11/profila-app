# Base de données PostgreSQL

Profila peut, de façon **facultative**, enregistrer ses utilisateurs, leurs préférences et leur
consommation de l'assistant IA dans une base PostgreSQL, et limiter cette consommation par semaine.

**Sans `DATABASE_URL`, rien ne change** : même build, mêmes tests, même déploiement Vercel. Le module
de quotas et la bibliothèque `pg` ne sont même pas chargés, et seule la limite par adresse IP existante
s'applique.

## Sommaire

- [Schéma](#schéma)
- [Fonctionnement des quotas](#fonctionnement-des-quotas)
- [Développement local](#développement-local)
- [Migrations](#migrations)
- [Tests](#tests)
- [Déploiement Azure](#déploiement-azure)
- [Règles de sécurité](#règles-de-sécurité)

## Schéma

Migrations : `server/db/migrations/001_init.sql` puis `002_plans.sql`.

### `users`

| Colonne | Type | Contraintes |
|---|---|---|
| `id` | `UUID` | clé primaire, `DEFAULT gen_random_uuid()` |
| `email` | `TEXT` | `UNIQUE NOT NULL` (stocké en minuscules) |
| `display_name` | `TEXT` | |
| `plan` | `TEXT` | `NOT NULL DEFAULT 'free'`, clé étrangère vers `plans(code)` |
| `created_at` | `TIMESTAMPTZ` | `DEFAULT now()` |

### `user_preferences`

| Colonne | Type | Contraintes |
|---|---|---|
| `user_id` | `UUID` | clé primaire, `REFERENCES users(id) ON DELETE CASCADE` |
| `template` | `TEXT` | |
| `font` | `TEXT` | |
| `color` | `TEXT` | |
| `language` | `TEXT` | `DEFAULT 'fr'` |
| `ai_model` | `TEXT` | |
| `updated_at` | `TIMESTAMPTZ` | `DEFAULT now()` |

### `token_usage`

| Colonne | Type | Contraintes |
|---|---|---|
| `id` | `BIGSERIAL` | clé primaire |
| `user_id` | `UUID` | `REFERENCES users(id) ON DELETE CASCADE` |
| `feature` | `TEXT` | `NOT NULL` : `import_pdf`, `assistant`, `job_coach`, `optimize` ou `other` |
| `model` | `TEXT` | `NOT NULL` (ex. `gemini-3.5-flash-lite`) |
| `prompt_tokens` | `INT` | `NOT NULL DEFAULT 0` (`usageMetadata.promptTokenCount`) |
| `output_tokens` | `INT` | `NOT NULL DEFAULT 0` (`usageMetadata.candidatesTokenCount`) |
| `created_at` | `TIMESTAMPTZ` | `DEFAULT now()` |

Index : `token_usage (user_id, created_at)`.

### `plans`

| `code` | `weekly_token_quota` | `weekly_request_quota` |
|---|---|---|
| `free` | 50 000 | 30 |
| `pro` | 500 000 | 300 |

### `schema_migrations`

Une ligne par migration appliquée (`version`, `applied_at`).

## Fonctionnement des quotas

Quand `DATABASE_URL` est définie, chaque appel à `/api/gemini` suit ces étapes
(`server/geminiProxy.js` et `server/db/usageGuard.js`) :

1. Les contrôles existants s'appliquent d'abord (méthode, origine, taille, limite par IP).
2. L'utilisateur est identifié par l'en-tête `x-profila-user` (UUID). Absent, invalide ou inconnu :
   réponse `401`, Gemini n'est pas appelé.
3. Le quota du plan est lu dans `plans` (ou, si le plan n'y figure pas, dans `WEEKLY_TOKEN_QUOTA`
   et `WEEKLY_REQUEST_QUOTA`), et l'usage de la semaine est calculé depuis **lundi 00:00 UTC**.
4. Si les tokens consommés (`prompt_tokens + output_tokens`) **ou** le nombre de requêtes atteignent
   le quota : réponse `429` avec un message en français, le quota, l'usage, la date de remise à zéro
   et un en-tête `Retry-After` (en secondes). Gemini n'est pas appelé.
5. Sinon Gemini est appelé, puis l'usage réel (`usageMetadata`) est enregistré. Un échec de cet
   enregistrement est loggué de façon générique et **n'affecte jamais** la réponse.
6. Base injoignable pendant la vérification : réponse `503`. Profila ne laisse jamais passer un appel
   qu'il ne peut pas compter.

Le contrôle a lieu avant l'appel : le dernier appel autorisé peut donc dépasser légèrement le quota de
tokens (de la taille d'une réponse). Les appels en erreur côté Gemini ne sont pas comptés.

Côté site, `src/ai/geminiClient.js` ajoute l'en-tête `x-profila-user` seulement si la clé
`profila.userId` existe dans `localStorage`, et affiche tel quel le message des réponses `401`, `429`
et `503`. En attendant l'authentification (PR suivante), cette clé est renseignée à la main pour les
tests : `localStorage.setItem('profila.userId', '<id affiché par npm run user:create>')`.

> **Important :** activer `DATABASE_URL` en production avant l'authentification réserve l'assistant IA
> aux comptes créés par script. Les autres visiteurs reçoivent un `401`.

## Développement local

```bash
cp .env.example .env          # puis renseignez POSTGRES_PASSWORD (et éventuellement le reste)
docker compose -f docker-compose.db.yml up -d
# Dans .env, construisez DATABASE_URL avec les mêmes valeurs (sans sslmode en local) :
# DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/DB
npm run db:migrate
npm run user:create -- --email vous@example.com --name "Votre nom"
npm run dev
```

Le port de la base n'est publié que sur `127.0.0.1`. Les données sont conservées dans le volume Docker
`profila-pgdata` (`docker compose -f docker-compose.db.yml down -v` pour tout effacer).

Création et gestion des comptes : voir [COMPTES-UTILISATEURS.md](COMPTES-UTILISATEURS.md).

## Migrations

- `npm run db:migrate` applique, dans l'ordre, les fichiers `NNN_nom.sql` du dossier
  `server/db/migrations/` qui ne sont pas encore dans `schema_migrations`.
- Chaque migration s'exécute dans sa propre transaction ; un verrou consultatif PostgreSQL empêche
  deux exécutions simultanées.
- Les fichiers SQL sont eux-mêmes idempotents (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`).
- Pour ajouter une migration : créer `003_description.sql`, idempotent, puis relancer `npm run db:migrate`.
- `000_roles.sql.example` n'est **jamais** exécuté automatiquement : c'est un modèle de création du
  rôle applicatif, à lancer à la main par un administrateur.

## Tests

| Commande | Base requise | Contenu |
|---|---|---|
| `npm test` | non | Tests Vitest avec une base simulée : requêtes, migrations, quotas, drapeau de fonctionnalité, échecs de base. |
| `npm run test:db` | oui (`DATABASE_URL`) | Test d'intégration sur une vraie base jetable : schéma, idempotence, compte, quota, début de semaine. |

En CI, le job **`db-integration`** (après `quality`) démarre un service `postgres:16` éphémère, applique
les migrations deux fois, lance `npm run test:db` et vérifie qu'aucune chaîne de connexion avec mot de
passe n'est présente dans le dépôt. Le job `deploy` n'en dépend pas.

## Déploiement Azure

Architecture cible, sans aucune valeur réelle dans le dépôt :

1. **Réseau.** Un réseau virtuel avec deux subnets : un subnet *app* (VM Docker qui exécute l'API) et
   un subnet *data* privé (VM PostgreSQL). La VM PostgreSQL **n'a pas d'IP publique**.
2. **Groupe de sécurité réseau (NSG)** sur le subnet *data* : autoriser le port `5432` **uniquement**
   depuis la plage du subnet *app* ; refuser tout le reste en entrée. L'administration se fait par
   SSH via Azure Bastion ou un rebond depuis le subnet *app*, jamais par une IP publique.
3. **PostgreSQL** (image `postgres:16` ou paquet officiel) :
   - TLS activé (`ssl = on`, certificat serveur) ; dans `pg_hba.conf`, n'accepter que des connexions
     `hostssl` depuis la plage du subnet *app*, avec `scram-sha-256` ;
   - rôle applicatif sans privilège superuser, créé à partir de `server/db/migrations/000_roles.sql.example` ;
   - sauvegardes régulières (`pg_dump` planifié ou instantanés du disque).
4. **Connexion de l'API** : `DATABASE_URL` au format
   `postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require`, où `HOST` est l'IP **privée** de la VM
   PostgreSQL. Pour vérifier le certificat du serveur, fournir aussi `DATABASE_SSL_CA` (PEM).
5. **Injection du secret**, au choix :
   - fichier `.env` sur la VM Docker, propriétaire du service et `chmod 600`, référencé par
     `env_file:` dans le `docker-compose` de production, jamais copié dans l'image ;
   - ou Azure Key Vault : secret lu au démarrage par l'identité managée de la VM, puis exporté en
     variable d'environnement du conteneur.
6. **Mise en service** :
   ```bash
   docker compose exec api npm run db:migrate
   docker compose exec api npm run user:create -- --email admin@example.com --plan pro
   ```

## Règles de sécurité

- Aucun mot de passe, chaîne de connexion, IP, nom d'hôte Azure ou clé dans le code, les tests, la doc,
  les commits ou les messages de PR. Les seules valeurs présentes sont des placeholders.
- `DATABASE_URL` est lue côté serveur uniquement, jamais préfixée `VITE_` et **jamais logguée** : les
  erreurs de base sont réduites à leur code (`ECONNREFUSED`, `28P01`...).
- Toutes les requêtes sont paramétrées (`$1`, `$2`...) : aucune valeur n'est concaténée dans le SQL.
- `.env` et `.env.*` restent ignorés par Git (`.gitignore`) ; seul `.env.example` est suivi.
