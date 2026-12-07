package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var fixtureNow = time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

// fixtureClusters 加载夹具并聚簇（分诊与选择测试共用）。
func fixtureClusters(t *testing.T) []*Cluster {
	t.Helper()
	col, err := collectIssues("", testSnapshot)
	if err != nil {
		t.Fatal(err)
	}
	return buildClusters(col)
}

// TestTriageClasses 夹具分诊全景：噪音 5 条簇、历史无复现 4 条簇、
// 平台范围外 2 条簇、代码缺陷候选 2 簇（block 级），且输出每簇最近无新事件天数。
func TestTriageClasses(t *testing.T) {
	clusters := fixtureClusters(t)
	rules, _ := loadRules("")
	triaged := triageAll(clusters, rules, "1.13.0", fixtureNow)
	counts := map[TriageClass]int{}
	for _, info := range triaged {
		counts[info.Class]++
		if info.DaysSinceLastEvent < 0 {
			t.Error("分诊必须附带每簇最近无新事件天数")
		}
	}
	if counts[ClassEnvNoise] != 5 {
		t.Errorf("环境噪音应 5 簇，实际 %d", counts[ClassEnvNoise])
	}
	if counts[ClassStale] != 4 {
		t.Errorf("历史无当前版本复现应 4 簇（网络错误 4 条全旧版本），实际 %d", counts[ClassStale])
	}
	if counts[ClassOutScope] != 2 {
		t.Errorf("平台范围外应 2 条（android 平台），实际 %d", counts[ClassOutScope])
	}
	if counts[ClassDefect] != 2 {
		t.Errorf("代码缺陷候选应 2 簇（两个崩溃簇，当前版本 1.13.0 有事件），实际 %d", counts[ClassDefect])
	}
	// defect 簇都是 block 级（kind crash）
	for fp, info := range triaged {
		if info.Class == ClassDefect && info.Severity != "block" {
			t.Errorf("崩溃簇 %s 应为 block 级，实际 %s", fp, info.Severity)
		}
	}
}

// TestTriageNoiseVersionIndependent 环境噪音不受版本影响：1.11.0 的 tsnet 超时也算噪音。
func TestTriageNoiseVersionIndependent(t *testing.T) {
	clusters := fixtureClusters(t)
	rules, _ := loadRules("")
	triaged := triageAll(clusters, rules, "1.13.0", fixtureNow)
	for _, c := range clusters {
		if strings.HasPrefix(c.Fingerprint, "err|隧道连接失败") {
			info := triaged[c.Fingerprint]
			if info.Class != ClassEnvNoise {
				t.Errorf("1.11.0 的 tsnet 超时应判环境噪音（不受版本影响），实际 %s", info.Class)
			}
			if info.MatchedPattern != "隧道连接失败：tsnet.Up" {
				t.Errorf("命中模式应为精确模式表条目，实际 %q", info.MatchedPattern)
			}
		}
	}
}

// TestTriagePatternPrecision 归一化精确匹配，禁宽泛子串（lesson denied-not-found-91f049）。
func TestTriagePatternPrecision(t *testing.T) {
	rules, _ := loadRules("")
	// 构造一个"检查更新失败"但原因不在模式表的消息——宽泛子串会误判噪音
	c := &Cluster{
		Fingerprint: "err|检查更新失败：磁盘满",
		Kind:        "error",
		VersionDist: map[string]int{"1.13.0": 1},
		Platforms:   map[string]bool{"dsh_android": true},
		LastSeen:    fixtureNow.Add(-time.Hour),
		Issues: []*ClusterIssue{{Issue: Issue{ID: "x", Platform: "dsh_android", Kind: "error", LastAppVersion: "1.13.0"},
			Events: []Event{{AppVersionName: "1.13.0", Message: "检查更新失败：磁盘满", OccurredAt: fixtureNow.Format(time.RFC3339)}}}},
	}
	info := triageCluster(c, rules, "1.13.0", fixtureNow)
	if info.Class == ClassEnvNoise {
		t.Error("「检查更新失败：磁盘满」不在模式表，不许宽泛子串判为噪音")
	}
	if info.Class != ClassDefect {
		t.Errorf("当前版本事件存在应判代码缺陷候选，实际 %s", info.Class)
	}
}

// TestTriageCurrentVersionFromRepo 当前版本从仓库 package.json 读取。
func TestTriageCurrentVersionFromRepo(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"version":"1.13.0"}`), 0o644)
	v, err := readCurrentVersion(dir)
	if err != nil || v != "1.13.0" {
		t.Fatalf("应读出 1.13.0: %v %q", err, v)
	}
	os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"name":"x"}`), 0o644)
	if _, err := readCurrentVersion(dir); err == nil {
		t.Error("缺 version 应报错")
	}
}

// TestSelectExactlyOneOrZero 夹具当前状态应恰选 1 个（block 候选、配额空）。
func TestSelectExactlyOneOrZero(t *testing.T) {
	clusters := fixtureClusters(t)
	rules, _ := loadRules("")
	triaged := triageAll(clusters, rules, "1.13.0", fixtureNow)
	st := newState()
	sel := selectIssue(clusters, triaged, st, rules, "1.13.0", fixtureNow)
	if sel == nil {
		t.Fatal("空配额应选中 1 个 block 候选")
	}
	if sel.Triage.Severity != "block" {
		t.Errorf("选中应为 block 级，实际 %s", sel.Triage.Severity)
	}
	// 噪音/范围外/历史簇永不入选
	if sel.Triage.Class != ClassDefect {
		t.Errorf("只选代码缺陷候选，实际 %s", sel.Triage.Class)
	}
}

// TestSelectQuotaLimits 当日配额上限：block ≤ 3、普通 ≤ 1。
func TestSelectQuotaLimits(t *testing.T) {
	rules, _ := loadRules("")
	now := fixtureNow
	date := now.Format("2006-01-02")
	mkCluster := func(fp string, kind string, events ...Event) *Cluster {
		c := &Cluster{Fingerprint: fp, Kind: kind, VersionDist: map[string]int{"1.13.0": len(events)},
			Platforms: map[string]bool{"dsh_android": true}, LastSeen: now.Add(-time.Hour)}
		ci := &ClusterIssue{Issue: Issue{ID: fp, Platform: "dsh_android", Kind: kind, LastAppVersion: "1.13.0"}, Events: events}
		c.Issues = []*ClusterIssue{ci}
		return c
	}
	ev := func(kind string) Event {
		return Event{AppVersionName: "1.13.0", Kind: kind, Message: "java.lang.X: y", OccurredAt: now.Format(time.RFC3339)}
	}
	blocks := []*Cluster{mkCluster("b1", "crash", ev("crash")), mkCluster("b2", "crash", ev("crash")), mkCluster("b3", "crash", ev("crash"))}
	normals := []*Cluster{mkCluster("n1", "error", ev("error"))}
	tr := map[string]*TriageInfo{
		"b1": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
		"b2": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
		"b3": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
		"n1": {Class: ClassDefect, Severity: "normal", HasCurrentVersion: true},
	}
	// block 满 3：还能选 normal（分档独立）
	st := newState()
	st.dailyCount(date).Block = 3
	sel := selectIssue(append(blocks, normals...), tr, st, rules, "1.13.0", now)
	if sel == nil || sel.Triage.Severity != "normal" {
		t.Fatalf("block 满配额后应仍可选 normal，实际 %+v", sel)
	}
	// normal 也满：恰 0
	st.dailyCount(date).Normal = 1
	if sel := selectIssue(append(blocks, normals...), tr, st, rules, "1.13.0", now); sel != nil {
		t.Error("全部配额满应选 0")
	}
	// block 只剩 1 个名额：恰选 1（恰 0 或 1，不因有余量多选）
	st2 := newState()
	st2.dailyCount(date).Block = 2
	sel = selectIssue(blocks, tr, st2, rules, "1.13.0", now)
	if sel == nil || sel.Triage.Severity != "block" {
		t.Error("block 剩 1 名额应恰选 1 个 block")
	}
}

// TestSelectCooldown 已判不修或无法定位的簇 7 天冷却不再入选。
func TestSelectCooldown(t *testing.T) {
	rules, _ := loadRules("")
	now := fixtureNow
	c := &Cluster{Fingerprint: "fp1", Kind: "crash", VersionDist: map[string]int{"1.13.0": 2},
		Platforms: map[string]bool{"dsh_android": true}, LastSeen: now.Add(-time.Hour),
		Issues: []*ClusterIssue{{Issue: Issue{ID: "i1", Platform: "dsh_android", Kind: "crash"}, Events: []Event{{AppVersionName: "1.13.0", Message: "m", OccurredAt: now.Format(time.RFC3339)}}}}}
	tr := map[string]*TriageInfo{"fp1": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true}}
	st := newState()
	// 昨天判了 not-attempted：7 天冷却内
	st.Clusters["fp1"] = &ClusterState{LastVerdict: "not-attempted", VerdictAt: now.AddDate(0, 0, -1).Format(time.RFC3339)}
	if sel := selectIssue([]*Cluster{c}, tr, st, rules, "1.13.0", now); sel != nil {
		t.Error("1 天前判无法定位，冷却期内不应入选")
	}
	// 8 天前判的：冷却已过，可入选
	st.Clusters["fp1"] = &ClusterState{LastVerdict: "not-attempted", VerdictAt: now.AddDate(0, 0, -8).Format(time.RFC3339)}
	if sel := selectIssue([]*Cluster{c}, tr, st, rules, "1.13.0", now); sel == nil {
		t.Error("8 天前的结论冷却已过，应可入选")
	}
	// suggest-observe 不触发冷却（只有不修/无法定位触发）
	st.Clusters["fp1"] = &ClusterState{LastVerdict: "suggest-observe", VerdictAt: now.Format(time.RFC3339)}
	if sel := selectIssue([]*Cluster{c}, tr, st, rules, "1.13.0", now); sel == nil {
		t.Error("suggest-observe 不在冷却范围，应可入选")
	}
}

// TestSelectOrdering 候选按当前版本事件数与最近发生时间排序取第一。
func TestSelectOrdering(t *testing.T) {
	rules, _ := loadRules("")
	now := fixtureNow
	mk := func(fp string, curN int, last time.Time) *Cluster {
		events := []Event{}
		for i := 0; i < curN; i++ {
			events = append(events, Event{AppVersionName: "1.13.0", Message: "m", OccurredAt: last.Format(time.RFC3339)})
		}
		return &Cluster{Fingerprint: fp, Kind: "crash", VersionDist: map[string]int{"1.13.0": curN},
			Platforms: map[string]bool{"dsh_android": true}, LastSeen: last,
			Issues: []*ClusterIssue{{Issue: Issue{ID: fp}, Events: events}}}
	}
	a := mk("a", 5, now.Add(-2*time.Hour)) // 当前版本事件多
	b := mk("b", 1, now.Add(-1*time.Hour)) // 最近但事件少
	tr := map[string]*TriageInfo{
		"a": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
		"b": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
	}
	st := newState()
	sel := selectIssue([]*Cluster{b, a}, tr, st, rules, "1.13.0", now)
	if sel.Cluster.Fingerprint != "a" {
		t.Errorf("当前版本事件数多者应排第一，选中 %s", sel.Cluster.Fingerprint)
	}
	// 事件数相同：最近发生时间优先
	c1 := mk("c1", 2, now.Add(-1*time.Hour))
	c2 := mk("c2", 2, now.Add(-10*time.Hour))
	tr["c1"] = tr["a"]
	tr["c2"] = tr["a"]
	sel = selectIssue([]*Cluster{c2, c1}, tr, st, rules, "1.13.0", now)
	if sel.Cluster.Fingerprint != "c1" {
		t.Errorf("事件数相同应取最近发生者，选中 %s", sel.Cluster.Fingerprint)
	}
}

// TestSelectSequentialBlocks 修复 #3 回归锁：第一条 block 完成修复（suggest-merge /
// fixed-observing）后不再回选，第二条 block 能串行流转；复发（recurring）才回池。
func TestSelectSequentialBlocks(t *testing.T) {
	rules, _ := loadRules("")
	now := fixtureNow
	mk := func(fp string) *Cluster {
		events := []Event{{AppVersionName: "1.13.0", Message: "m", OccurredAt: now.Add(-time.Hour).Format(time.RFC3339)}}
		return &Cluster{Fingerprint: fp, Kind: "crash", VersionDist: map[string]int{"1.13.0": 1},
			Platforms: map[string]bool{"dsh_android": true}, LastSeen: now.Add(-time.Hour),
			Issues: []*ClusterIssue{{Issue: Issue{ID: fp}, Events: events}}}
	}
	a, b := mk("aaa"), mk("bbb")
	tr := map[string]*TriageInfo{
		"aaa": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
		"bbb": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true},
	}
	st := newState()
	sel := selectIssue([]*Cluster{a, b}, tr, st, rules, "1.13.0", now)
	if sel.Cluster.Fingerprint != "aaa" {
		t.Fatalf("空状态应先选 aaa，实际 %s", sel.Cluster.Fingerprint)
	}
	// 第一条完成修复回填：suggest-merge + fixed-observing
	st.Clusters["aaa"] = &ClusterState{LastVerdict: "suggest-merge", LastStatus: "fixed-observing", VerdictAt: now.Format(time.RFC3339)}
	sel = selectIssue([]*Cluster{a, b}, tr, st, rules, "1.13.0", now)
	if sel == nil || sel.Cluster.Fingerprint != "bbb" {
		t.Fatalf("aaa 已建议合并后应流转到 bbb，实际 %+v", sel)
	}
	// bbb 也完成后：恰 0
	st.Clusters["bbb"] = &ClusterState{LastVerdict: "suggest-merge", LastStatus: "fixed-observing", VerdictAt: now.Format(time.RFC3339)}
	if sel := selectIssue([]*Cluster{a, b}, tr, st, rules, "1.13.0", now); sel != nil {
		t.Errorf("两条都已流转应选 0，实际 %s", sel.Cluster.Fingerprint)
	}
	// aaa 复发（recurring）：回池重新可入选
	st.Clusters["aaa"] = &ClusterState{LastVerdict: "suggest-merge", LastStatus: "recurring", VerdictAt: now.Format(time.RFC3339)}
	sel = selectIssue([]*Cluster{a, b}, tr, st, rules, "1.13.0", now)
	if sel == nil || sel.Cluster.Fingerprint != "aaa" {
		t.Fatalf("复发簇应回池，实际 %+v", sel)
	}
}
