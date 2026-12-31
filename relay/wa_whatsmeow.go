//go:build whatsmeow

package main

// Implémentation de WA avec whatsmeow (go.mau.fi/whatsmeow), compilée par le Dockerfile (-tags whatsmeow).
// N'envoie que les messages donnés dans `send` (confirmés par l'utilisateur, voir src/comm/send.js) ; aucune autre
// modification du compte. Une synchro ordinaire n'envoie rien, sauf les demandes techniques de renvoi d'un message illisible (à l'expéditeur, puis au téléphone du compte).

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	_ "github.com/mattn/go-sqlite3"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/reflect/protoreflect"
)

func init() { newWA = func() WA { return &waClient{} } }

type waClient struct {
	store  *sqlstore.Container
	client *whatsmeow.Client
	diag   *diag
}

// quietLog : ne garde que le modèle des avertissements et des erreurs (diag.go), jamais leurs valeurs.
type quietLog struct{ d *diag }

func (l quietLog) Warnf(msg string, _ ...any)  { l.d.note(msg) }
func (l quietLog) Errorf(msg string, _ ...any) { l.d.note(msg) }
func (l quietLog) Infof(string, ...any)        {}
func (l quietLog) Debugf(string, ...any)       {}
func (l quietLog) Sub(string) waLog.Logger     { return l }

func (w *waClient) Open(ctx context.Context, path string) error {
	// Journal en mode DELETE : tout est dans un seul fichier, rendu tel quel au Durable Object.
	c, err := sqlstore.New(ctx, "sqlite3", "file:"+path+"?_foreign_keys=on&_journal_mode=DELETE", waLog.Noop)
	if err != nil {
		return err
	}
	dev, err := c.GetFirstDevice(ctx)
	if err != nil {
		c.Close()
		return err
	}
	w.store = c
	w.diag = newDiag()
	w.client = whatsmeow.NewClient(dev, quietLog{w.diag})
	w.client.EnableAutoReconnect = false
	// Message illisible : si l'expéditeur ne le renvoie pas, il est demandé au téléphone du compte.
	w.client.AutomaticMessageRerequestFromPhone = true
	return nil
}

func (w *waClient) LoggedIn() bool { return w.client != nil && w.client.Store.ID != nil }

// content extrait le texte, le type de média et le contexte (message cité, mentions).
func content(m *waE2E.Message) (text, media string, ci *waE2E.ContextInfo) {
	if m == nil {
		return
	}
	switch {
	case m.GetConversation() != "":
		text = m.GetConversation()
	case m.GetExtendedTextMessage() != nil:
		text, ci = m.GetExtendedTextMessage().GetText(), m.GetExtendedTextMessage().GetContextInfo()
	case m.GetImageMessage() != nil:
		text, media, ci = m.GetImageMessage().GetCaption(), "photo", m.GetImageMessage().GetContextInfo()
	case m.GetVideoMessage() != nil:
		text, media, ci = m.GetVideoMessage().GetCaption(), "video", m.GetVideoMessage().GetContextInfo()
	case m.GetAudioMessage() != nil:
		media, ci = "vocal", m.GetAudioMessage().GetContextInfo()
	case m.GetDocumentMessage() != nil:
		d := m.GetDocumentMessage()
		text, media, ci = d.GetCaption(), "document", d.GetContextInfo()
		if text == "" {
			text = d.GetFileName()
		}
	case m.GetPtvMessage() != nil:
		media, ci = "video", m.GetPtvMessage().GetContextInfo()
	case poll(m) != nil:
		p := poll(m)
		opts := []string{}
		for _, o := range p.GetOptions() {
			opts = append(opts, o.GetOptionName())
		}
		text, ci = listed("[sondage]", p.GetName(), opts), p.GetContextInfo()
	case m.GetEventMessage() != nil:
		e := m.GetEventMessage()
		lines := []string{e.GetDescription()}
		if t := e.GetStartTime(); t > 0 {
			lines = append(lines, "début : "+iso(time.Unix(t, 0)))
		}
		text, ci = listed("[événement]", e.GetName(), lines), e.GetContextInfo()
	case m.GetLiveLocationMessage() != nil, m.GetContactsArrayMessage() != nil:
		media = "autre"
	case m.GetStickerMessage() != nil, m.GetLocationMessage() != nil, m.GetContactMessage() != nil:
		media = "autre"
	}
	return
}

// poll : un sondage a changé trois fois de champ dans le protocole.
func poll(m *waE2E.Message) *waE2E.PollCreationMessage {
	for _, p := range []*waE2E.PollCreationMessage{m.GetPollCreationMessage(), m.GetPollCreationMessageV2(), m.GetPollCreationMessageV3()} {
		if p != nil {
			return p
		}
	}
	return nil
}

// types : noms des champs remplis d'un message sans contenu repris (pour le journal, sans le contenu).
func msgTypes(m *waE2E.Message) string {
	names := []string{}
	if m != nil {
		m.ProtoReflect().Range(func(f protoreflect.FieldDescriptor, _ protoreflect.Value) bool {
			names = append(names, string(f.Name()))
			return true
		})
	}
	return strings.Join(names, " ")
}

// pn ramène une adresse masquée (@lid) au numéro de téléphone (@s.whatsapp.net) : WhatsApp adresse une même
// personne tantôt par l'une, tantôt par l'autre, ce qui créait deux conversations pour un seul contact.
// alt est l'adresse alternative livrée avec le message, sinon la correspondance gardée par whatsmeow.
func (w *waClient) pn(j, alt types.JID) types.JID {
	if j.Server != types.HiddenUserServer {
		return j
	}
	if alt.Server == types.DefaultUserServer {
		return alt.ToNonAD()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if p, err := w.client.Store.LIDs.GetPNForLID(ctx, j.ToNonAD()); err == nil && !p.IsEmpty() {
		return p.ToNonAD()
	}
	return j
}

// isMe : l'adresse (numéro ou @lid, avec ou sans appareil) est-elle celle du compte lié ?
func (w *waClient) isMe(addr string) bool {
	j, err := types.ParseJID(addr)
	if err != nil || j.User == "" {
		return false
	}
	st := w.client.Store
	return (st.ID != nil && j.User == st.ID.User) || (!st.LID.IsEmpty() && j.User == st.LID.User)
}

// address : conversation et auteur d'un message, ramenés aux numéros.
func (w *waClient) address(i types.MessageSource) (chat, sender types.JID) {
	chat, sender = i.Chat, w.pn(i.Sender, i.SenderAlt)
	if !i.IsGroup {
		alt := i.SenderAlt
		if i.IsFromMe {
			alt = i.RecipientAlt
		}
		chat = w.pn(chat, alt)
	}
	return
}

func (w *waClient) raw(e *events.Message) RawMessage {
	text, media, ci := content(e.Message)
	reply, mentionsMe := ci.GetStanzaID(), false
	for _, j := range ci.GetMentionedJID() {
		if w.isMe(j) {
			mentionsMe = true
		}
	}
	replyToMe := reply != "" && w.isMe(ci.GetParticipant())
	chat, sender := w.address(e.Info.MessageSource)
	unknown := ""
	if text == "" && media == "" {
		unknown = msgTypes(e.Message)
	}
	return RawMessage{
		Unknown: unknown,
		ID:      e.Info.ID, ChatJID: chat.String(), SenderJID: sender.String(), SenderName: e.Info.PushName,
		FromMe: e.Info.IsFromMe, Timestamp: e.Info.Timestamp, Text: text, Media: media, ReplyTo: reply,
		MentionsMe: mentionsMe && !e.Info.IsFromMe, ReplyToMe: replyToMe && !e.Info.IsFromMe,
	}
}

// sendTimeout : attente maximale de la confirmation de WhatsApp, pour chaque message.
const sendTimeout = 30 * time.Second

// sendText envoie un message texte. Renvoie son issue et, s'il est confirmé, le message à ranger avec ceux reçus
// (WhatsApp ne renvoie pas à un appareil ses propres envois). Jamais de second essai : un message n'est pas envoyé deux fois.
func (w *waClient) sendText(o Outgoing) (SendResult, *RawMessage) {
	to, err := types.ParseJID(o.To)
	if err != nil || to.User == "" || o.Text == "" || o.ID == "" ||
		(to.Server != types.DefaultUserServer && to.Server != types.HiddenUserServer && to.Server != types.GroupServer) {
		return SendResult{ID: o.ID, Status: "erreur", Error: "destinataire ou texte invalide"}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), sendTimeout)
	defer cancel()
	text := o.Text
	resp, err := w.client.SendMessage(ctx, to.ToNonAD(), &waE2E.Message{Conversation: &text}, whatsmeow.SendRequestExtra{ID: types.MessageID(o.ID)})
	if err != nil {
		// Seuls ces refus garantissent que rien n'est parti.
		status := "incertain"
		for _, e := range []error{whatsmeow.ErrNotConnected, whatsmeow.ErrNotLoggedIn, whatsmeow.ErrServerReturnedError} {
			if errors.Is(err, e) {
				status = "erreur"
			}
		}
		return SendResult{ID: o.ID, Status: status, Error: err.Error()}, nil
	}
	sender := ""
	if w.client.Store.ID != nil {
		sender = w.client.Store.ID.ToNonAD().String()
	}
	return SendResult{ID: o.ID, Status: "ok", SentAt: iso(resp.Timestamp)},
		&RawMessage{ID: o.ID, ChatJID: to.ToNonAD().String(), SenderJID: sender, FromMe: true, Timestamp: resp.Timestamp, Text: o.Text}
}

func (w *waClient) Collect(ctx context.Context, idle time.Duration, send []Outgoing) ([]RawMessage, []RawChat, []RawRead, []SendResult, error) {
	var mu sync.Mutex
	msgs := []RawMessage{}
	reads := []RawRead{}
	chats := map[string]RawChat{}
	last := time.Now()
	loggedOut, offline := false, false
	announced, hidden := 0, 0 // messages annoncés par WhatsApp ; illisibles qu'il dit de cacher
	unread := newUnreadable()
	touch := func() { last = time.Now() }
	w.client.AddEventHandler(func(evt any) {
		mu.Lock()
		defer mu.Unlock()
		switch v := evt.(type) {
		case *events.Message:
			m := w.raw(v)
			msgs = append(msgs, m)
			unread.read(m)
			touch()
		case *events.UndecryptableMessage:
			// « hide » : réactions, votes… que WhatsApp lui-même n'affiche pas quand ils sont illisibles.
			if v.DecryptFailMode != events.DecryptFailHide {
				chat, sender := w.address(v.Info.MessageSource)
				unread.add(RawMessage{ID: v.Info.ID, ChatJID: chat.String(), SenderJID: sender.String(),
					SenderName: v.Info.PushName, FromMe: v.Info.IsFromMe, Timestamp: v.Info.Timestamp}, time.Now())
			} else {
				hidden++
			}
			touch()
		case *events.HistorySync:
			for _, conv := range v.Data.GetConversations() {
				jid, err := types.ParseJID(conv.GetID())
				if err != nil {
					continue
				}
				// Nom d'une conversation privée : celui du carnet du téléphone, qui peut venir d'un autre compte (V2 : jamais
				// repris). Seuls les noms de groupe sont gardés ; une personne est nommée par son nom WhatsApp (PushName).
				if conv.GetName() != "" && jid.Server == types.GroupServer {
					cj := w.pn(jid, types.EmptyJID)
					chats[cj.String()] = RawChat{JID: cj.String(), Name: conv.GetName()}
				}
				for _, hm := range conv.GetMessages() {
					if e, err := w.client.ParseWebMessage(jid, hm.GetMessage()); err == nil {
						m := w.raw(e)
						m.History = true
						msgs = append(msgs, m)
					}
				}
			}
			touch()
		case *events.Receipt:
			// Lu par l'utilisateur sur son téléphone (« read-self » : confirmations de lecture désactivées). Les accusés des
			// autres personnes, sur ses propres messages, ne servent pas.
			switch v.Type {
			case types.ReceiptTypeRead, types.ReceiptTypeReadSelf, types.ReceiptTypePlayed, types.ReceiptTypePlayedSelf:
				if v.IsFromMe {
					chat, _ := w.address(v.MessageSource)
					reads = append(reads, RawRead{ChatJID: chat.String(), IDs: v.MessageIDs, At: v.Timestamp})
				}
			}
		case *events.LoggedOut:
			loggedOut = true
		case *events.OfflineSyncPreview:
			announced = v.Messages
		case *events.OfflineSyncCompleted:
			offline = true
			touch()
		}
	})
	if err := w.client.Connect(); err != nil {
		return nil, nil, nil, nil, err
	}
wait:
	for {
		mu.Lock()
		quiet, lo, off, retry := time.Since(last), loggedOut, offline, unread.waiting(time.Now())
		mu.Unlock()
		if lo {
			return nil, nil, nil, nil, ErrLoggedOut
		}
		// Fin : file hors ligne reçue et 3 s de calme, ou `idle` sans rien de neuf. Un renvoi attendu prolonge l'attente.
		if !retry && ((off && quiet > 3*time.Second) || quiet > idle) {
			break
		}
		select {
		case <-ctx.Done():
			break wait
		case <-time.After(500 * time.Millisecond):
		}
	}
	// Envois : hors du verrou, les messages reçus pendant ce temps sont toujours recueillis.
	results := make([]SendResult, 0, len(send))
	for _, o := range send {
		r, m := w.sendText(o)
		results = append(results, r)
		if m != nil {
			mu.Lock()
			msgs = append(msgs, *m)
			mu.Unlock()
		}
	}
	// Noms des groupes et des contacts (découverte) ; échecs sans gravité.
	gctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if groups, err := w.client.GetJoinedGroups(gctx); err == nil {
		for _, g := range groups {
			rc := RawChat{JID: g.JID.String(), Name: g.GroupName.Name, Members: len(g.Participants)}
			if rc.Name == "" {
				for _, p := range g.Participants {
					j := w.pn(p.JID, p.PhoneNumber)
					if !w.isMe(j.String()) {
						rc.Participants = append(rc.Participants, j.String())
					}
				}
			}
			chats[g.JID.String()] = rc
		}
	}
	if contacts, err := w.client.Store.Contacts.GetAllContacts(gctx); err == nil {
		for jid, c := range contacts {
			jid = w.pn(jid, types.EmptyJID)
			name := c.PushName // jamais FullName (carnet du téléphone, tous comptes mêlés)
			if _, ok := chats[jid.String()]; !ok && name != "" {
				chats[jid.String()] = RawChat{JID: jid.String(), Name: name}
			}
		}
	}
	mu.Lock()
	defer mu.Unlock()
	list := make([]RawChat, 0, len(chats))
	for _, c := range chats {
		list = append(list, c)
	}
	// Messages annoncés mais absents de la synchro : l'écart dit s'ils se perdent ici ou s'ils n'arrivent jamais.
	log.Printf("whatsapp : %d message(s) annoncé(s), %d événement(s) message, %d illisible(s) caché(s)", announced, len(msgs), hidden)
	if t := w.diag.String(); t != "" {
		log.Printf("whatsapp, avertissements : %s", t)
	}
	return append(msgs, unread.left()...), list, reads, results, nil
}

func (w *waClient) StartPairing(ctx context.Context) (<-chan PairEvent, error) {
	if w.LoggedIn() {
		return nil, errors.New("appareil déjà lié")
	}
	qr, err := w.client.GetQRChannel(ctx)
	if err != nil {
		return nil, err
	}
	connected := make(chan struct{}, 1)
	w.client.AddEventHandler(func(evt any) {
		if _, ok := evt.(*events.Connected); ok {
			select {
			case connected <- struct{}{}:
			default:
			}
		}
	})
	if err := w.client.Connect(); err != nil {
		return nil, err
	}
	out := make(chan PairEvent, 4)
	go func() {
		defer close(out)
		for e := range qr {
			switch e.Event {
			case "code":
				out <- PairEvent{Code: e.Code, Timeout: e.Timeout}
			case "success":
				// Laisse whatsmeow finir l'appairage (clés enregistrées) avant de rendre la session.
				select {
				case <-connected:
				case <-time.After(15 * time.Second):
				}
				time.Sleep(2 * time.Second)
				out <- PairEvent{Done: true}
				return
			default:
				out <- PairEvent{Err: fmt.Errorf("liaison : %s", e.Event)}
				return
			}
		}
	}()
	return out, nil
}

func (w *waClient) Close() error {
	if w.client != nil {
		w.client.Disconnect()
	}
	if w.store != nil {
		return w.store.Close()
	}
	return nil
}
