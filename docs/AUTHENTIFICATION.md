# Authentification

Les comptes Profila (inscription, connexion, déconnexion) n'existent que si la base est activée
(`DATABASE_URL`). Sans base, `GET /api/auth/me` répond `{ "authEnabled": false }`, les autres routes
`/api/auth/*` répondent `503 AUTH_DISABLED`, le bouton
« Se connecter » n'apparaît pas et le site se comporte exactement comme avant.

## 1. Principe

| Élément | Choix | Pourquoi |
|---|---|---|
| Identifiant | adresse email (normalisée en minuscules) | déjà la clé unique de `users` |
| Mot de passe | 10 à 128 caractères, au moins une lettre et un chiffre | règle simple et explicable |
| Stockage du mot de passe | empreinte **scrypt** salée (`N=16384, r=8, p=1`, sel de 16 octets) | module `crypto` de Node, aucune dépendance ; le mot de passe n'est jamais stocké ni journalisé |
| Session | jeton aléatoire de 256 bits dans un cookie | le navigateur l'envoie tout seul, le JavaScript ne le voit pas |
| Stockage de la session | seule l'empreinte **SHA-256** du jeton est en base (`sessions.token_hash`) | une fuite de la base ne donne aucun jeton utilisable |
| Cookie | `profila_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` en HTTPS, 7 jours | protège contre le vol par script (XSS) et l'envoi depuis un autre site (CSRF) |
| Anti-CSRF | origine vérifiée sur chaque `POST`, en plus de `SameSite` | même contrôle que `/api/gemini` |
| Force brute | 10 tentatives de connexion ou d'inscription par IP et par 15 minutes (`429`), en plus de la limite Nginx | ralentit le test de mots de passe |
| Énumération des comptes | même message et même durée (scrypt factice) pour « email inconnu » et « mauvais mot de passe » | on ne peut pas deviner qui a un compte |
| Fixation de session | nouveau jeton à chaque connexion, l'ancien est supprimé | un jeton imposé avant la connexion ne sert à rien |

## 2. Routes

| Route | Corps | Réponse |
|---|---|---|
| `POST /api/auth/register` | `{ email, password, name? }` | `201` + cookie ; `409 EMAIL_TAKEN`, `400 INVALID_EMAIL`, `400 WEAK_PASSWORD`, `403 SIGNUP_CLOSED` |
| `POST /api/auth/login` | `{ email, password }` | `200` + cookie ; `401 INVALID_CREDENTIALS` |
| `POST /api/auth/logout` | aucun | `200`, session supprimée, cookie effacé |
| `GET /api/auth/me` | aucun | toujours `200` : `{ authEnabled, user, quota, usage }`, avec `user: null` si personne n'est connecté (pas d'erreur dans la console du navigateur à chaque visite) |

Erreurs communes : `403 FORBIDDEN_ORIGIN`, `405`, `413`, `429 TOO_MANY_ATTEMPTS`,
`503 DB_UNAVAILABLE`, `503 AUTH_DISABLED`.

Le même code (`server/auth/authHandler.js`) sert les trois environnements : fonction Vercel
`api/auth/[action].js`, serveur de développement Vite, et serveur Docker `server/prodServer.js`.

## 3. Lien avec les quotas de l'IA

`/api/gemini` identifie maintenant l'utilisateur par son **cookie de session**. Sans session valide :
`401`, Gemini n'est pas appelé. L'ancien en-tête `x-profila-user` (identifiant brut, sans preuve)
est **ignoré**, sauf si `AUTH_ALLOW_USER_HEADER=true` : à réserver aux tests et aux scripts, jamais
en production.

## 4. Base de données

Migration `003_auth.sql` (idempotente, appliquée par `npm run db:migrate`) :

- `users.password_hash` et `users.password_updated_at` (NULL pour un compte créé par script) ;
- table `sessions (token_hash, user_id, created_at, expires_at, last_seen_at)`, supprimée en cascade
  avec l'utilisateur. Les sessions expirées d'un utilisateur sont effacées à sa connexion suivante.

## 5. Comptes créés par script

`npm run user:create` crée un compte **sans** mot de passe : il ne peut pas se connecter tant
qu'un mot de passe n'est pas défini :

```bash
npm run user:set-password -- --email awa.demo@example.com
# Nouveau mot de passe (saisie masquée) :
# Mot de passe défini pour awa.demo@example.com. Toutes ses sessions ont été fermées.
```

Le mot de passe est saisi au clavier, masqué, ou lu sur l'entrée standard ; il n'est jamais passé en
argument (il n'apparaît ni dans l'historique du shell ni dans la liste des processus).

## 6. Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `AUTH_ALLOW_SIGNUP` | `true` | `false` : inscription fermée, comptes créés par script uniquement |
| `SESSION_TTL_DAYS` | `7` | durée de vie d'une session |
| `COOKIE_SECURE` | automatique | `true` force `Secure` (Azure et Docker local) ; vide : `Secure` si `X-Forwarded-Proto: https` |
| `AUTH_ALLOW_USER_HEADER` | `false` | tests et scripts uniquement |

## 7. Interface

- Page `/connexion` (et `/inscription`) : onglets « Se connecter » et « Créer un compte ».
- Barre de navigation : « Se connecter », ou une icône de compte avec « Se déconnecter ».
- L'éditeur (`/builder`) est protégé : quand les comptes sont activés, un visiteur non connecté est
  redirigé vers `/connexion`, puis ramené à l'éditeur après connexion ou inscription.
- Sans base de données (`DATABASE_URL` absente), il n'y a aucun moyen de se connecter : l'éditeur reste
  accessible directement, comme avant. **Pour tester l'authentification en local, il faut donc une
  base** : `docker compose -f docker-compose.db.yml up -d`, `DATABASE_URL` dans `.env`, puis
  `npm run db:migrate`.

## 8. Tests

- `server/__tests__/auth/` : empreintes, cookies, routes (inscription, connexion, déconnexion,
  origine, limitation, énumération, fixation de session) et identification pour les quotas.
- `npm run test:db` : parcours complet contre une vraie base PostgreSQL (job CI `db-integration`),
  dont l'expiration d'une session.

## 9. Pas encore fait

- Réinitialisation du mot de passe par email (il faudra un service d'envoi de mails).
- Vérification de l'adresse email à l'inscription.
- Double authentification.
