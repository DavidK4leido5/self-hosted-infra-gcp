package controller

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

// PoolConfig describes one service pool. Every member VM runs one service.
type PoolConfig struct {
	Name        string `json:"name"`
	Port        int    `json:"port"`
	Min         int    `json:"min"`
	Max         int    `json:"max"`
	MachineType string `json:"machine_type"`
	// TargetCPUPercent overrides the global target for this pool. Zero inherits it.
	TargetCPUPercent float64 `json:"target_cpu_percent,omitempty"`
}

// Config is the controller's autoscaling policy and pool list.
type Config struct {
	Pools                 []PoolConfig `json:"pools"`
	TargetCPUPercent      float64      `json:"target_cpu_percent"`
	ScaleUpSamples        int          `json:"scale_up_samples"`
	ScaleDownSamples      int          `json:"scale_down_samples"`
	SampleIntervalSeconds int          `json:"sample_interval_seconds"`
	CooldownSeconds       int          `json:"cooldown_seconds"`
	HealthIntervalSeconds int          `json:"health_interval_seconds"`
	DrainSeconds          int          `json:"drain_seconds"`
	BootGraceSeconds      int          `json:"boot_grace_seconds"`
	UnhealthyGraceSeconds int          `json:"unhealthy_grace_seconds"`
	DiskSizeGB            int          `json:"disk_size_gb"`
}

func defaultConfig() Config {
	return Config{
		TargetCPUPercent:      60,
		ScaleUpSamples:        3,
		ScaleDownSamples:      6,
		SampleIntervalSeconds: 10,
		CooldownSeconds:       30,
		HealthIntervalSeconds: 2,
		DrainSeconds:          10,
		BootGraceSeconds:      300,
		UnhealthyGraceSeconds: 30,
		DiskSizeGB:            20,
	}
}

// LoadConfig reads the pool JSON file. Omitted policy fields use the defaults.
func LoadConfig(path string) (Config, error) {
	cfg := defaultConfig()
	data, err := os.ReadFile(path)
	if err != nil {
		return cfg, fmt.Errorf("read pool config: %w", err)
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return cfg, fmt.Errorf("parse pool config: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return cfg, err
	}
	return cfg, nil
}

// Validate checks the policy and pool list before the controller starts.
func (c Config) Validate() error {
	if c.TargetCPUPercent <= 0 || c.TargetCPUPercent > 100 {
		return fmt.Errorf("target_cpu_percent must be in (0, 100]")
	}
	if c.ScaleUpSamples < 1 || c.ScaleDownSamples < 1 {
		return fmt.Errorf("scale sample windows must be at least 1")
	}
	if c.SampleIntervalSeconds < 1 || c.HealthIntervalSeconds < 1 {
		return fmt.Errorf("sample and health intervals must be at least 1 second")
	}
	if c.CooldownSeconds < 0 || c.DrainSeconds < 0 || c.BootGraceSeconds < 1 || c.UnhealthyGraceSeconds < 1 {
		return fmt.Errorf("invalid cooldown, drain, or grace duration")
	}
	if c.DiskSizeGB < 10 {
		return fmt.Errorf("disk_size_gb must be at least 10")
	}
	if len(c.Pools) == 0 {
		return fmt.Errorf("at least one pool is required")
	}
	seen := map[string]bool{}
	for _, pool := range c.Pools {
		name := strings.TrimSpace(pool.Name)
		if name == "" || name != strings.ToLower(name) || strings.ContainsAny(name, " /\\") {
			return fmt.Errorf("pool name %q must be lowercase, without spaces or slashes", pool.Name)
		}
		if seen[name] {
			return fmt.Errorf("duplicate pool %q", name)
		}
		seen[name] = true
		if pool.Port < 1 || pool.Port > 65535 {
			return fmt.Errorf("pool %s has invalid port %d", name, pool.Port)
		}
		if pool.Min < 1 || pool.Max < pool.Min {
			return fmt.Errorf("pool %s must have 1 <= min <= max", name)
		}
		if pool.MachineType == "" {
			return fmt.Errorf("pool %s needs machine_type", name)
		}
		if pool.TargetCPUPercent < 0 || pool.TargetCPUPercent > 100 {
			return fmt.Errorf("pool %s target_cpu_percent must be in (0, 100]", name)
		}
	}
	return nil
}

// ScaleDownThreshold is the CPU level below which a pool may shrink.
func (c Config) ScaleDownThreshold() float64 {
	return c.TargetCPUPercent * 0.5
}

// TargetCPUPercentFor returns a pool's target: its own override, or the global
// target when the pool leaves it unset.
func (c Config) TargetCPUPercentFor(pool PoolConfig) float64 {
	if pool.TargetCPUPercent > 0 {
		return pool.TargetCPUPercent
	}
	return c.TargetCPUPercent
}

// ScaleDownThresholdFor returns the scale-down threshold for one pool.
func (c Config) ScaleDownThresholdFor(pool PoolConfig) float64 {
	return c.TargetCPUPercentFor(pool) * 0.5
}
