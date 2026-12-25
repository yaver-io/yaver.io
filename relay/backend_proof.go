package main

import (
	"bytes"
	"net/http"
	"os"
	"strings"
)

// relayBackendSecretHeader carries the proof that the caller of the backend's
// relay routes (/relay/validate, /relay/resolve-sig) is our relay. Without it
// the backend answers nobody: those routes used to tell anyone who asked
// whether a password was right and which user owns a device id
// (docs/USER_ISOLATION_AUDIT.md, O4). The secret is the one the relay already
// holds for /devices/presence.
const relayBackendSecretHeader = "X-Relay-Secret"

func relayBackendSecret() string {
	return strings.TrimSpace(os.Getenv("CONVEX_PRESENCE_SECRET"))
}

// postToBackendAsRelay posts JSON to the backend with the relay's proof. With
// no secret configured the header is left out and the backend refuses; the
// refusal names the cause.
func postToBackendAsRelay(client *http.Client, url string, body []byte) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if secret := relayBackendSecret(); secret != "" {
		req.Header.Set(relayBackendSecretHeader, secret)
	}
	return client.Do(req)
}
