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

// diagserveStub 写输出夹具数据的 diagserve 桩二进制。
func diagserveStub(t *testing.T) string {
	t.Helper()
	b, _ := os.ReadFile(testSnapshot)
	var snap Snapshot
	json.Unmarshal(b, &snap)
	listJSON, _ := json.Marshal(snap.List)
	dir := t.TempDir()
	script := "#!/bin/sh\n"
	script += fmt.Sprintf("if [ \"$1\" = \"list\" ]; then printf '%%s' '%s'; exit 0; fi\n", escapeShell(string(listJSON)))
	for id, sh := range snap.Shows {
		j, _ := json.Marshal(sh)
		script += fmt.Sprintf("if [ \"$1\" = \"show\" ] && [ \"$2\" = \"%s\" ]; then printf '%%s' '%s'; exit 0; fi\n", id, escapeShell(string(j)))
	}
	script += "echo 'unexpected args' >&2; exit 1\n"
	stub := filepath.Join(dir, "diagserve-stub")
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

// TestRoundCooldownNotAttempted 修复 #2 回归锁：定位失败簇记 not-attempted 且
// 不被 suggest-observe 覆写——冷却期内重跑不再选中；全部冷却后恰选 0。
func TestRoundCooldownNotAttempted(t *testing.T) {
	repo := noKtRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	pca := diagserveStub(t)
	notifyStubHome(t, "")
	today := time.Now().Format("2006-01-02")

	// 第一轮：Room 簇（当前版本事件最多）被选中但定位失败 → not-attempted，不建分支
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("第一轮失败: %v", err)
	}
	st, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	var roomFp string
	for fp := range st.Clusters {
		if strings.Contains(fp, "RoomChatPageKt") {
			roomFp = fp
		}
	}
	if roomFp == "" {
		t.Fatal("state 应含 RoomChat 簇")
	}
	cs := st.Clusters[roomFp]
	if cs.LastVerdict != "not-attempted" {
		t.Fatalf("定位失败簇应记 not-attempted，实际 %q（若为 suggest-observe 即覆写回归）", cs.LastVerdict)
	}
	// 未建分支
	out, _ := runGit(repo, "branch", "--list", "fix/diag-*")
	if strings.TrimSpace(out) != "" {
		t.Errorf("定位失败不得建分支: %q", out)
	}
	// 第二轮：Room 冷却中 → 流转到 Bot 簇（代表 issue 是最新事件所在 276b4910）
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("第二轮失败: %v", err)
	}
	sel2 := selectedIssueOf(t, dir, today)
	if !strings.HasPrefix(sel2, "276b4910") {
		t.Fatalf("第二轮应流转到 Bot 簇（代表 276b4910），实际 %q", sel2)
	}
	// 第三轮：两簇都在冷却 → 恰选 0
	if err := runRound(RoundOptions{Repo: repo, DiagserveBin: pca}); err != nil {
		t.Fatalf("第三轮失败: %v", err)
	}
	sel3 := selectedIssueOf(t, dir, today)
	if sel3 != "" {
		t.Fatalf("全部冷却后应选 0，实际 %q", sel3)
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
	os.MkdirAll(filepath.Join(home, ".local", "bin"), 0o755)
	os.WriteFile(filepath.Join(home, ".local", "bin", "notify-feishu"),
		[]byte("#!/bin/sh\necho 'notify-feishu: 未设置环境变量 [secret]' >&2\nexit 2\n"), 0o755)
	t.Setenv("HOME", home)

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
	// 预置一条 5 天前的未批准分支登记与真实 git 分支
	staleBranch := "fix/diag-99999999"
	if _, err := runGit(repo, "branch", staleBranch, "dev"); err != nil {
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
