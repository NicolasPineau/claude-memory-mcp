package main

import (
	"testing"
	"time"
)

func TestUnreadable(t *testing.T) {
	u := newUnreadable()
	if u.waiting(t0) {
		t.Fatal("rien à attendre")
	}
	a := RawMessage{ID: "A", ChatJID: "1@g.us", SenderJID: "33600000001@s.whatsapp.net", SenderName: "Paul", Timestamp: t0}
	b := RawMessage{ID: "B", ChatJID: "1@g.us", SenderJID: "33600000002@s.whatsapp.net", Timestamp: t0}
	u.add(a, t0)
	u.add(a, t0.Add(time.Second)) // renvoi lui aussi illisible : une seule entrée
	u.add(b, t0)
	u.add(RawMessage{ID: "S", ChatJID: "status@broadcast"}, t0) // statut : ignoré
	if !u.waiting(t0.Add(5*time.Second)) || u.waiting(t0.Add(retryWait)) {
		t.Fatal("attente bornée à retryWait")
	}
	b.Text = "bonjour"
	u.read(b)                                      // renvoi réussi
	u.add(b, t0)                                   // événement illisible en retard : sans effet
	u.read(RawMessage{ID: "K", ChatJID: "1@g.us"}) // clé seule, sans contenu…
	k := RawMessage{ID: "K", ChatJID: "1@g.us", Timestamp: t0}
	u.add(k, t0) // … puis texte illisible : signalé
	if _, ok := u.bad["1@g.us/K"]; !ok {
		t.Fatal("K attendu")
	}
	k.Text = "lu au renvoi"
	u.read(k)
	left := u.left()
	if len(left) != 1 || left[0].ID != "A" || left[0].Text != unreadableText {
		t.Fatal(left)
	}
	if u.waiting(t0) {
		t.Fatal("plus rien à attendre")
	}
	msgs, _ := normalize(left, []RawChat{{JID: "1@g.us", Name: "Groupe"}}, time.Time{})
	if len(msgs) != 1 || msgs[0].Text != unreadableText || msgs[0].Author.Name != "Paul" || msgs[0].SourceID != "1@g.us/A" {
		t.Fatal(msgs)
	}
	if n, e := tally(append(left, RawMessage{ID: "R"}, b)); n != 1 || e != 1 {
		t.Fatal(n, e)
	}
}

// Un sondage ou un événement posté par Nicolas dans un groupe arrive en texte ; un type inconnu laisse une trace au journal.
func TestListedAndUnknown(t *testing.T) {
	poll := listed("[sondage]", "Qui vient samedi ?", []string{"Oui", " ", "Non"})
	if poll != "[sondage] Qui vient samedi ?\n- Oui\n- Non" {
		t.Fatalf("sondage : %q", poll)
	}
	msgs, _ := normalize([]RawMessage{{ID: "P", ChatJID: "1-2@g.us", SenderJID: "33600000000@s.whatsapp.net", FromMe: true, Text: poll}}, nil, time.Time{})
	if len(msgs) != 1 || !msgs[0].FromMe || msgs[0].Text != poll || msgs[0].Chat.Kind != "groupe" {
		t.Fatalf("message perdu : %+v", msgs)
	}
	got := unknownTypes([]RawMessage{{Unknown: "messageContextInfo reactionMessage"}, {Unknown: "stickerPackMessage"}, {Unknown: "stickerPackMessage"}, {Unknown: "x", Text: "lu"}})
	if got != "stickerPackMessage ×2" {
		t.Fatalf("types : %q", got)
	}
}
