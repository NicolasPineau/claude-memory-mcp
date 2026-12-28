package main

import (
	"fmt"
	"testing"
)

func TestDiagKeepsTemplatesOnly(t *testing.T) {
	d := newDiag()
	d.note("Ignoring message %s from %s: %v")
	d.note("Ignoring message %s from %s: %v")
	d.note("autre\n  %d")
	if got := d.String(); got != "« Ignoring message %s from %s: %v » ×2 ; « autre %d » ×1" {
		t.Fatal(got)
	}
	for i := 0; i < 100; i++ {
		d.note(fmt.Sprint("m", i))
	}
	if len(d.order) != maxDiag {
		t.Fatalf("%d modèles", len(d.order))
	}
}
