//go:build !whatsmeow

package main

import (
	"context"
	"errors"
	"time"
)

// Compilation sans whatsmeow (tests, développement) : le relais démarre mais refuse de se connecter.
var errNoLib = errors.New("relais compilé sans whatsmeow (go build -tags whatsmeow)")

type stubWA struct{}

func init() { newWA = func() WA { return stubWA{} } }

func (stubWA) Open(context.Context, string) error { return errNoLib }
func (stubWA) LoggedIn() bool                     { return false }
func (stubWA) Collect(context.Context, time.Duration, []Outgoing) ([]RawMessage, []RawChat, []RawRead, []SendResult, error) {
	return nil, nil, nil, nil, errNoLib
}
func (stubWA) StartPairing(context.Context) (<-chan PairEvent, error) { return nil, errNoLib }
func (stubWA) Close() error                                           { return nil }
