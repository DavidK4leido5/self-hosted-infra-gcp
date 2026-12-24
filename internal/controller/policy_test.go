package controller

import (
	"strconv"
	"testing"
	"time"
)

func cpuPtr(v float64) *float64 { return &v }

func markReady(pool *PoolState, count int) {
	pool.VMStates = make(map[string]*vmState, count)
	for i := 0; i < count; i++ {
		pool.VMStates["vm-"+strconv.Itoa(i)] = &vmState{Ready: true}
	}
}

func TestEvaluateScaleHysteresisAndCooldown(t *testing.T) {
	cfg := Config{TargetCPUPercent: 60, ScaleUpSamples: 3, ScaleDownSamples: 3, CooldownSeconds: 30}
	pool := &PoolState{
		Config:      PoolConfig{Name: "gateway", Min: 1, Max: 3},
		Desired:     1,
		Initialized: true,
		CPU:         cpuPtr(60),
	}
	markReady(pool, 1)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	for i := 0; i < 2; i++ {
		if got := evaluateScale(cfg, pool, now); got != 0 {
			t.Fatalf("sample %d: got action %d, want 0", i, got)
		}
		now = now.Add(5 * time.Second)
	}
	if got := evaluateScale(cfg, pool, now); got != 1 || pool.Desired != 2 {
		t.Fatalf("third high sample: action=%d desired=%d, want 1/2", got, pool.Desired)
	}
	markReady(pool, 2)
	scaledAt := now
	now = now.Add(5 * time.Second)

	// Three more high samples approach the 30s cooldown but cannot scale yet.
	for i := 0; i < 3; i++ {
		if got := evaluateScale(cfg, pool, now); got != 0 {
			t.Fatalf("cooldown sample %d: got action %d", i, got)
		}
		now = now.Add(5 * time.Second)
	}
	now = now.Add(10 * time.Second)
	if now.Sub(scaledAt) < 30*time.Second {
		t.Fatal("test did not reach the end of the cooldown window")
	}
	if got := evaluateScale(cfg, pool, now); got != 1 || pool.Desired != 3 {
		t.Fatalf("post-cooldown sample: action=%d desired=%d, want 1/3", got, pool.Desired)
	}

	markReady(pool, 3)
	// At max, high CPU cannot raise desired past max.
	now = now.Add(time.Minute)
	for i := 0; i < 5; i++ {
		if got := evaluateScale(cfg, pool, now); got != 0 {
			t.Fatalf("at max: got action %d", got)
		}
		now = now.Add(5 * time.Second)
	}
	if pool.Desired != 3 {
		t.Fatalf("desired = %d, want max 3", pool.Desired)
	}

	// Low CPU must persist for ScaleDownSamples before scaling down.
	pool.CPU = cpuPtr(20)
	now = now.Add(time.Minute)
	if got := evaluateScale(cfg, pool, now); got != 0 {
		t.Fatalf("first low sample: got action %d", got)
	}
	now = now.Add(5 * time.Second)
	if got := evaluateScale(cfg, pool, now); got != 0 {
		t.Fatalf("second low sample: got action %d", got)
	}
	now = now.Add(5 * time.Second)
	if got := evaluateScale(cfg, pool, now); got != -1 || pool.Desired != 2 {
		t.Fatalf("third low sample: action=%d desired=%d, want -1/2", got, pool.Desired)
	}
}

func TestEvaluateScaleMidBandResetsStreak(t *testing.T) {
	cfg := Config{TargetCPUPercent: 60, ScaleUpSamples: 3, ScaleDownSamples: 3, CooldownSeconds: 0}
	pool := &PoolState{Config: PoolConfig{Min: 1, Max: 4}, Desired: 1, Initialized: true}
	markReady(pool, 1)
	now := time.Unix(1000, 0)

	pool.CPU = cpuPtr(75)
	evaluateScale(cfg, pool, now)
	evaluateScale(cfg, pool, now.Add(time.Second))
	pool.CPU = cpuPtr(45)
	evaluateScale(cfg, pool, now.Add(2*time.Second))
	if pool.UpStreak != 0 || pool.DownStreak != 0 {
		t.Fatalf("mid band did not reset streaks: up=%d down=%d", pool.UpStreak, pool.DownStreak)
	}
	pool.CPU = cpuPtr(75)
	if got := evaluateScale(cfg, pool, now.Add(3*time.Second)); got != 0 {
		t.Fatalf("short streak scaled: %d", got)
	}
}

func TestEvaluateScaleUsesPerPoolTarget(t *testing.T) {
	cfg := Config{TargetCPUPercent: 60, ScaleUpSamples: 1, ScaleDownSamples: 1, CooldownSeconds: 0}
	pool := &PoolState{
		Config:      PoolConfig{Name: "links", Min: 1, Max: 2, TargetCPUPercent: 25},
		Desired:     1,
		Initialized: true,
		CPU:         cpuPtr(26),
	}
	markReady(pool, 1)
	if got := evaluateScale(cfg, pool, time.Unix(3000, 0)); got != 1 || pool.Desired != 2 {
		t.Fatalf("26%% CPU should scale links at its 25%% target: action=%d desired=%d", got, pool.Desired)
	}
}

func TestEvaluateScaleNeedsInitializedPool(t *testing.T) {
	cfg := Config{TargetCPUPercent: 60, ScaleUpSamples: 1, ScaleDownSamples: 1}
	pool := &PoolState{Config: PoolConfig{Min: 1, Max: 2}, Desired: 1, CPU: cpuPtr(99)}
	if got := evaluateScale(cfg, pool, time.Now()); got != 0 {
		t.Fatalf("uninitialized pool scaled: %d", got)
	}
}

func TestEvaluateScaleWaitsForReadyCapacity(t *testing.T) {
	cfg := Config{TargetCPUPercent: 60, ScaleUpSamples: 3, ScaleDownSamples: 3, CooldownSeconds: 0}
	pool := &PoolState{Config: PoolConfig{Min: 1, Max: 4}, Desired: 1, Initialized: true, CPU: cpuPtr(90)}
	now := time.Unix(2000, 0)
	markReady(pool, 0)
	for i := 0; i < 5; i++ {
		if got := evaluateScale(cfg, pool, now); got != 0 {
			t.Fatalf("scaled before minimum capacity was ready: %d", got)
		}
		now = now.Add(10 * time.Second)
	}
	markReady(pool, 1)
	for i := 0; i < 2; i++ {
		if got := evaluateScale(cfg, pool, now); got != 0 {
			t.Fatalf("scaled before three ready high samples: %d", got)
		}
		now = now.Add(10 * time.Second)
	}
	if got := evaluateScale(cfg, pool, now); got != 1 || pool.Desired != 2 {
		t.Fatalf("expected scale-up once capacity ready: action=%d desired=%d", got, pool.Desired)
	}
	// The new worker is not ready yet; hold further scale-ups.
	for i := 0; i < 5; i++ {
		if got := evaluateScale(cfg, pool, now); got != 0 {
			t.Fatalf("stacked a second scale-up while booting: %d", got)
		}
		now = now.Add(10 * time.Second)
	}
	if pool.Desired != 2 {
		t.Fatalf("desired = %d while booting, want 2", pool.Desired)
	}
	markReady(pool, 2)
	for i := 0; i < 2; i++ {
		evaluateScale(cfg, pool, now)
		now = now.Add(10 * time.Second)
	}
	if got := evaluateScale(cfg, pool, now); got != 1 || pool.Desired != 3 {
		t.Fatalf("expected next scale-up after capacity ready: action=%d desired=%d", got, pool.Desired)
	}
}
