// Command signin is the Yaver Box coordination service, stage 1.
// See README.md.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/yaver-io/signin/internal/store"
)

// Every setting is required. A missing one ends the process with code 2;
// nothing falls back to a built-in value.
var requiredEnv = []string{
	"SIGNIN_LISTEN",
	"SIGNIN_DATA_FILE",
	"SIGNIN_UPSTREAM_AUTH_URL",
	"SIGNIN_GRANT_KEY_FILE",
	"SIGNIN_BOX_ZONE",
	"SIGNIN_BOX_ORIGIN_PORT",
	"SIGNIN_CF_API_BASE",
	"SIGNIN_CF_API_TOKEN_FILE",
	"SIGNIN_CF_ACCOUNT_ID",
	"SIGNIN_CF_ZONE_ID",
	"SIGNIN_CF_KV_NAMESPACE_ID",
}

type config struct {
	listen, dataFile, upstream, zone string
	boxPort                          int
	grantKey                         ed25519.PrivateKey
	cf                               cloudflareConfig
}

type configError struct{ text string }

func (e *configError) Error() string { return e.text }

func loadConfig(getenv func(string) string) (config, error) {
	var missing []string
	env := map[string]string{}
	for _, name := range requiredEnv {
		v := strings.TrimSpace(getenv(name))
		if v == "" {
			missing = append(missing, name)
		}
		env[name] = v
	}
	if len(missing) > 0 {
		return config{}, &configError{"missing required environment: " + strings.Join(missing, ", ")}
	}
	port, err := strconv.Atoi(env["SIGNIN_BOX_ORIGIN_PORT"])
	if err != nil || port < 1 || port > 65535 {
		return config{}, &configError{"SIGNIN_BOX_ORIGIN_PORT is not a port number"}
	}
	seed, err := readSecretFile(env["SIGNIN_GRANT_KEY_FILE"])
	if err != nil {
		return config{}, &configError{"SIGNIN_GRANT_KEY_FILE: " + err.Error()}
	}
	raw, err := decodeKey(seed, ed25519.SeedSize)
	if err != nil {
		return config{}, &configError{"SIGNIN_GRANT_KEY_FILE: not a 32 byte key in base64 (make one with: signin keygen <file>)"}
	}
	token, err := readSecretFile(env["SIGNIN_CF_API_TOKEN_FILE"])
	if err != nil {
		return config{}, &configError{"SIGNIN_CF_API_TOKEN_FILE: " + err.Error()}
	}
	for _, name := range []string{"SIGNIN_UPSTREAM_AUTH_URL", "SIGNIN_CF_API_BASE"} {
		if !strings.HasPrefix(env[name], "https://") && !isLoopbackURL(env[name]) {
			return config{}, &configError{name + " must be https (plain http is accepted only for 127.0.0.1 / localhost)"}
		}
	}
	return config{
		listen: env["SIGNIN_LISTEN"], dataFile: env["SIGNIN_DATA_FILE"], upstream: env["SIGNIN_UPSTREAM_AUTH_URL"],
		zone:    strings.Trim(strings.ToLower(env["SIGNIN_BOX_ZONE"]), "."),
		boxPort: port, grantKey: ed25519.NewKeyFromSeed(raw),
		cf: cloudflareConfig{
			APIBase: env["SIGNIN_CF_API_BASE"], Token: token,
			AccountID: env["SIGNIN_CF_ACCOUNT_ID"], ZoneID: env["SIGNIN_CF_ZONE_ID"], KVNamespaceID: env["SIGNIN_CF_KV_NAMESPACE_ID"],
		},
	}, nil
}

func isLoopbackURL(u string) bool {
	for _, p := range []string{"http://127.0.0.1:", "http://localhost:", "http://[::1]:"} {
		if strings.HasPrefix(u, p) {
			return true
		}
	}
	return false
}

// readSecretFile reads a one-line secret and refuses a file others can read.
func readSecretFile(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", errors.New("cannot be read")
	}
	if info.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("is readable by group or others (mode %04o); make it 0600", info.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", errors.New("cannot be read")
	}
	v := strings.TrimSpace(string(raw))
	if v == "" {
		return "", errors.New("is empty")
	}
	return v, nil
}

func keygen(path string) int {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		fmt.Fprintln(os.Stderr, "keygen:", err)
		return 1
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		fmt.Fprintln(os.Stderr, "keygen: will not overwrite or cannot create the key file:", err)
		return 1
	}
	_, err = f.WriteString(b64.EncodeToString(priv.Seed()) + "\n")
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "keygen:", err)
		return 1
	}
	fmt.Println("private key written (0600). Public key, for the Worker and the box image:")
	fmt.Println(b64.EncodeToString(pub))
	return 0
}

func newServer(cfg config, st store.Store, ident Identity, prov TunnelProvider, logger *log.Logger) *server {
	return &server{
		store: st, ident: ident, prov: prov, grantKey: cfg.grantKey, zone: cfg.zone, boxPort: cfg.boxPort,
		now: time.Now, log: logger,
		// One grant every 5 minutes keeps a screen open; this leaves room for
		// several screens and retries.
		grantLimit: newLimiter(30, 2*time.Second),
		pairLimit:  newLimiter(5, time.Minute),
		startedAt:  time.Now(),
		nonces:     &nonceCache{},
	}
}

func main() {
	// The one line that is written before anything can fail.
	log.Printf("[signin] starting (pid %d, stage 1: file store, upstream sign-in)", os.Getpid())

	if len(os.Args) == 3 && os.Args[1] == "keygen" {
		os.Exit(keygen(os.Args[2]))
	}
	if len(os.Args) > 1 {
		fmt.Fprintln(os.Stderr, "usage: signin            (serve; settings from the environment)\n       signin keygen <file>")
		os.Exit(2)
	}
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		log.Printf("[signin] NOT serving: %v", err)
		os.Exit(2)
	}
	st, err := store.OpenFile(cfg.dataFile)
	if err != nil {
		log.Printf("[signin] NOT serving: %v", err)
		os.Exit(1)
	}
	logger := log.Default()
	srv := newServer(cfg, st, newUpstreamIdentity(cfg.upstream), newCloudflare(cfg.cf), logger)
	httpSrv := &http.Server{
		Addr: cfg.listen, Handler: srv.routes(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		WriteTimeout: 90 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		tick := time.NewTicker(30 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				rctx, cancel := context.WithTimeout(ctx, time.Minute)
				srv.reconcile(rctx)
				cancel()
			}
		}
	}()
	go func() {
		<-ctx.Done()
		shut, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shut)
	}()
	log.Printf("[signin] serving on %s, grant public key %s", cfg.listen, b64.EncodeToString(cfg.grantKey.Public().(ed25519.PublicKey)))
	if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Printf("[signin] stopped: %v", err)
		os.Exit(1)
	}
	log.Printf("[signin] stopped")
}
