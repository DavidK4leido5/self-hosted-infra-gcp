package metrics

import (
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"
)

func TestParseHostCPU(t *testing.T) {
	data := []byte("cpu  100 0 50 800 50 0 0 0 1000 0\ncpu0 50 0 25 400 25 0 0 0 500 0\n")
	busy, total, err := parseHostCPU(data)
	if err != nil {
		t.Fatal(err)
	}
	if busy != 150 || total != 1000 {
		t.Fatalf("busy=%v total=%v, want 150/1000", busy, total)
	}
	if _, _, err := parseHostCPU([]byte("cpu0 1 2 3\n")); err == nil {
		t.Error("missing aggregate line should fail")
	}
}

func TestHostCPUCollectorReportsSincePreviousScrape(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stat")
	first := "cpu  100 0 50 800 50 0 0 0 0 0\n"
	second := "cpu  200 0 100 1350 50 0 0 0 0 0\n"
	if err := os.WriteFile(path, []byte(first), 0o600); err != nil {
		t.Fatal(err)
	}
	c := newHostCPUCollector("gateway", path)
	ch := make(chan prometheus.Metric, 2)
	c.Collect(ch)
	if got := metricValue(t, <-ch); got != 0 {
		t.Fatalf("first scrape = %v, want 0", got)
	}
	if err := os.WriteFile(path, []byte(second), 0o600); err != nil {
		t.Fatal(err)
	}
	c.Collect(ch)
	want := 100 * 150.0 / 700.0
	if got := metricValue(t, <-ch); math.Abs(got-want) > 1e-9 {
		t.Fatalf("second scrape = %v, want %v", got, want)
	}
}

func metricValue(t *testing.T, metric prometheus.Metric) float64 {
	t.Helper()
	var out dto.Metric
	if err := metric.Write(&out); err != nil {
		t.Fatal(err)
	}
	return out.GetGauge().GetValue()
}
