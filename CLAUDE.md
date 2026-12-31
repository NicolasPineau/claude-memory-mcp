# Guide pour les agents

Serveur MCP « mémoire partagée » pour Claude : Cloudflare Worker (JavaScript, modules ES, sans dépendance d'exécution) + base D1.

## Structure

| Fichier | Rôle |
|---|---|
| `src/index.js` | Point d'entrée : routage `/admin`, `/dl/<jeton>`, `/upload/<jeton>`, `/t/<jeton>`, `/c/<jeton>`, `/e/<jeton>`, `/comm/ingest`, `/comm/signal`, `/app/*`, `/appel/etat`, `/mcp` et `/oauth/*` (compte connecté), `/<clé>/mcp` (ancienne adresse) ; `scheduled` (Cron de 15 min : synchro Google, alertes, puis module Communications aux minutes 00 et 30 ; Cron de chaque minute : appels « Claude » seulement) |
| `src/config.js` | Constantes (version, tailles, durées) et `INSTRUCTIONS` envoyées à Claude |
| `src/util.js` | Utilitaires purs : dates, tags, base64, réponses JSON, comparaison à temps constant |
| `src/db/schema.js` | Schéma SQL et migrations, appliqués à la première requête (`ensureSchema`) |
| `src/db/groups.js` | Arbre des groupes, droits effectifs (héritage), `Acl` (filtres SQL, résolution d'un groupe par chemin ou nom) |
| `src/db/memories.js` | Accès aux souvenirs, projets, tags et à l'index FTS5 |
| `src/db/kinds.js` | Types de souvenir administrables (`memory_kinds`) : types par défaut, validation, liste ajoutée aux descriptions des outils ; « tache » est fixe |
| `src/db/tasks.js` | Tâches : dates en heure de Paris, échéances et récurrences, ligne compacte, rappels du début de conversation, réglages (`settings`) |
| `src/alerts/ntfy.js` | Alertes ntfy des tâches (Cron toutes les 15 min) : plages, relances, liens signés (HMAC, 7 jours) |
| `src/alerts/link.js` | Liens des notifications `/t/<jeton>` : Fait, Vu, Repousser, Modifier, page mobile |
| `src/app/api.js` | Appli Coach, `/app/*` : écran « Maintenant » (cartes des tâches, alertes, envois à valider), actions, notes. Clé d'appareil avec le droit `coach`, donné dans /admin |
| `src/app/note.js` | Note dictée : comprise par Claude (tâche ou souvenir), ou gardée telle quelle avec le tag « à-trier » ; ne peut que créer |
| `src/app/push.js` | Réveil du téléphone par Firebase : fichiers déposés dans /admin (clé privée chiffrée), sonnerie des appels, notifications de Coach avec confirmation d'affichage et ntfy en secours après 3 min. Google ne reçoit qu'un type et un numéro |
| `src/app/send.js` | Envoi WhatsApp validé dans Coach : clé de signature du téléphone (Keystore Android, débloquée par l'empreinte), proposée par l'appli, autorisée dans /admin (`comm_devices.sign_key`) ; défi à usage unique, puis `sendDraft` |
| `src/calls/store.js` | Appels « Claude » : règles (`call_rules`), plages silencieuses (`call_quiet`), validation, comparaison de noms et de mots, plage en cours |
| `src/calls/engine.js` | Appels « Claude » : moteur du Cron de chaque minute (sujets, report, sonnerie, relance unique, clôture), appel en cours en tête de `list_projects`, journal (`calls`), `POST /appel/etat`. Sonnerie par `ring` (`src/app/push.js`) ; 30 min au moins entre deux sujets ordinaires ; message déjà lu (`comm_messages.read_at`, accusé du relais) qui n'attend rien (`comm_alerts.expects` = info) : pas d'appel |
| `src/admin/calls-api.js`, `src/admin/calls-page.js` | `/admin/api/appels*` et page « Appels » (même principe que la page « Canaux ») |
| `src/google/calendar.js` | Synchro bidirectionnelle des rendez-vous avec un agenda Google dédié : OAuth, lecture incrémentale (syncToken), envoi des tâches `gcal_dirty`, conflits (la dernière modification gagne) |
| `src/google/people.js` | Contacts Google du compte perso (API People, même connexion que Gmail, scope `contacts`) : copie locale (`google_contacts`, `google_contact_keys`), synchro incrémentale, noms et fusion des fiches, lier / séparer / ajouter côté Google |
| `src/google/cleanup.js` | Ménage du carnet Google : indicateurs, doublons sûrs (fusion d'un bouton) et douteux (un par un), contacts sans activité depuis 2 ans, sans nom ; historique `google_history` pour annuler |
| `src/comm/unsubscribe.js` | Expéditeurs Gmail (`comm_senders`, volume), ceux qui inondent la boîte, désinscription en un clic (RFC 8058) ou lien rendu |
| `src/comm/crypto.js` | Chiffrement des secrets des canaux (AES-GCM, clé dérivée de `MEMORY_SECRET` par HKDF) |
| `src/comm/relay.js` | Durable Object `CommRelay` : pilote le container du relais WhatsApp (synchro, liaison par QR code, session chiffrée en morceaux, session et lot écrits dans une même transaction, lot en attente jusqu'à `ack(batch_id)`, alarme qui arrête un container resté allumé) |
| `src/comm/store.js` | Messages normalisés : validation, découverte des conversations et des fiches, volumes par fiche (`comm_activity`), stockage des messages retenus par le suivi (dédoublonnage, index FTS `comm_messages_fts`), groupe d'un message (`MSG_GROUP`) |
| `src/comm/policy.js` | Suivi automatique (V2) : quels messages sont gardés (interrupteurs des canaux, 30 jours, modes auto / toujours / jamais, onglet Principale de Gmail) |
| `src/comm/identity.js` | Numéros E.164, clés d'identité (rapprochement WhatsApp / SMS / mail), nom affiché d'une fiche (Memory > Google > nom vu > adresse) |
| `src/comm/fiches.js` | Fiches (personne tous canaux, groupe WhatsApp) : modes, interrupteurs, fusion, lier / séparer une identité |
| `src/comm/collect.js` | Collecte des canaux (WhatsApp via `CommRelay`), état des comptes (`comm_accounts`) |
| `src/comm/analyze.js` | Analyse par l'IA : tour par priorité, lots (80 messages, 12 000 caractères, < 100 000 tokens), réponse JSON validée, alertes et réponses attendues, clôture des points réglés (tous canaux), état de chaque conversation (`comm_chats.state`), échecs |
| `src/comm/claude.js` | Appel à l'API Claude (sortie JSON, cache de prompt), coût par réponse, budget mensuel et plafond de tokens |
| `src/comm/notify.js` | Alertes ntfy des canaux (plage horaire, envoi groupé), alertes système une seule fois, liens `/c/<jeton>`, `handleAlerts` (traiter une alerte retire aussi sa réponse en attente) |
| `src/comm/run.js` | Passage du cron (minutes 00 et 30) : collecte, analyse, alertes ; reprises du relais après échec |
| `src/comm/fast.js` | Passage rapide (toutes les 5 ou 15 min) pour les fiches dont le rythme est sous 30 min : leurs canaux seulement, réserve de container gardée pour les passages normaux, verrou |
| `src/comm/signal.js` | `POST /comm/signal` : l'appli Android signale chaque notification WhatsApp (le titre, jamais le texte) ; le relais ne démarre qu'à ce moment-là. Confiance fondée sur des preuves (écoute confirmée, aucun message manqué), sinon retour aux vérifications régulières |
| `src/comm/point.js` | Point du matin (ntfy, une fois par jour après `comm_point_heure`) : urgent, journée, réponses attendues, alertes réglées toutes seules ; sans appel à l'IA |
| `src/comm/words.js` | Mots d'une recherche dans les messages : singulier, pluriel, préfixes |
| `src/comm/briefing.js` | Vues communes des outils (alertes ouvertes, réponses en attente, pannes `healthLines`, ligne « Canaux » de `list_projects`) |
| `src/comm/file.js` | Rangement des infos « à ranger » : un souvenir par conversation et par projet (tag `canaux`), une ligne par info |
| `src/comm/guard.js` | Plafond de minutes de container (coupure dure), purge de rétention quotidienne |
| `src/comm/gmail.js` | Adaptateur Gmail : OAuth (client de l'agenda, `gmail.readonly` + `contacts`), découverte, `history.list`, onglet Principale seul en suivi auto, corps lu seulement pour les mails gardés |
| `src/comm/backfill.js` | Rattrapage des volumes Gmail sur 30 jours, une fois (lancé par le cron après la découverte) : métadonnées par lots (endpoint batch), sans texte ni analyse, fils déjà connus écartés ; état `comm_gmail_backfill` |
| `src/comm/watch.js` | Suivis temporaires d'un domaine ou d'une adresse mail (`comm_watches`, outil `comm_watch`) : jusqu'à l'échéance, mails gardés même d'un robot, fil réglé « toujours » avec la consigne, la priorité et le projet du suivi |
| `src/comm/probable.js` | Contacts probables d'une fiche absente du carnet Google (mots du nom vu et des adresses) : liste (/admin › Ménage, fiche), rattacher (adresse ajoutée au contact Google, ou fusion de fiches), refus retenus (`comm_probable_no`) |
| `src/comm/mailsearch.js` | Recherche directe dans toute la boîte Gmail (outil `comm_mail_search`, syntaxe de recherche Gmail, métadonnées par lots) et lecture d'un mail ; rien n'est stocké |
| `src/comm/ingest.js` | `POST /comm/ingest` : envoi de l'appli Android (clé d'appareil, canaux sms, call, notification) |
| `src/comm/settings.js` | Réglages `comm_*` (défauts, `SETTINGS_META` : libellés détaillés, listes de choix, sections ; validation) |
| `src/comm/money.js` | Montants en euros : taux de la BCE (une fois par jour, repli réglable), modèles d'analyse et leurs tarifs, coût du plafond de tokens |
| `src/comm/send.js` | Envoi WhatsApp : brouillon (`comm_outbox`), confirmation, départ pendant une synchro du relais, jamais de second essai automatique, plafond par 24 h |
| `src/comm/approve.js` | Validation d'un envoi : notification, page `/e/<jeton>` (destinataire, texte), avec `src/app/send.js`, seul chemin qui envoie, après vérification de l'empreinte |
| `src/comm/usage.js` | Compteurs du jour (`comm_usage`) |
| `src/comm/fiche-view.js` | Fiches vues par /admin et les outils MCP : liste des plus actives (30 jours), détail (blocs de l'écran), réglages, recherche d'identités à lier |
| `src/admin/comm-api.js`, `src/admin/comm-page.js` | `/admin/api/comm*` et page « Canaux » à onglets : Fiches, Alertes, Ménage, Réglages (tableau), Connexions (code client sérialisé dans la page ; vérifier sa syntaxe avec `node` après modification) |
| `src/admin/qr.js` | Générateur de QR code sans dépendance (liaison WhatsApp, clés d'appareil) |
| `android/` | Appli Android compagnon (Kotlin, hors déploiement) : `core/` testable sur la JVM, `app/` ; voir `android/README.md` |
| `relay/` | Relais WhatsApp en Go (whatsmeow), image du Cloudflare Container ; tests `go test ./...` |
| `src/files/storage.js` | Contenu des fichiers dans R2 (`FILES`, objets `f/<id>`) ; lecture des anciens fichiers restés dans D1 (`storage = 'd1'`) ; jetons de téléchargement et d'envoi |
| `src/mcp/protocol.js` | JSON-RPC MCP (Streamable HTTP sans état) : `initialize`, `tools/list`, `tools/call` |
| `src/mcp/tool-helpers.js` | Annotations (`RO`, `WR`, `DE`) et aides pour les schémas d'entrée |
| `src/mcp/placement.js` | Où ranger un souvenir ou un fichier (projet, groupe, création de projet) selon les droits |
| `src/mcp/tools/*.js` | Outils MCP par domaine : `memories`, `projects`, `tasks`, `groups`, `files`, `comm` (canaux : messages, alertes, briefing), `comm-fiches` (fiches, suivi, réglages, ménage Google, désinscriptions), `comm-send` (brouillon WhatsApp, validé par empreinte) ; `index.js` fixe l'ordre d'exposition |
| `src/auth/access.js` | Vérification du JWT Cloudflare Access pour `/admin` |
| `src/auth/keys.js` | Clés d'accès (hash SHA-256), clé maîtresse, construction de l'`Acl` d'une requête |
| `src/auth/passkeys.js` | Clés d'accès WebAuthn (empreinte) : enregistrement dans /admin, défis à usage unique, vérification des signatures, sans dépendance |
| `src/auth/oauth.js` | Connexion des comptes Claude sans secret dans l'adresse (OAuth 2.1, spec MCP) : métadonnées, codes, jetons d'une heure, renouvellement à usage unique, 30 jours |
| `src/admin/connect.js` | `/admin/connexion` : relier un compte Claude, avec choix des droits et empreinte |
| `src/admin/lock.js` | Verrou de /admin par empreinte (session de 12 h), ajout d'un appareil par code, secours `ADMIN_SANS_EMPREINTE` |
| `src/quota/limits.js` | Limites gratuites Cloudflare, seuils par défaut (50 %) et variables `QUOTA_*` |
| `src/quota/analytics.js` | Lecture de la consommation du compte (API GraphQL Analytics), sans dépendance : partagé avec le script de sauvegarde |
| `src/quota/guard.js` | Cache de la consommation (`usage_cache`), évaluation des seuils, messages de refus et lignes « ⚠️ Quota » |
| `scripts/backup.mjs` | Sauvegarde : export D1 (schéma puis données, sans la table FTS), reconstruction des index, envoi dans R2 (`db/`), copie des nouveaux fichiers (`files/`) |
| `scripts/lib/prune.js` | Nettoyage des copies de fichiers supprimés dans le bucket de sauvegarde (fonction pure, table `backup_orphans`) |
| `scripts/migrate-files-to-r2.mjs` | Migration ponctuelle du contenu des fichiers de D1 vers R2 (lancée par `.github/workflows/migrate-files.yml`) |
| `.github/workflows/backup.yml` | Lance la sauvegarde chaque dimanche à 02:00 UTC |
| `src/admin/` | `/admin` : `index.js` (routage, OAuth Google Agenda et Gmail), `api.js` (API JSON), `page.js` (interface HTML) |
| `src/admin/docs-api.js`, `src/admin/editor-page.js` | Éditeur de documents `/admin/editeur` : `/admin/api/documents*` (fichiers Markdown ou texte, clé `f-<id>`, et souvenirs, clé `s-<n>`), refus d'écraser une version plus récente (SHA-256 du contenu lu), historique dans R2 (`v/<clé>/<date>`, 40 versions). `editDocument` (outil `edit_file`) : modification ciblée par Claude. L'éditeur ouvert relit la marque du document toutes les 20 s (`documents-etat`) |
| `scripts/editeur/` | Source de l'éditeur (TipTap) : `entry.js` (interface), `md.js` (Markdown sans perte), `merge.js` (fusion à trois, paragraphe par paragraphe), `plugins.js`, `ui.js`, `style.css`. Après modification : `cd scripts/editeur && npm ci && npm test && npm run build`, qui réécrit `public/admin/vendor/editeur.js` (à commiter) |
| `public/admin/vendor/galaxie.js` | Bibliothèque 3D de la page Galaxie (3d-force-graph, three-spritetext, three), servie en fichier statique (`[assets]` de `wrangler.toml`) ; reconstruite avec `scripts/galaxie-entry.js` |
| `test/` | Tests Vitest exécutés dans le runtime Workers, avec une D1 locale |

## Conventions

- Noms d'outils MCP en anglais (`snake_case`). Paramètres, descriptions, messages et interface en français.
- Pas de dépendance d'exécution : seulement les API Web et Workers.
- Toute modification de comportement s'accompagne d'un test dans `test/`.
- Ne jamais écrire de secret ni d'identifiant réel dans le code ou les tests.
- Toute requête MCP sur `projects`, `memories` ou `files` filtre par groupe (`acl.sqlIn(...)`) ; toute écriture vérifie `acl.canWrite(...)`. Un élément hors périmètre répond comme s'il n'existait pas.
- Un changement de schéma passe par `migrate()` dans `src/db/schema.js` (idempotent) et par `SCHEMA_VERSION`. Une nouvelle table à sauvegarder s'ajoute à `EXPORT_TABLES` dans `scripts/backup.mjs`.
- Toute nouvelle route qui consomme D1 ou R2 passe par `checkQuota()` et refuse l'appel quand un seuil est atteint.
- Le Worker ne fait aucun traitement lourd (10 ms de CPU par requête en gratuit) : pas de décodage ni de compression de gros volumes. Le contenu des fichiers circule en flux (`ReadableStream`) ; les traitements lourds passent par un workflow GitHub.
- Économie de tokens : tout ce que les outils renvoient à Claude reste aussi court que possible (réponses `ok #id`, une ligne par tâche, sections vides omises).
- Module Communications : aucun service payant à l'usage sans accord explicite de Nicolas ; tout appel à l'API Claude passe par `apiBlocked()` (budget mensuel, plafond de tokens) et reste sous 100 000 tokens de prompt.
- Les tests fixent la consommation avec `usage()` (`test/helpers.js`) : ils ne doivent jamais appeler l'API Analytics réelle.

## Commandes

- `npm test` : lance les tests (le relais n'est pas construit : `[dev] enable_containers = false`).
- `cd relay && go test ./...` : tests du relais WhatsApp.
- `cd android && ./gradlew :core:test` : tests JVM de l'appli Android (`:app:assembleDebug` avec le SDK Android).
- `npm run dev` : lance le Worker en local.
- Déploiement : un push sur `main` déclenche Workers Builds (`wrangler deploy`).
