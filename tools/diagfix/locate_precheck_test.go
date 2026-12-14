package main

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// diagfix-locate-precheck：可定位性预检 + not-attempted 只由「本轮真选中且定位失败」写
// 红基线（改动前必须红）。本文件只用改动前就存在的 API（断言读通用 map，不引用新增
// 结构体字段），保证改动前能编译、红在断言上而不是 build failed。
// 依赖实施新增注入点的验收 3 在 locate_precheck_lifecycle_test.go（首行 build 约束 ignore，
// 实施任务删除该行后生效）。夹具复用 testdata/snapshot.json：Room 簇（代表 b1c7d5db，
// 当前版本事件最多，排序首选项）与 Bot 簇（代表 276b4910）在 roundRepo 下可定位；
// noKtRepo 下两者都不可定位；onlyBotRepo 下只有 Bot 簇可定位。
// ---------------------------------------------------------------------------

// noLocatableLine 是全部不可定位时报告、群摘要、飞书卡片「本轮流转」与 dry-run 共用的
// 固定文案；2 = 快照里通过闸门进入预检的缺陷候选数（与 TestRoundDryRunSnapshot 的
// defect-block==2 同源）。
const noLocatableLine = "今日无可定位缺陷：2 个缺陷候选均无可映射帧，未占用名额、未进入冷却"

// onlyBotRepo 只保留 BotChatPage.kt 的仓：Bot 簇可定位、Room 簇不可定位。
// RoomChatPage.kt 有两份（makeTempRepo 的 src/ 与 roundRepo 的 android/app/…），必须都删：
// findRepoSource 在所有含 /src/ 的路径里按字典序取最小者，只删一份等于没删。
func onlyBotRepo(t *testing.T) string {
	t.Helper()
	repo := roundRepo(t)
	c := exec.Command("git", "-C", repo, "rm", "-q",
		"src/RoomChatPage.kt",
		"android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	c = exec.Command("git", "-C", repo, "commit", "-q", "-m", "drop room kt")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	return repo
}

// snapshotClusters 从离线快照聚簇（不 exec diagserve）。
func snapshotClusters(t *testing.T) []*Cluster {
	t.Helper()
	col, err := collectIssues("", testSnapshot)
	if err != nil {
		t.Fatalf("读快照失败: %v", err)
	}
	return buildClusters(col)
}

// clusterOf 按代表 issue 前缀取簇（找不到即夹具前提不成立）。
func clusterOf(t *testing.T, clusters []*Cluster, representPrefix string) *Cluster {
	t.Helper()
	for _, c := range clusters {
		if strings.HasPrefix(c.RepresentID, representPrefix) {
			return c
		}
	}
	t.Fatalf("快照应含代表 issue 前缀 %s 的簇", representPrefix)
	return nil
}

func roomCluster(t *testing.T) *Cluster { return clusterOf(t, snapshotClusters(t), "b1c7d5db") }
func botCluster(t *testing.T) *Cluster  { return clusterOf(t, snapshotClusters(t), "276b4910") }

// assertLocatable 夹具前提断言：预检的判定就是 locateCluster 的结果，仓库形态必须符合预期。
func assertLocatable(t *testing.T, repo string, c *Cluster, want bool) {
	t.Helper()
	if n := len(locateCluster(repo, c)); (n > 0) != want {
		t.Fatalf("夹具前提不成立：%s 在 %s 下 locateCluster=%d 条，期望可定位=%v",
			c.RepresentID[:8], filepath.Base(repo), n, want)
	}
}

func clusterStateOf(t *testing.T, dir, fp string) *ClusterState {
	t.Helper()
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	for k, cs := range st.Clusters {
		if strings.Contains(k, fp) {
			return cs
		}
	}
	return nil
}

// readJSONFile 读 JSON 文件为通用 map（断言不依赖新增结构体字段，改动前可编译）。
func readJSONFile(t *testing.T, path string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读 %s: %v", path, err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("%s 非法 JSON: %v", path, err)
	}
	return m
}

// entryOf 取 report.json 里 diag_id 含 substr 的条目（通用 map 形态）。
func entryOf(t *testing.T, rep map[string]any, diagIDSubstr string) map[string]any {
	t.Helper()
	for _, e := range rep["entries"].([]any) {
		em := e.(map[string]any)
		if strings.Contains(em["diag_id"].(string), diagIDSubstr) {
			return em
		}
	}
	t.Fatalf("报告应含 diag_id 含 %s 的条目", diagIDSubstr)
	return nil
}

// captureStdoutRun 把 runRound 的 stdout 收进返回值（管道边写边读，同 TestRoundDryRunSnapshot）。
func captureStdoutRun(t *testing.T, opts RoundOptions) ([]byte, error) {
	t.Helper()
	old := os.Stdout
	r, w, _ := os.Pipe()
	os.Stdout = w
	drained := make(chan []byte, 1)
	go func() {
		b, _ := io.ReadAll(r)
		drained <- b
	}()
	err := runRound(opts)
	w.Close()
	out := <-drained
	r.Close()
	os.Stdout = old
	return out, err
}

// TestPrecheckSkipsUnlocatableFirstChoice 验收 1：首选项不可定位 + 次选项可定位 → 选次选项；
// 首选项不进冷却、不写 not-attempted、不建分支，报告标「无可映射帧，不占名额」。
func TestPrecheckSkipsUnlocatableFirstChoice(t *testing.T) {
	repo := onlyBotRepo(t)
	room, bot := roomCluster(t), botCluster(t)
	assertLocatable(t, repo, room, false)
	assertLocatable(t, repo, bot, true)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")

	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	if sel := selectedIssueOf(t, dir, today); !strings.HasPrefix(sel, "276b4910") {
		t.Errorf("应跳过不可定位的 Room 簇选 Bot 簇，实际选中 %q", sel)
	}
	if cs := clusterStateOf(t, dir, room.Fingerprint); cs != nil && cs.LastVerdict == "not-attempted" {
		t.Errorf("预检剔除的 Room 簇不得写 not-attempted（会进 7 天冷却）：verdict_at=%s", cs.VerdictAt)
	}
	// 用 for-each-ref 计数：git branch --list 给 linked worktree 里检出的分支加 "+ " 前导标记，
	// strings.Fields 会把它数成一个字段（验收 1 恰恰要求建 worktree，标记必然出现）
	branches, _ := runGit(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/fix/diag-*")
	var names []string
	for _, b := range strings.Split(strings.TrimSpace(branches), "\n") {
		if b = strings.TrimSpace(b); b != "" {
			names = append(names, b)
		}
	}
	if len(names) != 1 || !strings.HasPrefix(names[0], "fix/diag-276b4910") {
		t.Errorf("应恰建 1 条分支（Bot 簇 fix/diag-276b4910…），实际 %d 条：%q", len(names), names)
	}
	rep := readJSONFile(t, filepath.Join(dir, "reports", today, "report.json"))
	roomEntry := entryOf(t, rep, "b1c7d5db")
	reason, _ := roomEntry["not_attempted_reason"].(string)
	if roomEntry["verdict"] != "suggest-observe" || roomEntry["not_attempted"] != true ||
		!strings.Contains(reason, "无可映射帧") || !strings.Contains(reason, "不占名额") {
		t.Errorf("Room 簇应标「无可映射帧，不占名额」的 suggest-observe，实际 verdict=%v reason=%q",
			roomEntry["verdict"], reason)
	}
	if tri, _ := roomEntry["triage"].(map[string]any); tri == nil || tri["unlocatable"] != true {
		t.Errorf("Room 簇 triage.unlocatable 应为 true，实际 %v", tri)
	}
	// 边界：仍有可定位候选入选时，不得误报「今日无可定位缺陷」
	if rep["no_locatable_defect"] == true {
		t.Error("有可定位候选入选时不得标 no_locatable_defect")
	}
}

// TestPrecheckAllUnlocatableReportsNoLocatableDefect 验收 2：全部不可定位 →
// 报告三处出口写「今日无可定位缺陷」，不选、不写 not-attempted、不耗配额、不建分支。
func TestPrecheckAllUnlocatableReportsNoLocatableDefect(t *testing.T) {
	repo := noKtRepo(t)
	room, bot := roomCluster(t), botCluster(t)
	assertLocatable(t, repo, room, false)
	assertLocatable(t, repo, bot, false)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")

	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	if sel := selectedIssueOf(t, dir, today); sel != "" {
		t.Errorf("全部不可定位时不得选中，实际 %q", sel)
	}
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	for fp, cs := range st.Clusters {
		if cs.LastVerdict == "not-attempted" {
			t.Errorf("全部不可定位时不得写 not-attempted（冷却 7 天）：簇 %s verdict_at=%s", fp, cs.VerdictAt)
		}
	}
	if d := st.Daily[today]; d != nil && (d.Block != 0 || d.Normal != 0) {
		t.Errorf("全部不可定位时不得耗配额，实际 %+v", *d)
	}
	if out, _ := runGit(repo, "branch", "--list", "fix/diag-*"); strings.TrimSpace(out) != "" {
		t.Errorf("全部不可定位时不得建分支: %q", out)
	}
	rdir := filepath.Join(dir, "reports", today)
	rep := readJSONFile(t, filepath.Join(rdir, "report.json"))
	if rep["selected"] != nil {
		t.Errorf("report.selected 应为空，实际 %v", rep["selected"])
	}
	if rep["no_locatable_defect"] != true {
		t.Errorf("report.no_locatable_defect 应为 true，实际 %v", rep["no_locatable_defect"])
	}
	for _, c := range []*Cluster{room, bot} {
		if tri, _ := entryOf(t, rep, c.RepresentID[:8])["triage"].(map[string]any); tri == nil || tri["unlocatable"] != true {
			t.Errorf("簇 %s 的 triage.unlocatable 应为 true，实际 %v", c.RepresentID[:8], tri)
		}
	}
	for _, f := range []string{"report.md", "summary-group.md"} {
		b, err := os.ReadFile(filepath.Join(rdir, f))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(b), "今日无可定位缺陷") {
			t.Errorf("%s 应明确写「今日无可定位缺陷」", f)
		}
	}
	// 飞书卡片：合法 JSON；「本轮流转」一节恰为固定文案（无原始诊断数据，出站脱敏天然成立）
	card := readJSONFile(t, filepath.Join(rdir, "feishu-card.json"))
	var items []any
	for _, s := range card["sections"].([]any) {
		sm := s.(map[string]any)
		if sm["heading"] == "本轮流转" {
			items, _ = sm["items"].([]any)
		}
	}
	if len(items) != 1 || items[0] != noLocatableLine {
		t.Errorf("feishu-card「本轮流转」应恰为固定文案 %q，实际 %v", noLocatableLine, items)
	}
}

// TestPrecheckDryRunAllUnlocatableZeroWrite 验收 2 的 dry-run 面：全部不可定位时计划 JSON
// selected 为空、no_locatable_defect 为真、每个缺陷候选行都标 unlocatable，且零写盘。
func TestPrecheckDryRunAllUnlocatableZeroWrite(t *testing.T) {
	repo := noKtRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	out, err := captureStdoutRun(t, RoundOptions{DryRun: true, Repo: repo, FromSnapshot: testSnapshot})
	if err != nil {
		t.Fatalf("dry-run 失败: %v", err)
	}
	var plan map[string]any
	if err := json.Unmarshal(out, &plan); err != nil {
		t.Fatalf("stdout 不是合法 plan JSON: %v\n%s", err, out)
	}
	if plan["selected"] != nil {
		t.Errorf("全部不可定位时 dry-run selected 应为空，实际 %v", plan["selected"])
	}
	if plan["no_locatable_defect"] != true {
		t.Errorf("plan.no_locatable_defect 应为 true，实际 %v", plan["no_locatable_defect"])
	}
	defects := 0
	for _, row := range plan["clusters"].([]any) {
		m := row.(map[string]any)
		if m["class"] != "defect-candidate" {
			continue
		}
		defects++
		if m["unlocatable"] != true {
			t.Errorf("缺陷候选 %v 应标 unlocatable，实际 %v", m["fingerprint"], m["unlocatable"])
		}
	}
	if defects != 2 {
		t.Errorf("快照应含 2 个缺陷候选，实际 %d", defects)
	}
	// 零副作用：状态目录未被创建、仓库 porcelain 干净
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Errorf("dry-run 不得创建状态目录 %s", dir)
	}
	if o, _ := runGit(repo, "status", "--porcelain"); strings.TrimSpace(o) != "" {
		t.Errorf("dry-run 不得写仓: %s", o)
	}
}

// TestUnselectedClusterNeverInheritsNotAttempted 验收 0：未选中的簇不得继承 state 里的旧
// not-attempted。预置脏值（Bot 簇 last_verdict=not-attempted、verdict_at=20 天前，冷却早已
// 届满）后跑真实一轮：Room 簇（事件最多）入选、Bot 簇落选 → Bot 簇必须被报告层结论覆写。
func TestUnselectedClusterNeverInheritsNotAttempted(t *testing.T) {
	repo := roundRepo(t)
	room, bot := roomCluster(t), botCluster(t)
	assertLocatable(t, repo, room, true)
	assertLocatable(t, repo, bot, true)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	stale := newState()
	bc := stale.clusters(bot.Fingerprint)
	bc.LastVerdict = "not-attempted"
	bc.VerdictAt = time.Now().AddDate(0, 0, -20).UTC().Format(time.RFC3339)
	if err := saveState(filepath.Join(dir, "state.json"), stale); err != nil {
		t.Fatal(err)
	}
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")

	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	if sel := selectedIssueOf(t, dir, today); !strings.HasPrefix(sel, "b1c7d5db") {
		t.Fatalf("应选中事件最多的 Room 簇，实际 %q", sel)
	}
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if got := st.Clusters[bot.Fingerprint]; got == nil || got.LastVerdict == "not-attempted" {
		t.Fatalf("未选中的簇不得保留 not-attempted（无端冷却且日报无法解释）：got=%+v", got)
	}
}
