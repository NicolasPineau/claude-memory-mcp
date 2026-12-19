# Relais WhatsApp (module Communications)

Petit serveur Go qui lit un compte WhatsApp perso comme un appareil lié (WhatsApp Web), avec
[whatsmeow](https://github.com/tulir/whatsmeow). Il tourne dans un Cloudflare Container piloté par le Durable Object
`CommRelay` (`src/comm/relay.js`), réveillé seulement le temps d'une synchro, puis arrêté.

- Lecture seule : aucun envoi, aucune modification du compte.
- Sans état : la session (fichier SQLite de whatsmeow, gzip + base64) arrive avec chaque appel et repart dans la réponse.
- Journaux : jamais de texte de message, seulement des compteurs.

## Contrat HTTP (port 8080)

| Route | Corps | Réponse |
|---|---|---|
| `POST /sync` | `{ session, since, max_seconds }` | `{ status: ok \| logged_out \| error, session, chats, messages, error }` |
| `POST /link` | `{ session: null }` | `{ status: "qr", qr, expires_in }`, puis `{ status: "linked", session }` |
| `GET /health` | — | `200` |

## Fichiers

| Fichier | Rôle |
|---|---|
| `server.go` | Routes HTTP, synchro, liaison par QR code |
| `normalize.go` | Conversion vers le message normalisé (conversations ignorées, coupe à 4 000 caractères, médias) |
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

Le dépôt ne contient pas de `go.sum` : le Dockerfile résout `whatsmeow@latest` à chaque build. Pour figer les versions,
lancer une fois en local (avec Go 1.24 ou plus) :

```sh
go get go.mau.fi/whatsmeow@latest github.com/mattn/go-sqlite3@latest && go mod tidy
```

puis committer `go.mod` et `go.sum`, et retirer la ligne `go get … && go mod tidy` du Dockerfile.

## Essai local

```sh
docker run --rm -p 8080:8080 memory-relay
curl -s -XPOST localhost:8080/link -d '{"session":null}'   # QR code (texte) à afficher, puis « linked » avec la session
```
