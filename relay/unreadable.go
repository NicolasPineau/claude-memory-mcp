package main

import "time"

// Messages reçus mais non déchiffrés (clé absente, typiquement au premier message d'une personne dans un groupe).
// whatsmeow demande alors un renvoi à l'expéditeur, puis au téléphone de Nicolas : la synchro patiente un peu. Ce qui
// reste illisible est transmis avec unreadableText à la place du texte, jamais perdu en silence. Si le vrai message
// arrive à une synchro suivante, le Worker remplace ce texte (même source_id).

// unreadableText : même valeur que UNREADABLE dans src/comm/store.js.
const unreadableText = "[message illisible : à lire sur le téléphone]"

// retryWait : attente maximale des renvois, à partir du premier message illisible de la synchro.
const retryWait = 20 * time.Second

type unreadable struct {
	first time.Time
	got   map[string]bool // messages lus pendant cette synchro
	order []string
	bad   map[string]RawMessage
}

func newUnreadable() *unreadable {
	return &unreadable{got: map[string]bool{}, bad: map[string]RawMessage{}}
}

func msgKey(m RawMessage) string { return bareJID(m.ChatJID) + "/" + m.ID }

// add note un message illisible. Statuts et listes de diffusion : ignorés, comme dans normalize.
func (u *unreadable) add(m RawMessage, now time.Time) {
	k := msgKey(m)
	if m.ID == "" || chatKind(bareJID(m.ChatJID)) == "" || u.got[k] {
		return
	}
	if u.first.IsZero() {
		u.first = now
	}
	if _, ok := u.bad[k]; !ok {
		u.order = append(u.order, k)
	}
	m.Text, m.Media = unreadableText, ""
	u.bad[k] = m
}

// read : le message a été lu (renvoi réussi, ou lecture directe). Un message sans contenu n'est pas tenu pour lu : dans un
// groupe, WhatsApp peut livrer d'abord la clé seule, puis, sous le même identifiant, le texte, qui peut encore échouer.
func (u *unreadable) read(m RawMessage) {
	k := msgKey(m)
	if m.Text != "" || m.Media != "" {
		u.got[k] = true
	}
	delete(u.bad, k)
}

// waiting : des renvois sont encore attendus, dans la limite de retryWait.
func (u *unreadable) waiting(now time.Time) bool {
	return len(u.bad) > 0 && now.Sub(u.first) < retryWait
}

// left : messages restés illisibles, dans l'ordre de réception.
func (u *unreadable) left() []RawMessage {
	out := []RawMessage{}
	for _, k := range u.order {
		if m, ok := u.bad[k]; ok {
			out = append(out, m)
			delete(u.bad, k)
		}
	}
	return out
}

// tally compte, pour le journal, les messages illisibles et ceux sans contenu repris (réactions, messages système…).
func tally(raw []RawMessage) (unread, empty int) {
	for _, m := range raw {
		switch {
		case m.Text == unreadableText:
			unread++
		case m.Text == "" && m.Media == "":
			empty++
		}
	}
	return
}
