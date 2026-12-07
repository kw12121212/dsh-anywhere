package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// roundRepo 造可跑完整 round 的临时仓：package.json 1.13.0 + android/app 源文件（全部提交）。
func roundRepo(t *testing.T) string {
	t.Helper()
	repo := makeTempRepo(t)
	os.MkdirAll(filepath.Join(repo, "android", "app", "src", "main", "kotlin", "work", "keepwriting", "dshanywhere"), 0o755)
	for _, f := range []string{"RoomChatPage.kt", "BotChatPage.kt"} {
		os.WriteFile(filepath.Join(repo, "android", "app", "src", "main", "kotlin", "work", "keepwriting", "dshanywhere", f),
			[]byte(strings.Repeat("// x\n", 200)), 0o644)
	}
	c := exec.Command("git", "-C", repo, "add", "android")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	c = exec.Command("git", "-C", repo, "commit", "-m", "android sources")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	return repo
}

// pcaStub 写输出夹具数据的 pca 桩二进制。
func pcaStub(t *testing.T) string {
	t.Helper()
	b, _ := os.ReadFile(testSnapshot)
	var snap Snapshot
	json.Unmarshal(b, &snap)
	listJSON, _ := json.Marshal(snap.List)
	dir := t.TempDir()
	script := "#!/bin/sh\n"
	script += fmt.Sprintf("if [ \"$1 $2\" = \"diag list\" ]; then printf '%%s' '%s'; exit 0; fi\n", escapeShell(string(listJSON)))
	for id, sh := range snap.Shows {
		j, _ := json.Marshal(sh)
		script += fmt.Sprintf("if [ \"$3\" = \"%s\" ]; then printf '%%s' '%s'; exit 0; fi\n", id, escapeShell(string(j)))
	}
	script += "echo 'unexpected args' >&2; exit 1\n"
	stub := filepath.Join(dir, "pca-stub")
	os.WriteFile(stub, []byte(script), 0o755)
	return stub
}

// notifyStubHome HOME 指向含 notify-feishu 桩的目录（exit 0 并写 marker）。
func notifyStubHome(t *testing.T, markerPath string) string {
	t.Helper()
	home := t.TempDir()
	os.MkdirAll(filepath.Join(home, ".local", "bin"), 0o755)
	script := "#!/bin/sh\n"
	if markerPath != "" {
		script += fmt.Sprintf("echo called >> %s\n", escapeShell(markerPath))
	}
	script += "exit 0\n"
	os.WriteFile(filepath.Join(home, ".local", "bin", "notify-feishu"), []byte(script), 0o755)
	t.Setenv("HOME", home)
	return home
}

// TestRoundDryRunSnapshot 离线 --from-snapshot 全流程：plan JSON 完整、状态目录零创建。
func TestRoundDryRunSnapshot(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	opts := RoundOptions{DryRun: true, Repo: repo, FromSnapshot: testSnapshot}
	// 捕获 stdout
	old := os.Stdout
	r, w, _ := os.Pipe()
	os.Stdout = w
	err := runRound(opts)
	w.Close()
	out := make([]byte, 1<<20)
	n, _ := r.Read(out)
	os.Stdout = old
	if err != nil {
		t.Fatalf("dry-run 失败: %v", err)
	}
	var plan planJSON
	if err := json.Unmarshal(out[:n], &plan); err != nil {
		t.Fatalf("stdout 不是合法 plan JSON: %v\n%s", err, out[:n])
	}
	if !plan.DryRun || !plan.NoWriteEffects {
		t.Error("plan 应声明 dry_run 与 no_write_effects")
	}
	if plan.TotalOpen != 17 {
		t.Errorf("total_open 应 17，实际 %d", plan.TotalOpen)
	}
	if plan.ClusterStats["defect-block"] != 2 || plan.ClusterStats["env-noise"] != 5 ||
		plan.ClusterStats["stale-no-repro"] != 4 || plan.ClusterStats["out-of-scope"] != 2 {
		t.Errorf("聚簇统计不符: %v", plan.ClusterStats)
	}
	if plan.Selected == nil || plan.Selected.Severity != "block" || plan.Selected.Issue == "" {
		t.Fatalf("应选中 1 个 block 候选: %+v", plan.Selected)
	}
	if plan.Selected.Fingerprint == "" {
		t.Error("选中信息应含指纹")
	}
	if !strings.HasPrefix(plan.PlannedBranch, "fix/diag-") {
		t.Errorf("计划分支应为 fix/diag-<id8>: %q", plan.PlannedBranch)
	}
	if plan.Quota.BlockMax != 3 || plan.Quota.NormalMax != 1 {
		t.Errorf("计划应带配额上限: %+v", plan.Quota)
	}
	// 零副作用：状态目录未被创建
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Errorf("dry-run 不得创建状态目录 %s", dir)
	}
	// 仓库 porcelain 干净
	out2, _ := runGit(repo, "status", "--porcelain")
	if strings.TrimSpace(out2) != "" {
		t.Errorf("dry-run 不得写仓: %s", out2)
	}
}

// TestRoundRealExecFull 真实 exec 两路（pca 桩 + notify 桩）完整 round：
// worktree、报告四件、state、通知、零写仓、同日幂等。
func TestRoundRealExecFull(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := pcaStub(t)
	marker := filepath.Join(t.TempDir(), "notify-called")
	notifyStubHome(t, marker)

	opts := RoundOptions{Repo: repo, PcaBin: pca}
	before, _ := runGit(repo, "status", "--porcelain")
	if err := runRound(opts); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	// worktree 与分支
	if _, err := os.Stat(filepath.Join(dir, "state.json")); err != nil {
		t.Fatalf("state.json 应落盘: %v", err)
	}
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	today := time.Now().Format("2006-01-02")
	if st.dailyCount(today).Block != 1 {
		t.Errorf("当日 block 流转应恰 1，实际 %d", st.dailyCount(today).Block)
	}
	if !st.Notified[today] {
		t.Error("通知后应记当日已通知")
	}
	// 报告四件
	rdir := filepath.Join(dir, "reports", today)
	for _, f := range []string{"report.json", "report.md", "summary-group.md", "feishu-card.json"} {
		if _, err := os.Stat(filepath.Join(rdir, f)); err != nil {
			t.Errorf("产物 %s 未落盘: %v", f, err)
		}
	}
	// 报告无空结论与缺四态（红线 4）
	rb, _ := os.ReadFile(filepath.Join(rdir, "report.json"))
	var rep Report
	json.Unmarshal(rb, &rep)
	if len(rep.Entries) == 0 {
		t.Fatal("报告条目为空")
	}
	for _, e := range rep.Entries {
		if e.Verdict == "" || e.RoundStatus == "" {
			t.Errorf("条目 %s 缺结论或缺四态", e.DiagID)
		}
		if e.Triage.Class == ClassEnvNoise && e.Verdict != "suggest-no-fix" {
			t.Errorf("噪音 %s 必须建议不修", e.DiagID)
		}
	}
	if rep.Selected == nil {
		t.Fatal("真实 round 应选中 1 个")
	}
	// worktree 目录存在
	wt := filepath.Join(dir, "worktrees", "fix-"+rep.Selected.Issue[:8])
	if _, err := os.Stat(wt); err != nil {
		t.Errorf("worktree 应创建: %v", err)
	}
	// notify 桩被真实 exec 调用
	if b, _ := os.ReadFile(marker); len(b) == 0 {
		t.Error("notify 桩应被真实调用")
	}
	// 零写仓
	after, _ := runGit(repo, "status", "--porcelain")
	if strings.TrimSpace(after) != strings.TrimSpace(before) {
		t.Errorf("round 不得写主仓: before=%q after=%q", before, after)
	}
	// 同日幂等：第二轮 quota 不重复涨、worktree 不重建
	wtList := func() int {
		out, _ := runGit(repo, "worktree", "list", "--porcelain")
		return strings.Count(out, "worktree ")
	}
	n1 := wtList()
	if err := runRound(opts); err != nil {
		t.Fatalf("同日第二轮失败: %v", err)
	}
	st2, _ := loadState(filepath.Join(dir, "state.json"))
	if st2.dailyCount(today).Block != 1 {
		t.Errorf("同日重跑配额不得重复计数，实际 %d", st2.dailyCount(today).Block)
	}
	if wtList() != n1 {
		t.Error("同日重跑不得重建 worktree")
	}
}

// TestRoundLockFails round.lock 被占时 round 立即失败（非阻塞锁）。
func TestRoundLockFails(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	release, err := acquireLock(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	err = runRound(RoundOptions{Repo: repo, FromSnapshot: testSnapshot})
	if err == nil {
		t.Fatal("锁被占时 round 应失败")
	}
	if !strings.Contains(err.Error(), "另一轮") {
		t.Errorf("错误应提示另一轮在跑: %v", err)
	}
}

// TestRoundDryRunNotAffectedByLock dry-run 不取锁：锁被占也能跑。
func TestRoundDryRunNotAffectedByLock(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	release, err := acquireLock(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if err := runRound(RoundOptions{DryRun: true, Repo: repo, FromSnapshot: testSnapshot}); err != nil {
		t.Errorf("dry-run 不取锁不应受锁影响: %v", err)
	}
}

// TestGuardsNoMergePushTag 红线 1：帮助文本无 merge/push/tag 子命令且源码无变更 main 的路径。
func TestGuardsNoMergePushTag(t *testing.T) {
	// 帮助文本：子命令列表只有 round，无合并类子命令
	for _, text := range []string{usageText, roundUsage} {
		if strings.Contains(text, "diagfix merge") || strings.Contains(text, "diagfix push") || strings.Contains(text, "diagfix tag") {
			t.Error("帮助文本不得出现 merge/push/tag 子命令")
		}
	}
	// 源码扫描：非测试 .go 文件中不得出现 merge/push/tag/checkout 作为 git 子命令字面量
	files, _ := filepath.Glob("*.go")
	if len(files) == 0 {
		t.Fatal("未找到源文件（CWD 应为 tools/diagfix）")
	}
	banned := []string{`"merge"`, `"push"`, `"tag"`, `"checkout"`, `"reset"`, `"clean"`, `"rebase"`, `"cherry-pick"`}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, pat := range banned {
			if strings.Contains(string(b), pat) {
				t.Errorf("%s 出现 git 危险子命令字面量 %s（流水线物理上无合并能力）", f, pat)
			}
		}
	}
}

// TestGuardsFixAttemptReject round 级：worktree 里回填不完整的 fix-attempt.json 时拒绝建议合并。
func TestGuardsFixAttemptReject(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := pcaStub(t)
	notifyStubHome(t, "")
	if err := runRound(RoundOptions{Repo: repo, PcaBin: pca}); err != nil {
		t.Fatalf("首轮失败: %v", err)
	}
	st, _ := loadState(filepath.Join(dir, "state.json"))
	today := time.Now().Format("2006-01-02")
	rdir := filepath.Join(dir, "reports", today)
	rb, _ := os.ReadFile(filepath.Join(rdir, "report.json"))
	var rep Report
	json.Unmarshal(rb, &rep)
	// 找到选中 worktree，回填不完整 fix-attempt（缺测试证据）
	wt := filepath.Join(dir, "worktrees", "fix-"+rep.Selected.Issue[:8])
	incomplete := FixAttempt{
		DiagID:    rep.Selected.Issue,
		Locations: []Location{{File: "android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt", Line: 3}},
		RootCause: "rc", ChangeSummary: "cs", Risk: "r",
		TestEvidence: TestEvidence{ // 缺 after_pass output
			BeforeFail: CommandOutput{Command: "c", Output: "fail"},
			AfterPass:  CommandOutput{Command: "c", Output: ""},
		},
		ChangedFiles: []string{"android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt"},
	}
	fb, _ := json.Marshal(incomplete)
	os.WriteFile(filepath.Join(wt, "fix-attempt.json"), fb, 0o644)
	// 再跑一轮（同日复用 worktree）→ fix-attempt 被解析但校验拒绝
	if err := runRound(RoundOptions{Repo: repo, PcaBin: pca}); err != nil {
		t.Fatalf("第二轮失败: %v", err)
	}
	rb2, _ := os.ReadFile(filepath.Join(dir, "reports", today, "report.json"))
	var rep2 Report
	json.Unmarshal(rb2, &rep2)
	for _, e := range rep2.Entries {
		if e.Verdict == "suggest-merge" {
			t.Errorf("缺证据的 fix-attempt 不得产出建议合并: %+v", e.DiagID)
		}
	}
	_ = st
}

// TestGuardsDeltaTech delta-tech 落地断言：tools/diagfix 含 go.mod、根 package.json 无对 tools 的引用、
// .strict-spec-driven/config.yaml 完整回归命令含 (cd tools/diagfix && go test ./...)。
func TestGuardsDeltaTech(t *testing.T) {
	// CWD 是 tools/diagfix；仓库根是 ../..
	if _, err := os.Stat("go.mod"); err != nil {
		t.Errorf("tools/diagfix 应含独立 go.mod: %v", err)
	}
	pb, err := os.ReadFile("../../package.json")
	if err != nil {
		t.Fatalf("根 package.json: %v", err)
	}
	if strings.Contains(string(pb), "tools/") {
		t.Error("根 package.json 不得引用 tools（Go 工具不接 npm 依赖链）")
	}
	cb, err := os.ReadFile("../../.strict-spec-driven/config.yaml")
	if err != nil {
		t.Fatalf("config.yaml: %v", err)
	}
	if !strings.Contains(string(cb), "(cd tools/diagfix && go test ./...)") {
		t.Error("完整回归命令应含 (cd tools/diagfix && go test ./...)")
	}
}
