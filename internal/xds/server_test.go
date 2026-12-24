package xds

import (
	"sort"
	"testing"

	endpointv3 "github.com/envoyproxy/go-control-plane/envoy/config/endpoint/v3"
	resourcev3 "github.com/envoyproxy/go-control-plane/pkg/resource/v3"
)

func TestEndpointKeyIsSortedAndSensitive(t *testing.T) {
	a := PoolEndpoints{
		"gateway": {{Address: "10.0.0.2", Port: 8080}, {Address: "10.0.0.1", Port: 8080}},
		"auth":    {{Address: "10.0.0.3", Port: 8081}},
	}
	b := PoolEndpoints{
		"gateway": {{Address: "10.0.0.1", Port: 8080}, {Address: "10.0.0.2", Port: 8080}},
		"auth":    {{Address: "10.0.0.3", Port: 8081}},
	}
	names := []string{"gateway", "auth", "links"}
	if endpointKey(names, a) != endpointKey(names, b) {
		t.Fatal("endpoint ordering should not change the key")
	}
	c := PoolEndpoints{
		"gateway": {{Address: "10.0.0.1", Port: 8080}},
		"auth":    {{Address: "10.0.0.3", Port: 8081}},
	}
	if endpointKey(names, a) == endpointKey(names, c) {
		t.Fatal("removed endpoint should change the key")
	}
	empty := endpointKey(names, nil)
	if empty == endpointKey(names, c) {
		t.Fatal("empty and populated pool sets should differ")
	}
}

func TestServerUpdatePublishesOnlyOnChange(t *testing.T) {
	srv, err := New("127.0.0.1:0", []View{
		{NodeID: "shortener-ingress", PoolNames: []string{"gateway"}},
		{NodeID: "shortener-gateway-sidecar", PoolNames: []string{"auth", "links"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	pools := PoolEndpoints{"gateway": {{Address: "10.0.0.1", Port: 8080}}}
	changed, err := srv.Update(pools)
	if err != nil || !changed {
		t.Fatalf("first update changed=%v err=%v, want true/nil", changed, err)
	}
	changed, err = srv.Update(PoolEndpoints{"gateway": {{Address: "10.0.0.1", Port: 8080}}})
	if err != nil || changed {
		t.Fatalf("same update changed=%v err=%v, want false/nil", changed, err)
	}
	changed, err = srv.Update(PoolEndpoints{
		"gateway": {{Address: "10.0.0.1", Port: 8080}, {Address: "10.0.0.2", Port: 8080}},
	})
	if err != nil || !changed {
		t.Fatalf("added endpoint changed=%v err=%v, want true/nil", changed, err)
	}
}

func TestServerViewsPublishIndependentSets(t *testing.T) {
	srv, err := New("127.0.0.1:0", []View{
		{NodeID: "shortener-ingress", PoolNames: []string{"gateway"}},
		{NodeID: "shortener-gateway-sidecar", PoolNames: []string{"auth", "links"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	first := PoolEndpoints{
		"gateway": {{Address: "10.0.0.1", Port: 8080}},
		"auth":    {{Address: "10.0.0.2", Port: 8081}},
		"links":   {{Address: "10.0.0.3", Port: 8082}},
	}
	if changed, err := srv.Update(first); err != nil || !changed {
		t.Fatalf("initial update changed=%v err=%v", changed, err)
	}

	ingress := snapshotClusterNames(t, srv, "shortener-ingress")
	sidecar := snapshotClusterNames(t, srv, "shortener-gateway-sidecar")
	if want := []string{"gateway"}; !equalStrings(ingress, want) {
		t.Fatalf("ingress clusters = %v, want %v", ingress, want)
	}
	if want := []string{"auth", "links"}; !equalStrings(sidecar, want) {
		t.Fatalf("sidecar clusters = %v, want %v", sidecar, want)
	}

	beforeIngress := snapshotVersion(t, srv, "shortener-ingress")
	beforeSidecar := snapshotVersion(t, srv, "shortener-gateway-sidecar")
	second := PoolEndpoints{
		"gateway": {{Address: "10.0.0.1", Port: 8080}},
		"auth":    {{Address: "10.0.0.2", Port: 8081}, {Address: "10.0.0.4", Port: 8081}},
		"links":   {{Address: "10.0.0.3", Port: 8082}},
	}
	if changed, err := srv.Update(second); err != nil || !changed {
		t.Fatalf("auth-only update changed=%v err=%v", changed, err)
	}
	if after := snapshotVersion(t, srv, "shortener-ingress"); after != beforeIngress {
		t.Fatalf("ingress version changed from %q to %q when only auth changed", beforeIngress, after)
	}
	if after := snapshotVersion(t, srv, "shortener-gateway-sidecar"); after == beforeSidecar {
		t.Fatalf("sidecar version did not change when auth changed")
	}
}

func TestServerRejectsInvalidViews(t *testing.T) {
	for name, views := range map[string][]View{
		"none":       nil,
		"no node id": {{PoolNames: []string{"gateway"}}},
		"duplicate":  {{NodeID: "a", PoolNames: []string{"gateway"}}, {NodeID: "a", PoolNames: []string{"auth"}}},
		"no pools":   {{NodeID: "a"}},
	} {
		t.Run(name, func(t *testing.T) {
			if srv, err := New("127.0.0.1:0", views); err == nil {
				srv.Close()
				t.Fatal("expected error")
			}
		})
	}
}

func snapshotClusterNames(t *testing.T, srv *Server, nodeID string) []string {
	t.Helper()
	snap, err := srv.cache.GetSnapshot(nodeID)
	if err != nil {
		t.Fatal(err)
	}
	resources := snap.GetResources(resourcev3.EndpointType)
	names := make([]string, 0, len(resources))
	for _, raw := range resources {
		cla, ok := raw.(*endpointv3.ClusterLoadAssignment)
		if !ok {
			t.Fatalf("unexpected backend resource %T", raw)
		}
		names = append(names, cla.ClusterName)
	}
	sort.Strings(names)
	return names
}

func snapshotVersion(t *testing.T, srv *Server, nodeID string) string {
	t.Helper()
	snap, err := srv.cache.GetSnapshot(nodeID)
	if err != nil {
		t.Fatal(err)
	}
	return snap.GetVersion(resourcev3.EndpointType)
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
