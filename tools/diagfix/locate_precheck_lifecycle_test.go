package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 验收 3：真选中且定位失败仍写 not-attempted（原语义不变），并锁住完整生命周期：
// 第 0 天写入 → 第 1–6 天未选中但保留、VerdictAt 不漂移 → 冷却届满后仍未选中则清为报告
// 层结论、簇回池可被重选。
// 本文件依赖实施任务新增的注入点 locateClusterFn 与 updateClusterStates 的 rules 参数，
// 故首行 build 约束 ignore 让它在实施前不参与编译（红基线文件因此能编译、红在断言上）；
// 实施任务删除该行后本文件生效。牙齿由变异演练 ⑤⑥ 证明（必须红在断言上）。
// ---------------------------------------------------------------------------

// TestSelectedButLocateFailsStillNotAttempted 验收 3：走真实 runRound，用注入点制造
// 「预检通过后、正式定位前文件被删」的残余窗口——Room 簇第 1 次定位（预检）返回真实结果，
// 第 2 次起（正式定位与报告渲染）返回空。
func TestSelectedButLocateFailsStillNotAttempted(t *testing.T) {
	repo := roundRepo(t)
	room, bot := roomCluster(t), botCluster(t)
	assertLocatable(t, repo, room, true)
	assertLocatable(t, repo, bot, true)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	notifyStubHome(t, "")
	now0 := time.Now()
	today := now0.Format("2006-01-02")

	real := locateClusterFn
	roomCalls := 0
	locateClusterFn = func(r string, c *Cluster) []Location {
		if c.Fingerprint == room.Fingerprint {
			roomCalls++
			if roomCalls >= 2 {
				return nil
			}
		}
		return real(r, c)
	}
	t.Cleanup(func() { locateClusterFn = real })

	pca := diagserveStub(t)
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	if roomCalls < 2 {
		t.Fatalf("注入未生效：Room 簇应至少定位 2 次（预检 + 正式），实际 %d", roomCalls)
	}
	// 第 0 天：选中、定位失败、不建分支、state 写 not-attempted 且 verdict_at 为今日
	if sel := selectedIssueOf(t, dir, today); !strings.HasPrefix(sel, "b1c7d5db") {
		t.Fatalf("应选中 Room 簇，实际 %q", sel)
	}
	if out, _ := runGit(repo, "branch", "--list", "fix/diag-*"); strings.TrimSpace(out) != "" {
		t.Errorf("定位失败不得建分支: %q", out)
	}
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	cs := st.Clusters[room.Fingerprint]
	if cs == nil || cs.LastVerdict != "not-attempted" {
		t.Fatalf("真选中且定位失败应写 not-attempted，实际 %+v", cs)
	}
	// verdict_at 是 UTC 的 RFC3339 时刻，不能拿本地日期做前缀比对（北京时间 00:00–07:59 跨 UTC 日界必败）
	if vat, err := time.Parse(time.RFC3339, cs.VerdictAt); err != nil || vat.Before(now0.Add(-2*time.Second)) || vat.After(time.Now().Add(2*time.Second)) {
		t.Errorf("not-attempted 的 verdict_at 应为本轮写入时刻（now0=%s），实际 %s", now0.UTC().Format(time.RFC3339), cs.VerdictAt)
	}
	wantAt := cs.VerdictAt
	rep := readJSONFile(t, filepath.Join(dir, "reports", today, "report.json"))
	if reason, _ := entryOf(t, rep, "b1c7d5db")["not_attempted_reason"].(string); !strings.Contains(reason, "定位失败") {
		t.Errorf("报告应如实写「定位失败」，实际 %q", reason)
	}

	// 第 1 天到冷却届满前一天：未选中（冷却中），not-attempted 必须保留、VerdictAt 不漂移
	rules, _ := loadRules("")
	clusters := snapshotClusters(t)
	for day := 1; day < rules.CooldownDays; day++ {
		now := now0.AddDate(0, 0, day)
		tri := triageAll(clusters, rules, "1.13.0", now)
		r := &Report{Entries: []ReportEntry{{Fingerprint: room.Fingerprint, Verdict: "suggest-observe",
			NotAttempted: true, RoundStatus: "observing-1d", Triage: tri[room.Fingerprint]}}}
		updateClusterStates(st, clusters, r, now, nil, rules)
		if got := st.Clusters[room.Fingerprint]; got.LastVerdict != "not-attempted" || got.VerdictAt != wantAt {
			t.Fatalf("第 %d 天冷却期内 not-attempted 应保留且 VerdictAt 不漂移：got=%+v want verdict_at=%s", day, got, wantAt)
		}
		if s := selectIssue(clusters, tri, st, rules, "1.13.0", now); s != nil && s.Cluster.Fingerprint == room.Fingerprint {
			t.Fatalf("第 %d 天冷却期内不得重选 Room 簇", day)
		}
	}
	// 冷却届满（留 2 小时余量：verdict_at 由 round 内的时钟写入，略晚于 now0）：仍未选中
	// → 旧 not-attempted 清为报告层结论，簇回池可被重选
	now7 := now0.AddDate(0, 0, rules.CooldownDays).Add(2 * time.Hour)
	tri7 := triageAll(clusters, rules, "1.13.0", now7)
	r7 := &Report{Entries: []ReportEntry{{Fingerprint: room.Fingerprint, Verdict: "suggest-observe",
		NotAttempted: true, RoundStatus: "observing-7d", Triage: tri7[room.Fingerprint]}}}
	updateClusterStates(st, clusters, r7, now7, nil, rules)
	if got := st.Clusters[room.Fingerprint]; got.LastVerdict == "not-attempted" {
		t.Fatalf("冷却届满后未选中的簇不得继续保留 not-attempted：got=%+v", got)
	}
	if s := selectIssue(clusters, tri7, st, rules, "1.13.0", now7); s == nil || s.Cluster.Fingerprint != room.Fingerprint {
		t.Fatalf("冷却届满后 Room 簇应可被重选，实际 %+v", s)
	}
}

// TestPrecheckNoLocatableFlagFalseWhenSelected 边界守卫（架构师验收发现，2026-12-15）：残余窗口里
// 选中簇预检通过、正式定位失败，且另有不可定位的兄弟簇时，report.no_locatable_defect 必须
// 为 false——「今日无可定位缺陷」只在 selected 为空时成立（no-locatable-defect-boundary）。
// 原实现事后重算 eligible 时，选中且定位失败的簇已被写成 not-attempted + 本轮 verdict_at，
// 被 selectable 排除、不再计入，兄弟簇不可定位就误判成「全部不可定位」。
func TestPrecheckNoLocatableFlagFalseWhenSelected(t *testing.T) {
	repo := onlyBotRepo(t) // Room 簇不可定位；Bot 簇可定位
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")
	real := locateClusterFn
	calls := 0
	locateClusterFn = func(r string, c *Cluster) []Location {
		if strings.HasPrefix(c.RepresentID, "276b4910") {
			calls++
			if calls >= 2 { // 预检（第 1 次）通过，正式定位与报告（第 2 次起）失败
				return nil
			}
		}
		return real(r, c)
	}
	t.Cleanup(func() { locateClusterFn = real })
	pca := diagserveStub(t)
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	rep := readJSONFile(t, filepath.Join(dir, "reports", today, "report.json"))
	if rep["selected"] == nil {
		t.Fatalf("前提不成立：Bot 簇预检通过应被选中")
	}
	if rep["no_locatable_defect"] == true {
		t.Fatalf("selected 非空时不得标 no_locatable_defect（有可定位候选入选，不是「今日无可定位缺陷」）")
	}
	md, err := os.ReadFile(filepath.Join(dir, "reports", today, "report.md"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(md), "今日无可定位缺陷") {
		t.Errorf("选中了簇的一轮，report.md 不得写「今日无可定位缺陷」")
	}
}
