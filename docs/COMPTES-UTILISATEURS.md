# Comptes utilisateurs et quotas de l'assistant IA

Ce guide explique comment créer et gérer les comptes tant que l'inscription en libre-service n'existe
pas. Il ne concerne que les installations où la base de données est activée (`DATABASE_URL` définie).
Le schéma et le déploiement sont décrits dans [BASE-DE-DONNEES.md](BASE-DE-DONNEES.md).

## 1. Prérequis

- `DATABASE_URL` définie dans le fichier `.env` à la racine du projet. Ce fichier est ignoré par Git :
  **ne le committez jamais**. Modèle : `.env.example`.
- Migrations appliquées : `npm run db:migrate` (sans effet si la base est déjà à jour).
- Node.js 22 (les scripts lisent `.env` avec l'option `--env-file-if-exists` de Node).

Les scripts n'affichent jamais `DATABASE_URL` ni aucun détail de connexion. En cas de problème, seul
un code d'erreur est affiché (par exemple `Base de données inaccessible (ECONNREFUSED).`).

## 2. Créer un compte en local

1. Copier le modèle : `cp .env.example .env`, puis choisir un `POSTGRES_PASSWORD`.
2. Démarrer PostgreSQL : `docker compose -f docker-compose.db.yml up -d`.
3. Dans `.env`, renseigner `DATABASE_URL` avec les mêmes valeurs :
   `postgres://USER:PASSWORD@localhost:5432/DB` (remplacer `USER`, `PASSWORD`, `DB`).
4. Appliquer les migrations : `npm run db:migrate`.
5. Créer le compte :

   ```bash
   npm run user:create -- --email awa.demo@example.com --name "Awa Démo"
   ```

   L'email est validé et mis en minuscules ; le plan par défaut est `free` (`--plan pro` pour un
   compte pro). L'utilisateur et sa ligne de préférences par défaut sont créés dans une seule
   transaction.

6. Pour tester l'assistant IA avec ce compte (en attendant l'authentification), dans la console du
   navigateur sur le site local :
   `localStorage.setItem('profila.userId', '<id affiché à l'étape 5>')`.

Exemple de sortie (données factices) :

```text
$ npm run user:create -- --email awa.demo@example.com --name "Awa Démo"
Compte créé.
  id     : 3f6c2a8e-5b1d-4e7a-9c2f-0a1b2c3d4e5f
  email  : awa.demo@example.com
  nom    : Awa Démo
  plan   : free
Préférences par défaut créées (langue : fr).

$ npm run user:create -- --email awa.demo@example.com
Erreur : Un compte existe déjà pour awa.demo@example.com.

$ npm run user:create -- --email pas-un-email
Erreur : Adresse email invalide : « pas-un-email ».
```

En cas d'erreur, le script se termine avec le code de sortie `1`.

## 3. Créer un compte en production (Azure)

La base reste dans un subnet privé : on ne s'y connecte jamais depuis son poste. On passe par la VM
Docker qui exécute l'API, seule autorisée à joindre le port 5432.

1. Se connecter en SSH à la VM Docker (via Azure Bastion ou l'accès prévu par l'équipe).
2. Aller dans le dossier du déploiement (celui qui contient le `docker-compose` de production et le
   fichier `.env` en `chmod 600`).
3. Appliquer les migrations si une nouvelle version vient d'être déployée :

   ```bash
   docker compose exec api npm run db:migrate
   ```

4. Créer le compte dans le conteneur API :

   ```bash
   docker compose exec api npm run user:create -- --email prenom.nom@example.com --name "Prénom Nom" --plan free
   ```

5. Transmettre l'`id` affiché à l'utilisateur concerné, par un canal privé.

Ne copiez jamais `.env` hors de la VM et ne collez jamais `DATABASE_URL` dans un ticket, un chat ou
une pull request.

## 4. Changer de plan, consulter l'usage, remise à zéro

```bash
npm run user:set-plan -- --email awa.demo@example.com --plan pro
npm run user:usage -- --email awa.demo@example.com
```

(En production, préfixer par `docker compose exec api`.)

Exemple de sortie (données factices) :

```text
$ npm run user:set-plan -- --email awa.demo@example.com --plan pro
Plan mis à jour : awa.demo@example.com -> pro (id 3f6c2a8e-5b1d-4e7a-9c2f-0a1b2c3d4e5f).

$ npm run user:set-plan -- --email awa.demo@example.com --plan gold
Erreur : Plan « gold » inconnu (plans disponibles : free, pro).

$ npm run user:usage -- --email awa.demo@example.com
Compte   : awa.demo@example.com (id 3f6c2a8e-5b1d-4e7a-9c2f-0a1b2c3d4e5f)
Plan     : free
Semaine  : depuis 2026-12-07T00:00:00.000Z (lundi 00:00 UTC)
Tokens   : 51000 / 50000 (100 %)
Requêtes : 30 / 30 (100 %)
Remise à zéro : 2026-12-14T00:00:00.000Z
```

**Remise à zéro.** Les compteurs portent sur la semaine courante, du **lundi 00:00 UTC** au lundi
suivant 00:00 UTC (soit 01:00 à Rabat et à Cotonou). Rien n'est effacé : l'historique reste dans
`token_usage`, seule la fenêtre de calcul avance. Un changement de plan s'applique immédiatement, au
prochain appel.

## 5. Quotas et codes d'erreur

| Plan | Tokens par semaine | Requêtes par semaine |
|---|---|---|
| `free` | 50 000 | 30 |
| `pro` | 500 000 | 300 |
| plan absent de la table `plans` | `WEEKLY_TOKEN_QUOTA` (défaut 50 000) | `WEEKLY_REQUEST_QUOTA` (défaut 30) |

La limite est atteinte dès que les tokens **ou** les requêtes atteignent le quota.

| Code | Signification | Gemini appelé ? |
|---|---|---|
| `401` | Pas de session valide : l'utilisateur doit se connecter (base activée). | non |
| `429` | Quota hebdomadaire atteint (`status: QUOTA_EXCEEDED`), avec `Retry-After`. Un `429` sans ce statut reste la limite par IP existante ou celle de Google. | non |
| `503` | Base de données injoignable (`status: DB_UNAVAILABLE`) : l'appel est refusé plutôt que non compté. | non |

Exemple de réponse `429` de quota (données factices) :

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
Retry-After: 37165

{
  "error": {
    "code": 429,
    "status": "QUOTA_EXCEEDED",
    "message": "Quota hebdomadaire de l’assistant IA atteint (plan free : 30 requêtes par semaine). Il sera remis à zéro le lundi 14 décembre à 00:00 (UTC).",
    "quota": { "plan": "free", "tokens": 50000, "requests": 30 },
    "usage": { "tokens": 51000, "requests": 30 },
    "resetAt": "2026-12-14T00:00:00.000Z"
  }
}
```

Le site affiche directement le champ `message` dans l'interface de l'assistant.

## 6. Connexion

Depuis la branche `feat/auth`, les utilisateurs créent leur compte et se connectent sur `/connexion`
(voir [AUTHENTIFICATION.md](AUTHENTIFICATION.md)). Un compte créé par `user:create` n'a pas de mot
de passe : le définir avec `npm run user:set-password -- --email <email>`.

L'identifiant stocké dans `localStorage` (`profila.userId`) et l'en-tête `x-profila-user` ne sont plus
acceptés par le serveur, sauf si `AUTH_ALLOW_USER_HEADER=true` (tests uniquement).
