package main

import (
	"strings"
	"time"
	"unicode/utf8"
)

// Message normalisé, même format pour tous les canaux (voir la spec du module Communications).
type ChatRef struct {
	SourceID string `json:"source_id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Members  int    `json:"members,omitempty"`
}

type Author struct {
	Address string `json:"address"`
	Name    string `json:"name"`
}

type Message struct {
	Channel  string  `json:"channel"`
	SourceID string  `json:"source_id"`
	Chat     ChatRef `json:"chat"`
	Author   Author  `json:"author"`
	FromMe   bool    `json:"from_me"`
	SentAt   string  `json:"sent_at"`
	Text     string  `json:"text"`
	Kind     string  `json:"kind,omitempty"`
	ReplyTo  string  `json:"reply_to,omitempty"`
	// Suivi de base des groupes (V2) : seuls les messages qui mentionnent Nicolas, répondent à ses messages ou
	// demandent quelque chose à tout le groupe peuvent alerter.
	MentionsMe bool `json:"mentions_me,omitempty"`
	ReplyToMe  bool `json:"reply_to_me,omitempty"`
}

type Chat struct {
	SourceID      string `json:"source_id"`
	Name          string `json:"name"`
	Kind          string `json:"kind"`
	Members       int    `json:"members,omitempty"`
	LastMessageAt string `json:"last_message_at,omitempty"`
	// Participants : numéros (JID) d'un groupe sans sujet, sans le compte lié.
	Participants []string `json:"participants,omitempty"`
}

const maxText = 4000

var mediaLabel = map[string]string{"photo": "[photo]", "vocal": "[vocal]", "video": "[vidéo]", "document": "[document]", "autre": "[autre]"}

// chatKind : « groupe » pour un JID @g.us, « prive » sinon. Statuts et listes de diffusion : ignorés ("").
func chatKind(jid string) string {
	switch {
	case strings.HasSuffix(jid, "@g.us"):
		return "groupe"
	case strings.HasSuffix(jid, "@broadcast"), strings.HasSuffix(jid, "@newsletter"), jid == "":
		return ""
	default:
		return "prive"
	}
}

// bareJID retire l'appareil (« 33600000000:12@s.whatsapp.net » → « 33600000000@s.whatsapp.net »).
func bareJID(jid string) string {
	at := strings.LastIndex(jid, "@")
	if at < 0 {
		return jid
	}
	user := jid[:at]
	if i := strings.Index(user, ":"); i >= 0 {
		user = user[:i]
	}
	return user + jid[at:]
}

func cut(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}

func iso(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

// historyWindow : sans curseur (première synchro, nouvelle liaison), l'historique renvoyé par WhatsApp n'est repris que
// sur cette durée. Le reste ne sert qu'à la découverte (conversations, date du dernier message).
const historyWindow = 7 * 24 * time.Hour

// historySince : borne appliquée aux messages d'historique.
func historySince(since, now time.Time) time.Time {
	if since.IsZero() {
		return now.Add(-historyWindow)
	}
	return since
}

// normalize convertit les messages bruts : conversations ignorées écartées, texte coupé à 4 000 caractères, média sans
// texte remplacé par « [photo] », « [vocal] »…
// `since` ne s'applique qu'aux messages d'historique (History) : WhatsApp ne livre un message en direct qu'une seule
// fois, et sa date peut être antérieure au curseur (livraison en retard, même seconde que le dernier message vu).
// L'écarter le perdrait pour de bon ; un doublon, lui, est sans effet (le Worker dédoublonne).
// Renvoie aussi la liste des conversations vues (avec la date du dernier message).
func normalize(raw []RawMessage, chats []RawChat, since time.Time) ([]Message, []Chat) {
	info := map[string]RawChat{}
	for _, c := range chats {
		info[bareJID(c.JID)] = c
	}
	last := map[string]time.Time{}
	seen := map[string]bool{}
	out := []Message{}
	for _, m := range raw {
		chat := bareJID(m.ChatJID)
		kind := chatKind(chat)
		if kind == "" || m.ID == "" {
			continue
		}
		if m.Timestamp.After(last[chat]) {
			last[chat] = m.Timestamp
		}
		if m.History && !since.IsZero() && !m.Timestamp.After(since) {
			continue
		}
		id := chat + "/" + m.ID
		if seen[id] {
			continue
		}
		seen[id] = true
		text := strings.TrimSpace(m.Text)
		mk := m.Media
		if mk == "" {
			mk = "texte"
		}
		if label, ok := mediaLabel[m.Media]; ok {
			if text == "" {
				text = label
			} else {
				text = label + " " + text
			}
		}
		if text == "" {
			continue // réaction, message système : rien à garder
		}
		ci := info[chat]
		name := ci.Name
		author := Author{Address: bareJID(m.SenderJID), Name: m.SenderName}
		if kind == "prive" && name == "" && !m.FromMe {
			name = m.SenderName
		}
		msg := Message{
			Channel: "whatsapp", SourceID: id,
			Chat:   ChatRef{SourceID: chat, Name: name, Kind: kind, Members: ci.Members},
			Author: author, FromMe: m.FromMe, SentAt: iso(m.Timestamp), Text: cut(text, maxText), Kind: mk,
			MentionsMe: m.MentionsMe, ReplyToMe: m.ReplyToMe,
		}
		if m.ReplyTo != "" {
			msg.ReplyTo = chat + "/" + m.ReplyTo
		}
		out = append(out, msg)
	}
	list := []Chat{}
	done := map[string]bool{}
	add := func(jid, name string, members int, participants []string) {
		jid = bareJID(jid)
		k := chatKind(jid)
		if k == "" || done[jid] {
			return
		}
		done[jid] = true
		c := Chat{SourceID: jid, Name: name, Kind: k, Members: members}
		if name == "" && k == "groupe" {
			for _, p := range participants {
				c.Participants = append(c.Participants, bareJID(p))
			}
		}
		if t, ok := last[jid]; ok {
			c.LastMessageAt = iso(t)
		}
		list = append(list, c)
	}
	for _, c := range chats {
		add(c.JID, c.Name, c.Members, c.Participants)
	}
	for _, m := range out {
		add(m.Chat.SourceID, m.Chat.Name, 0, nil)
	}
	return out, list
}

// Read : messages lus par l'utilisateur, désignés comme dans Message (source_id), et heure de lecture.
type Read struct {
	SourceIDs []string `json:"source_ids"`
	ReadAt    string   `json:"read_at"`
}

func normalizeReads(raw []RawRead) []Read {
	out := []Read{}
	for _, r := range raw {
		chat := bareJID(r.ChatJID)
		if chatKind(chat) == "" || r.At.IsZero() {
			continue
		}
		ids := []string{}
		for _, id := range r.IDs {
			if id != "" {
				ids = append(ids, chat+"/"+id)
			}
		}
		if len(ids) > 0 {
			out = append(out, Read{SourceIDs: ids, ReadAt: iso(r.At)})
		}
	}
	return out
}
