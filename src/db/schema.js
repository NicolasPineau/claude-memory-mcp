import { now } from "../util.js";
import { seedKinds } from "./kinds.js";
import { backfillKeys } from "../comm/fiches.js";
import { refreshNames } from "../comm/identity.js";

// ------------------------------------------------------------------ schéma
export const SCHEMA_VERSION = 28;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'actif', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS memories (id INTEGER PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'note', project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, source TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE)`,
  `CREATE TABLE IF NOT EXISTS memory_tags (memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE, tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (memory_id, tag_id))`,
  `CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, description TEXT NOT NULL DEFAULT '', memory_id INTEGER REFERENCES memories(id) ON DELETE SET NULL, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS file_chunks (file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (file_id, idx))`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(title, content, tags, project, tokenize = 'unicode61 remove_diacritics 2')`,
  `CREATE TABLE IF NOT EXISTS jetons (jeton TEXT PRIMARY KEY, type TEXT NOT NULL, fichier_id TEXT, meta TEXT, expire_le INTEGER NOT NULL, utilise INTEGER NOT NULL DEFAULT 0)`,
  // v3 : groupes (arbre), clés d'accès par compte Claude, droits par groupe.
  `CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES groups(id), name TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS groups_sibling_name ON groups(COALESCE(parent_id, 0), name COLLATE NOCASE)`,
  `CREATE TABLE IF NOT EXISTS api_keys (id INTEGER PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, default_group_id INTEGER NOT NULL REFERENCES groups(id), created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS api_key_rules (key_id INTEGER NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, access TEXT NOT NULL CHECK (access IN ('rw', 'ro', 'none')), PRIMARY KEY (key_id, group_id))`,
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // Copies de fichiers orphelines dans le bucket de sauvegarde, depuis quand (scripts/lib/prune.js).
  `CREATE TABLE IF NOT EXISTS backup_orphans (id TEXT PRIMARY KEY, since INTEGER NOT NULL)`,
  // Cache de la consommation du compte (garde-fous, voir src/quota/).
  `CREATE TABLE IF NOT EXISTS usage_cache (metric TEXT PRIMARY KEY, value REAL NOT NULL, period TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)`,
  // v5 : tâches. Types (comportement de synchro) et niveaux de criticité (affichage, alertes) administrables dans /admin.
  `CREATE TABLE IF NOT EXISTS task_types (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, sync TEXT NOT NULL DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS task_levels (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, marker TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, horizon_days INTEGER NOT NULL DEFAULT 0, alert TEXT NOT NULL DEFAULT 'aucune', alert_from TEXT NOT NULL DEFAULT '07:00', alert_to TEXT NOT NULL DEFAULT '24:00', repeat_minutes INTEGER NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // Une ligne par tâche, liée à son souvenir (texte, projet, tags, groupe). Échéance en heure de Paris.
  `CREATE TABLE IF NOT EXISTS tasks (memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE, type_id INTEGER NOT NULL REFERENCES task_types(id), level_id INTEGER NOT NULL REFERENCES task_levels(id), status TEXT NOT NULL DEFAULT 'a_faire' CHECK (status IN ('a_faire', 'silencieux', 'fait', 'annule')), due_date TEXT, due_time TEXT, recur_every INTEGER, recur_unit TEXT, done_at TEXT, alert_last TEXT, alert_ack INTEGER NOT NULL DEFAULT 0, gcal_event_id TEXT, gcal_updated TEXT, gcal_dirty INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS tasks_due ON tasks(status, due_date)`,
  // v9 : types de souvenir administrables (memories.kind garde le nom du type).
  `CREATE TABLE IF NOT EXISTS memory_kinds (name TEXT PRIMARY KEY COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // v7 : synchro Google Agenda (src/google/calendar.js). Une seule ligne ; contient le jeton OAuth : jamais sauvegardée.
  `CREATE TABLE IF NOT EXISTS google_sync (id INTEGER PRIMARY KEY CHECK (id = 1), refresh_token TEXT, calendar_id TEXT, calendar_name TEXT, sync_token TEXT, group_id INTEGER, project_id INTEGER, level_id INTEGER, duration_minutes INTEGER NOT NULL DEFAULT 60, oauth_state TEXT, oauth_state_exp INTEGER, last_sync TEXT, last_error TEXT)`,
  // Événements Google à supprimer (souvenir effacé avant d'avoir été synchronisé).
  `CREATE TABLE IF NOT EXISTS gcal_trash (event_id TEXT PRIMARY KEY, calendar_id TEXT, created_at TEXT NOT NULL)`,
  // v10 : module Communications (src/comm/). Comptes des canaux : contient les jetons chiffrés, jamais sauvegardée.
  `CREATE TABLE IF NOT EXISTS comm_accounts (channel TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'deconnecte' CHECK (status IN ('connecte', 'deconnecte', 'expire', 'erreur')), secret_enc TEXT, cursor TEXT, group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL, oauth_state TEXT, oauth_state_exp INTEGER, last_sync TEXT, last_attempt TEXT, last_error TEXT, fail_count INTEGER NOT NULL DEFAULT 0, retry_after TEXT, updated_at TEXT)`,
  // Une personne = un contact, qui regroupe ses identités (numéro WhatsApp, adresse mail…). Rien n'est suivi par défaut.
  `CREATE TABLE IF NOT EXISTS comm_contacts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, followed INTEGER NOT NULL DEFAULT 0, instruction TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critique', 'important', 'normal')), project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, group_id INTEGER REFERENCES groups(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS comm_identities (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES comm_contacts(id) ON DELETE CASCADE, channel TEXT NOT NULL, address TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', UNIQUE (channel, address))`,
  `CREATE INDEX IF NOT EXISTS comm_identities_contact ON comm_identities(contact_id)`,
  `CREATE TABLE IF NOT EXISTS comm_chats (id INTEGER PRIMARY KEY, channel TEXT NOT NULL, source_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'prive' CHECK (kind IN ('prive', 'groupe', 'fil', 'salon')), members INTEGER, followed INTEGER NOT NULL DEFAULT 0, instruction TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critique', 'important', 'normal')), project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, group_id INTEGER REFERENCES groups(id), last_message_at TEXT, last_analyzed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (channel, source_id))`,
  // Messages des seuls éléments suivis (jamais sauvegardés). analyzed : 0 non, 1 oui, 2 échec.
  `CREATE TABLE IF NOT EXISTS comm_messages (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES comm_chats(id) ON DELETE CASCADE, contact_id INTEGER REFERENCES comm_contacts(id) ON DELETE SET NULL, channel TEXT NOT NULL, source_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '', from_me INTEGER NOT NULL DEFAULT 0, sent_at TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'texte', reply_to TEXT, analyzed INTEGER NOT NULL DEFAULT 0, needs_reply INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE (channel, source_id))`,
  `CREATE INDEX IF NOT EXISTS comm_messages_chat ON comm_messages(chat_id, sent_at)`,
  `CREATE INDEX IF NOT EXISTS comm_messages_todo ON comm_messages(analyzed, chat_id)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS comm_messages_fts USING fts5(text, author, chat, tokenize = 'unicode61 remove_diacritics 2')`,
  // Alertes et rangements produits par l'analyse (sauvegardés, sans les messages : message_id n'est donc pas une clé étrangère,
  // la purge de rétention le remet à NULL elle-même) ; level « echec » : ligne d'historique (analyse en échec, rangement douteux).
  `CREATE TABLE IF NOT EXISTS comm_alerts (id INTEGER PRIMARY KEY, message_id INTEGER UNIQUE, chat_id INTEGER REFERENCES comm_chats(id) ON DELETE CASCADE, level TEXT NOT NULL CHECK (level IN ('alerte', 'a_ranger', 'echec')), priority TEXT NOT NULL DEFAULT 'normal', summary TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', event_date TEXT, event_time TEXT, event_title TEXT, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, memory_id INTEGER REFERENCES memories(id) ON DELETE SET NULL, sent_at TEXT, handled_at TEXT, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS comm_alerts_open ON comm_alerts(handled_at, chat_id)`,
  // v25 : notifications à lire par Coach ; shown_at : affichée sur le téléphone, ou « ntfy » (secours).
  `CREATE TABLE IF NOT EXISTS app_messages (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, created_at TEXT NOT NULL, shown_at TEXT)`,
  // v24 : notes dictées dans l'appli Coach (src/app/note.js) ; `cle` vient du téléphone et évite les doublons.
  `CREATE TABLE IF NOT EXISTS app_notes (id INTEGER PRIMARY KEY, cle TEXT NOT NULL UNIQUE, text TEXT NOT NULL, result TEXT NOT NULL DEFAULT 'En cours', memory_id INTEGER REFERENCES memories(id) ON DELETE SET NULL, cancelled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS comm_devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS comm_usage (day TEXT NOT NULL, metric TEXT NOT NULL, value INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, metric))`,
  // v12 : volume de messages par fiche et par jour, gardés ou non (sans texte). kind : contact (personne), chat (groupe),
  // sender (expéditeur Gmail hors onglet Principale, pour les désinscriptions).
  // v12 : copie du carnet Google de Nicolas (API People), jamais sauvegardée (relue depuis Google). keep : « à garder » (ménage).
  `CREATE TABLE IF NOT EXISTS google_contacts (resource TEXT PRIMARY KEY, etag TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', phones TEXT NOT NULL DEFAULT '[]', emails TEXT NOT NULL DEFAULT '[]', keep INTEGER NOT NULL DEFAULT 0, seen_at TEXT, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS google_contact_keys (key TEXT NOT NULL, resource TEXT NOT NULL, PRIMARY KEY (key, resource))`,
  `CREATE INDEX IF NOT EXISTS google_contact_keys_resource ON google_contact_keys(resource)`,
  // Ménage du carnet Google : historique des écritures (copie avant modification, pour annuler) et décisions sur les
  // doublons douteux (distinct, plus_tard). Sauvegardés.
  `CREATE TABLE IF NOT EXISTS google_history (id INTEGER PRIMARY KEY, action TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', data TEXT NOT NULL, created_at TEXT NOT NULL, undone_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS google_pairs (a TEXT NOT NULL, b TEXT NOT NULL, decision TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (a, b))`,
  // Expéditeurs Gmail (volume dans comm_activity, kind sender) et leur lien de désinscription (List-Unsubscribe).
  `CREATE TABLE IF NOT EXISTS comm_senders (id INTEGER PRIMARY KEY, address TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', unsubscribe TEXT NOT NULL DEFAULT '', one_click INTEGER NOT NULL DEFAULT 0, other_tab INTEGER NOT NULL DEFAULT 0, last_at TEXT, unsubscribed_at TEXT)`,
  // v15 : suivis temporaires d'un domaine ou d'une adresse mail (src/comm/watch.js). Sauvegardés.
  `CREATE TABLE IF NOT EXISTS comm_watches (id INTEGER PRIMARY KEY, target TEXT NOT NULL, until TEXT NOT NULL, instruction TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'important', project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, created_at TEXT NOT NULL, ended_at TEXT)`,
  // v16 : contacts probables refusés (« pas lui ») : candidate = people/… ou p12. Sauvegardés.
  `CREATE TABLE IF NOT EXISTS comm_probable_no (contact_id INTEGER NOT NULL, candidate TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (contact_id, candidate))`,
  // v20 : messages WhatsApp à envoyer (src/comm/send.js), purgés avec les messages. Pas sauvegardés.
  `CREATE TABLE IF NOT EXISTS comm_outbox (id INTEGER PRIMARY KEY, wa_id TEXT NOT NULL UNIQUE, address TEXT NOT NULL, name TEXT NOT NULL, group_id INTEGER, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'envoi', 'envoye', 'echec', 'incertain')), error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, sent_at TEXT)`,
  // v21 : clés d'accès (empreinte) et défis à usage unique (src/auth/passkeys.js). Clés publiques seulement.
  `CREATE TABLE IF NOT EXISTS passkeys (id INTEGER PRIMARY KEY, cred_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, alg INTEGER NOT NULL, public_key TEXT NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS passkey_challenges (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL, ref INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL)`,
  // v22 : comptes Claude connectés (src/auth/oauth.js) et sessions de /admin (src/admin/lock.js). Hash seulement, pas sauvegardés.
  `CREATE TABLE IF NOT EXISTS oauth_codes (code_hash TEXT PRIMARY KEY, key_id INTEGER NOT NULL, redirect_uri TEXT NOT NULL, code_challenge TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS oauth_grants (id INTEGER PRIMARY KEY, key_id INTEGER NOT NULL, secret TEXT NOT NULL, serial INTEGER NOT NULL, created_at TEXT NOT NULL, rotated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used_at TEXT, revoked_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS oauth_tokens (token_hash TEXT PRIMARY KEY, grant_id INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, passkey_id INTEGER NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS comm_activity (kind TEXT NOT NULL, ref_id INTEGER NOT NULL, channel TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, ref_id, channel, day))`,
  // v18 : appels « Claude » (src/calls/). Règles, plages silencieuses et journal. `since` : une règle ignore ce qui la précède.
  `CREATE TABLE IF NOT EXISTS call_rules (id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('alerte', 'sans_reponse', 'message', 'tache_retard')), target TEXT NOT NULL DEFAULT '', words TEXT NOT NULL DEFAULT '', level_id INTEGER REFERENCES task_levels(id) ON DELETE SET NULL, delay_min INTEGER NOT NULL DEFAULT 0, override INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, since TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS call_quiet (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('horaire', 'agenda')), days TEXT NOT NULL DEFAULT '1234567', from_time TEXT NOT NULL DEFAULT '', to_time TEXT NOT NULL DEFAULT '', words TEXT NOT NULL DEFAULT '', duration_min INTEGER NOT NULL DEFAULT 120, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // ref_key : un sujet (message, alerte, échéance d'une tâche) ne donne qu'un appel. closed_at NULL : appel encore vivant.
  `CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, rule_id INTEGER REFERENCES call_rules(id) ON DELETE SET NULL, rule_name TEXT NOT NULL DEFAULT '', rule_type TEXT NOT NULL DEFAULT '', ref_kind TEXT NOT NULL, ref_id INTEGER, ref_key TEXT NOT NULL UNIQUE, group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL, reason TEXT NOT NULL DEFAULT '', override INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL CHECK (status IN ('attente', 'differe', 'sonne', 'decroche', 'manque', 'refuse', 'clos')), attempts INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0, lost INTEGER NOT NULL DEFAULT 0, next_at TEXT, rang_at TEXT, answered_at TEXT, closed_at TEXT, closed_reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS calls_live ON calls(closed_at)`,
  // Lus chaque minute par le Cron des appels : sans index, chaque passage lirait toute la table des messages.
  `CREATE INDEX IF NOT EXISTS comm_messages_reply ON comm_messages(sent_at) WHERE needs_reply = 1`,
  `CREATE INDEX IF NOT EXISTS comm_messages_sent ON comm_messages(sent_at)`,
];

export const DEFAULT_GROUP = "Perso";

let schemaReady = false;

export async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  await migrate(db);
  schemaReady = true;
}

async function addColumn(db, table, column, definition) {
  const cols = (await db.prepare(`PRAGMA table_info(${table})`).all()).results.map((c) => c.name);
  if (cols.includes(column)) return;
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  } catch (e) {
    if (!/duplicate column/i.test(e.message)) throw e; // ajoutée entre-temps par une autre instance
  }
}

// Migrations idempotentes : elles peuvent tourner plusieurs fois, y compris en parallèle sur deux instances.
async function migrate(db) {
  const row = await db.prepare("SELECT value FROM schema_meta WHERE key = 'version'").first();
  const version = row ? Number(row.value) : 0;
  if (version >= SCHEMA_VERSION) return;

  // v3 : groupes. Les données existantes vont dans le groupe racine « Perso ».
  if (version < 3) {
    for (const table of ["projects", "memories", "files"]) await addColumn(db, table, "group_id", "INTEGER REFERENCES groups(id)");
    const ts = now();
    await db.prepare("INSERT OR IGNORE INTO groups(parent_id, name, description, created_at, updated_at) VALUES (NULL, ?, '', ?, ?)")
      .bind(DEFAULT_GROUP, ts, ts).run();
    const perso = await db.prepare("SELECT id FROM groups WHERE parent_id IS NULL AND name = ?").bind(DEFAULT_GROUP).first();
    await db.batch([
      db.prepare("UPDATE projects SET group_id = ? WHERE group_id IS NULL").bind(perso.id),
      db.prepare("UPDATE memories SET group_id = COALESCE((SELECT group_id FROM projects p WHERE p.id = memories.project_id), ?) WHERE group_id IS NULL").bind(perso.id),
      db.prepare("UPDATE files SET group_id = COALESCE((SELECT group_id FROM projects p WHERE p.id = files.project_id), ?) WHERE group_id IS NULL").bind(perso.id),
      db.prepare("CREATE INDEX IF NOT EXISTS projects_group ON projects(group_id)"),
      db.prepare("CREATE INDEX IF NOT EXISTS memories_group ON memories(group_id)"),
      db.prepare("CREATE INDEX IF NOT EXISTS files_group ON files(group_id)"),
    ]);
  }

  // v4 : où est rangé le contenu d'un fichier. « d1 » : morceaux base64 dans file_chunks ; « r2 » : objet f/<id> du bucket FILES.
  if (version < 4) await addColumn(db, "files", "storage", "TEXT NOT NULL DEFAULT 'd1'");

  // v5 : tâches. Types et niveaux par défaut (seulement si vides : ils sont ensuite administrables),
  // case « affiche les rappels » sur les clés, et reprise des souvenirs de type « tache » existants.
  if (version < 5) {
    await addColumn(db, "api_keys", "show_reminders", "INTEGER NOT NULL DEFAULT 1");
    const ts = now();
    if (!(await db.prepare("SELECT 1 FROM task_types LIMIT 1").first()))
      await db.batch([
        db.prepare("INSERT OR IGNORE INTO task_types(name, sync, is_default, position, created_at, updated_at) VALUES ('Tâche', '', 1, 1, ?1, ?1)").bind(ts),
        db.prepare("INSERT OR IGNORE INTO task_types(name, sync, is_default, position, created_at, updated_at) VALUES ('Rendez-vous', 'google', 0, 2, ?1, ?1)").bind(ts),
      ]);
    if (!(await db.prepare("SELECT 1 FROM task_levels LIMIT 1").first()))
      await db.batch([
        db.prepare("INSERT OR IGNORE INTO task_levels(name, marker, position, horizon_days, alert, alert_from, alert_to, repeat_minutes, is_default, created_at, updated_at) VALUES ('critique', '!!', 1, 7, 'alarme', '00:00', '24:00', 60, 0, ?1, ?1)").bind(ts),
        db.prepare("INSERT OR IGNORE INTO task_levels(name, marker, position, horizon_days, alert, alert_from, alert_to, repeat_minutes, is_default, created_at, updated_at) VALUES ('normale', '!', 2, 3, 'notification', '07:00', '24:00', 0, 1, ?1, ?1)").bind(ts),
        db.prepare("INSERT OR IGNORE INTO task_levels(name, marker, position, horizon_days, alert, alert_from, alert_to, repeat_minutes, is_default, created_at, updated_at) VALUES ('basse', '', 3, 0, 'aucune', '07:00', '24:00', 0, 0, ?1, ?1)").bind(ts),
      ]);
    await db.prepare(`INSERT OR IGNORE INTO tasks(memory_id, type_id, level_id, status, created_at, updated_at)
      SELECT id, (SELECT id FROM task_types ORDER BY is_default DESC, position, id LIMIT 1), (SELECT id FROM task_levels ORDER BY is_default DESC, position, id LIMIT 1), 'a_faire', created_at, updated_at
      FROM memories WHERE kind = 'tache'`).run();
  }

  // v6 : alertes ntfy. Dernier envoi (UTC) et accusé de réception (« Vu »), remis à zéro quand l'échéance ou le statut change.
  if (version < 6) {
    await addColumn(db, "tasks", "alert_last", "TEXT");
    await addColumn(db, "tasks", "alert_ack", "INTEGER NOT NULL DEFAULT 0");
  }

  // v7 : synchro Google Agenda. Identifiant de l'événement, date de modification Google vue en dernier, changement local à envoyer.
  if (version < 7) {
    await addColumn(db, "tasks", "gcal_event_id", "TEXT");
    await addColumn(db, "tasks", "gcal_updated", "TEXT");
    await addColumn(db, "tasks", "gcal_dirty", "INTEGER NOT NULL DEFAULT 0");
    await db.prepare("CREATE INDEX IF NOT EXISTS tasks_gcal ON tasks(gcal_event_id)").run();
    await db.prepare("INSERT OR IGNORE INTO google_sync(id) VALUES (1)").run();
  }

  // v8 : habilitation d'une clé à créer des groupes (outil MCP create_group) ; sous-projets (un seul niveau, même groupe que le parent).
  if (version < 8) {
    await addColumn(db, "api_keys", "can_create_groups", "INTEGER NOT NULL DEFAULT 0");
    await addColumn(db, "projects", "parent_id", "INTEGER REFERENCES projects(id) ON DELETE SET NULL");
    await db.prepare("CREATE INDEX IF NOT EXISTS projects_parent ON projects(parent_id)").run();
  }

  // v9 : types de souvenir par défaut, plus ceux déjà utilisés.
  if (version < 9) await seedKinds(db);

  // v10 : module Communications. Les tables sont créées par SCHEMA ; une ligne par canal connu, déconnecté.
  if (version < 10) {
    const ts = now();
    await db.batch(["whatsapp", "gmail", "sms", "call", "notification"].map((c) =>
      db.prepare("INSERT OR IGNORE INTO comm_accounts(channel, status, updated_at) VALUES (?, 'deconnecte', ?)").bind(c, ts)));
  }

  // v11 : le relais ramène désormais les adresses WhatsApp masquées (@lid) au numéro de téléphone. Les conversations
  // privées en @lid déjà découvertes faisaient doublon : celles qui ne sont ni suivies ni liées à un message ou une alerte
  // sont retirées (celles qui servent restent, à fusionner à la main).
  if (version < 11) {
    await db.prepare(`DELETE FROM comm_chats WHERE channel = 'whatsapp' AND kind = 'prive' AND source_id LIKE '%@lid' AND followed = 0
      AND NOT EXISTS (SELECT 1 FROM comm_messages m WHERE m.chat_id = comm_chats.id)
      AND NOT EXISTS (SELECT 1 FROM comm_alerts a WHERE a.chat_id = comm_chats.id)`).run();
  }

  // v12 : V2 du module Communications (suivi automatique, fiches contact). Une fiche personne regroupe toutes ses identités
  // et porte son mode de suivi (auto, toujours, jamais : remplace followed, conservé mais plus lu) ; les noms viennent de
  // trois sources (Memory, carnet Google, nom vu sur WhatsApp ou dans un mail) ; un groupe WhatsApp est une fiche à part
  // (comm_chats.mode) ; une conversation privée pointe vers sa fiche (contact_id). Outlook est retiré.
  if (version < 12) {
    for (const [t, c, d] of [
      ["comm_contacts", "mode", "TEXT NOT NULL DEFAULT 'auto'"], ["comm_contacts", "memory_name", "TEXT NOT NULL DEFAULT ''"],
      ["comm_contacts", "google_name", "TEXT NOT NULL DEFAULT ''"], ["comm_contacts", "seen_name", "TEXT NOT NULL DEFAULT ''"],
      ["comm_contacts", "google_id", "TEXT"], ["comm_contacts", "channels_off", "TEXT NOT NULL DEFAULT ''"], ["comm_contacts", "last_activity_at", "TEXT"],
      ["comm_chats", "mode", "TEXT NOT NULL DEFAULT 'auto'"], ["comm_chats", "contact_id", "INTEGER REFERENCES comm_contacts(id) ON DELETE SET NULL"],
      ["comm_identities", "key", "TEXT"], ["comm_messages", "flags", "INTEGER NOT NULL DEFAULT 0"],
    ]) await addColumn(db, t, c, d);
    await db.batch([
      db.prepare("CREATE INDEX IF NOT EXISTS comm_identities_key ON comm_identities(key)"),
      db.prepare("CREATE INDEX IF NOT EXISTS comm_chats_contact ON comm_chats(contact_id)"),
      db.prepare("UPDATE comm_contacts SET mode = 'toujours' WHERE followed = 1 AND mode = 'auto'"),
      db.prepare("UPDATE comm_chats SET mode = 'toujours' WHERE followed = 1 AND mode = 'auto' AND kind IN ('groupe', 'salon')"),
      // Nom vu sur le canal : WhatsApp et Gmail seulement (les noms des SMS et appels viennent du carnet du téléphone).
      db.prepare("UPDATE comm_contacts SET seen_name = name WHERE seen_name = '' AND EXISTS (SELECT 1 FROM comm_identities i WHERE i.contact_id = comm_contacts.id AND i.channel IN ('whatsapp', 'gmail'))"),
      db.prepare(`UPDATE comm_chats SET contact_id = (SELECT i.contact_id FROM comm_identities i WHERE i.channel = CASE WHEN comm_chats.channel IN ('sms', 'call') THEN 'tel' ELSE comm_chats.channel END
        AND i.address = comm_chats.source_id) WHERE kind = 'prive' AND contact_id IS NULL`),
      db.prepare("UPDATE comm_contacts SET last_activity_at = (SELECT MAX(sent_at) FROM comm_messages x WHERE x.contact_id = comm_contacts.id) WHERE last_activity_at IS NULL"),
      db.prepare("DELETE FROM comm_accounts WHERE channel = 'outlook'"),
    ]);
    // Conversation privée suivie : ses réglages passent à la fiche de la personne (l'unité de suivi est la personne).
    const priv = (await db.prepare(`SELECT ch.contact_id, ch.priority, ch.instruction, ch.project_id, ch.group_id, c.mode FROM comm_chats ch JOIN comm_contacts c ON c.id = ch.contact_id
      WHERE ch.kind = 'prive' AND ch.followed = 1`).all()).results;
    for (const p of priv) {
      if (p.mode === "toujours") continue;
      await db.prepare("UPDATE comm_contacts SET mode = 'toujours', priority = ?, instruction = CASE WHEN instruction = '' THEN ? ELSE instruction END, project_id = COALESCE(project_id, ?), group_id = COALESCE(?, group_id) WHERE id = ?")
        .bind(p.priority, p.instruction, p.project_id, p.group_id, p.contact_id).run();
    }
    await backfillKeys(db);
    await db.prepare(`UPDATE comm_chats SET group_id = (SELECT group_id FROM comm_contacts c WHERE c.id = comm_chats.contact_id)
      WHERE contact_id IS NOT NULL AND kind = 'prive' AND (SELECT group_id FROM comm_contacts c WHERE c.id = comm_chats.contact_id) IS NOT NULL`).run();
    await refreshNames(db);
  }

  // v13 : début du comptage des volumes par fiche (avant, rien n'était compté) : l'écran dit « depuis 1 h » au lieu de
  // laisser croire à 0 message sur 30 jours.
  if (version < 13) await db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('comm_volumes_since', ?)").bind(now()).run();
  // v14 : les robots (mails hors onglet Principale) n'ont plus de fiche. Retire celles déjà créées, si elles n'ont aucun
  // réglage, aucun lien (Google, Memory, conversation) ni message gardé, et seulement des adresses Gmail de robots.
  if (version < 14) {
    const robots = `SELECT c.id FROM comm_contacts c WHERE c.mode = 'auto' AND c.priority = 'normal' AND c.instruction = '' AND c.project_id IS NULL
      AND c.google_id IS NULL AND c.memory_name = '' AND c.channels_off = ''
      AND EXISTS (SELECT 1 FROM comm_identities i WHERE i.contact_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM comm_identities i WHERE i.contact_id = c.id AND (i.channel <> 'gmail' OR (i.address <> 'calendar-notification@google.com'
        AND NOT EXISTS (SELECT 1 FROM comm_senders s WHERE s.address = i.address AND s.other_tab = 1))))
      AND NOT EXISTS (SELECT 1 FROM comm_messages m WHERE m.contact_id = c.id) AND NOT EXISTS (SELECT 1 FROM comm_chats ch WHERE ch.contact_id = c.id)`;
    const ids = (await db.prepare(robots).all()).results.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90), q = part.map(() => "?").join(",");
      await db.batch([
        db.prepare(`DELETE FROM comm_activity WHERE kind = 'contact' AND ref_id IN (${q})`).bind(...part),
        db.prepare(`DELETE FROM comm_identities WHERE contact_id IN (${q})`).bind(...part),
        db.prepare(`DELETE FROM comm_contacts WHERE id IN (${q})`).bind(...part),
      ]);
    }
  }

  // v17 : secrétaire proactif. Où en est chaque conversation (texte tenu à jour par l'analyse), alertes urgentes, alertes
  // closes par un autre message (raison, message qui le montre).
  if (version < 17) {
    for (const [t, c, d] of [
      ["comm_chats", "state", "TEXT NOT NULL DEFAULT ''"], ["comm_chats", "state_at", "TEXT"],
      ["comm_alerts", "urgent", "INTEGER NOT NULL DEFAULT 0"], ["comm_alerts", "closed_by", "INTEGER"], ["comm_alerts", "closed_reason", "TEXT NOT NULL DEFAULT ''"],
    ]) await addColumn(db, t, c, d);
  }

  // v18 : appels « Claude ». Départ prudent : une règle (tâche du niveau le plus critique, 30 min de retard), silence la nuit
  // et pendant les rendez-vous « cours ». Le reste se règle dans /admin › Appels ou à la voix.
  if (version < 18) {
    const ts = now();
    await db.batch([
      db.prepare("INSERT INTO call_rules(name, type, delay_min, since, created_at, updated_at) SELECT 'Tâche critique en retard', 'tache_retard', 30, ?1, ?1, ?1 WHERE NOT EXISTS (SELECT 1 FROM call_rules)").bind(ts),
      db.prepare("INSERT INTO call_quiet(name, kind, from_time, to_time, words, created_at, updated_at) SELECT v.n, v.k, v.f, v.t, v.w, ?1, ?1 FROM (SELECT 'Nuit' n, 'horaire' k, '22:00' f, '07:00' t, '' w UNION ALL SELECT 'Cours', 'agenda', '', '', 'cours') v WHERE NOT EXISTS (SELECT 1 FROM call_quiet)").bind(ts),
    ]);
  }

  // v19 : règle d'appel limitée aux alertes urgentes. Une criticité posée sur une règle d'alerte était ignorée : elle devient ce filtre.
  if (version < 19) {
    await addColumn(db, "call_rules", "urgent", "INTEGER NOT NULL DEFAULT 0");
    await db.prepare("UPDATE call_rules SET urgent = 1, level_id = NULL WHERE type = 'alerte' AND level_id IS NOT NULL").run();
  }

  // v20 : droit d'envoyer un message WhatsApp, clé par clé, refusé par défaut.
  if (version < 20) await addColumn(db, "api_keys", "can_send", "INTEGER NOT NULL DEFAULT 0");

  // v22 : ancienne adresse d'une clé (/<clé>/mcp) coupée une fois le compte connecté sans secret.
  if (version < 22) await addColumn(db, "api_keys", "url_off", "INTEGER NOT NULL DEFAULT 0");

  // v23 : priorité « maximale » (critique + top, car la contrainte de `priority` ne se change pas) et rythme propre à une fiche.
  if (version < 23) for (const t of ["comm_contacts", "comm_chats"]) {
    await addColumn(db, t, "top", "INTEGER NOT NULL DEFAULT 0");
    await addColumn(db, t, "freq_min", "INTEGER");
  }

  // v24 : appli Coach. Droit de lire et d'agir, par appareil ; nombre de relances affiché sur une carte.
  if (version < 24) {
    await addColumn(db, "comm_devices", "coach", "INTEGER NOT NULL DEFAULT 0");
    await addColumn(db, "tasks", "alert_count", "INTEGER NOT NULL DEFAULT 0");
  }

  // v25 : jeton Firebase de chaque téléphone.
  if (version < 25) await addColumn(db, "comm_devices", "push_token", "TEXT");

  // v26 : sonneries que le téléphone n'a jamais reçues (hors réseau, en veille).
  if (version < 26) await addColumn(db, "calls", "lost", "INTEGER NOT NULL DEFAULT 0");

  // v27 : clé de signature d'un téléphone (débloquée par l'empreinte), pour valider un envoi dans Coach. `sign_new` : proposée
  // par l'appli ; `sign_key` : autorisée dans /admin, la seule qui compte.
  if (version < 27) for (const c of ["sign_new", "sign_key"]) await addColumn(db, "comm_devices", c, "TEXT");

  // v28 : un message déjà lu et qui n'attend rien ne fait pas sonner. `read_at` : lu sur le téléphone ; `expects` : ce que
  // l'alerte attend (reponse, action, info ; vide : inconnu, donc sonne) ; `asked` : rappel demandé par Nicolas.
  if (version < 28) {
    await addColumn(db, "comm_messages", "read_at", "TEXT");
    await addColumn(db, "comm_alerts", "expects", "TEXT NOT NULL DEFAULT ''");
    await addColumn(db, "calls", "asked", "INTEGER NOT NULL DEFAULT 0");
  }

  await db.prepare("INSERT INTO schema_meta(key, value) VALUES ('version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(SCHEMA_VERSION)).run();
}

// Réservé aux tests : force une nouvelle vérification du schéma.
export function resetSchemaCache() {
  schemaReady = false;
}
