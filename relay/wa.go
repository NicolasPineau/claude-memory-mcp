package main

import (
	"context"
	"errors"
	"time"
)

// Interface entre le serveur HTTP et la bibliothèque WhatsApp (whatsmeow en production, fausse en test).
// L'implémentation whatsmeow est dans wa_whatsmeow.go (étiquette de compilation « whatsmeow », voir Dockerfile).

// ErrLoggedOut : la session n'est plus valide (appareil délié depuis le téléphone).
var ErrLoggedOut = errors.New("session WhatsApp déliée")

// RawMessage : message tel que lu par la bibliothèque, avant normalisation.
type RawMessage struct {
	ID         string
	ChatJID    string
	SenderJID  string
	SenderName string
	FromMe     bool
	Timestamp  time.Time
	Text       string
	Media      string // "", photo, vocal, video, document, autre
	ReplyTo    string // identifiant du message cité
	Unknown    string // type(s) WhatsApp non repris, pour le journal (jamais le contenu)
	MentionsMe bool   // le message mentionne le compte lié (@Nicolas)
	ReplyToMe  bool   // le message cite un message du compte lié
	// History : message venu d'une synchro d'historique (events.HistorySync), pas d'une livraison en direct.
	// WhatsApp peut renvoyer l'historique ; un message en direct, lui, n'est livré qu'une fois.
	History bool
}

// RawChat : conversation vue (nom, membres), pour la découverte.
type RawChat struct {
	JID     string
	Name    string
	Members int
	// Participants : pour un groupe sans sujet seulement (nommé alors par ses membres, comme dans WhatsApp), sans le compte lié.
	Participants []string
}

// Outgoing : message texte à envoyer, dicté et confirmé par l'utilisateur. ID est choisi par le Worker : renvoyé avec le même
// identifiant, un message n'apparaît qu'une fois.
type Outgoing struct {
	ID   string `json:"id"`
	To   string `json:"to"`
	Text string `json:"text"`
}

// SendResult : issue d'un envoi. « incertain » : WhatsApp n'a pas confirmé, le message est peut-être parti.
type SendResult struct {
	ID     string `json:"id"`
	Status string `json:"status"` // ok, erreur, incertain
	SentAt string `json:"sent_at,omitempty"`
	Error  string `json:"error,omitempty"`
}

// RawRead : messages que l'utilisateur a lus sur son téléphone (accusé de lecture reçu par les appareils liés).
type RawRead struct {
	ChatJID string
	IDs     []string
	At      time.Time
}

// PairEvent : étape de la liaison par QR code.
type PairEvent struct {
	Code    string
	Timeout time.Duration
	Done    bool
	Err     error
}

type WA interface {
	// Open ouvre la base de session (fichier SQLite) ; un fichier absent donne un appareil non lié.
	Open(ctx context.Context, dbPath string) error
	LoggedIn() bool
	// Collect se connecte, reçoit les messages en attente, et rend la main quand plus rien n'arrive depuis `idle`
	// ou quand ctx expire. Renvoie ErrLoggedOut si la session est refusée. Les messages de `send` partent ensuite, sur la
	// même connexion : une connexion à part recevrait des messages entrants sans les rendre, et ils seraient perdus.
	Collect(ctx context.Context, idle time.Duration, send []Outgoing) ([]RawMessage, []RawChat, []RawRead, []SendResult, error)
	// StartPairing se connecte sans session et rend les QR codes successifs, puis Done.
	StartPairing(ctx context.Context) (<-chan PairEvent, error)
	// Close déconnecte et ferme la base (le fichier est alors complet).
	Close() error
}

// newWA est fourni par wa_whatsmeow.go (production) ou wa_stub.go (compilation sans whatsmeow).
var newWA func() WA
