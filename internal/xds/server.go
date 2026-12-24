// Package xds publishes dynamic Envoy cluster endpoints for each data-plane view.
package xds

import (
	"context"
	"fmt"
	"log"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	corev3 "github.com/envoyproxy/go-control-plane/envoy/config/core/v3"
	endpointv3 "github.com/envoyproxy/go-control-plane/envoy/config/endpoint/v3"
	discoveryv3 "github.com/envoyproxy/go-control-plane/envoy/service/discovery/v3"
	endpointservicev3 "github.com/envoyproxy/go-control-plane/envoy/service/endpoint/v3"
	"github.com/envoyproxy/go-control-plane/pkg/cache/types"
	cachev3 "github.com/envoyproxy/go-control-plane/pkg/cache/v3"
	resourcev3 "github.com/envoyproxy/go-control-plane/pkg/resource/v3"
	serverv3 "github.com/envoyproxy/go-control-plane/pkg/server/v3"
	"google.golang.org/grpc"
)

// Endpoint is one backend address in a service pool.
type Endpoint struct {
	Address string
	Port    uint32
}

// PoolEndpoints maps each configured pool name to its serving endpoints.
type PoolEndpoints map[string][]Endpoint

// View is one xDS node identity and the service pools its Envoys may see.
type View struct {
	NodeID    string
	PoolNames []string
}

// Server serves Envoy's ADS/EDS protocol for multiple independent node views.
type Server struct {
	listener net.Listener
	grpc     *grpc.Server

	cache cachev3.SnapshotCache
	views []viewState

	mu      sync.Mutex
	version atomic.Uint64
}

type viewState struct {
	nodeID    string
	poolNames []string
	lastKey   string
}

// New starts an xDS server on listen. Each view needs a unique node ID and
// must list every cluster its Envoys may ask about, even when a pool is empty.
func New(listen string, views []View) (*Server, error) {
	if len(views) == 0 {
		return nil, fmt.Errorf("at least one xds view is required")
	}
	states := make([]viewState, 0, len(views))
	seen := make(map[string]bool, len(views))
	for _, view := range views {
		if view.NodeID == "" {
			return nil, fmt.Errorf("xds node id is required")
		}
		if seen[view.NodeID] {
			return nil, fmt.Errorf("duplicate xds node id %q", view.NodeID)
		}
		if len(view.PoolNames) == 0 {
			return nil, fmt.Errorf("xds view %q needs at least one pool", view.NodeID)
		}
		seen[view.NodeID] = true
		names := append([]string(nil), view.PoolNames...)
		sort.Strings(names)
		states = append(states, viewState{nodeID: view.NodeID, poolNames: names})
	}

	lis, err := net.Listen("tcp", listen)
	if err != nil {
		return nil, fmt.Errorf("listen xds: %w", err)
	}
	ctx := context.Background()
	cache := cachev3.NewSnapshotCache(true, cachev3.IDHash{}, nil)
	callbacks := serverv3.CallbackFuncs{
		StreamOpenFunc: func(_ context.Context, id int64, typeURL string) error {
			log.Printf("xds stream open id=%d type=%s", id, typeURL)
			return nil
		},
		StreamClosedFunc: func(_ context.Context, id int64, _ *corev3.Node) {
			log.Printf("xds stream closed id=%d", id)
		},
		StreamRequestFunc: func(_ context.Context, id int64, req *discoveryv3.DiscoveryRequest) error {
			log.Printf("xds request id=%d type=%s names=%v version=%s", id, req.GetTypeUrl(), req.GetResourceNames(), req.GetVersionInfo())
			return nil
		},
	}
	srv := serverv3.NewServer(ctx, cache, callbacks)
	grpcServer := grpc.NewServer()
	discoveryv3.RegisterAggregatedDiscoveryServiceServer(grpcServer, srv)
	endpointservicev3.RegisterEndpointDiscoveryServiceServer(grpcServer, srv)

	s := &Server{
		listener: lis,
		grpc:     grpcServer,
		cache:    cache,
		views:    states,
	}

	go func() {
		_ = grpcServer.Serve(lis)
	}()
	return s, nil
}

// Addr returns the bound address, useful for tests with an ephemeral port.
func (s *Server) Addr() string {
	return s.listener.Addr().String()
}

// Update publishes each view whose endpoint set changed. Unchanged views keep
// their current snapshot. Empty pools are still published so Envoy never
// retains removed backends from an older snapshot.
func (s *Server) Update(pools PoolEndpoints) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	type pending struct {
		index    int
		key      string
		snapshot cachev3.ResourceSnapshot
	}
	var updates []pending
	for i := range s.views {
		view := &s.views[i]
		key := endpointKey(view.poolNames, pools)
		if key == view.lastKey {
			continue
		}
		version := strconv.FormatUint(s.version.Add(1), 10)
		snapshot, err := cachev3.NewSnapshot(version, map[resourcev3.Type][]types.Resource{
			resourcev3.EndpointType: buildAssignments(view.poolNames, pools),
		})
		if err != nil {
			return false, fmt.Errorf("build xds snapshot for %s: %w", view.nodeID, err)
		}
		updates = append(updates, pending{index: i, key: key, snapshot: snapshot})
	}
	for _, update := range updates {
		view := &s.views[update.index]
		if err := s.cache.SetSnapshot(context.Background(), view.nodeID, update.snapshot); err != nil {
			return false, fmt.Errorf("set xds snapshot for %s: %w", view.nodeID, err)
		}
		view.lastKey = update.key
	}
	return len(updates) > 0, nil
}

func buildAssignments(poolNames []string, pools PoolEndpoints) []types.Resource {
	assignments := make([]types.Resource, 0, len(poolNames))
	for _, name := range poolNames {
		list := append([]Endpoint(nil), pools[name]...)
		sort.Slice(list, func(i, j int) bool {
			if list[i].Address != list[j].Address {
				return list[i].Address < list[j].Address
			}
			return list[i].Port < list[j].Port
		})
		cla := &endpointv3.ClusterLoadAssignment{ClusterName: name}
		if len(list) > 0 {
			lbEndpoints := make([]*endpointv3.LbEndpoint, 0, len(list))
			for _, endpoint := range list {
				lbEndpoints = append(lbEndpoints, &endpointv3.LbEndpoint{
					HostIdentifier: &endpointv3.LbEndpoint_Endpoint{
						Endpoint: &endpointv3.Endpoint{
							Address: &corev3.Address{
								Address: &corev3.Address_SocketAddress{
									SocketAddress: &corev3.SocketAddress{
										Protocol: corev3.SocketAddress_TCP,
										Address:  endpoint.Address,
										PortSpecifier: &corev3.SocketAddress_PortValue{
											PortValue: endpoint.Port,
										},
									},
								},
							},
						},
					},
				})
			}
			cla.Endpoints = []*endpointv3.LocalityLbEndpoints{{LbEndpoints: lbEndpoints}}
		}
		assignments = append(assignments, cla)
	}
	return assignments
}

// Close stops the gRPC server and releases its listener.
func (s *Server) Close() {
	done := make(chan struct{})
	go func() {
		s.grpc.GracefulStop()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		s.grpc.Stop()
	}
	_ = s.listener.Close()
}

func endpointKey(poolNames []string, pools PoolEndpoints) string {
	var b strings.Builder
	for _, name := range poolNames {
		b.WriteString(name)
		b.WriteByte('=')
		list := append([]Endpoint(nil), pools[name]...)
		sort.Slice(list, func(i, j int) bool {
			if list[i].Address != list[j].Address {
				return list[i].Address < list[j].Address
			}
			return list[i].Port < list[j].Port
		})
		for _, endpoint := range list {
			b.WriteString(endpoint.Address)
			b.WriteByte(':')
			b.WriteString(strconv.FormatUint(uint64(endpoint.Port), 10))
			b.WriteByte(',')
		}
		b.WriteByte(';')
	}
	return b.String()
}
