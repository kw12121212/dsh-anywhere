package main

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 指纹归一化（design 决策 fingerprint-app-frames，算法固定）：
// crash 指纹 = 异常类 + 归一化应用帧集合排序拼接；error 指纹 = 消息归一化后精确匹配。
// 实测 1.11.0 与 1.13.0 同簇崩溃的行号、lambda 序号、协程内部类号全部漂移，
// 不归一化必分裂、按完整帧集合必漏并，故归约到 包.文件类#顶层函数 级。

// ClusterIssue 是簇内一个原始 issue 及其事件。
type ClusterIssue struct {
	Issue  Issue
	Events []Event
}

// Cluster 是同指纹聚合的簇：跨版本同指纹合并，保留版本分布与首末时间。
type Cluster struct {
	Fingerprint string
	Kind        string // crash / error
	ExcClass    string
	Frames      []string
	Issues      []*ClusterIssue
	VersionDist map[string]int // 版本 → 事件数
	Platforms   map[string]bool
	EventCount  int
	FirstSeen   time.Time
	LastSeen    time.Time
	RepresentID string // 同簇代表 issue：最新事件条目所在 issue
}

// frameLineRe 匹配堆栈帧行：`\tat full.Class$...$....method(File.kt:112)`。
var parenRe = regexp.MustCompile(`\(([^()]*)\)(?:$|)`)
var digitsSegRe = regexp.MustCompile(`\$[0-9]+`)
var lambdaSegRe = regexp.MustCompile(`\$lambda\$[0-9]+`)
var inlinedSegRe = regexp.MustCompile(`\$\$inlined\$`)

// normalizeFrame 把一條堆栈帧行归一化为 `包.文件类#顶层函数`。
// 仅处理应用帧（work.keepwriting 前缀）；其他帧返回空串。
// 剥帧内 :行号 与 (文件:行) 括号、丢 $$inlined$ 段、丢 $数字 与 $lambda$数字 段、
// 丢 invoke 与 invokeSuspend 方法名。
func normalizeFrame(line string) string {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "at ") {
		return ""
	}
	body := strings.TrimPrefix(line, "at ")
	// 剥 (File:行) 括号与残余 :行号
	if m := parenRe.FindStringIndex(body); m != nil {
		body = body[:m[0]]
	}
	// 分离方法名（最后一个 . 之前是类全名）
	dot := strings.LastIndex(body, ".")
	if dot < 0 {
		return ""
	}
	cls := body[:dot]
	if !strings.HasPrefix(cls, "work.keepwriting") {
		return ""
	}
	// 丢 $$inlined$ 段（该标记至行尾整个是内联段）
	if m := inlinedSegRe.FindStringIndex(cls); m != nil {
		cls = cls[:m[0]]
	}
	// 丢 $lambda$数字 与 $数字 段（协程内部类号、lambda 序号跨版本漂移）
	cls = lambdaSegRe.ReplaceAllString(cls, "")
	cls = digitsSegRe.ReplaceAllString(cls, "")
	// 归约到顶层函数：第一个 $ 之前是文件类，之后第一个段是顶层函数
	if h := strings.Index(cls, "$"); h >= 0 && h+1 < len(cls) {
		rest := cls[h+1:]
		// 函数名只取到下一个 $（剩余是内部段）
		if n := strings.Index(rest, "$"); n >= 0 {
			rest = rest[:n]
		}
		cls = cls[:h] + "#" + rest
	}
	return cls
}

// exceptionClass 从 crash 消息第一行取异常类（冒号前）。
func exceptionClass(message string) string {
	first := strings.SplitN(message, "\n", 2)[0]
	if c := strings.Index(first, ":"); c > 0 {
		first = first[:c]
	}
	return strings.TrimSpace(first)
}

// 归一化 error 消息：数字、URL、主机名替换占位后精确匹配（跨版本同义消息合并）。
var urlRe = regexp.MustCompile(`https?://[^\s"'<>]+`)
var tsNetHostRe = regexp.MustCompile(`(?i)[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.ts\.net\.?`)
var numRe = regexp.MustCompile(`[0-9]+`)

func normalizeMessage(msg string) string {
	s := urlRe.ReplaceAllString(msg, "<URL>")
	s = tsNetHostRe.ReplaceAllString(s, "<HOST>")
	s = numRe.ReplaceAllString(s, "<N>")
	return s
}

// framePairs 提取一个堆栈的全部原始应用帧（归一化键 + 原始行），保序去重。
type framePair struct {
	Norm string
	Raw  string
}

func appFramePairs(stack string) []framePair {
	seen := map[string]bool{}
	var out []framePair
	for _, line := range strings.Split(stack, "\n") {
		n := normalizeFrame(line)
		if n == "" || seen[n] {
			continue
		}
		seen[n] = true
		out = append(out, framePair{Norm: n, Raw: strings.TrimSpace(line)})
	}
	return out
}

// crashFingerprint = 异常类 + 排序帧集合拼接。
func crashFingerprint(excClass string, frames []string) string {
	fs := append([]string(nil), frames...)
	sort.Strings(fs)
	return fmt.Sprintf("%s|%s", excClass, strings.Join(fs, ","))
}

// eventFingerprint 计算单条事件的指纹；error 类走消息归一化。
func eventFingerprint(ev Event) string {
	if isCrashKind(ev.Kind) && ev.StackTrace != "" {
		frames := []string{}
		for _, p := range appFramePairs(ev.StackTrace) {
			frames = append(frames, p.Norm)
		}
		return crashFingerprint(exceptionClass(ev.Message), frames)
	}
	return "err|" + normalizeMessage(ev.Message)
}

func isCrashKind(kind string) bool {
	return kind == "crash" || kind == "native_crash"
}

// buildClusters 把全部 issue 按事件指纹聚簇：同指纹（含跨 issue、跨版本）合并为连通簇。
// 71662011 仅 1 条应用帧、与 276b4910 多帧归一化后同指纹，必须并簇——按指纹精确分组天然成立。
func buildClusters(col *Collected) []*Cluster {
	byFp := map[string]*Cluster{}
	var order []string
	for _, iss := range col.Issues {
		show := col.Shows[iss.ID]
		ci := &ClusterIssue{Issue: iss, Events: show.Events}
		fps := map[string]bool{}
		var kind, exc string
		var frames []string
		for _, ev := range show.Events {
			fp := eventFingerprint(ev)
			fps[fp] = true
			if isCrashKind(ev.Kind) {
				kind = "crash"
				if exc == "" {
					exc = exceptionClass(ev.Message)
				}
				for _, p := range appFramePairs(ev.StackTrace) {
					frames = appendUnique(frames, p.Norm)
				}
			} else {
				kind = "error"
			}
		}
		// 一个 issue 的全部事件指纹归到同一簇集合：以第一个指纹为主簇，其余指纹指到同一簇（连通）
		var primary *Cluster
		for fp := range fps {
			c, ok := byFp[fp]
			if !ok {
				c = &Cluster{
					Fingerprint: fp,
					Kind:        kind,
					ExcClass:    exc,
					Frames:      frames,
					VersionDist: map[string]int{},
					Platforms:   map[string]bool{},
				}
				byFp[fp] = c
				order = append(order, fp)
			}
			if primary == nil {
				primary = c
			} else if c != primary {
				// 连通合并：把后见簇并入主簇
				mergeCluster(primary, c)
				byFp[fp] = primary
			}
		}
		if primary == nil {
			continue
		}
		primary.Issues = append(primary.Issues, ci)
		for _, ev := range show.Events {
			primary.VersionDist[ev.AppVersionName]++
			primary.Platforms[ev.Platform] = true
			primary.EventCount++
			t, err := time.Parse(time.RFC3339, ev.OccurredAt)
			if err != nil {
				continue
			}
			if primary.FirstSeen.IsZero() || t.Before(primary.FirstSeen) {
				primary.FirstSeen = t
			}
			if t.After(primary.LastSeen) {
				primary.LastSeen = t
			}
		}
		if primary.RepresentID == "" {
			primary.RepresentID = iss.ID
		}
	}
	// 代表 issue 取最新事件条目所在 issue
	var out []*Cluster
	seen := map[*Cluster]bool{}
	for _, fp := range order {
		c := byFp[fp]
		if c == nil || seen[c] {
			continue
		}
		seen[c] = true
		out = append(out, c)
	}
	for _, c := range out {
		var latest time.Time
		for _, ci := range c.Issues {
			var issueLatest time.Time
			for _, ev := range ci.Events {
				if t, err := time.Parse(time.RFC3339, ev.OccurredAt); err == nil && t.After(issueLatest) {
					issueLatest = t
				}
			}
			if issueLatest.After(latest) {
				latest = issueLatest
				c.RepresentID = ci.Issue.ID
			}
		}
	}
	return out
}

func mergeCluster(dst, src *Cluster) {
	for _, ci := range src.Issues {
		dst.Issues = append(dst.Issues, ci)
	}
	for v, n := range src.VersionDist {
		dst.VersionDist[v] += n
	}
	for p := range src.Platforms {
		dst.Platforms[p] = true
	}
	dst.EventCount += src.EventCount
	if !src.FirstSeen.IsZero() && (dst.FirstSeen.IsZero() || src.FirstSeen.Before(dst.FirstSeen)) {
		dst.FirstSeen = src.FirstSeen
	}
	if src.LastSeen.After(dst.LastSeen) {
		dst.LastSeen = src.LastSeen
	}
	if src.RepresentID != "" {
		dst.RepresentID = src.RepresentID
	}
}

func appendUnique(list []string, s string) []string {
	for _, x := range list {
		if x == s {
			return list
		}
	}
	return append(list, s)
}

// representativeStack 取簇代表 issue 最新事件的堆栈（定位与报告用）。
func representativeStack(c *Cluster) string {
	var latest Event
	found := false
	for _, ci := range c.Issues {
		if ci.Issue.ID != c.RepresentID {
			continue
		}
		for _, ev := range ci.Events {
			if !found {
				latest, found = ev, true
				continue
			}
			t1, _ := time.Parse(time.RFC3339, ev.OccurredAt)
			t2, _ := time.Parse(time.RFC3339, latest.OccurredAt)
			if t1.After(t2) {
				latest = ev
			}
		}
	}
	return latest.StackTrace
}

// representativeEvent 取簇代表 issue 的最新事件。
func representativeEvent(c *Cluster) *Event {
	var latest *Event
	for _, ci := range c.Issues {
		if ci.Issue.ID != c.RepresentID {
			continue
		}
		for i := range ci.Events {
			ev := &ci.Events[i]
			if latest == nil {
				latest = ev
				continue
			}
			t1, _ := time.Parse(time.RFC3339, ev.OccurredAt)
			t2, _ := time.Parse(time.RFC3339, latest.OccurredAt)
			if t1.After(t2) {
				latest = ev
			}
		}
	}
	return latest
}
