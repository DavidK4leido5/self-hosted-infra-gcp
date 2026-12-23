package xds

import (
	"testing"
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
	srv, err := New("127.0.0.1:0", "shortener-lb", []string{"gateway", "auth", "links"})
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
