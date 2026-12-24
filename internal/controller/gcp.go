package controller

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// GCPConfig identifies the network, image, and service account for worker VMs.
type GCPConfig struct {
	ProjectID            string
	Zone                 string
	Region               string
	NetworkName          string
	SubnetworkName       string
	WorkerImage          string
	WorkerServiceAccount string
	WorkerTag            string
	DiskSizeGB           int
}

// GCPProvider talks to Compute Engine directly. It authenticates with the
// manager VM's attached service account through the metadata server.
type GCPProvider struct {
	cfg          GCPConfig
	baseURL      string
	metadataBase string
	client       *http.Client
	tokenClient  *http.Client

	tokenMu  sync.Mutex
	token    string
	tokenExp time.Time
}

// NewGCPProvider builds the production Compute Engine provider.
func NewGCPProvider(cfg GCPConfig) *GCPProvider {
	return newGCPProvider(cfg)
}

func newGCPProvider(cfg GCPConfig) *GCPProvider {
	return &GCPProvider{
		cfg:          cfg,
		baseURL:      "https://compute.googleapis.com/compute/v1",
		metadataBase: "http://metadata.google.internal/computeMetadata/v1",
		client:       &http.Client{Timeout: 30 * time.Second},
		tokenClient:  &http.Client{Timeout: 5 * time.Second},
	}
}

func (p *GCPProvider) accessToken(ctx context.Context) (string, error) {
	p.tokenMu.Lock()
	defer p.tokenMu.Unlock()
	if p.token != "" && time.Now().Before(p.tokenExp.Add(-30*time.Second)) {
		return p.token, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.metadataBase+"/instance/service-accounts/default/token", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Metadata-Flavor", "Google")
	resp, err := p.tokenClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("fetch manager access token: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if err != nil {
		return "", fmt.Errorf("read manager access token: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("metadata token endpoint returned %d", resp.StatusCode)
	}
	var payload struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || payload.AccessToken == "" {
		return "", fmt.Errorf("invalid metadata token response")
	}
	if payload.ExpiresIn <= 0 {
		payload.ExpiresIn = 300
	}
	p.token = payload.AccessToken
	p.tokenExp = time.Now().Add(time.Duration(payload.ExpiresIn) * time.Second)
	return p.token, nil
}

func (p *GCPProvider) projectURL() string {
	return strings.TrimRight(p.baseURL, "/") + "/projects/" + url.PathEscape(p.cfg.ProjectID)
}

func (p *GCPProvider) networkURL() string {
	return p.projectURL() + "/global/networks/" + url.PathEscape(p.cfg.NetworkName)
}

func (p *GCPProvider) subnetworkURL() string {
	return p.projectURL() + "/regions/" + url.PathEscape(p.cfg.Region) + "/subnetworks/" + url.PathEscape(p.cfg.SubnetworkName)
}

func (p *GCPProvider) machineTypeURL(machineType string) string {
	return p.projectURL() + "/zones/" + url.PathEscape(p.cfg.Zone) + "/machineTypes/" + url.PathEscape(machineType)
}

func (p *GCPProvider) zoneInstancesURL() string {
	return p.projectURL() + "/zones/" + url.PathEscape(p.cfg.Zone) + "/instances"
}

func (p *GCPProvider) do(ctx context.Context, method, target string, body any) ([]byte, int, error) {
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, target, reader)
	if err != nil {
		return nil, 0, err
	}
	token, err := p.accessToken(ctx)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		message := strings.TrimSpace(string(data))
		if len(message) > 500 {
			message = message[:500]
		}
		return data, resp.StatusCode, fmt.Errorf("compute API %s %s: %d %s", method, target, resp.StatusCode, message)
	}
	return data, resp.StatusCode, nil
}

// ListManaged returns all instances labelled shortener-managed=true.
func (p *GCPProvider) ListManaged(ctx context.Context) ([]Instance, error) {
	var payload struct {
		Items []struct {
			Name              string            `json:"name"`
			Status            string            `json:"status"`
			CreationTimestamp string            `json:"creationTimestamp"`
			Labels            map[string]string `json:"labels"`
			NetworkInterfaces []struct {
				NetworkIP string `json:"networkIP"`
			} `json:"networkInterfaces"`
		} `json:"items"`
	}
	data, _, err := p.do(ctx, http.MethodGet, p.zoneInstancesURL()+"?maxResults=500", nil)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return nil, fmt.Errorf("decode instance list: %w", err)
	}
	instances := make([]Instance, 0, len(payload.Items))
	for _, item := range payload.Items {
		if item.Labels["shortener-managed"] != "true" {
			continue
		}
		pool := item.Labels["shortener-pool"]
		if pool == "" {
			continue
		}
		ip := ""
		if len(item.NetworkInterfaces) > 0 {
			ip = item.NetworkInterfaces[0].NetworkIP
		}
		createdAt, _ := time.Parse(time.RFC3339Nano, item.CreationTimestamp)
		instances = append(instances, Instance{
			Name:      item.Name,
			IP:        ip,
			Pool:      pool,
			Status:    item.Status,
			CreatedAt: createdAt,
		})
	}
	return instances, nil
}

// Create boots one worker. Compute Engine operations are asynchronous, so the
// controller re-lists instances on its next reconcile.
func (p *GCPProvider) Create(ctx context.Context, req CreateRequest) error {
	diskSize := p.cfg.DiskSizeGB
	if diskSize <= 0 {
		diskSize = 20
	}
	body := map[string]any{
		"name":        req.Name,
		"machineType": p.machineTypeURL(req.MachineType),
		"disks": []any{
			map[string]any{
				"boot":       true,
				"autoDelete": true,
				"initializeParams": map[string]any{
					"sourceImage": p.cfg.WorkerImage,
					"diskSizeGb":  strconv.Itoa(diskSize),
				},
			},
		},
		"networkInterfaces": []any{
			map[string]any{
				"network":    p.networkURL(),
				"subnetwork": p.subnetworkURL(),
			},
		},
		"tags": map[string]any{"items": workerTags(p.cfg.WorkerTag, req.Pool)},
		"labels": map[string]string{
			"shortener-managed": "true",
			"shortener-pool":    req.Pool,
		},
		"metadata": map[string]any{
			"items": []map[string]string{
				{"key": "startup-script", "value": req.StartupScript},
				{"key": "shortener-managed", "value": "true"},
				{"key": "shortener-pool", "value": req.Pool},
			},
		},
		"scheduling": map[string]any{
			"automaticRestart":  true,
			"onHostMaintenance": "MIGRATE",
			"preemptible":       false,
		},
	}
	if p.cfg.WorkerServiceAccount != "" {
		body["serviceAccounts"] = []any{
			map[string]any{
				"email":  p.cfg.WorkerServiceAccount,
				"scopes": []string{"https://www.googleapis.com/auth/logging.write"},
			},
		}
	}
	_, code, err := p.do(ctx, http.MethodPost, p.zoneInstancesURL(), body)
	if code == http.StatusConflict {
		return nil
	}
	return err
}

// workerTags gives the controller-wide tag plus a pool tag used by firewalls
// for direct gateway-to-auth/links traffic.
func workerTags(base, pool string) []string {
	tags := make([]string, 0, 2)
	if base != "" {
		tags = append(tags, base)
	}
	if pool != "" {
		tag := "shortener-" + pool
		if tag != base {
			tags = append(tags, tag)
		}
	}
	return tags
}

// Delete removes one worker. Missing instances are treated as already gone.
func (p *GCPProvider) Delete(ctx context.Context, name string) error {
	_, code, err := p.do(ctx, http.MethodDelete, p.zoneInstancesURL()+"/"+url.PathEscape(name), nil)
	if code == http.StatusNotFound {
		return nil
	}
	return err
}
