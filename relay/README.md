# Relais WhatsApp (module Communications)

Petit serveur Go qui lit un compte WhatsApp perso comme un appareil lié (WhatsApp Web), avec
[whatsmeow](https://github.com/tulir/whatsmeow). Il tourne dans un Cloudflare Container piloté par le Durable Object
`CommRelay` (`src/comm/relay.js`), réveillé seulement le temps d'une synchro, puis arrêté.

- Envoi seulement sur demande : les messages texte de `send`, confirmés par l'utilisateur (`src/comm/send.js`), partent après
  la réception, sur la même connexion. Une synchro ordinaire n'envoie rien. Aucune autre modification du compte. Un message illisible (clé de chiffrement absente)
  est redemandé à l'expéditeur, puis au téléphone du compte ; la synchro attend jusqu'à 20 s. S'il le reste, il est
  transmis avec le texte « [message illisible : à lire sur le téléphone] », remplacé plus tard si le vrai arrive.
- Sans état : la session (fichier SQLite de whatsmeow, gzip + base64) arrive avec chaque appel et repart dans la réponse.
- Journaux : jamais de texte de message, seulement des compteurs.

## Contrat HTTP (port 8080)

| Route | Corps | Réponse |
|---|---|---|
| `POST /sync` | `{ session, since, max_seconds, send?: [{ id, to, text }] }` | `{ status: ok \| logged_out \| error, session, chats, messages, sent?: [{ id, status: ok \| erreur \| incertain, sent_at, error }], error }` |
| `POST /link` | `{ session: null }` | `{ status: "qr", qr, expires_in }`, puis `{ status: "linked", session }` |
| `GET /health` | — | `200` |

## Fichiers

| Fichier | Rôle |
|---|---|
| `server.go` | Routes HTTP, synchro, liaison par QR code |
| `normalize.go` | Conversion vers le message normalisé (conversations ignorées, coupe à 4 000 caractères, médias) |
| `unreadable.go` | Messages non déchiffrés : attente des renvois, signalement de ce qui reste illisible |
| `session.go` | Session ↔ fichier SQLite |
| `wa.go` | Interface avec la bibliothèque WhatsApp |
| `wa_whatsmeow.go` | Implémentation whatsmeow (étiquette `whatsmeow`) |
| `wa_stub.go` | Remplaçant sans whatsmeow, pour les tests |

## Tests et build

```sh
cd relay
go test ./...                       # sans réseau, bibliothèque WhatsApp simulée
docker build -t memory-relay .      # télécharge whatsmeow, compile avec -tags whatsmeow
```

Les versions sont figées dans `go.mod` et `go.sum` : le build ne télécharge que ces versions, et vérifie leurs sommes.
Pour mettre à jour whatsmeow (avec Go 1.26 ou plus), sur une branche :

```sh
go get go.mau.fi/whatsmeow@latest && go mod tidy && go test ./...
```

puis committer `go.mod` et `go.sum` dans une PR, relue avant fusion.

## Essai local

```sh
docker run --rm -p 8080:8080 memory-relay
curl -s -XPOST localhost:8080/link -d '{"session":null}'   # QR code (texte) à afficher, puis « linked » avec la session
```
