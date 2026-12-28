package main

import (
	"fmt"
	"strings"
	"sync"
)

// Avertissements de whatsmeow, comptés par modèle de phrase (« Ignoring message %s from %s: %v »), jamais avec leurs valeurs :
// ni numéro, ni nom, ni contenu dans le journal. Sans eux, un message écarté par la bibliothèque disparaît sans trace.
type diag struct {
	mu    sync.Mutex
	n     map[string]int
	order []string
}

func newDiag() *diag { return &diag{n: map[string]int{}} }

const maxDiag = 20 // modèles différents gardés par synchro

func (d *diag) note(template string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	template = strings.Join(strings.Fields(template), " ")
	if d.n[template] == 0 {
		if len(d.order) >= maxDiag {
			return
		}
		d.order = append(d.order, template)
	}
	d.n[template]++
}

func (d *diag) String() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := []string{}
	for _, t := range d.order {
		out = append(out, fmt.Sprintf("« %s » ×%d", t, d.n[t]))
	}
	return strings.Join(out, " ; ")
}
