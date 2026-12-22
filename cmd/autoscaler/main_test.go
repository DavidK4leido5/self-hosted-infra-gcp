package main

import "testing"

func TestDesiredReplicas(t *testing.T) {
	cases := []struct {
		name   string
		total  float64
		target float64
		min    int
		max    int
		want   int
	}{
		{name: "no traffic uses min", total: 0, target: 20, min: 1, max: 4, want: 1},
		{name: "below target", total: 19, target: 20, min: 1, max: 4, want: 1},
		{name: "at target", total: 20, target: 20, min: 1, max: 4, want: 1},
		{name: "just above target", total: 20.1, target: 20, min: 1, max: 4, want: 2},
		{name: "two replicas", total: 40, target: 20, min: 1, max: 4, want: 2},
		{name: "three replicas", total: 41, target: 20, min: 1, max: 4, want: 3},
		{name: "capped at max", total: 200, target: 20, min: 1, max: 4, want: 4},
		{name: "min wins", total: 1, target: 20, min: 2, max: 4, want: 2},
		{name: "invalid target falls back to min", total: 100, target: 0, min: 1, max: 4, want: 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := desiredReplicas(tc.total, tc.target, tc.min, tc.max); got != tc.want {
				t.Fatalf("desiredReplicas(%v, %v, %d, %d) = %d, want %d", tc.total, tc.target, tc.min, tc.max, got, tc.want)
			}
		})
	}
}
