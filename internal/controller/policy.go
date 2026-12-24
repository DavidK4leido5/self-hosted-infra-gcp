package controller

import "time"

// evaluateScale applies the CPU hysteresis policy for one pool. A positive
// result means the desired VM count was increased by one, negative means it
// was decreased by one, and zero means no change. The pool's CPU and streak
// fields must already reflect the current sample.
func evaluateScale(cfg Config, pool *PoolState, now time.Time) int {
	if !pool.Initialized || pool.CPU == nil {
		return 0
	}
	cpu := *pool.CPU
	cooldownOver := pool.LastScale.IsZero() || now.Sub(pool.LastScale) >= seconds(cfg.CooldownSeconds)
	target := cfg.TargetCPUPercentFor(pool.Config)
	scaleDownThreshold := target * 0.5

	switch {
	case cpu >= target:
		pool.DownStreak = 0
		// Do not stack up another worker while the current desired capacity is
		// still booting. A new VM takes much longer to become ready than one
		// autoscaler sample, so counting high CPU again would over-provision.
		if readyCount(pool) < pool.Desired {
			pool.UpStreak = 0
			break
		}
		pool.UpStreak++
		if pool.UpStreak >= cfg.ScaleUpSamples && cooldownOver && pool.Desired < pool.Config.Max {
			pool.Desired++
			pool.UpStreak = 0
			pool.DownStreak = 0
			pool.LastScale = now
			return 1
		}
		if pool.Desired >= pool.Config.Max {
			pool.UpStreak = 0
		}
	case cpu <= scaleDownThreshold:
		pool.DownStreak++
		pool.UpStreak = 0
		if pool.DownStreak >= cfg.ScaleDownSamples && cooldownOver && pool.Desired > pool.Config.Min {
			pool.Desired--
			pool.UpStreak = 0
			pool.DownStreak = 0
			pool.LastScale = now
			return -1
		}
		if pool.Desired <= pool.Config.Min {
			pool.DownStreak = 0
		}
	default:
		pool.UpStreak = 0
		pool.DownStreak = 0
	}
	return 0
}

func readyCount(pool *PoolState) int {
	ready := 0
	for _, state := range pool.VMStates {
		if state.Ready && !state.Draining {
			ready++
		}
	}
	return ready
}

func seconds(n int) time.Duration {
	return time.Duration(n) * time.Second
}
