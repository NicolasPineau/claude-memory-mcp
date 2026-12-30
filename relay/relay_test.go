package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// Bibliothèque WhatsApp simulée : la « session » est le contenu du fichier SQLite.
type fakeWA struct {
	path     string
	msgs     []RawMessage
	chats    []RawChat
	err      error
	pairing  []PairEvent
	closeCh  bool // ferme le canal après les événements (QR code expiré)
	loggedIn bool
	sent     []SendResult
	asked    []Outgoing
	reads    []RawRead
}

func (f *fakeWA) Open(_ context.Context, p string) error {
	f.path = p
	b, err := os.ReadFile(p)
	f.loggedIn = err == nil && string(b) == "lié"
	return nil
}
func (f *fakeWA) LoggedIn() bool { return f.loggedIn }
func (f *fakeWA) Collect(_ context.Context, _ time.Duration, send []Outgoing) ([]RawMessage, []RawChat, []RawRead, []SendResult, error) {
	f.asked = send
	os.WriteFile(f.path, []byte("lié"), 0o600) // la session évolue à chaque connexion
	return f.msgs, f.chats, f.reads, f.sent, f.err
}
func (f *fakeWA) StartPairing(context.Context) (<-chan PairEvent, error) {
	ch := make(chan PairEvent, len(f.pairing))
	for _, e := range f.pairing {
		if e.Done {
			os.WriteFile(f.path, []byte("lié"), 0o600)
		}
		ch <- e
	}
	if f.closeCh {
		close(ch)
	}
	return ch, nil
}
func (f *fakeWA) Close() error { return nil }

func session(t *testing.T, content string) string {
	p := t.TempDir() + "/s.db"
	os.WriteFile(p, []byte(content), 0o600)
	s, err := readSession(p)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func post(t *testing.T, h http.Handler, path string, body any) map[string]any {
	b, _ := json.Marshal(body)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("POST", path, bytes.NewReader(b)))
	var out map[string]any
	json.Unmarshal(rec.Body.Bytes(), &out)
	return out
}

func server(t *testing.T, f *fakeWA) http.Handler {
	s := NewServer(t.TempDir())
	s.newWA = func() WA { return f }
	return s.Handler()
}

var t0 = time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)

func TestHealth(t *testing.T) {
	rec := httptest.NewRecorder()
	server(t, &fakeWA{}).ServeHTTP(rec, httptest.NewRequest("GET", "/health", nil))
	if rec.Code != 200 {
		t.Fatal(rec.Code)
	}
}

func TestSyncOK(t *testing.T) {
	f := &fakeWA{
		chats: []RawChat{{JID: "123-456@g.us", Name: "Parents CM2", Members: 25}},
		msgs: []RawMessage{
			{ID: "A", ChatJID: "123-456@g.us", SenderJID: "33600000001:3@s.whatsapp.net", SenderName: "Paul", Timestamp: t0, Text: "Réunion jeudi 18h"},
			{ID: "A", ChatJID: "123-456@g.us", SenderJID: "33600000001@s.whatsapp.net", Timestamp: t0, Text: "doublon"},
			{ID: "B", ChatJID: "33600000002@s.whatsapp.net", SenderJID: "33600000002@s.whatsapp.net", SenderName: "Léa", Timestamp: t0.Add(time.Minute), Media: "vocal"},
			{ID: "C", ChatJID: "33600000002@s.whatsapp.net", FromMe: true, Timestamp: t0.Add(2 * time.Minute), Text: "ok", ReplyTo: "B"},
			{ID: "D", ChatJID: "status@broadcast", Timestamp: t0, Text: "statut"},
			{ID: "E", ChatJID: "123-456@g.us", Timestamp: t0.Add(-time.Hour), Text: "ancien", History: true},
			{ID: "F", ChatJID: "123-456@g.us", Timestamp: t0, Text: ""},
		},
	}
	out := post(t, server(t, f), "/sync", map[string]any{"session": session(t, "lié"), "since": "2026-12-18T09:30:00Z", "max_seconds": 30})
	if out["status"] != "ok" {
		t.Fatal(out)
	}
	msgs := out["messages"].([]any)
	if len(msgs) != 3 {
		t.Fatalf("3 messages attendus, %d : %v", len(msgs), msgs)
	}
	m0 := msgs[0].(map[string]any)
	if m0["source_id"] != "123-456@g.us/A" || m0["author"].(map[string]any)["address"] != "33600000001@s.whatsapp.net" || m0["sent_at"] != "2026-12-18T10:00:00Z" {
		t.Fatal(m0)
	}
	if c := m0["chat"].(map[string]any); c["kind"] != "groupe" || c["name"] != "Parents CM2" || c["members"] != float64(25) {
		t.Fatal(c)
	}
	m1 := msgs[1].(map[string]any)
	if m1["text"] != "[vocal]" || m1["kind"] != "vocal" || m1["chat"].(map[string]any)["name"] != "Léa" {
		t.Fatal(m1)
	}
	m2 := msgs[2].(map[string]any)
	if m2["from_me"] != true || m2["reply_to"] != "33600000002@s.whatsapp.net/B" {
		t.Fatal(m2)
	}
	if len(out["chats"].([]any)) != 2 {
		t.Fatal(out["chats"])
	}
	if out["session"] == "" {
		t.Fatal("session attendue")
	}
}

func TestSyncLoggedOut(t *testing.T) {
	h := server(t, &fakeWA{})
	if out := post(t, h, "/sync", map[string]any{"session": nil}); out["status"] != "logged_out" {
		t.Fatal(out)
	}
	if out := post(t, h, "/sync", map[string]any{"session": session(t, "délié")}); out["status"] != "logged_out" {
		t.Fatal(out)
	}
	if out := post(t, server(t, &fakeWA{err: ErrLoggedOut}), "/sync", map[string]any{"session": session(t, "lié")}); out["status"] != "logged_out" {
		t.Fatal(out)
	}
}

func TestSyncError(t *testing.T) {
	if out := post(t, server(t, &fakeWA{}), "/sync", map[string]any{"session": "pas-une-session"}); out["status"] != "error" {
		t.Fatal(out)
	}
	if out := post(t, server(t, &fakeWA{err: os.ErrPermission}), "/sync", map[string]any{"session": session(t, "lié")}); out["status"] != "error" {
		t.Fatal(out)
	}
}

func TestLink(t *testing.T) {
	f := &fakeWA{pairing: []PairEvent{{Code: "2@abc", Timeout: 20 * time.Second}}}
	h := server(t, f)
	out := post(t, h, "/link", map[string]any{"session": nil})
	if out["status"] != "qr" || out["qr"] != "2@abc" {
		t.Fatal(out)
	}
	if out = post(t, h, "/link", map[string]any{"session": nil}); out["status"] != "qr" {
		t.Fatal(out)
	}
	// Canal fermé sans succès : QR code expiré.
	h = server(t, &fakeWA{closeCh: true})
	if out = post(t, h, "/link", map[string]any{"session": nil}); out["status"] != "error" {
		t.Fatal(out)
	}
	f2 := &fakeWA{pairing: []PairEvent{{Code: "2@abc", Timeout: time.Second}, {Done: true}}}
	h2 := server(t, f2)
	out = post(t, h2, "/link", map[string]any{"session": nil})
	for i := 0; i < 3 && out["status"] == "qr"; i++ {
		out = post(t, h2, "/link", map[string]any{"session": nil})
	}
	if out["status"] != "linked" || out["session"] == "" {
		t.Fatal(out)
	}
}

func TestSessionRoundTrip(t *testing.T) {
	p := t.TempDir() + "/x.db"
	if err := writeSession(session(t, "contenu"), p); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != "contenu" {
		t.Fatal(string(b))
	}
}

// Le curseur ne s'applique qu'à l'historique : un message en direct plus vieux que le curseur (livraison en retard, même
// seconde que le dernier message vu) est gardé, car WhatsApp ne le livrera pas une seconde fois.
func TestSinceOnlyFiltersHistory(t *testing.T) {
	raw := []RawMessage{
		{ID: "L1", ChatJID: "1@s.whatsapp.net", SenderJID: "1@s.whatsapp.net", Timestamp: t0, Text: "en direct, même seconde que le curseur"},
		{ID: "L2", ChatJID: "1@s.whatsapp.net", SenderJID: "1@s.whatsapp.net", Timestamp: t0.Add(-time.Hour), Text: "en direct, en retard"},
		{ID: "H1", ChatJID: "1@s.whatsapp.net", SenderJID: "1@s.whatsapp.net", Timestamp: t0, Text: "historique déjà vu", History: true},
		{ID: "H2", ChatJID: "1@s.whatsapp.net", SenderJID: "1@s.whatsapp.net", Timestamp: t0.Add(time.Second), Text: "historique neuf", History: true},
	}
	msgs, chats := normalize(raw, nil, t0)
	if len(msgs) != 3 || msgs[0].SourceID != "1@s.whatsapp.net/L1" || msgs[1].SourceID != "1@s.whatsapp.net/L2" || msgs[2].SourceID != "1@s.whatsapp.net/H2" {
		t.Fatalf("L1, L2 et H2 attendus : %v", msgs)
	}
	if len(chats) != 1 || chats[0].LastMessageAt != "2026-12-18T10:00:01Z" {
		t.Fatal(chats)
	}
}

// Sans curseur (première synchro, nouvelle liaison) : l'historique n'est repris que sur 7 jours, la découverte reste complète.
func TestHistoryWindowWithoutCursor(t *testing.T) {
	since := historySince(time.Time{}, t0)
	if !since.Equal(t0.Add(-7 * 24 * time.Hour)) {
		t.Fatal(since)
	}
	if got := historySince(t0, t0.Add(time.Hour)); !got.Equal(t0) {
		t.Fatal(got)
	}
	raw := []RawMessage{
		{ID: "V", ChatJID: "9@g.us", SenderJID: "1@s.whatsapp.net", Timestamp: t0.Add(-30 * 24 * time.Hour), Text: "vieux", History: true},
		{ID: "R", ChatJID: "9@g.us", SenderJID: "1@s.whatsapp.net", Timestamp: t0.Add(-24 * time.Hour), Text: "récent", History: true},
	}
	msgs, chats := normalize(raw, []RawChat{{JID: "9@g.us", Name: "Groupe"}, {JID: "8@g.us", Name: "Autre"}}, since)
	if len(msgs) != 1 || msgs[0].SourceID != "9@g.us/R" {
		t.Fatal(msgs)
	}
	if len(chats) != 2 {
		t.Fatal(chats)
	}
}

// V2 : mention de Nicolas et réponse à son message transmises au Worker (suivi de base des groupes).
func TestNormalizeMentions(t *testing.T) {
	raw := []RawMessage{
		{ID: "M", ChatJID: "123-456@g.us", SenderJID: "33600000001@s.whatsapp.net", Timestamp: t0, Text: "@Nicolas tu viens ?", MentionsMe: true},
		{ID: "R", ChatJID: "123-456@g.us", SenderJID: "33600000001@s.whatsapp.net", Timestamp: t0, Text: "oui", ReplyTo: "X", ReplyToMe: true},
		{ID: "N", ChatJID: "123-456@g.us", SenderJID: "33600000001@s.whatsapp.net", Timestamp: t0, Text: "bonjour"},
	}
	out, _ := normalize(raw, nil, time.Time{})
	if len(out) != 3 || !out[0].MentionsMe || out[0].ReplyToMe || !out[1].ReplyToMe || out[2].MentionsMe || out[2].ReplyToMe {
		t.Fatal(out)
	}
	b, _ := json.Marshal(out[2])
	if strings.Contains(string(b), "mentions_me") || strings.Contains(string(b), "reply_to_me") {
		t.Fatal(string(b))
	}
}

// Groupe sans sujet : ses participants sont transmis (sans appareil), pour que le Worker le nomme comme WhatsApp.
func TestNormalizeUnnamedGroupParticipants(t *testing.T) {
	_, chats := normalize(nil, []RawChat{
		{JID: "7@g.us", Members: 3, Participants: []string{"33600000001:2@s.whatsapp.net", "33600000002@s.whatsapp.net"}},
		{JID: "6@g.us", Name: "Famille", Members: 3, Participants: []string{"33600000001@s.whatsapp.net"}},
	}, t0)
	byID := map[string]Chat{}
	for _, c := range chats {
		byID[c.SourceID] = c
	}
	if p := byID["7@g.us"].Participants; len(p) != 2 || p[0] != "33600000001@s.whatsapp.net" {
		t.Fatal(p)
	}
	if p := byID["6@g.us"].Participants; len(p) != 0 {
		t.Fatal(p)
	}
}

// Envoi : les messages demandés vont à la bibliothèque, leur issue revient, même si la synchro échoue ensuite.
func TestSyncSend(t *testing.T) {
	send := []Outgoing{{ID: "3EB0A", To: "33600000002@s.whatsapp.net", Text: "J'arrive"}}
	for _, err := range []error{nil, os.ErrPermission} {
		f := &fakeWA{err: err, sent: []SendResult{{ID: "3EB0A", Status: "ok", SentAt: "2026-12-18T10:00:00Z"}}}
		out := post(t, server(t, f), "/sync", map[string]any{"session": session(t, "lié"), "send": send})
		if len(f.asked) != 1 || f.asked[0] != send[0] {
			t.Fatal(f.asked)
		}
		if r := out["sent"].([]any)[0].(map[string]any); r["id"] != "3EB0A" || r["status"] != "ok" {
			t.Fatal(out)
		}
	}
	f := &fakeWA{}
	if out := post(t, server(t, f), "/sync", map[string]any{"session": session(t, "lié")}); len(f.asked) != 0 || out["sent"] != nil {
		t.Fatal(out)
	}
}

func TestSyncReads(t *testing.T) {
	f := &fakeWA{reads: []RawRead{
		{ChatJID: "33600000002:4@s.whatsapp.net", IDs: []string{"A", "", "B"}, At: t0},
		{ChatJID: "status@broadcast", IDs: []string{"C"}, At: t0},
		{ChatJID: "33600000002@s.whatsapp.net", IDs: []string{"D"}},
	}}
	out := post(t, server(t, f), "/sync", map[string]any{"session": session(t, "lié"), "max_seconds": 30})
	got, _ := json.Marshal(out["reads"])
	want := `[{"read_at":"2026-12-18T10:00:00Z","source_ids":["33600000002@s.whatsapp.net/A","33600000002@s.whatsapp.net/B"]}]`
	if string(got) != want {
		t.Fatalf("%s", got)
	}
}
