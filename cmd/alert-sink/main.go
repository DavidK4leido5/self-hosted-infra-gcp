package main

import (
	"io"
	"log"
	"net/http"
	"os"
)

// alert-sink is a local webhook receiver used to prove Alertmanager delivery.
func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "9099"
	}

	http.HandleFunc("/alerts", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		log.Printf("alert webhook received: %s", body)
		w.WriteHeader(http.StatusNoContent)
	})

	log.Printf("alert sink listening on :%s", port)
	if err := http.ListenAndServe(":"+port, nil); err != nil {
		log.Fatal(err)
	}
}
