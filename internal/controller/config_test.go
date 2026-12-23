package controller

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadConfigAppliesDefaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pools.json")
	data := `{"pools":[{"name":"gateway","port":8080,"min":1,"max":4,"machine_type":"e2-small"}]}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TargetCPUPercent != 60 || cfg.ScaleUpSamples != 3 || cfg.ScaleDownSamples != 6 {
		t.Fatalf("defaults not applied: %+v", cfg)
	}
	if cfg.ScaleDownThreshold() != 30 {
		t.Fatalf("scale-down threshold = %v, want 30", cfg.ScaleDownThreshold())
	}
}

func TestConfigValidationRejectsBadPools(t *testing.T) {
	base := defaultConfig()
	base.Pools = []PoolConfig{{Name: "gateway", Port: 8080, Min: 1, Max: 4, MachineType: "e2-small"}}
	if err := base.Validate(); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
	bad := []func(*Config){
		func(c *Config) { c.TargetCPUPercent = 0 },
		func(c *Config) { c.Pools = nil },
		func(c *Config) { c.Pools[0].Name = "Gateway" },
		func(c *Config) { c.Pools[0].Port = 0 },
		func(c *Config) { c.Pools[0].Max = 0 },
		func(c *Config) { c.Pools[0].MachineType = "" },
		func(c *Config) { c.Pools = append(c.Pools, c.Pools[0]) },
		func(c *Config) { c.CooldownSeconds = -1 },
	}
	for i, mutate := range bad {
		cfg := base
		cfg.Pools = append([]PoolConfig(nil), base.Pools...)
		mutate(&cfg)
		if err := cfg.Validate(); err == nil {
			t.Errorf("case %d: invalid config accepted", i)
		}
	}
}
