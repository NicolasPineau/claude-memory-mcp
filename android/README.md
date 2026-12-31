# Coach (appli Android, ex « Memory compagnon »)

Deux rôles dans la même appli : **Coach** (écran « Maintenant », cartes, note dictée, « Mes notes »), et la remontée des
SMS, appels et notifications décrite plus bas. Coach demande le droit « Coach » pour l'appareil : /admin › Canaux ›
Connexions › Appareils, case « Coach ». Sans lui, le serveur refuse toute lecture (403).

| Fichier | Rôle |
|---|---|
| `CoachActivity.kt` | Écrans (Jetpack Compose) : Maintenant, Note vocale, Mes notes, Réglages |
| `Coach.kt` | Appels à `/app/*`, notes en attente de réseau, cartes de notification (une par tâche, mise à jour sur place) |
| `Push.kt` | Firebase, réglé par le serveur (aucun `google-services.json` dans le dépôt) : arrivée d'un appel ou d'un message, sonnerie (d'abord dans les écouteurs s'il y en a, puis aussi sur le téléphone au bout de 15 s) |
| `CallActivity.kt` | Écran d'appel : décrocher (empreinte ou code, option dans Réglages), puis Claude en vocal ; Coach ne dit rien |
| `SendActivity.kt` | Message WhatsApp à valider : s'ouvre seul par-dessus Claude, demande l'empreinte (ou le code), se referme ; clé de signature du téléphone (`SendKey`). Android 11 ou plus, sinon la page web |
| `VoiceService.kt` | Accessibilité, limitée à l'appli Claude : appuie sur « Mode vocal » dans les 20 s après un décroché |
| `VoiceRight.kt` | Autorisation du mode vocal coupée par Android : remise toute seule (droit donné une fois par adb, voir plus bas), sinon notification avec un bouton pour la remettre |

Google ne transporte qu'un type et un numéro ; le contenu est lu ensuite sur le serveur. Si Coach n'affiche pas une
notification en 3 minutes, le serveur l'envoie par ntfy.

### Relier Firebase (une fois, gratuit)

1. <https://console.firebase.google.com> : créer un projet (sans Google Analytics).
2. Ajouter une application Android, nom du package `fr.memoire.compagnon`, télécharger `google-services.json`.
3. Paramètres du projet › Comptes de service › Générer une nouvelle clé privée.
4. /admin › Canaux › Connexions › « Sonnerie de Coach (Firebase) » : déposer les deux fichiers, puis effacer la clé privée du téléphone.
5. Dans Coach : Réglages › Vérifier la connexion, puis Essayer un appel.

### Envoyer un message avec l'empreinte, sans notification à toucher (une fois)

1. Dans Coach : Réglages › Vérifier la connexion (le téléphone propose sa clé).
2. /admin › Canaux › Connexions › Appareils : cocher « Envoi » sur ce téléphone.

Tant que la case n'est pas cochée, Coach ouvre la page web de validation, comme avant.

Appli Android du module Communications de Memory. Elle lit les **SMS reçus et envoyés**, les **appels manqués** et les
**notifications** des applis (LinkedIn, Messenger, Instagram…), puis les pousse au Worker
(`POST /comm/ingest`). Elle ne reçoit aucune commande.
Pour WhatsApp, elle signale seulement **qui** vient d'écrire (`POST /comm/signal`, jamais le texte) : le serveur ne réveille
son relais WhatsApp qu'à ce moment-là. Toutes les 15 min environ, elle confirme aussi qu'elle écoute bien les notifications.

- Jamais envoyés : notifications de ntfy (sinon chaque alerte reviendrait), des applis déjà couvertes (WhatsApp, Gmail,
  SMS, téléphone), des applis bancaires, et tout SMS ou notification qui contient un **code de validation**. La liste
  d'exclusions se modifie dans l'appli.
- V2 : Outlook est retiré (plus aucun canal pro) et **exclu par défaut**, y compris dans une liste d'exclusions
  enregistrée avant la mise à jour (ajouté une fois ; on peut l'en retirer, ses notifications sont alors des
  notifications comme les autres). Côté serveur, les SMS et appels des numéros actifs depuis 30 jours sont suivis
  automatiquement (interrupteur « Téléphone ») ; les notifications ne sont gardées que pour une fiche suivie « toujours ».
  Le nom du carnet du téléphone n'est jamais repris par le serveur (il peut venir d'un autre compte) : le nom vient du
  carnet Google de Nicolas.
- APK : construit et testé par le workflow « Appli Android » sur chaque PR qui touche `android/` (artefact à
  télécharger depuis l'exécution GitHub Actions).
- File locale : lots de 100 messages au plus, envoi dès réception si le réseau est là, sinon toutes les 15 min ;
  un message n'est retiré qu'après un 200 ; gardé 7 jours au plus.
- Sécurité : HTTPS obligatoire (trafic en clair interdit), clé d'appareil chiffrée par le Keystore Android, envoyée
  dans l'en-tête `Authorization`, jamais dans l'URL. Une clé révoquée dans /admin arrête l'appli (401).

Pas de Google Play : Play réserve `READ_SMS` et `READ_CALL_LOG` aux applis SMS ou Téléphone par défaut. L'APK
s'installe à la main (sideload).

## Construire l'APK

Il faut le SDK Android (le plus simple : Android Studio) et un JDK 17 ou plus.

1. Ouvrir le dossier `android/` dans Android Studio (il crée `local.properties` avec le chemin du SDK), ou créer ce
   fichier à la main : `sdk.dir=/chemin/vers/Android/sdk`. Sans SDK, seul le module `core` est construit.
2. Construire :
   ```sh
   cd android
   ./gradlew :core:test          # tests JVM de la conversion SMS / appel / notification
   ./gradlew :app:assembleDebug  # APK : app/build/outputs/apk/debug/app-debug.apk
   ```
   L'APK de debug suffit pour un usage personnel (signé avec la clé de debug d'Android Studio).

## Installer sur le téléphone

1. Copier `app-debug.apk` sur le téléphone (ou `adb install app/build/outputs/apk/debug/app-debug.apk`) et l'ouvrir ;
   accepter l'installation depuis cette source.
2. **Android 13 et plus** : l'accès aux notifications est bloqué pour une appli installée hors magasin. Paramètres ›
   Applis › Memory compagnon › ⋮ (Plus) › **Autoriser les paramètres restreints**.
3. Dans l'appli :
   - « Autoriser SMS, journal d'appels, contacts » ;
   - « Accès aux notifications » : activer Memory compagnon ;
   - « Ne pas optimiser la batterie » (sinon Android peut arrêter l'appli) ;
   - /admin › Canaux › Appareils › « Créer une clé » : ouvert sur le téléphone, « Copier la configuration » puis, dans
     l'appli, « Coller la configuration » (le presse-papiers est vidé ensuite) ; ouvert sur un ordinateur, « Scanner le
     QR code » dans l'appli.
4. « Envoyer maintenant », puis vérifier dans /admin › Canaux : l'appareil passe au vert, les canaux SMS, Appels et
   Notifications passent à « connecté » dès le premier envoi, les contacts apparaissent (à suivre pour que leurs
   messages soient gardés).

## Autorisation du mode vocal remise toute seule

Certains téléphones coupent l'autorisation d'accessibilité au redémarrage ou en cours de journée. Coach peut la remettre, si on
lui en donne le droit une fois, depuis un ordinateur (débogage USB activé sur le téléphone) :

```sh
adb shell pm grant fr.memoire.compagnon android.permission.WRITE_SECURE_SETTINGS
```

Le droit reste après une mise à jour ou un redémarrage ; il est à redonner si Coach est désinstallé. Le retirer : la même
commande avec `revoke`. Coach ne touche qu'à son propre service, cinq fois par heure au plus ; interrupteur dans Réglages.

## Structure

| Dossier | Rôle |
|---|---|
| `core/` | Kotlin pur (testé sur la JVM) : message normalisé et JSON, conversion SMS / appel / notification, numéros E.164, filtres (exclusions, codes de validation), lots, reprises, lecture du QR code |
| `app/` | Appli : `SmsReceiver`, `NotificationService`, appels manqués (`missedCalls`), file locale (`OutQueue`), envoi (`SyncWorker`, WorkManager), réglages chiffrés (`Prefs`), écran unique (`MainActivity`) |

Écran unique : adresse du Worker, clé d'appareil, état des permissions, date du dernier envoi, messages en attente,
exclusions. Les messages Android 15 qui portent un code à usage unique sont de toute façon masqués aux applis de ce type.
