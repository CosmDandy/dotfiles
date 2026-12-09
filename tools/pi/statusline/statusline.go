package main

// Port of tools/claude/statusline.sh: session JSON on stdin, a styled ribbon
// on stdout. With --segments the TUI receives independent blocks for layout.

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const esc = "\x1b"

var (
	reset = esc + "[0m"
	// Keep terminal-adaptive hues, but make the entire footer secondary to the chat.
	green  = esc + "[2;32m"
	yellow = esc + "[2;33m"
	red    = esc + "[2;31m"
	blue   = esc + "[2;34m"
	orange = esc + "[2;38;5;9m"
	cyan   = esc + "[2;36m"
	warn   = esc + "[33m"
	danger = esc + "[1;31m"
	// Solarized's secondary foreground follows both terminal appearances in slot 11.
	gray = esc + "[2;38;5;11m"
	dim  = gray
	sep  = gray
)

// Pi warns at 45% and turns red at 55%, before auto-compaction at 65%
// (see tools/pi/patches/pi-runtime-policy.patch).
const (
	ctxYellow = 45
	ctxRed    = 55

	// Hide healthy cache-hit rates unless debug output is enabled.
	cacheShow = 80
	cacheRed  = 50

	// Show any available five-hour window, even at zero usage; bursts can drain it quickly.
	fiveHourShow   = 0
	fiveHourYellow = 70
	fiveHourRed    = 90
	// NOTE: Do not gate the forecast on usage percentage: remaining budget and time to
	// exhaustion answer different questions.
	devShowSec  = 3600 // more than an hour of slack — nothing to decide
	devFlatSec  = 300  // band around zero where the deviation itself drives the colour
	trendLag    = 900  // how far back the deviation is compared against for the trend
	trendMinSec = 300  // smaller shifts are noise
	weekSeconds = 7 * 24 * 3600
	weekWarnSec = 16 * 3600 // One day minus eight hours of sleep.
	// NOTE: Delay the weekly exhaustion forecast until early bursts have less influence.
	weekMinElapsed = 43200
	limitWindow    = 900 // rate averaging window, sec
	idleWindow     = 300 // silence longer than this means spending stopped
	// Reject five-hour resets more than one window plus a tolerance ahead.
	fiveHourMaxAhead = 5*3600 + 600
	// Provider reset timestamps can drift by a few seconds inside the same window.
	windowResetTolerance = 60
	// Throttle unchanged samples: all sessions using this state directory append to the same
	// history.
	sampleEvery = 60
	// Nothing older is ever read (the trend's baseline is the oldest sample).
	historyKeep = trendLag + 2*limitWindow
)

type glyphSet struct {
	think, fiveHour, week, approve, refresh, arrow string
	capL, capR                                     string
	cols                                           int
}

func pickGlyphs() glyphSet {
	mode := os.Getenv("CLAUDE_STATUSLINE_GLYPHS")
	if mode != "nerd" && mode != "ascii" {
		// NOTE: The client terminal renders glyphs, even for containers. Default to Nerd Font
		// except for known non-graphical TERMs.
		term := os.Getenv("TERM")
		if asciiTerm(term) {
			mode = "ascii"
		} else {
			mode = "nerd"
		}
	}
	if mode == "ascii" {
		return glyphSet{
			think: "*", fiveHour: "5h", week: "7d", approve: "", refresh: "reset", arrow: "->",
			cols: 1,
		}
	}
	// NOTE: Allow two columns for Nerd Font icons in non-Mono fonts.
	return glyphSet{
		think:    "\U000F09D1", // md-brain
		fiveHour: "\U000F0996", // md-progress_clock
		week:     "\U000F0A33", // md-calendar_week
		approve:  "\U000F033E", // md-lock — waiting for permission
		refresh:  "\U000F0450", // md-refresh
		arrow:    "⟶",
		cols:     2,
	}
}

var asciiTermRe = regexp.MustCompile(`^(dumb|linux|vt[0-9].*|ansi|cons25|sun.*)$`)

func asciiTerm(term string) bool {
	return asciiTermRe.MatchString(term)
}

func effortParts(level string) (label, color string) {
	switch level {
	case "low":
		return "low", cyan
	case "medium":
		return "medium", blue
	case "high":
		return "high", yellow
	case "xhigh":
		return "xhigh", orange
	case "max":
		return "max", red
	default:
		return strings.ToLower(level), gray
	}
}

type statuslinePayload struct {
	ContextWindow struct {
		UsedPercentage    *float64 `json:"used_percentage"`
		ContextWindowSize *float64 `json:"context_window_size"`
		CurrentUsage      struct {
			CacheReadInputTokens     *float64 `json:"cache_read_input_tokens"`
			InputTokens              *float64 `json:"input_tokens"`
			CacheCreationInputTokens *float64 `json:"cache_creation_input_tokens"`
		} `json:"current_usage"`
	} `json:"context_window"`
	Model struct {
		DisplayName *string `json:"display_name"`
		ID          *string `json:"id"`
	} `json:"model"`
	OutputStyle struct {
		Name *string `json:"name"`
	} `json:"output_style"`
	Effort struct {
		Level *string `json:"level"`
	} `json:"effort"`
	Thinking struct {
		Enabled *bool `json:"enabled"`
	} `json:"thinking"`
	Agent struct {
		Name *string `json:"name"`
	} `json:"agent"`
	Sessions struct {
		Running int `json:"running"`
		Waiting int `json:"waiting"`
	} `json:"sessions"`
	RateLimits struct {
		FiveHour struct {
			UsedPercentage *float64 `json:"used_percentage"`
			ResetsAt       *float64 `json:"resets_at"`
		} `json:"five_hour"`
		SevenDay struct {
			UsedPercentage *float64 `json:"used_percentage"`
			ResetsAt       *float64 `json:"resets_at"`
		} `json:"seven_day"`
	} `json:"rate_limits"`
	SessionID *string `json:"session_id"`
}

type statuslineFields struct {
	usedPct       int64
	model         string
	ctxSize       int64
	cacheRead     int64
	inputTokens   int64
	cacheCreation int64
	styleName     string
	effort        string
	thinking      string
	agent         string
	fivePct100    *int64
	fiveReset     *int64
	weekPct       *float64
	weekReset     *int64
	sid           string
	modelID       string
}

// In `parseFields`, missing or null fields keep their defaults; explicit zero and empty values
// are not missing.
func parseFields(p *statuslinePayload) statuslineFields {
	f := statuslineFields{model: "Pi", styleName: "default"}
	if p.ContextWindow.UsedPercentage != nil {
		f.usedPct = int64(math.Floor(*p.ContextWindow.UsedPercentage))
	}
	if p.Model.DisplayName != nil {
		f.model = *p.Model.DisplayName
	}
	if p.ContextWindow.ContextWindowSize != nil {
		f.ctxSize = int64(*p.ContextWindow.ContextWindowSize)
	}
	if v := p.ContextWindow.CurrentUsage.CacheReadInputTokens; v != nil {
		f.cacheRead = int64(*v)
	}
	if v := p.ContextWindow.CurrentUsage.InputTokens; v != nil {
		f.inputTokens = int64(*v)
	}
	if v := p.ContextWindow.CurrentUsage.CacheCreationInputTokens; v != nil {
		f.cacheCreation = int64(*v)
	}
	if p.OutputStyle.Name != nil {
		f.styleName = *p.OutputStyle.Name
	}
	if p.Effort.Level != nil {
		f.effort = *p.Effort.Level
	}
	if p.Thinking.Enabled != nil && *p.Thinking.Enabled {
		f.thinking = "1"
	}
	if p.Agent.Name != nil {
		f.agent = *p.Agent.Name
	}
	if v := p.RateLimits.FiveHour.UsedPercentage; v != nil {
		n := int64(math.Floor(*v * 100))
		f.fivePct100 = &n
	}
	if v := p.RateLimits.FiveHour.ResetsAt; v != nil {
		n := int64(*v)
		f.fiveReset = &n
	}
	f.weekPct = p.RateLimits.SevenDay.UsedPercentage
	if v := p.RateLimits.SevenDay.ResetsAt; v != nil {
		n := int64(*v)
		f.weekReset = &n
	}
	if p.SessionID != nil {
		f.sid = *p.SessionID
	}
	if p.Model.ID != nil {
		f.modelID = *p.Model.ID
	}
	return f
}

// Show minutes in reset deadlines; hours alone can understate the time left by nearly an hour.
func fmtClock(ts int64) string {
	t := time.Unix(ts, 0)
	return fmt.Sprintf("%d:%02d", t.Hour(), t.Minute())
}

// fmtDev renders a signed deviation: "+40m" is slack left at reset, "-12m"
// is how much earlier it runs out.
func fmtDev(s int64) string {
	sign := "+"
	if s < 0 {
		sign = "-"
		s = -s
	}
	// Under a minute either way is "just barely", not "minus zero".
	if s < 60 {
		return "0м"
	}
	if s >= 3600 {
		return fmt.Sprintf("%s%dч%02dм", sign, s/3600, (s%3600)/60)
	}
	return fmt.Sprintf("%s%dм", sign, s/60)
}

func usageColor(pct, yellowAt, redAt int64) string {
	switch {
	case pct >= redAt:
		return danger
	case pct >= yellowAt:
		return warn
	default:
		return green
	}
}

func fmtHoursRemaining(seconds int64) string {
	if seconds < 3600 {
		return "<1ч"
	}
	return fmt.Sprintf("%dч", seconds/3600)
}

type fiveHourResult struct {
	pct100 int64
	reset  *int64
	dev    *int64
	trend  string
}

// awkSample is one "timestamp pct100" line from the five_hour history file.
type awkSample struct {
	ts, pct int64
}

// Estimate whether the five-hour budget will last until reset. History is shared by sessions
// using the same state directory; percentages are stored in hundredths.
func fiveHourDev(pct100 int64, reset *int64, now int64) fiveHourResult {
	// NOTE: Reject implausibly distant resets before they can make valid observations look
	// stale.
	if reset != nil && *reset > now+fiveHourMaxAhead {
		reset = nil
	}
	tmpdir := os.Getenv("TMPDIR")
	if tmpdir == "" {
		tmpdir = "/tmp"
	}
	dir := filepath.Join(tmpdir, "claude-limit")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fiveHourResult{pct100: pct100, reset: reset}
	}
	f := filepath.Join(dir, "five_hour")
	if reset == nil {
		return fiveHourResult{pct100: pct100, reset: reset}
	}

	// A new window moves the reset materially forward; second-scale jitter is not a rollover.
	wf := f + ".window"
	var prevReset int64
	if data, err := os.ReadFile(wf); err == nil {
		fmt.Sscanf(strings.TrimSpace(string(data)), "%d", &prevReset)
	}
	if prevReset > now+fiveHourMaxAhead { // a marker written before the check above
		prevReset = 0
	}
	if prevReset <= now || *reset > prevReset+windowResetTolerance {
		_ = os.WriteFile(wf, []byte(fmt.Sprintf("%d\n", *reset)), 0o644)
		_ = os.WriteFile(f, []byte(fmt.Sprintf("%d %d\n", now, pct100)), 0o644) // new window — new baseline
		return fiveHourResult{pct100: pct100, reset: reset}
	}

	var last, lastTS int64
	if data, err := os.ReadFile(f); err == nil {
		lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
		if lastLine := lines[len(lines)-1]; lastLine != "" {
			fields := strings.Fields(lastLine)
			if len(fields) >= 2 {
				lastTS, _ = strconv.ParseInt(fields[0], 10, 64)
				last, _ = strconv.ParseInt(fields[1], 10, 64)
			}
		}
	}

	// History may inform a forecast, but must never replace the provider's current percentage.
	if *reset < prevReset-windowResetTolerance {
		return fiveHourResult{pct100: pct100, reset: reset}
	}
	if pct100 < last {
		_ = os.WriteFile(f, []byte(fmt.Sprintf("%d %d\n", now, pct100)), 0o644)
		return fiveHourResult{pct100: pct100, reset: reset}
	}
	switch {
	case pct100 == last && now-lastTS < sampleEvery:
	default:
		// NOTE: Append ordinary samples instead of rewriting per tick, so concurrent sessions
		// do not discard each other's samples. Select the time window when reading.
		appendLine(f, fmt.Sprintf("%d %d\n", now, pct100))
	}

	samples := readSamples(f)
	// Baseline: the last sample older than the window, else the earliest
	// inside it. idlePct is the percentage at the IDLE_WINDOW boundary;
	// the pb/pl pair is the same window shifted TREND_LAG back, which is
	// what the trend arrow compares against.
	var bTS, bPct, fTS, fPct, iPct, lTS, lPct *int64
	var pbTS, pbPct, pfTS, pfPct, plTS, plPct *int64
	for _, s := range samples {
		ts, pct := s.ts, s.pct
		if ts < now-limitWindow {
			if ts >= now-2*limitWindow {
				bTS, bPct = &ts, &pct
			}
		} else {
			if fTS == nil {
				fTS, fPct = &ts, &pct
			}
			if ts < now-idleWindow {
				iPct = &pct
			}
			lTS, lPct = &ts, &pct
		}
		if ts < now-trendLag-limitWindow {
			if ts >= now-trendLag-2*limitWindow {
				pbTS, pbPct = &ts, &pct
			}
		} else if ts <= now-trendLag {
			if pfTS == nil {
				pfTS, pfPct = &ts, &pct
			}
			plTS, plPct = &ts, &pct
		}
	}
	if bTS == nil {
		bTS, bPct = fTS, fPct
	}
	if iPct == nil {
		iPct = bPct
	}
	if pbTS == nil {
		pbTS, pbPct = pfTS, pfPct
	}
	if bTS == nil || lTS == nil {
		return fiveHourResult{pct100: pct100, reset: reset}
	}
	if pbTS == nil || plTS == nil {
		zero := int64(0)
		pbTS, pbPct, plTS, plPct = &zero, &zero, &zero, &zero
	}

	// Trim by age, not count, so concurrent writers cannot crowd the trend baseline out of
	// retained history.
	if len(samples) > 200 {
		var b strings.Builder
		for _, s := range samples {
			if s.ts >= now-historyKeep {
				fmt.Fprintf(&b, "%d %d\n", s.ts, s.pct)
			}
		}
		_ = os.WriteFile(f, []byte(b.String()), 0o644)
	}

	// NOTE: Require at least three minutes and one percentage point of change to avoid unstable
	// forecasts.
	span := *lTS - *bTS
	delta := *lPct - *bPct

	var dev *int64
	trend := ""
	// NOTE: Require recent spending; an older burst can otherwise keep the sliding-window
	// forecast active after spending stops.
	if *lPct-*iPct > 0 && span >= 180 && delta >= 100 {
		// Compute time to exhaustion minus time to reset in one expression, avoiding
		// intermediate rate rounding.
		d := (10000-pct100)*span/delta - (*reset - now)
		dev = &d

		// NOTE: Compare with the forecast one trend interval earlier to reduce flicker from
		// whole-point samples.
		pspan := *plTS - *pbTS
		if *pbTS > 0 && pspan >= 180 && *plPct-*pbPct >= 100 {
			pdev := (10000-*plPct)*pspan/(*plPct-*pbPct) - (*reset - now + trendLag)
			switch {
			case d-pdev > trendMinSec:
				trend = "up"
			case pdev-d > trendMinSec:
				trend = "down"
			default:
				trend = "flat"
			}
		}
	}

	return fiveHourResult{pct100: pct100, reset: reset, dev: dev, trend: trend}
}

func appendLine(path, line string) {
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.WriteString(line)
}

func readSamples(path string) []awkSample {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var out []awkSample
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		ts, err1 := strconv.ParseInt(fields[0], 10, 64)
		pct, err2 := strconv.ParseInt(fields[1], 10, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		out = append(out, awkSample{ts: ts, pct: pct})
	}
	return out
}

// Percentages come from the provider payload; local history only estimates the forecast.
func computeLimits(g glyphSet, now int64, wantETA bool, fields statuslineFields, debugAll bool) string {
	fiveSeg := ""
	if fields.fivePct100 != nil {
		res := fiveHourDev(*fields.fivePct100, fields.fiveReset, now)
		fivePct := res.pct100 / 100
		if fivePct >= fiveHourShow || debugAll {
			// NOTE: The number shows the deviation; color shows its trend, falling back to the
			// deviation when no trend is available.
			color := dim
			switch res.trend {
			case "up":
				color = green
			case "down":
				color = red
			case "flat":
				color = cyan
			default:
				if res.dev != nil {
					switch {
					case *res.dev > devFlatSec:
						color = green
					case *res.dev < -devFlatSec:
						color = red
					default:
						color = cyan
					}
				}
			}
			if fivePct >= 100 {
				// Window fully spent: only the release time still matters.
				fiveSeg = danger + g.refresh
				if res.reset != nil {
					fiveSeg += " " + fmtClock(*res.reset)
				}
				fiveSeg += reset
			} else {
				// NOTE: Show an exhaustion time only when it falls before reset.
				fiveSeg = usageColor(fivePct, fiveHourYellow, fiveHourRed) + g.fiveHour + " " + strconv.FormatInt(fivePct, 10) + "%" + reset + color
				var eta *int64
				if res.dev != nil && *res.dev < devShowSec && wantETA {
					fiveSeg += " " + fmtDev(*res.dev)
					if res.reset != nil && *res.dev < 0 {
						e := *res.reset + *res.dev
						eta = &e
					}
				}
				if res.reset != nil {
					if eta != nil {
						fiveSeg += " (" + fmtClock(*res.reset) + " " + g.arrow + " " + fmtClock(*eta) + ")"
					} else {
						fiveSeg += " (" + fmtClock(*res.reset) + ")"
					}
				}
				fiveSeg += reset
			}
		}
	}

	weekSeg := ""
	if fields.weekPct != nil {
		used := *fields.weekPct
		color, forecast := dim, ""
		if fields.weekReset != nil {
			untilReset := *fields.weekReset - now
			elapsed := weekSeconds - untilReset
			if elapsed >= 0 && untilReset > 0 {
				// Convert overspend against the linear budget into hours of that budget.
				over := used*weekSeconds/100 - float64(elapsed)
				if over > 0 {
					color = warn
					if over > weekWarnSec {
						color = danger
					}
					forecast = " " + fmtDev(-int64(over))
					if elapsed >= weekMinElapsed && used < 100 {
						untilEmpty := float64(elapsed) * (100 - used) / used
						// Show the countdown only as the projected early exhaustion approaches.
						if 2*untilEmpty <= float64(untilReset) {
							forecast += " " + g.arrow + " " + fmtHoursRemaining(int64(untilEmpty))
						}
					}
				}
			}
		}
		weekSeg = color + g.week + " " + strconv.FormatInt(int64(used), 10) + "%" + forecast + reset
	}

	segs := fiveSeg
	if weekSeg != "" {
		if segs != "" {
			segs = segs + " " + sep + "·" + reset + " " + weekSeg
		} else {
			segs = weekSeg
		}
	}
	return segs
}

var ansiRe = regexp.MustCompile(esc + `\[[0-9;]*m`)

// Ignore ANSI sequences and count known Nerd Font icons using their display width, not their
// rune count.
func visWidth(s string, g glyphSet) int {
	stripped := ansiRe.ReplaceAllString(s, "")
	n := len([]rune(stripped))
	if g.cols > 1 {
		for _, gl := range []string{g.think, g.fiveHour, g.week, g.approve, g.refresh} {
			if gl == "" {
				continue
			}
			n += strings.Count(stripped, gl) * (g.cols - 1)
		}
	}
	return n
}

// Keep limits visible on narrow terminals instead of clipping the right block.
func joinEdges(left, right string, cols, rightMargin int, g glyphSet) string {
	if right == "" {
		return left
	}
	gap := cols - rightMargin - visWidth(left, g) - visWidth(right, g)
	if gap < 2 {
		return left + "\n" + right
	}
	return left + strings.Repeat(" ", gap) + right
}

func add(acc, segAdd string) string {
	if segAdd == "" {
		return acc
	}
	if acc == "" {
		return segAdd
	}
	return acc + " " + sep + "·" + reset + " " + segAdd
}

func runStatusline(args []string) {
	raw, err := io.ReadAll(os.Stdin)
	if err != nil {
		return
	}
	var p statuslinePayload
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	fields := parseFields(&p)

	g := pickGlyphs()
	debugAll := os.Getenv("CLAUDE_STATUSLINE_DEBUG") != ""

	cols := 100
	if v := os.Getenv("COLUMNS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			cols = n
		}
	}
	margin := 0

	now := time.Now().Unix()
	// `CLAUDE_CLI_NOW` pins the test clock so fixture samples stay on the intended side of
	// window and trend boundaries.
	if v := os.Getenv("CLAUDE_CLI_NOW"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			now = n
		}
	}

	// NOTE: Derive the `1M` mark from `context_window_size`, not the display name.
	modelStr := fields.model
	if i := strings.Index(modelStr, " ("); i >= 0 {
		modelStr = modelStr[:i]
	}
	// Highlight Fable in orange; recognize it by model ID or display name.
	modelColour := gray
	if fableRe.MatchString(fields.modelID + " " + fields.model) {
		modelColour = orange
	}
	ctxMark := ""
	if fields.ctxSize >= 1000000 {
		ctxMark = sep + " 1M" + reset
	}
	modelSeg := modelColour + modelStr + reset + ctxMark
	if fields.effort != "" {
		label, color := effortParts(fields.effort)
		modelSeg += sep + " · " + reset + color + label + reset
	}
	switch fields.agent {
	case "", "claude", "Claude":
	default:
		modelSeg += gray + " ▸ " + fields.agent + reset
	}

	ctxColor := usageColor(fields.usedPct, ctxYellow, ctxRed)
	ctxSeg := ctxColor + strconv.FormatInt(fields.usedPct, 10) + "%" + reset

	// Skip the cache ratio when input usage is empty, including at startup and after
	// compaction.
	cacheSeg := ""
	totalInput := fields.cacheRead + fields.inputTokens + fields.cacheCreation
	if totalInput > 0 {
		cacheHit := fields.cacheRead * 100 / totalInput
		if cacheHit < cacheShow || debugAll {
			cacheColor := yellow
			if cacheHit < cacheRed {
				cacheColor = red
			}
			if cacheHit >= cacheShow {
				cacheColor = green
			}
			cacheSeg = cacheColor + "◎ " + strconv.FormatInt(cacheHit, 10) + "%" + reset
		}
	}

	badgeSeg := ""
	if p.Sessions.Running > 0 {
		badgeSeg = cyan + "◉ " + strconv.Itoa(p.Sessions.Running) + reset
	}
	if p.Sessions.Waiting > 0 {
		if badgeSeg != "" {
			badgeSeg += " "
		}
		badgeSeg += yellow + "○ " + strconv.Itoa(p.Sessions.Waiting) + reset
	}

	styleSeg := ""
	if fields.styleName != "default" {
		styleSeg = gray + "⊙ " + fields.styleName + reset
	}

	limits := computeLimits(g, now, cols >= 100, fields, debugAll)
	left := add(modelSeg, ctxSeg)
	right := badgeSeg
	if cols >= 100 {
		left = add(left, styleSeg)
		right = add(cacheSeg, right)
	}
	if len(args) == 1 && args[0] == "--segments" {
		_ = json.NewEncoder(os.Stdout).Encode([3]string{left, right, limits})
		return
	}
	fmt.Print(joinEdges(left, add(right, limits), cols, margin, g))
}

var fableRe = regexp.MustCompile(`[Ff]able`)
