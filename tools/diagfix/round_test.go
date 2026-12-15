package main

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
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

// diagserveStub 写输出夹具数据的 diagserve 桩二进制（跨平台实现见 pca_test.go 的 diagserveStubIn）。
func diagserveStub(t *testing.T) string {
	t.Helper()
	return diagserveStubIn(t, t.TempDir())
}

// notifyStubHome HOME 指向含 notify-feishu 桩的目录（exit 0 并写 marker）。
func notifyStubHome(t *testing.T, markerPath string) string {
	t.Helper()
	home := t.TempDir()
	binDir := filepath.Join(home, ".local", "bin")
	os.MkdirAll(binDir, 0o755)
	writeNotifyStub(t, binDir, 0, "", markerPath)
	// Windows 的 os.UserHomeDir 读 USERPROFILE；桩在 Windows 上是 .cmd，需靠 PATH 的 LookPath 按 PATHEXT 找到。
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return home
}

// TestRoundDryRunSnapshot 离线 --from-snapshot 全流程：plan JSON 完整、状态目录零创建。
func TestRoundDryRunSnapshot(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	opts := RoundOptions{DryRun: true, Repo: repo, FromSnapshot: testSnapshot}
	// 捕获 stdout：管道必须边写边读，否则输出超过管道缓冲（Windows 4KB）时 runRound 会阻塞在写端。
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
	if err != nil {
		t.Fatalf("dry-run 失败: %v", err)
	}
	var plan planJSON
	if err := json.Unmarshal(out, &plan); err != nil {
		t.Fatalf("stdout 不是合法 plan JSON: %v\n%s", err, out)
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
	pca := diagserveStub(t)
	marker := filepath.Join(t.TempDir(), "notify-called")
	notifyStubHome(t, marker)

	opts := RoundOptions{Repo: repo, DiagserveBin: pca}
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
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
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
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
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
	// 校验拒绝必须显式说明原因（不得静默当无回填）
	var rep2sel *ReportEntry
	for i := range rep2.Entries {
		if rep2.Entries[i].DiagID == rep2.Selected.Issue {
			rep2sel = &rep2.Entries[i]
		}
	}
	if rep2sel == nil || !strings.Contains(rep2sel.NotAttemptedReason, "fix-attempt 校验未通过") {
		t.Errorf("校验拒绝原因应含 fix-attempt 校验未通过，实际 %+v", rep2sel)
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

// noKtRepo 只有 package.json 的仓：两个崩溃簇都无法定位（无匹配源文件）。
func noKtRepo(t *testing.T) string {
	t.Helper()
	repo := makeTempRepo(t)
	c := exec.Command("git", "-C", repo, "rm", "-q", "src/RoomChatPage.kt")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	c = exec.Command("git", "-C", repo, "commit", "-q", "-m", "drop kt")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	return repo
}

// selectedIssueOf 读当日 report.json 的选中 issue（无选中返回空）。
func selectedIssueOf(t *testing.T, dir, date string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "reports", date, "report.json"))
	if err != nil {
		return ""
	}
	var rep Report
	if err := json.Unmarshal(b, &rep); err != nil {
		t.Fatalf("report.json 非法: %v", err)
	}
	if rep.Selected == nil {
		return ""
	}
	return rep.Selected.Issue
}

// TestRoundUnlocatableClustersNeverCooldown 预检语义回归锁（diagfix-locate-precheck；
// 原 TestRoundCooldownNotAttempted 按新语义改写）：无可映射帧的簇在选择前被预检剔除——
// 连续两轮均恰选 0、state 不写 not-attempted、不建分支，报告明确写「今日无可定位缺陷」。
// 它原来锁的「真选中且定位失败 → not-attempted → 冷却」链路改由验收 3
// （TestSelectedButLocateFailsStillNotAttempted，locate_precheck_lifecycle_test.go）端到端锁住。
func TestRoundUnlocatableClustersNeverCooldown(t *testing.T) {
	repo := noKtRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")

	for round := 1; round <= 2; round++ {
		if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
			t.Fatalf("第 %d 轮失败: %v", round, err)
		}
		if sel := selectedIssueOf(t, dir, today); sel != "" {
			t.Fatalf("第 %d 轮无可定位缺陷时应恰选 0，实际 %q", round, sel)
		}
		st, err := loadState(filepath.Join(dir, "state.json"))
		if err != nil {
			t.Fatal(err)
		}
		for fp, cs := range st.Clusters {
			if cs.LastVerdict == "not-attempted" {
				t.Fatalf("第 %d 轮预检剔除的簇不得写 not-attempted（会进 7 天冷却）：簇 %s verdict_at=%s", round, fp, cs.VerdictAt)
			}
		}
		if out, _ := runGit(repo, "branch", "--list", "fix/diag-*"); strings.TrimSpace(out) != "" {
			t.Fatalf("第 %d 轮不得建分支: %q", round, out)
		}
		var rep Report
		b, err := os.ReadFile(filepath.Join(dir, "reports", today, "report.json"))
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, &rep); err != nil {
			t.Fatalf("report.json 非法: %v", err)
		}
		if !rep.NoLocatableDefect {
			t.Fatalf("第 %d 轮 report.no_locatable_defect 应为 true", round)
		}
	}
}

// TestRoundNotifyFailKeepsState 修复 #5② 回归锁：通知失败时本轮 state（分支登记、
// 配额、簇态）已先落盘，不随 notify 一起丢。
func TestRoundNotifyFailKeepsState(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	// notify 桩恒失败（模拟 9:30 定时会话无 webhook secret 的形态）
	home := t.TempDir()
	binDir := filepath.Join(home, ".local", "bin")
	os.MkdirAll(binDir, 0o755)
	writeNotifyStub(t, binDir, 2, "notify-feishu: 未设置环境变量 [secret]", "")
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca})
	if err == nil {
		t.Fatal("notify 失败应返回错误")
	}
	if !strings.Contains(err.Error(), "报告已生成") {
		t.Errorf("错误应说明报告已生成: %v", err)
	}
	// state 已落盘且含分支登记与配额
	st, serr := loadState(filepath.Join(dir, "state.json"))
	if serr != nil {
		t.Fatalf("notify 失败后 state 应已持久化: %v", serr)
	}
	today := time.Now().Format("2006-01-02")
	if st.dailyCount(today).Block != 1 {
		t.Errorf("当日 block 配额应已记 1，实际 %d", st.dailyCount(today).Block)
	}
	if len(st.Branches) == 0 {
		t.Error("分支登记应已持久化")
	}
	// 报告四件已在
	for _, f := range []string{"report.json", "report.md", "summary-group.md", "feishu-card.json"} {
		if _, ferr := os.Stat(filepath.Join(dir, "reports", today, f)); ferr != nil {
			t.Errorf("产物 %s 应在: %v", f, ferr)
		}
	}
}

// TestGuardsPendingBranchesRendered 修复 #6 回归锁：预置超 3 天未批准分支后跑
// runRound，三份出站产物都渲染待处置节，且分支未被删除。
func TestGuardsPendingBranchesRendered(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	// 预置一条 5 天前的未批准分支登记与真实 git 分支；分支带一个未合并提交——
	// 真实的未修完分支形态（tip 非 dev 祖先、消息无短号模式），状态对账三级均
	// 未判出已合入，保持 approved=false 继续列待处置（unchanged_behavior）
	staleBranch := "fix/diag-99999999"
	if _, err := runGit(repo, "branch", staleBranch, "dev"); err != nil {
		t.Fatal(err)
	}
	if _, err := runGit(repo, "checkout", staleBranch); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "stale-fixture.txt"), []byte("stale\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := runGit(repo, "add", "stale-fixture.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := runGit(repo, "commit", "-m", "wip: stale fixture（未完成不触发对账命中）"); err != nil {
		t.Fatal(err)
	}
	if _, err := runGit(repo, "checkout", "dev"); err != nil {
		t.Fatal(err)
	}
	st := newState()
	st.Branches[staleBranch] = &BranchRecord{
		CreatedAt: time.Now().AddDate(0, 0, -5).UTC().Format(time.RFC3339),
		Issue:     "99999999-stale-issue", Approved: false,
	}
	if err := saveState(filepath.Join(dir, "state.json"), st); err != nil {
		t.Fatal(err)
	}
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	today := time.Now().Format("2006-01-02")
	mb, _ := os.ReadFile(filepath.Join(dir, "reports", today, "report.md"))
	if !strings.Contains(string(mb), "待处置") || !strings.Contains(string(mb), staleBranch) {
		t.Errorf("report.md 应渲染待处置节含分支名")
	}
	sb, _ := os.ReadFile(filepath.Join(dir, "reports", today, "summary-group.md"))
	if !strings.Contains(string(sb), "待处置") {
		t.Errorf("summary-group.md 应含待处置提示")
	}
	cb, _ := os.ReadFile(filepath.Join(dir, "reports", today, "feishu-card.json"))
	var card cardJSON
	if err := json.Unmarshal(cb, &card); err != nil {
		t.Fatalf("卡片非法: %v", err)
	}
	var foundHeading, foundBranch bool
	for _, s := range card.Sections {
		if strings.Contains(s.Heading, "待处置") {
			foundHeading = true
			for _, it := range s.Items {
				if strings.Contains(it, staleBranch) {
					foundBranch = true
				}
			}
		}
	}
	if !foundHeading || !foundBranch {
		t.Errorf("卡片应渲染待处置 section（heading=%v）且 Items 含超期分支 %s（branch=%v）", foundHeading, staleBranch, foundBranch)
	}
	// 分支未被删除（不自动删）
	out, _ := runGit(repo, "branch", "--list", staleBranch)
	if !strings.Contains(out, staleBranch) {
		t.Errorf("超期分支必须保留待人工决定，实际 branch list: %q", out)
	}
}

// TestRoundStatePermissions 修复 #5④ 回归锁：state.json 0600、状态目录 0700、
// report.json 0600（存未脱敏原值）。
func TestRoundStatePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows 不实施 Unix 权限位：os.Stat 的 Perm 恒为 0666/0777，0600/0700 无法断言")
	}
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Errorf("state.json 应 0600，实际 %v", fi.Mode().Perm())
	}
	di, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if di.Mode().Perm() != 0o700 {
		t.Errorf("状态目录应 0700，实际 %v", di.Mode().Perm())
	}
	lfi, err := os.Stat(filepath.Join(dir, "round.lock"))
	if err != nil {
		t.Fatal(err)
	}
	if lfi.Mode().Perm() != 0o600 {
		t.Errorf("round.lock 应 0600，实际 %v", lfi.Mode().Perm())
	}
	today := time.Now().Format("2006-01-02")
	rfi, err := os.Stat(filepath.Join(dir, "reports", today, "report.json"))
	if err != nil {
		t.Fatal(err)
	}
	if rfi.Mode().Perm() != 0o600 {
		t.Errorf("report.json（原值）应 0600，实际 %v", rfi.Mode().Perm())
	}
}

// validFixAttempt 构造一份完全合法的修复工作单（触及 android/app → 含完整异机型标注）。
func validFixAttempt(diagID string) FixAttempt {
	return FixAttempt{
		DiagID: diagID,
		Locations: []Location{{
			File:  "android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt",
			Line:  3,
			Frame: "work.keepwriting.dshanywhere.RoomChatPageKt#RoomChatPage",
		}},
		RootCause:     "scrollToItem 传 rows.size 与列表清空竞态",
		ChangeSummary: "改用快照读 + 边界钳制，索引越界前判空",
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "gradlew test", Output: "IndexOutOfBoundsException: index: 203, size: 0"},
			AfterPass:  CommandOutput{Command: "gradlew test", Output: "all tests passed"},
		},
		Risk:         "低：纯边界逻辑，UI 行为不变",
		ChangedFiles: []string{"android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt"},
		DeviceVerification: &DeviceVerificationReport{
			VerifierModel: "Redmi Note 5", VerifierAPI: 28,
			OriginModel: "PLR-AL50", OriginAPI: 31,
			CrossModelNote:   "异机型验证（验证机 Redmi Note 5 / API 28 vs 原机 PLR-AL50 / API 31），原机未复现",
			OriginReproduced: false,
			Steps:            "~/.local/bin/adb -s 427076ea install & 打开聊天页快速滚动复现路径",
		},
	}
}

// TestRoundValidFixAttemptSuggestMerge 阻塞 1 回归锁：合法 fix-attempt.json 必须产出
// 「建议合并」且证据全部落盘；下一轮串行流转到第 2 个 block 簇。
func TestRoundValidFixAttemptSuggestMerge(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")

	// 第一轮：Room 簇选中，worktree 就绪
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("第一轮失败: %v", err)
	}
	rep1 := readDayReport(t, dir, today)
	if rep1.Selected == nil {
		t.Fatal("第一轮应选中 Room 簇")
	}
	roomID := rep1.Selected.Issue

	// 回填完全合法的 fix-attempt.json（含异机型标注）
	fa := validFixAttempt(roomID)
	fb, _ := json.Marshal(fa)
	wt := filepath.Join(dir, "worktrees", "fix-"+roomID[:8])
	os.WriteFile(filepath.Join(wt, "fix-attempt.json"), fb, 0o644)

	// 第二轮：合法回填必须产出建议合并
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("第二轮失败: %v", err)
	}
	rep2 := readDayReport(t, dir, today)
	var merged *ReportEntry
	for i := range rep2.Entries {
		if rep2.Entries[i].DiagID == roomID {
			merged = &rep2.Entries[i]
		}
	}
	if merged == nil {
		t.Fatal("第二轮报告缺 Room 簇条目")
	}
	if merged.Verdict != "suggest-merge" {
		t.Fatalf("合法 fix-attempt 必须产出建议合并，实际 %q（若为 suggest-observe 即变量遮蔽回归）", merged.Verdict)
	}
	if merged.NotAttempted {
		t.Errorf("建议合并不应同时标未尝试（fixed-observing 与 not-attempted 自相矛盾）")
	}
	if merged.RootCause != fa.RootCause || merged.ChangeSummary != fa.ChangeSummary || merged.Risk != fa.Risk {
		t.Error("根因/改动摘要/风险应来自 fix-attempt 原文")
	}
	if merged.TestEvidence == nil || merged.TestEvidence.BeforeFail.Command == "" || merged.TestEvidence.AfterPass.Output == "" {
		t.Error("测试证据应完整落盘")
	}
	if !merged.NeedsDeviceVerification || merged.DeviceVerification == nil {
		t.Error("触及 android/app 必须带真机验证标注")
	}
	if !strings.Contains(merged.DeviceVerification.CrossModelNote, "异机型验证") {
		t.Error("异机型标注应随条目落盘")
	}

	// 第三轮：Room 已建议合并 → 串行流转到 Bot 簇（276b4910）
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("第三轮失败: %v", err)
	}
	rep3 := readDayReport(t, dir, today)
	if rep3.Selected == nil || !strings.HasPrefix(rep3.Selected.Issue, "276b4910") {
		t.Fatalf("第三轮应流转到 Bot 簇（276b4910），实际 %+v", rep3.Selected)
	}
}

// readDayReport 读当日 report.json。
func readDayReport(t *testing.T, dir, date string) *Report {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "reports", date, "report.json"))
	if err != nil {
		t.Fatalf("读 report.json: %v", err)
	}
	var rep Report
	if err := json.Unmarshal(b, &rep); err != nil {
		t.Fatalf("report.json 非法: %v", err)
	}
	return &rep
}

// TestRoundNoNotifySkipsPush 两阶段时序回归锁：--no-notify 准备轮只落盘不推送
// （notify 桩零调用、state 不记当日已通知）；最终轮不带开关恰好推送一次，且
// 卡片含最终结论（建议合并）。
func TestRoundNoNotifySkipsPush(t *testing.T) {
	repo := roundRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	marker := filepath.Join(t.TempDir(), "notify-called")
	notifyStubHome(t, marker)
	today := time.Now().Format("2006-01-02")

	// 准备轮：--no-notify
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca, NoNotify: true}); err != nil {
		t.Fatalf("准备轮失败: %v", err)
	}
	if b, _ := os.ReadFile(marker); len(b) != 0 {
		t.Errorf("准备轮不得调用 notify（桩日志非空）")
	}
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if st.Notified[today] {
		t.Error("准备轮不得记当日已通知（否则最终轮被跳过）")
	}
	// 回填合法工作单
	rep1 := readDayReport(t, dir, today)
	fa := validFixAttempt(rep1.Selected.Issue)
	fb, _ := json.Marshal(fa)
	os.WriteFile(filepath.Join(dir, "worktrees", "fix-"+rep1.Selected.Issue[:8], "fix-attempt.json"), fb, 0o644)

	// 最终轮：不带 --no-notify → 恰好推送一次
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("最终轮失败: %v", err)
	}
	calls, _ := os.ReadFile(marker)
	if n := len(strings.Split(strings.TrimSpace(string(calls)), "\n")); strings.TrimSpace(string(calls)) == "" || n != 1 {
		t.Errorf("最终轮应恰好推送一次，实际桩调用 %d 次", n)
	}
	st2, _ := loadState(filepath.Join(dir, "state.json"))
	if !st2.Notified[today] {
		t.Error("最终轮应记当日已通知")
	}
	// 卡片含最终结论
	cb, _ := os.ReadFile(filepath.Join(dir, "reports", today, "feishu-card.json"))
	if !strings.Contains(string(cb), "建议合并") {
		t.Errorf("最终卡片应含建议合并结论")
	}
}

// TestRoundNoNotifyForceMutex 互斥回归锁：--no-notify 与 --notify-force 同给必须
// 退出码 2（与非法参数一致）且零副作用（不建状态目录、不跑流水线）。
func TestRoundNoNotifyForceMutex(t *testing.T) {
	repo := t.TempDir()
	out, code := runMainInSubprocess(t, []string{"round", "--no-notify", "--notify-force", "--repo", repo})
	if code != 2 {
		t.Fatalf("互斥参数应退出码 2，实际 %d；输出:\n%s", code, out)
	}
	if !strings.Contains(out, "不能同时指定") {
		t.Errorf("错误信息应点明互斥，输出:\n%s", out)
	}
	stateDir := filepath.Dir(repo) + "/" + filepath.Base(repo) + "-diag"
	if _, err := os.Stat(stateDir); !os.IsNotExist(err) {
		t.Errorf("互斥拒绝不得产生任何副作用（状态目录 %s 不应存在）", stateDir)
	}
}

// --- 以下为状态对账（diagfix-state-reconcile t1）的集成用例：走完整 runRound，
// 断言对账自愈、防回退守卫、FixedAt 收紧、守卫放行与重置。时间锚定策略：预置
// rec.CreatedAt 用真实过去（now-96h），git 提交不控时间（真实现在 > CreatedAt），
// 需要精确先后时用 rcGitAt 显式锚定，避免秒级并列的严格「晚于」失败。

// rcWriteFixAttempt 往 worktree 回填有效 fix-attempt.json（validateFixAttempt 可过的完整形态）。
func rcWriteFixAttempt(t *testing.T, wt, issue string) {
	t.Helper()
	rel := "android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt"
	fa := FixAttempt{
		DiagID:        issue,
		Locations:     []Location{{File: rel, Line: 5}},
		RootCause:     "越界访问",
		ChangeSummary: "加边界检查",
		Risk:          "低",
		ChangedFiles:  []string{rel},
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "gradle test", Output: "FAIL"},
			AfterPass:  CommandOutput{Command: "gradle test", Output: "PASS"},
		},
		DeviceVerification: &DeviceVerificationReport{
			VerifierModel: "AVD api31", VerifierAPI: 31, OriginModel: "AVD api31", OriginAPI: 31,
			Steps: "启动应用并复现操作路径", OriginReproduced: false,
		},
	}
	b, err := json.Marshal(fa)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wt, "fix-attempt.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
}

// rcLoadOnlyCluster 加载 state 并返回唯一簇的指纹与状态行（夹具快照恒单簇）。
func rcLoadOnlyCluster(t *testing.T, dir string) (string, *ClusterState) {
	t.Helper()
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Clusters) != 1 {
		t.Fatalf("夹具应恰 1 个簇，实际 %d", len(st.Clusters))
	}
	for fp, cs := range st.Clusters {
		return fp, cs
	}
	return "", nil
}

// rcReadReport 读当日 report.json。
func rcReadReport(t *testing.T, dir string) *Report {
	t.Helper()
	today := time.Now().Format("2006-01-02")
	b, err := os.ReadFile(filepath.Join(dir, "reports", today, "report.json"))
	if err != nil {
		t.Fatal(err)
	}
	var rep Report
	if err := json.Unmarshal(b, &rep); err != nil {
		t.Fatal(err)
	}
	return &rep
}

// mustBranchRecord 读 state 里指定分支记录（不存在则 Fatal）。
func mustBranchRecord(t *testing.T, dir, branch string) *BranchRecord {
	t.Helper()
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	rec, ok := st.Branches[branch]
	if !ok {
		t.Fatalf("state 缺分支记录 %s", branch)
	}
	return rec
}

// --- 用例 6（验收 1 现场，锁变异一）：approved=false+分支已删+commit 在 dev+簇在
// 快照中 → 跑一轮后报告不列该分支、该簇不被选中、approved 变 true、report 含对账节。
func TestRoundHealsStaleBranch(t *testing.T) {
	repo := roundRepo(t)
	dir := stateDir(repo)
	issue := rcIssue("eeee7777")
	branch := "fix/diag-eeee7777"
	rcCommit(t, repo, "android/app/src/main/kotlin/work/keepwriting/dshanywhere/Hotfix.kt", "// fix\n",
		"fix: RoomChatPage 崩溃（pca eeee7777）", time.Now())
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: time.Now().Add(-96 * time.Hour).Format(time.RFC3339), Issue: issue}
	if err := saveState(filepath.Join(dir, "state.json"), st); err != nil {
		t.Fatal(err)
	}
	snap := rcSnapshotFile(t, "", rcSnapIssueOf(issue, "1.13.0", time.Now().Add(-48*time.Hour)))
	opts := RoundOptions{Repo: repo, FromSnapshot: snap, NoNotify: true}
	if err := runRound(opts); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	st2, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	rec := st2.Branches[branch]
	if rec == nil || !rec.Approved || rec.MergedAt == "" {
		t.Fatalf("一轮应对账自愈: %+v", rec)
	}
	rep := rcReadReport(t, dir)
	for _, p := range rep.PendingBranches {
		if p.Branch == branch {
			t.Fatalf("已合入分支不得再列待处置: %+v", rep.PendingBranches)
		}
	}
	if rep.Selected != nil && rep.Selected.Issue == issue {
		t.Fatalf("已合入簇不得被重选: %+v", rep.Selected)
	}
	md, err := os.ReadFile(filepath.Join(dir, "reports", time.Now().Format("2006-01-02"), "report.md"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(md), "状态对账") {
		t.Fatalf("report.md 应含状态对账节:\n%s", md)
	}
}

// --- 用例 7（验收 3+末轮改 2，锁变异二）：suggest-merge/fixed-observing 簇删 worktree
// 与 fix-attempt 后重跑 → cs.LastVerdict 保持 suggest-merge、cs.LastStatus 保持
// fixed-observing 不回退，且簇不被重选。前提（终审建议②）：分支已合入 dev
// （approved=false 待对账自愈）且 refs/heads 已删，仅删 worktree 与 fix-attempt.json。
// 报告行不断言（守卫只管 state 不改报告行，属预期）。
func TestRoundFixedClusterSurvivesWorktreeDeletion(t *testing.T) {
	repo := roundRepo(t)
	dir := stateDir(repo)
	issue := rcIssue("ffff8888")
	branch := "fix/diag-ffff8888"
	snap := rcSnapshotFile(t, "", rcSnapIssueOf(issue, "1.13.0", time.Now().Add(-48*time.Hour)))
	opts := RoundOptions{Repo: repo, FromSnapshot: snap, NoNotify: true}
	// 轮1：选中，建 worktree 与分支
	if err := runRound(opts); err != nil {
		t.Fatalf("轮1 失败: %v", err)
	}
	if _, _ = rcLoadOnlyCluster(t, dir); false {
		_ = ""
	}
	wt := filepath.Join(dir, "worktrees", "fix-"+issue[:8])
	rcWriteFixAttempt(t, wt, issue)
	// 轮2：建议合并
	if err := runRound(opts); err != nil {
		t.Fatalf("轮2 失败: %v", err)
	}
	fp, cs2 := rcLoadOnlyCluster(t, dir)
	if cs2.LastVerdict != "suggest-merge" || cs2.LastStatus != "fixed-observing" {
		t.Fatalf("轮2 应 suggest-merge/fixed-observing: %+v", cs2)
	}
	created, err := time.Parse(time.RFC3339, mustBranchRecord(t, dir, branch).CreatedAt)
	if err != nil {
		t.Fatal(err)
	}
	// 模拟修复提交 + 合并 + 收尾删（分支已合入 dev、refs 已删，仅留对账自愈路径）
	rcCommit(t, wt, "android/app/src/main/kotlin/work/keepwriting/dshanywhere/BotChatPage.kt", "// fixed\n",
		"fix: 修复 fix/diag-ffff8888", time.Now())
	rcGitAt(t, repo, created.Add(5*time.Minute), "merge", "--no-ff", branch, "-m", "merge fix/diag-ffff8888（pca ffff8888）")
	rcGit(t, repo, "worktree", "remove", "--force", wt)
	rcGit(t, repo, "branch", "-D", branch)
	// 轮3：对账自愈 + 守卫保持
	if err := runRound(opts); err != nil {
		t.Fatalf("轮3 失败: %v", err)
	}
	_, cs3 := rcLoadOnlyCluster(t, dir)
	_ = fp
	if cs3.LastVerdict != "suggest-merge" {
		t.Fatalf("删 worktree 后 LastVerdict 不得回退（M2 根因）: %+v", cs3)
	}
	if cs3.LastStatus != "fixed-observing" {
		t.Fatalf("删 worktree 后 LastStatus 不得回退: %+v", cs3)
	}
	rep := rcReadReport(t, dir)
	if rep.Selected != nil && rep.Selected.Issue == issue {
		t.Fatalf("已修簇不得被重选: %+v", rep.Selected)
	}
	st3, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if rec := st3.Branches[branch]; rec == nil || !rec.Approved {
		t.Fatalf("轮3 对账应自愈 approved: %+v", rec)
	}
}

// --- 用例 8（锁变异八）：已合入簇 roundStatus 按 max(merged_at, FixedAt) 判复发；
// 被动观察轮 FixedAt 不被推进到次日 now；recurring 回池可重选。
func TestRoundMergedClusterRecurringAfterMerge(t *testing.T) {
	now := time.Now()
	mergedAt := now.Add(-48 * time.Hour).Format(time.RFC3339)
	cs := &ClusterState{LastStatus: "fixed-observing", LastVerdict: "suggest-merge",
		FixedAt: now.Add(-24 * time.Hour).Format(time.RFC3339)}
	// a) 事件晚于 max(merged_at, FixedAt) → recurring
	cLate := &Cluster{Fingerprint: "fp", LastSeen: now.Add(-time.Hour)}
	if got := roundStatus(cLate, cs, false, true, mergedAt, false, now); got != "recurring" {
		t.Fatalf("事件晚于 max(merged_at, FixedAt) 应 recurring，实际 %s", got)
	}
	// b) 事件早于 → fixed-observing
	cOld := &Cluster{Fingerprint: "fp", LastSeen: now.Add(-72 * time.Hour)}
	if got := roundStatus(cOld, cs, false, true, mergedAt, false, now); got != "fixed-observing" {
		t.Fatalf("事件早于 max(merged_at, FixedAt) 应 fixed-observing，实际 %s", got)
	}
	// c) 边界：晚于 merged_at 但早于 FixedAt → fixed-observing
	csMid := &ClusterState{LastStatus: "fixed-observing", LastVerdict: "suggest-merge",
		FixedAt: now.Add(-24 * time.Hour).Format(time.RFC3339)}
	cMid := &Cluster{Fingerprint: "fp", LastSeen: now.Add(-30 * time.Hour)}
	if got := roundStatus(cMid, csMid, false, true, mergedAt, false, now); got != "fixed-observing" {
		t.Fatalf("晚于 merged_at 早于 FixedAt 应 fixed-observing，实际 %s", got)
	}
	// d) 终审阻塞 2：已合入簇（LastVerdict 非 suggest-merge，守卫不跳）无新事件的次日重跑，
	// cs.FixedAt 不被推进到次日 now（被动观察轮不刷新）
	csPassive := &ClusterState{LastStatus: "fixed-observing", LastVerdict: "suggest-observe",
		FixedAt: now.Add(-24 * time.Hour).Format(time.RFC3339)}
	st := newState()
	st.Clusters["fp"] = csPassive
	rep := &Report{Entries: []ReportEntry{{Fingerprint: "fp", RoundStatus: "fixed-observing",
		Verdict: "suggest-observe", Triage: &TriageInfo{Class: ClassDefect}}}}
	c := &Cluster{Fingerprint: "fp", LastSeen: now.Add(-72 * time.Hour)}
	// updateClusterStates 需要 rules（冷却判定与 selectIssue 同口径）；本段先于其后的
	// recurring 段，rules 在那里才声明，故就地取默认规则补参，不改动后续既有行
	{
		rules, _ := loadRules("")
		updateClusterStates(st, []*Cluster{c}, rep, now.Add(24*time.Hour), nil, rules)
	}
	if got, err := time.Parse(time.RFC3339, csPassive.FixedAt); err != nil || got.Unix() != now.Add(-24*time.Hour).Unix() {
		t.Fatalf("被动观察轮不得刷新 FixedAt（终审阻塞 2）: %q", csPassive.FixedAt)
	}
	// e) recurring 回池可重选
	stPool := newState()
	stPool.Clusters["fp"] = &ClusterState{LastStatus: "recurring", LastVerdict: "suggest-observe", VerdictAt: now.Add(-48 * time.Hour).Format(time.RFC3339)}
	rules, err := loadRules("")
	if err != nil {
		t.Fatal(err)
	}
	triaged := map[string]*TriageInfo{"fp": {Class: ClassDefect, Severity: "block", HasCurrentVersion: true}}
	sel := selectIssue([]*Cluster{cLate}, triaged, stPool, rules, "1.13.0", now)
	if sel == nil || sel.Cluster.Fingerprint != "fp" {
		t.Fatalf("recurring 簇应回池被重选: %+v", sel)
	}
}

// --- 用例 12（预审 M2+第三轮改 2，锁变异四）：未合入簇连跑 3 轮（不删 worktree）
// state 的 LastVerdict 与 LastStatus 两字段连续 3 轮不变（不出现半回退），簇不被重选。
func TestRoundVerdictStableAcrossRounds(t *testing.T) {
	repo := roundRepo(t)
	dir := stateDir(repo)
	issue := rcIssue("aaaa9999")
	branch := "fix/diag-aaaa9999"
	snap := rcSnapshotFile(t, "", rcSnapIssueOf(issue, "1.13.0", time.Now().Add(-48*time.Hour)))
	opts := RoundOptions{Repo: repo, FromSnapshot: snap, NoNotify: true}
	// 轮1：选中建 worktree
	if err := runRound(opts); err != nil {
		t.Fatalf("轮1 失败: %v", err)
	}
	wt := filepath.Join(dir, "worktrees", "fix-"+issue[:8])
	rcWriteFixAttempt(t, wt, issue)
	// 轮2：建议合并
	if err := runRound(opts); err != nil {
		t.Fatalf("轮2 失败: %v", err)
	}
	// 轮3/4/5：连跑（未合入：分支 refs 在、无合并证据 → 守卫全程保护）
	for i := 3; i <= 5; i++ {
		if err := runRound(opts); err != nil {
			t.Fatalf("轮%d 失败: %v", i, err)
		}
		_, cs := rcLoadOnlyCluster(t, dir)
		if cs.LastVerdict != "suggest-merge" {
			t.Fatalf("轮%d LastVerdict 回退（M2 半回退形态）: %+v", i, cs)
		}
		if cs.LastStatus != "fixed-observing" {
			t.Fatalf("轮%d LastStatus 回退: %+v", i, cs)
		}
		rep := rcReadReport(t, dir)
		if rep.Selected != nil && rep.Selected.Issue == issue {
			t.Fatalf("轮%d 已修簇不得被重选: %+v", i, rep.Selected)
		}
	}
	_ = branch
}

// --- 用例 14（预审 S2+终审阻塞 3，锁 matchClusterBranch 统一）：簇 RepresentID 漂移
// 到另一 issue，但 issue 集合含分支记录的 Issue → 仍命中固定；走完整 runRound——
// 落盘 cs.LastStatus 与报告行均为 fixed-observing，branchMerged 与 branchUnapproved
// 都经 matchClusterBranch 命中（防同层口径分叉）。
func TestReconcileClusterMatchAnyIssue(t *testing.T) {
	repo := roundRepo(t)
	dir := stateDir(repo)
	issueA := rcIssue("bbbb1111")
	issueB := rcIssue("cccc2222")
	branch := "fix/diag-bbbb1111"
	// dev 上有含「pca bbbb1111」的提交
	rcCommit(t, repo, "android/app/src/main/kotlin/work/keepwriting/dshanywhere/MatchFix.kt", "// fix\n",
		"fix: 修复（pca bbbb1111）", time.Now())
	// 预置未批准记录（分支 refs 不在；超 3 天）
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: time.Now().Add(-96 * time.Hour).Format(time.RFC3339), Issue: issueA}
	if err := saveState(filepath.Join(dir, "state.json"), st); err != nil {
		t.Fatal(err)
	}
	// 簇含 A（事件旧）与 B（事件新）→ RepresentID=B（漂移形态）；同指纹并簇
	snap := rcSnapshotFile(t, "",
		rcSnapIssueOf(issueA, "1.13.0", time.Now().Add(-48*time.Hour)),
		rcSnapIssueOf(issueB, "1.13.0", time.Now().Add(-time.Hour)))
	opts := RoundOptions{Repo: repo, FromSnapshot: snap, NoNotify: true}
	if err := runRound(opts); err != nil {
		t.Fatalf("round 失败: %v", err)
	}
	fp, cs := rcLoadOnlyCluster(t, dir)
	if cs.LastStatus != "fixed-observing" {
		t.Fatalf("RepresentID 漂移簇仍应对账固定: %+v", cs)
	}
	rep := rcReadReport(t, dir)
	var row *ReportEntry
	for i := range rep.Entries {
		if rep.Entries[i].Fingerprint == fp {
			row = &rep.Entries[i]
		}
	}
	if row == nil {
		t.Fatal("报告缺该簇条目")
	}
	if row.RoundStatus != "fixed-observing" {
		t.Fatalf("报告行应 branchMerged 推导 fixed-observing（generateReport 同口径）: %+v", row)
	}
	for _, p := range rep.PendingBranches {
		if p.Branch == branch {
			t.Fatalf("漂移簇的分支不得再列待处置: %+v", rep.PendingBranches)
		}
	}
	if rep.Selected != nil && rep.Selected.Issue == issueA {
		t.Fatalf("已合入簇不得被重选: %+v", rep.Selected)
	}
}

// --- 用例 18（第三轮改 3+末轮改，锁守卫放行口）：现实放弃场景全程重演——
// -b 新建分支→提交修复→回填 fix-attempt→删分支与 worktree→不合并；此后 refs 不在、
// branch_tip 为空、无已知末端、对账三级均未判出已合入 → 守卫放行：LastVerdict 回
// suggest-observe、LastStatus 回 observing、簇回池可被重选。
func TestRoundAbandonedBranchDowngradesToPool(t *testing.T) {
	repo := roundRepo(t)
	dir := stateDir(repo)
	issue := rcIssue("dddd3333")
	branch := "fix/diag-dddd3333"
	snap := rcSnapshotFile(t, "", rcSnapIssueOf(issue, "1.13.0", time.Now().Add(-48*time.Hour)))
	opts := RoundOptions{Repo: repo, FromSnapshot: snap, NoNotify: true}
	// 轮1：选中，-b 建分支与 worktree
	if err := runRound(opts); err != nil {
		t.Fatalf("轮1 失败: %v", err)
	}
	wt := filepath.Join(dir, "worktrees", "fix-"+issue[:8])
	// 提交修复到分支
	rcCommit(t, wt, "android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt", "// fixed\n",
		"fix: 修复 fix/diag-dddd3333", time.Now())
	// 回填 fix-attempt
	rcWriteFixAttempt(t, wt, issue)
	// 轮2：建议合并
	if err := runRound(opts); err != nil {
		t.Fatalf("轮2 失败: %v", err)
	}
	fp, cs2 := rcLoadOnlyCluster(t, dir)
	if cs2.LastVerdict != "suggest-merge" {
		t.Fatalf("轮2 应 suggest-merge: %+v", cs2)
	}
	// 删分支与 worktree（不合并）——现实放弃形态
	rcGit(t, repo, "worktree", "remove", "--force", wt)
	rcGit(t, repo, "branch", "-D", branch)
	// 轮3：对账三级未命中 → 已放弃集合 → 守卫放行降级
	if err := runRound(opts); err != nil {
		t.Fatalf("轮3 失败: %v", err)
	}
	_, cs3 := rcLoadOnlyCluster(t, dir)
	if cs3.LastVerdict != "suggest-observe" {
		t.Fatalf("已放弃分支的簇应守卫放行回 suggest-observe: %+v", cs3)
	}
	if !strings.HasPrefix(cs3.LastStatus, "observing") {
		t.Fatalf("已放弃分支的簇 LastStatus 应回 observing: %+v", cs3)
	}
	_ = fp
	// 轮4：回池可被重选
	if err := runRound(opts); err != nil {
		t.Fatalf("轮4 失败: %v", err)
	}
	rep := rcReadReport(t, dir)
	if rep.Selected == nil || rep.Selected.Issue != issue {
		t.Fatalf("已放弃簇应回池被重选: %+v", rep.Selected)
	}
}

// --- 用例 19（第三轮改 4）：合并后真复发〔事件晚于 max(merged_at, FixedAt)〕→
// recurring 回池 → 重选 → prepareWorktree -b 重置旧记录〔新 CreatedAt、approved=false、
// 清空 merged_at/branch_tip、base_commit=新 dev HEAD〕，branchMerged 不再按旧
// merged_at 推导 fixed-observing，重选循环终止。
func TestRoundRecurAfterMergeReselectResetsRecord(t *testing.T) {
	repo := roundRepo(t)
	dir := stateDir(repo)
	issue := rcIssue("eeee4444")
	branch := "fix/diag-eeee4444"
	snap1 := rcSnapshotFile(t, "", rcSnapIssueOf(issue, "1.13.0", time.Now().Add(-48*time.Hour)))
	opts1 := RoundOptions{Repo: repo, FromSnapshot: snap1, NoNotify: true}
	// 轮1：选中，建 worktree
	if err := runRound(opts1); err != nil {
		t.Fatalf("轮1 失败: %v", err)
	}
	wt := filepath.Join(dir, "worktrees", "fix-"+issue[:8])
	// 提交修复到分支（新文件：不覆盖 RoomChatPage.kt——合并后簇定位仍按其帧行号找文件）
	rcCommit(t, wt, "android/app/src/main/kotlin/work/keepwriting/dshanywhere/RecurFix.kt", "// fixed\n",
		"fix: 修复 fix/diag-eeee4444", time.Now())
	// 回填 fix-attempt
	rcWriteFixAttempt(t, wt, issue)
	// 轮2：建议合并
	if err := runRound(opts1); err != nil {
		t.Fatalf("轮2 失败: %v", err)
	}
	fp, cs2 := rcLoadOnlyCluster(t, dir)
	if cs2.LastVerdict != "suggest-merge" {
		t.Fatalf("轮2 应 suggest-merge: %+v", cs2)
	}
	fixedAt, err := time.Parse(time.RFC3339, cs2.FixedAt)
	if err != nil {
		t.Fatalf("轮2 应写 FixedAt: %q", cs2.FixedAt)
	}
	created, err := time.Parse(time.RFC3339, mustBranchRecord(t, dir, branch).CreatedAt)
	if err != nil {
		t.Fatal(err)
	}
	// 合并 + 收尾删（merge commit 时间显式锚定 created+5min，保证晚于 CreatedAt）
	rcGitAt(t, repo, created.Add(5*time.Minute), "merge", "--no-ff", branch, "-m", "merge fix/diag-eeee4444（pca eeee4444）")
	rcGit(t, repo, "worktree", "remove", "--force", wt)
	rcGit(t, repo, "branch", "-D", branch)
	// snapshot2：真复发——新事件晚于 max(merged_at=created+5min, FixedAt=轮2 now)
	snap2 := rcSnapshotFile(t, "", rcSnapIssueOf(issue, "1.13.0", fixedAt.Add(2*time.Hour)))
	opts2 := RoundOptions{Repo: repo, FromSnapshot: snap2, NoNotify: true}
	// 轮3：对账自愈 + recurring（守卫放行）
	if err := runRound(opts2); err != nil {
		t.Fatalf("轮3 失败: %v", err)
	}
	_, cs3 := rcLoadOnlyCluster(t, dir)
	_ = fp
	if cs3.LastStatus != "recurring" {
		t.Fatalf("合并后真复发应 recurring: %+v", cs3)
	}
	if rec := mustBranchRecord(t, dir, branch); !rec.Approved || rec.MergedAt == "" {
		t.Fatalf("轮3 对账应自愈: %+v", rec)
	}
	if rep3 := rcReadReport(t, dir); rep3.Selected != nil && rep3.Selected.Issue == issue {
		t.Fatalf("轮3 簇已固定不得被选中（对账 pin 闸门）: %+v", rep3.Selected)
	}
	// 轮4：回池重选 → -b 新建路径重置旧记录。
	// 现实形态里重选发生在另一天（事件晚于 merged_at 至少隔天）；这里把 CreatedAt
	// 拨回昨天模拟跨日，否则同日幂等复用提前 return，-b 重置路径到不了
	stMid, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if ct, err := time.Parse(time.RFC3339, stMid.Branches[branch].CreatedAt); err == nil {
		stMid.Branches[branch].CreatedAt = ct.AddDate(0, 0, -1).Format(time.RFC3339)
	}
	if err := saveState(filepath.Join(dir, "state.json"), stMid); err != nil {
		t.Fatal(err)
	}
	if err := runRound(opts2); err != nil {
		t.Fatalf("轮4 失败: %v", err)
	}
	rec4 := mustBranchRecord(t, dir, branch)
	if rec4.Approved {
		t.Fatal("重置后 approved 应为 false（新生命周期）")
	}
	if rec4.MergedAt != "" || rec4.BranchTip != "" {
		t.Fatalf("重置应清空 merged_at 与 branch_tip: %+v", rec4)
	}
	if rec4.BaseCommit == "" {
		t.Fatal("重置应写新 base_commit")
	}
	if want := strings.TrimSpace(rcGit(t, repo, "rev-parse", "dev")); rec4.BaseCommit != want {
		t.Fatalf("base_commit 应为当前 dev HEAD %s，实际 %s", want, rec4.BaseCommit)
	}
	rep4 := rcReadReport(t, dir)
	if rep4.Selected == nil || rep4.Selected.Issue != issue {
		t.Fatalf("复发簇应回池被重选: %+v", rep4.Selected)
	}
	for i := range rep4.Entries {
		if rep4.Entries[i].Fingerprint == fp {
			if rep4.Entries[i].RoundStatus == "fixed-observing" {
				t.Fatalf("重置后不得再按旧 merged_at 推导 fixed-observing: %+v", rep4.Entries[i])
			}
		}
	}
}
