package controller

import (
	"context"
	"time"
)

// Instance is one controller-managed worker VM discovered from the provider.
type Instance struct {
	Name      string
	IP        string
	Pool      string
	Status    string
	CreatedAt time.Time
}

// CreateRequest describes a worker VM to boot.
type CreateRequest struct {
	Name          string
	Pool          string
	MachineType   string
	StartupScript string
}

// VMProvider is the narrow Compute Engine surface used by the controller.
type VMProvider interface {
	ListManaged(ctx context.Context) ([]Instance, error)
	Create(ctx context.Context, req CreateRequest) error
	Delete(ctx context.Context, name string) error
}
