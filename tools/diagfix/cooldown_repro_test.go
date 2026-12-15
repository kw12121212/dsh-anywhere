package main

import (
	"testing"
	"time"
)

// cooldownReproCluster 是冷却复现用的最小 defect 簇（当前版本 1 复现）。
func cooldownReproCluster(now time.Time) *Cluster {
	return &Cluster{Fingerprint: "fp-cooldown", Kind: "error", VersionDist: map[string]int{"1.13.0": 1},
		Platforms: map[string]bool{"dsh_android": true}, LastSeen: now.Add(-time.Hour),
		Issues: []*ClusterIssue{{Issue: Issue{ID: "i-cd", Platform: "dsh_android", Kind: "error"},
			Events: []Event{{AppVersionName: "1.13.0", Message: "m", OccurredAt: now.Format(time.RFC3339)}}}}}
}

// TestCooldownExpiresAfterSevenDaysAcrossRounds 复现冷却 bug：同一 not-attempted
// 结论连续多轮后，冷却必须在首次结论起 cooldown_days 天后届满、簇可被重选。
// 现状 updateClusterStates 每轮无条件把 VerdictAt 刷成当日 → 冷却永不届满（恒红基线）。
func TestCooldownExpiresAfterSevenDaysAcrossRounds(t *testing.T) {
	rules, _ := loadRules("")
	base := fixtureNow
	c := cooldownReproCluster(base)
	tr := map[string]*TriageInfo{c.Fingerprint: {Class: ClassDefect, Severity: "normal", HasCurrentVersion: true}}
	st := newState()
	// 第 0 天：定位失败 → not-attempted（round.go 的真实写法）
	cs := st.clusters(c.Fingerprint)
	cs.LastVerdict = "not-attempted"
	cs.VerdictAt = base.Format(time.RFC3339)
	// 之后每天一轮（第 1..cooldown_days-1 天，均仍在冷却窗口内）：报告层结论仍是
	// not-attempted（e.Verdict=suggest-observe 且 NotAttempted=true）
	for day := 1; day < rules.CooldownDays; day++ {
		now := base.AddDate(0, 0, day)
		rep := &Report{Entries: []ReportEntry{{Fingerprint: c.Fingerprint, Verdict: "suggest-observe",
			NotAttempted: true, NotAttemptedReason: "定位失败", Triage: &TriageInfo{Class: ClassDefect}}}}
		updateClusterStates(st, []*Cluster{c}, rep, now, nil, rules)
		if sel := selectIssue([]*Cluster{c}, tr, st, rules, "1.13.0", now); sel != nil {
			t.Fatalf("第 %d 天仍在冷却期内却被选中", day)
		}
	}
	// 冷却届满日（第 cooldown_days 天：triage 判定用的是 < 严格小于）：必须可被重选
	now := base.AddDate(0, 0, rules.CooldownDays)
	rep := &Report{Entries: []ReportEntry{{Fingerprint: c.Fingerprint, Verdict: "suggest-observe",
		NotAttempted: true, NotAttemptedReason: "定位失败", Triage: &TriageInfo{Class: ClassDefect}}}}
	updateClusterStates(st, []*Cluster{c}, rep, now, nil, rules)
	if sel := selectIssue([]*Cluster{c}, tr, st, rules, "1.13.0", now); sel == nil {
		t.Fatalf("冷却已满 %d 天仍未被重选：VerdictAt=%s 被每轮刷新，冷却永不届满", rules.CooldownDays, st.Clusters[c.Fingerprint].VerdictAt)
	}
}

// TestSuggestNoFixVerdictAtHoldsAcrossSameVerdictRounds suggest-no-fix 同样在冷却范围：
// 同结论多轮 VerdictAt 必须保持首次结论时刻（冷却可届满）。
func TestSuggestNoFixVerdictAtHoldsAcrossSameVerdictRounds(t *testing.T) {
	base := fixtureNow
	c := cooldownReproCluster(base)
	st := newState()
	cs := st.clusters(c.Fingerprint)
	cs.LastVerdict = "suggest-no-fix"
	cs.VerdictAt = base.Format(time.RFC3339)
	want := cs.VerdictAt
	rules, _ := loadRules("") // updateClusterStates 补参用（冷却判定口径）
	for day := 1; day <= 3; day++ {
		now := base.AddDate(0, 0, day)
		rep := &Report{Entries: []ReportEntry{{Fingerprint: c.Fingerprint, Verdict: "suggest-no-fix",
			Triage: &TriageInfo{Class: ClassDefect}}}}
		updateClusterStates(st, []*Cluster{c}, rep, now, nil, rules)
		if got := st.Clusters[c.Fingerprint].VerdictAt; got != want {
			t.Fatalf("suggest-no-fix 第 %d 天同结论 VerdictAt 漂移：got %s want %s", day, got, want)
		}
	}
}

// TestEmptyVerdictAtIsBackfilled 旧 state 缺 verdict_at（空串）时必须兜底写入当前时刻，
// 否则该簇永远不进冷却。
func TestEmptyVerdictAtIsBackfilled(t *testing.T) {
	base := fixtureNow
	c := cooldownReproCluster(base)
	st := newState()
	cs := st.clusters(c.Fingerprint)
	cs.LastVerdict = "not-attempted"
	cs.VerdictAt = ""         // 旧 state 兜底场景
	rules, _ := loadRules("") // updateClusterStates 补参用（冷却判定口径）
	rep := &Report{Entries: []ReportEntry{{Fingerprint: c.Fingerprint, Verdict: "suggest-observe",
		NotAttempted: true, Triage: &TriageInfo{Class: ClassDefect}}}}
	updateClusterStates(st, []*Cluster{c}, rep, base, nil, rules)
	if got := st.Clusters[c.Fingerprint].VerdictAt; got != base.Format(time.RFC3339) {
		t.Fatalf("空 verdict_at 未兜底写入：got %q", got)
	}
}

// TestCooldownVerdictAtHoldsAcrossSameVerdictRounds 同结论多轮不漂移：VerdictAt 必须保持首次结论时刻。
func TestCooldownVerdictAtHoldsAcrossSameVerdictRounds(t *testing.T) {
	base := fixtureNow
	c := cooldownReproCluster(base)
	st := newState()
	cs := st.clusters(c.Fingerprint)
	cs.LastVerdict = "not-attempted"
	cs.VerdictAt = base.Format(time.RFC3339)
	want := cs.VerdictAt
	rules, _ := loadRules("") // updateClusterStates 补参用（冷却判定口径）
	for day := 1; day <= 3; day++ {
		now := base.AddDate(0, 0, day)
		rep := &Report{Entries: []ReportEntry{{Fingerprint: c.Fingerprint, Verdict: "suggest-observe",
			NotAttempted: true, Triage: &TriageInfo{Class: ClassDefect}}}}
		updateClusterStates(st, []*Cluster{c}, rep, now, nil, rules)
		if got := st.Clusters[c.Fingerprint].VerdictAt; got != want {
			t.Fatalf("第 %d 天同结论 VerdictAt 漂移：got %s want %s", day, got, want)
		}
	}
}

// TestCooldownResetsWhenVerdictChanges 结论变化时冷却起点重置：VerdictAt 应更新为新结论时刻。
func TestCooldownResetsWhenVerdictChanges(t *testing.T) {
	base := fixtureNow
	c := cooldownReproCluster(base)
	st := newState()
	cs := st.clusters(c.Fingerprint)
	cs.LastVerdict = "not-attempted"
	cs.VerdictAt = base.Format(time.RFC3339)
	later := base.AddDate(0, 0, 2)
	rules, _ := loadRules("") // updateClusterStates 补参用（冷却判定口径）
	// 结论变为 suggest-merge（修复提案）：应刷新 VerdictAt 与 FixedAt
	rep := &Report{Entries: []ReportEntry{{Fingerprint: c.Fingerprint, Verdict: "suggest-merge",
		Triage: &TriageInfo{Class: ClassDefect}}}}
	updateClusterStates(st, []*Cluster{c}, rep, later, nil, rules)
	if got := st.Clusters[c.Fingerprint].VerdictAt; got != later.Format(time.RFC3339) {
		t.Fatalf("结论变化后 VerdictAt 未重置：got %s want %s", got, later.Format(time.RFC3339))
	}
	if got := st.Clusters[c.Fingerprint].FixedAt; got != later.Format(time.RFC3339) {
		t.Fatalf("suggest-merge 应刷新 FixedAt：got %s", got)
	}
}
