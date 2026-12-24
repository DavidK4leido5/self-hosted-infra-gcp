package controller

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestGCPProviderCreatePayload(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/zones/asia-southeast1-b/instances") {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-token" {
			t.Errorf("authorization = %q", got)
		}
		body, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(body, &captured); err != nil {
			t.Errorf("invalid create payload: %v", err)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()

	p := newGCPProvider(GCPConfig{
		ProjectID:            "proj",
		Zone:                 "asia-southeast1-b",
		Region:               "asia-southeast1",
		NetworkName:          "vpc",
		SubnetworkName:       "subnet",
		WorkerImage:          "https://www.googleapis.com/compute/v1/projects/ubuntu-os-cloud/global/images/ubuntu",
		WorkerServiceAccount: "worker@proj.iam.gserviceaccount.com",
		WorkerTag:            "shortener-worker",
		DiskSizeGB:           20,
	})
	p.baseURL = server.URL
	p.token = "test-token"
	p.tokenExp = time.Now().Add(time.Hour)

	err := p.Create(context.Background(), CreateRequest{
		Name:          "shortener-gateway-abc123",
		Pool:          "gateway",
		MachineType:   "e2-small",
		StartupScript: "#!/bin/bash\necho hi",
	})
	if err != nil {
		t.Fatal(err)
	}
	if captured["name"] != "shortener-gateway-abc123" {
		t.Errorf("name = %v", captured["name"])
	}
	machineType, _ := captured["machineType"].(string)
	if !strings.HasSuffix(machineType, "/zones/asia-southeast1-b/machineTypes/e2-small") {
		t.Errorf("machineType = %q", machineType)
	}
	disks, _ := captured["disks"].([]any)
	if len(disks) != 1 {
		t.Fatalf("disks = %#v", captured["disks"])
	}
	disk, _ := disks[0].(map[string]any)
	params, _ := disk["initializeParams"].(map[string]any)
	if params["sourceImage"] != "https://www.googleapis.com/compute/v1/projects/ubuntu-os-cloud/global/images/ubuntu" {
		t.Errorf("sourceImage = %v", params["sourceImage"])
	}
	if diskType, ok := params["diskType"]; ok {
		// Compute Engine rejects a bare "pd-standard"; if present it must be a resource URL.
		if str, _ := diskType.(string); !strings.Contains(str, "/diskTypes/") {
			t.Errorf("diskType must be omitted or a full resource URL, got %q", str)
		}
	}
	interfaces, _ := captured["networkInterfaces"].([]any)
	if len(interfaces) != 1 {
		t.Fatalf("networkInterfaces = %#v", captured["networkInterfaces"])
	}
	iface, _ := interfaces[0].(map[string]any)
	if iface["subnetwork"] != server.URL+"/projects/proj/regions/asia-southeast1/subnetworks/subnet" {
		t.Errorf("subnetwork = %v", iface["subnetwork"])
	}
	labels, _ := captured["labels"].(map[string]any)
	if labels["shortener-managed"] != "true" || labels["shortener-pool"] != "gateway" {
		t.Errorf("labels = %#v", labels)
	}
	tags, _ := captured["tags"].(map[string]any)
	tagItems, _ := tags["items"].([]any)
	gotTags := make([]string, 0, len(tagItems))
	for _, raw := range tagItems {
		if tag, ok := raw.(string); ok {
			gotTags = append(gotTags, tag)
		}
	}
	if strings.Join(gotTags, ",") != "shortener-worker,shortener-gateway" {
		t.Errorf("tags = %v", gotTags)
	}
	metadata, _ := captured["metadata"].(map[string]any)
	items, _ := metadata["items"].([]any)
	foundStartup := false
	for _, raw := range items {
		item, _ := raw.(map[string]any)
		if item["key"] == "startup-script" && item["value"] == "#!/bin/bash\necho hi" {
			foundStartup = true
		}
	}
	if !foundStartup {
		t.Error("startup-script metadata item missing")
	}
}
