// Package xds publishes dynamic Envoy cluster endpoints for the load balancer.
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

// Server serves Envoy's ADS/EDS protocol for one load balancer node.
type Server struct {
	listener net.Listener
	grpc     *grpc.Server

	cache     cachev3.SnapshotCache
	nodeID    string
	poolNames []string

	mu      sync.Mutex
	lastKey string
	version atomic.Uint64
}

// New starts an xDS server on listen. poolNames must list every cluster that
// Envoy may ask about, even when that pool currently has no endpoints.
func New(listen, nodeID string, poolNames []string) (*Server, error) {
	if nodeID == "" {
		return nil, fmt.Errorf("xds node id is required")
	}
	names := append([]string(nil), poolNames...)
	sort.Strings(names)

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
		listener:  lis,
		grpc:      grpcServer,
		cache:     cache,
		nodeID:    nodeID,
		poolNames: names,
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

// Update publishes the current endpoint set. It is a no-op when the endpoint
// set is unchanged. Empty pools are still published as empty assignments so
// Envoy never retains removed backends from an older snapshot.
func (s *Server) Update(pools PoolEndpoints) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	key := endpointKey(s.poolNames, pools)
	if key == s.lastKey {
		return false, nil
	}

	assignments := make([]types.Resource, 0, len(s.poolNames))
	for _, name := range s.poolNames {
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

	version := strconv.FormatUint(s.version.Add(1), 10)
	snapshot, err := cachev3.NewSnapshot(version, map[resourcev3.Type][]types.Resource{
		resourcev3.EndpointType: assignments,
	})
	if err != nil {
		return false, fmt.Errorf("build xds snapshot: %w", err)
	}
	if err := s.cache.SetSnapshot(context.Background(), s.nodeID, snapshot); err != nil {
		return false, fmt.Errorf("set xds snapshot: %w", err)
	}
	s.lastKey = key
	return true, nil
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
