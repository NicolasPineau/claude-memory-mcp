package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Serveur HTTP du relais (port 8080, joignable seulement par le Durable Object CommRelay).
//   POST /sync  { session, since, max_seconds, send? } → { status: ok|logged_out|error, session, chats, messages, reads, sent?, error }
//   POST /link  { session: null } → { status: "qr", qr, expires_in } tant que le code n'est pas scanné, puis { status: "linked", session }
//   GET  /health → 200
// Le relais ne garde rien : le disque est éphémère, la session circule à chaque appel. Aucun texte de message dans les journaux.

type Server struct {
	newWA  func() WA
	dir    string
	idle   time.Duration
	mu     sync.Mutex // une opération à la fois
	link   *linkState
	linkMu sync.Mutex
}

type linkState struct {
	wa      WA
	path    string
	code    string
	expires time.Time
	done    bool
	err     error
	cancel  context.CancelFunc
	first   chan struct{}
}

type syncReq struct {
	Session    *string `json:"session"`
	Since      string  `json:"since"`
	MaxSeconds int     `json:"max_seconds"`
	// Send : messages à envoyer après la réception (vide pour une synchro ordinaire).
	Send []Outgoing `json:"send"`
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func NewServer(dir string) *Server {
	return &Server{newWA: newWA, dir: dir, idle: 8 * time.Second}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("POST /sync", s.handleSync)
	mux.HandleFunc("POST /link", s.handleLink)
	return mux
}

func errResp(err error) map[string]any {
	return map[string]any{"status": "error", "error": err.Error()}
}

func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) {
	var req syncReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, errResp(err))
		return
	}
	if req.Session == nil || *req.Session == "" {
		writeJSON(w, map[string]any{"status": "logged_out", "error": "aucune session"})
		return
	}
	if req.MaxSeconds <= 0 || req.MaxSeconds > 140 {
		req.MaxSeconds = 120
	}
	var since time.Time
	if req.Since != "" {
		since, _ = time.Parse(time.RFC3339, req.Since)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, s.sync(r.Context(), *req.Session, since, time.Duration(req.MaxSeconds)*time.Second, req.Send))
}

func (s *Server) sync(parent context.Context, session string, since time.Time, max time.Duration, send []Outgoing) map[string]any {
	var sent []SendResult
	// L'issue des envois accompagne toute réponse, même une erreur survenue après l'envoi.
	reply := func(m map[string]any) map[string]any {
		if len(sent) > 0 {
			m["sent"] = sent
		}
		return m
	}
	start := time.Now()
	path := filepath.Join(s.dir, "sync.db")
	os.Remove(path)
	defer os.Remove(path)
	if err := writeSession(session, path); err != nil {
		return errResp(errors.New("session illisible : " + err.Error()))
	}
	wa := s.newWA()
	ctx, cancel := context.WithTimeout(parent, max)
	defer cancel()
	if err := wa.Open(ctx, path); err != nil {
		return errResp(err)
	}
	if !wa.LoggedIn() {
		wa.Close()
		return map[string]any{"status": "logged_out", "error": "appareil non lié"}
	}
	raw, chats, reads, results, err := wa.Collect(ctx, s.idle, send)
	sent = results
	closeErr := wa.Close()
	if errors.Is(err, ErrLoggedOut) {
		return map[string]any{"status": "logged_out", "error": err.Error()}
	}
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return reply(errResp(err))
	}
	if closeErr != nil {
		return reply(errResp(closeErr))
	}
	newSession, err := readSession(path)
	if err != nil {
		return reply(errResp(err))
	}
	msgs, list := normalize(raw, chats, historySince(since, time.Now()))
	seen := normalizeReads(reads)
	bad, empty := tally(raw)
	log.Printf("synchro : %d message(s) dont %d illisible(s), %d sans contenu repris, %d conversation(s), %d lecture(s), %s", len(msgs), bad, empty, len(list), len(seen), time.Since(start).Round(time.Second))
	if u := unknownTypes(raw); u != "" {
		log.Printf("types de message non repris : %s", u)
	}
	if len(send) > 0 {
		log.Printf("envoi : %d message(s) demandé(s), %d issue(s)", len(send), len(sent))
	}
	return reply(map[string]any{"status": "ok", "session": newSession, "chats": list, "messages": msgs, "reads": seen, "error": nil})
}

// Liaison : le premier appel lance l'appairage et attend le premier QR code ; les suivants rendent l'état courant.
func (s *Server) handleLink(w http.ResponseWriter, r *http.Request) {
	s.linkMu.Lock()
	defer s.linkMu.Unlock()
	if s.link == nil {
		st, err := s.startLink()
		if err != nil {
			writeJSON(w, errResp(err))
			return
		}
		s.link = st
	}
	st := s.link
	select {
	case <-st.first:
	case <-time.After(15 * time.Second):
	}
	s.mu.Lock()
	done, code, expires, lerr := st.done, st.code, st.expires, st.err
	s.mu.Unlock()
	switch {
	case lerr != nil:
		s.endLink()
		writeJSON(w, errResp(lerr))
	case done:
		s.endLink()
		session, err := readSession(st.path)
		if err != nil {
			writeJSON(w, errResp(err))
			return
		}
		log.Printf("liaison réussie")
		writeJSON(w, map[string]any{"status": "linked", "session": session})
	case code != "":
		writeJSON(w, map[string]any{"status": "qr", "qr": code, "expires_in": int(time.Until(expires).Seconds())})
	default:
		writeJSON(w, map[string]any{"status": "qr", "qr": "", "expires_in": 0})
	}
}

func (s *Server) startLink() (*linkState, error) {
	path := filepath.Join(s.dir, "link.db")
	os.Remove(path)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	wa := s.newWA()
	if err := wa.Open(ctx, path); err != nil {
		cancel()
		return nil, err
	}
	events, err := wa.StartPairing(ctx)
	if err != nil {
		wa.Close()
		cancel()
		return nil, err
	}
	st := &linkState{wa: wa, path: path, cancel: cancel, first: make(chan struct{})}
	go func() {
		once := sync.Once{}
		signal := func() { once.Do(func() { close(st.first) }) }
		defer signal()
		for e := range events {
			s.mu.Lock()
			switch {
			case e.Err != nil:
				st.err = e.Err
			case e.Done:
				st.done = true
			case e.Code != "":
				st.code, st.expires = e.Code, time.Now().Add(e.Timeout)
			}
			s.mu.Unlock()
			signal()
			if e.Err != nil || e.Done {
				return
			}
		}
		s.mu.Lock()
		if !st.done && st.err == nil {
			st.err = errors.New("QR code expiré")
		}
		s.mu.Unlock()
	}()
	return st, nil
}

// endLink ferme le client (le fichier de session est alors complet) ; appelé sous linkMu.
func (s *Server) endLink() {
	if s.link == nil {
		return
	}
	s.link.wa.Close()
	s.link.cancel()
	s.link = nil
}
