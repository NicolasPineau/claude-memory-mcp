package main

import (
	"log"
	"net/http"
	"os"
)

func main() {
	dir := os.Getenv("RELAY_DIR")
	if dir == "" {
		dir = os.TempDir()
	}
	addr := ":8080"
	log.Printf("relais WhatsApp à l'écoute sur %s", addr)
	log.Fatal(http.ListenAndServe(addr, NewServer(dir).Handler()))
}
