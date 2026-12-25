package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// TunnelProvider is everything the service asks of the carrier. The real one
// is Cloudflare; tests run the same client against a local HTTP server that
// implements the same paths (fakecf_test.go).
type TunnelProvider interface {
	// CreateTunnel makes one tunnel and returns its id and the token the box
	// runs it with.
	CreateTunnel(ctx context.Context, name string) (tunnelID, token string, err error)
	// SetIngress points the tunnel at the box's own port, box routes only.
	SetIngress(ctx context.Context, tunnelID, host string, port int) error
	// CreateDNSName makes host resolve to the tunnel, behind the Worker.
	CreateDNSName(ctx context.Context, host, tunnelID string) (recordID string, err error)
	DeleteDNSName(ctx context.Context, recordID string) error
	// RotateSecret gives the tunnel a new secret and returns the new token.
	RotateSecret(ctx context.Context, tunnelID string) (token string, err error)
	// CleanupConnections drops the tunnel's live connections.
	CleanupConnections(ctx context.Context, tunnelID string) error
	DeleteTunnel(ctx context.Context, tunnelID string) error
	// WriteClosed / RemoveClosed maintain the list the Worker reads.
	WriteClosed(ctx context.Context, kind, id string) error
	RemoveClosed(ctx context.Context, kind, id string) error
}

// errProviderGone: the object is already not there. Deleting it again is done.
var errProviderGone = errors.New("provider: not found")

const (
	providerTimeout = 15 * time.Second
	providerBodyMax = 1 << 20
	// closedTTL: how long a closed-list entry lives at the Worker. A grant
	// lives 5 minutes, so a day is far past the last grant that could name the
	// removed box or share; the entry then expires instead of piling up.
	closedTTL = 24 * time.Hour
	// boxIngressPath: the only paths the tunnel forwards. Mirrors
	// boxDirectMay in desktop/agent/box_direct.go and BOX_PATHS in
	// cloudflare/box-gate. The box still decides per route and per role.
	boxIngressPath = `^/(kvm/|capture/frame\.jpg$|box/network$|box/direct/)`
)

// ClosedKey is the key of one closed-list entry, shared with the Worker.
func ClosedKey(kind, id string) string { return kind + ":" + id }

type cloudflareConfig struct {
	APIBase       string // e.g. the public Cloudflare API v4 base
	Token         string // provisioning token; only this service holds it
	AccountID     string
	ZoneID        string
	KVNamespaceID string
}

type cloudflare struct {
	cfg    cloudflareConfig
	client *http.Client
}

func newCloudflare(cfg cloudflareConfig) *cloudflare {
	cfg.APIBase = strings.TrimRight(cfg.APIBase, "/")
	return &cloudflare{cfg: cfg, client: &http.Client{Timeout: providerTimeout}}
}

type cfEnvelope struct {
	Success bool            `json:"success"`
	Errors  []cfError       `json:"errors"`
	Result  json.RawMessage `json:"result"`
}

type cfError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// call sends one request. body may be nil, a []byte (sent raw) or any value
// (sent as JSON). Errors name the method and path, never the token.
func (c *cloudflare) call(ctx context.Context, method, path string, body any, result any) error {
	ctx, cancel := context.WithTimeout(ctx, providerTimeout)
	defer cancel()
	var rd io.Reader
	ctype := ""
	switch b := body.(type) {
	case nil:
	case []byte:
		rd, ctype = bytes.NewReader(b), "text/plain"
	default:
		raw, err := json.Marshal(b)
		if err != nil {
			return err
		}
		rd, ctype = bytes.NewReader(raw), "application/json"
	}
	req, err := http.NewRequestWithContext(ctx, method, c.cfg.APIBase+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.Token)
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err // drop the URL: it carries account and zone ids
		}
		return fmt.Errorf("provider: %s %s: %w", method, redact(path), err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, providerBodyMax))
	if resp.StatusCode == http.StatusNotFound {
		return errProviderGone
	}
	var env cfEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("provider: %s %s: status %d, unreadable answer", method, redact(path), resp.StatusCode)
	}
	if resp.StatusCode/100 != 2 || !env.Success {
		msg := ""
		if len(env.Errors) > 0 {
			msg = fmt.Sprintf(": %d %s", env.Errors[0].Code, env.Errors[0].Message)
		}
		return fmt.Errorf("provider: %s %s: status %d%s", method, redact(path), resp.StatusCode, msg)
	}
	if result != nil && len(env.Result) > 0 {
		if err := json.Unmarshal(env.Result, result); err != nil {
			return fmt.Errorf("provider: %s %s: unexpected result shape", method, redact(path))
		}
	}
	return nil
}

// redact keeps the shape of a path and drops the ids in it.
func redact(path string) string {
	if i := strings.IndexByte(path, '?'); i >= 0 {
		path = path[:i]
	}
	parts := strings.Split(path, "/")
	for i := 1; i < len(parts); i++ {
		switch parts[i-1] {
		case "accounts", "zones", "cfd_tunnel", "namespaces", "values", "dns_records":
			if parts[i] != "" {
				parts[i] = "*"
			}
		}
	}
	return strings.Join(parts, "/")
}

func (c *cloudflare) tunnelPath(tunnelID string) string {
	p := "/accounts/" + url.PathEscape(c.cfg.AccountID) + "/cfd_tunnel"
	if tunnelID != "" {
		p += "/" + url.PathEscape(tunnelID)
	}
	return p
}

func newTunnelSecret() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(raw), nil
}

func (c *cloudflare) token(ctx context.Context, tunnelID string) (string, error) {
	var token string
	// VERIFY against Cloudflare docs: GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/token
	// answers the run token as a JSON string in "result".
	if err := c.call(ctx, http.MethodGet, c.tunnelPath(tunnelID)+"/token", nil, &token); err != nil {
		return "", err
	}
	if token == "" {
		return "", errors.New("provider: empty tunnel token")
	}
	return token, nil
}

func (c *cloudflare) CreateTunnel(ctx context.Context, name string) (string, string, error) {
	secret, err := newTunnelSecret()
	if err != nil {
		return "", "", err
	}
	var res struct {
		ID string `json:"id"`
	}
	// VERIFY against Cloudflare docs: POST /accounts/{account_id}/cfd_tunnel with
	// {name, config_src:"cloudflare", tunnel_secret:<base64 of 32 bytes>}; "result.id" is the tunnel id.
	err = c.call(ctx, http.MethodPost, c.tunnelPath(""), map[string]any{
		"name": name, "config_src": "cloudflare", "tunnel_secret": secret,
	}, &res)
	if err != nil {
		return "", "", err
	}
	if res.ID == "" {
		return "", "", errors.New("provider: tunnel created without an id")
	}
	token, err := c.token(ctx, res.ID)
	if err != nil {
		return res.ID, "", err
	}
	return res.ID, token, nil
}

func (c *cloudflare) SetIngress(ctx context.Context, tunnelID, host string, port int) error {
	// VERIFY against Cloudflare docs: PUT /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations
	// with {config:{ingress:[{hostname, path, service}, {service:"http_status:404"}]}}; that "path"
	// is a regular expression matched against the request path; that the last rule must be a catch-all.
	return c.call(ctx, http.MethodPut, c.tunnelPath(tunnelID)+"/configurations", map[string]any{
		"config": map[string]any{"ingress": []map[string]any{
			{"hostname": host, "path": boxIngressPath, "service": "http://127.0.0.1:" + strconv.Itoa(port)},
			{"service": "http_status:404"},
		}},
	}, nil)
}

func (c *cloudflare) dnsPath(recordID string) string {
	p := "/zones/" + url.PathEscape(c.cfg.ZoneID) + "/dns_records"
	if recordID != "" {
		p += "/" + url.PathEscape(recordID)
	}
	return p
}

func (c *cloudflare) CreateDNSName(ctx context.Context, host, tunnelID string) (string, error) {
	var res struct {
		ID string `json:"id"`
	}
	// VERIFY against Cloudflare docs: POST /zones/{zone_id}/dns_records with a proxied CNAME to
	// <tunnel_id>.cfargotunnel.com is the supported way to name a tunnel by API, and that a
	// proxied name on a zone with a Worker route always passes through that Worker.
	err := c.call(ctx, http.MethodPost, c.dnsPath(""), map[string]any{
		"type": "CNAME", "name": host, "content": tunnelID + ".cfargotunnel.com", "proxied": true, "ttl": 1,
	}, &res)
	if err != nil {
		return "", err
	}
	if res.ID == "" {
		return "", errors.New("provider: name created without an id")
	}
	return res.ID, nil
}

func (c *cloudflare) DeleteDNSName(ctx context.Context, recordID string) error {
	// VERIFY against Cloudflare docs: DELETE /zones/{zone_id}/dns_records/{dns_record_id}.
	return c.call(ctx, http.MethodDelete, c.dnsPath(recordID), nil, nil)
}

func (c *cloudflare) RotateSecret(ctx context.Context, tunnelID string) (string, error) {
	secret, err := newTunnelSecret()
	if err != nil {
		return "", err
	}
	// VERIFY against Cloudflare docs: PATCH /accounts/{account_id}/cfd_tunnel/{tunnel_id} accepts
	// {tunnel_secret}; that the old token stops being accepted for NEW connections at once; and
	// that connections made with the old secret stay up until they are cleaned.
	if err := c.call(ctx, http.MethodPatch, c.tunnelPath(tunnelID), map[string]any{"tunnel_secret": secret}, nil); err != nil {
		return "", err
	}
	return c.token(ctx, tunnelID)
}

func (c *cloudflare) CleanupConnections(ctx context.Context, tunnelID string) error {
	// VERIFY against Cloudflare docs: DELETE /accounts/{account_id}/cfd_tunnel/{tunnel_id}/connections
	// drops every connection of the tunnel (also the fresh one made with the new token, which
	// cloudflared is expected to re-establish by itself).
	return c.call(ctx, http.MethodDelete, c.tunnelPath(tunnelID)+"/connections", nil, nil)
}

func (c *cloudflare) DeleteTunnel(ctx context.Context, tunnelID string) error {
	// VERIFY against Cloudflare docs: DELETE /accounts/{account_id}/cfd_tunnel/{tunnel_id}; that a
	// tunnel with live connections must have them cleaned first (done here), or needs ?cascade=true.
	if err := c.CleanupConnections(ctx, tunnelID); err != nil && !errors.Is(err, errProviderGone) {
		return err
	}
	return c.call(ctx, http.MethodDelete, c.tunnelPath(tunnelID), nil, nil)
}

func (c *cloudflare) kvPath(key string) string {
	return "/accounts/" + url.PathEscape(c.cfg.AccountID) + "/storage/kv/namespaces/" +
		url.PathEscape(c.cfg.KVNamespaceID) + "/values/" + url.PathEscape(key)
}

func (c *cloudflare) WriteClosed(ctx context.Context, kind, id string) error {
	// VERIFY against Cloudflare docs: PUT /accounts/{account_id}/storage/kv/namespaces/{namespace_id}/values/{key_name}
	// with the value as the raw body and ?expiration_ttl=<seconds>; and HOW FAST a write is seen by
	// a Worker in every location (KV is eventually consistent; if that is tens of seconds, "closes
	// at once" needs a Durable Object or a short Worker-side cache rule instead).
	q := "?expiration_ttl=" + strconv.Itoa(int(closedTTL/time.Second))
	return c.call(ctx, http.MethodPut, c.kvPath(ClosedKey(kind, id))+q, []byte("1"), nil)
}

func (c *cloudflare) RemoveClosed(ctx context.Context, kind, id string) error {
	// VERIFY against Cloudflare docs: DELETE on the same KV value path.
	err := c.call(ctx, http.MethodDelete, c.kvPath(ClosedKey(kind, id)), nil, nil)
	if errors.Is(err, errProviderGone) {
		return nil
	}
	return err
}
