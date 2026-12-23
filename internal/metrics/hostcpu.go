package metrics

import (
	"bufio"
	"bytes"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"

	"github.com/prometheus/client_golang/prometheus"
)

// hostCPUCollector reports whole-VM CPU utilization for a service. The target
// deployment runs exactly one service per VM, so the host CPU is the metric the
// pool autoscaler should watch.
type hostCPUCollector struct {
	desc *prometheus.Desc
	path string

	mu        sync.Mutex
	havePrev  bool
	prevBusy  float64
	prevTotal float64
}

func newHostCPUCollector(service, path string) *hostCPUCollector {
	return &hostCPUCollector{
		path: path,
		desc: prometheus.NewDesc(
			"shortener_host_cpu_utilization_percent",
			"Whole-VM CPU utilization since the previous scrape, in percent.",
			nil,
			prometheus.Labels{"service": service},
		),
	}
}

func (c *hostCPUCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.desc
}

func (c *hostCPUCollector) Collect(ch chan<- prometheus.Metric) {
	busy, total, err := readHostCPU(c.path)
	if err != nil {
		return
	}
	c.mu.Lock()
	value := 0.0
	if c.havePrev && total > c.prevTotal {
		value = 100 * (busy - c.prevBusy) / (total - c.prevTotal)
		if value < 0 {
			value = 0
		}
		if value > 100 {
			value = 100
		}
	}
	c.prevBusy = busy
	c.prevTotal = total
	c.havePrev = true
	c.mu.Unlock()
	ch <- prometheus.MustNewConstMetric(c.desc, prometheus.GaugeValue, value)
}

func readHostCPU(path string) (busy, total float64, err error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, 0, err
	}
	return parseHostCPU(data)
}

// parseHostCPU reads the aggregate cpu line in /proc/stat. guest and
// guest_nice are already included in user and nice, so they are excluded from
// the total to avoid double counting.
func parseHostCPU(data []byte) (busy, total float64, err error) {
	scanner := bufio.NewScanner(bytes.NewReader(data))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 8 || fields[0] != "cpu" {
			continue
		}
		values := make([]float64, 0, 8)
		for _, field := range fields[1:9] {
			value, parseErr := strconv.ParseFloat(field, 64)
			if parseErr != nil {
				return 0, 0, fmt.Errorf("parse /proc/stat: %w", parseErr)
			}
			values = append(values, value)
		}
		idle := values[3] + values[4]
		for _, value := range values {
			total += value
		}
		return total - idle, total, nil
	}
	if err := scanner.Err(); err != nil {
		return 0, 0, err
	}
	return 0, 0, fmt.Errorf("aggregate cpu line not found")
}
