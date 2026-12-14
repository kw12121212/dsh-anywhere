package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// reconcile_test.go — 状态对账失败回归族（diagfix-state-reconcile t1 先行）。
// 覆盖验收 1-6 与预审 M1/M2/M3/S1-S4 及第三轮改 3/4/7、末轮改、终审阻塞 1/2/3；
// 每个用例标注锁定的变异（t7 演练据此对照）。

// rcT0 是单测夹具的固定时间基点：git 提交 committer 时间与 rec.CreatedAt 都锚定它，
// 使「提交时间晚于/早于 CreatedAt」可精确构造（init 提交也锚定，防真实当前时间干扰）。
var rcT0 = time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)

// rcGit 跑 git 命令（测试夹具），失败 t.Fatal，返回 stdout。
func rcGit(t *testing.T, repo string, args ...string) string {
	t.Helper()
	out, err := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// rcGitAt 跑 git 命令并把 committer/author 时间锚到 when（merge commit 等需要控制时间的命令）。
func rcGitAt(t *testing.T, repo string, when time.Time, args ...string) string {
	t.Helper()
	c := exec.Command("git", append([]string{"-C", repo}, args...)...)
	env := append(os.Environ(),
		"GIT_COMMITTER_DATE="+when.UTC().Format("2006-01-02T15:04:05Z"),
		"GIT_AUTHOR_DATE="+when.UTC().Format("2006-01-02T15:04:05Z"))
	c.Env = env
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v（committer %s）: %v\n%s", args, when, err, out)
	}
	return strings.TrimSpace(string(out))
}

// rcCommit 在 repo 写文件并提交（committer/author 时间=when），返回提交 sha。
func rcCommit(t *testing.T, repo, relPath, content, msg string, when time.Time) string {
	t.Helper()
	full := filepath.Join(repo, relPath)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	rcGit(t, repo, "add", relPath)
	rcGitAt(t, repo, when, "commit", "-m", msg)
	return rcGit(t, repo, "rev-parse", "HEAD")
}

// rcIssue 用 8 位短号造 16 位 issue id（issueIDRe 要求 ≥8 位字母数字）。
func rcIssue(short string) string {
	return short + "0000dead"
}

// rcMkRepo 建基础仓：dev 分支 + package.json（1.13.0）+ src/RoomChatPage.kt，
// init 提交 committer 时间锚 rcT0（区别于 makeTempRepo：时间可控是三级解析的前提）。
func rcMkRepo(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	repo := filepath.Join(base, "repo")
	if err := os.MkdirAll(filepath.Join(repo, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, cmd := range [][]string{
		{"init", "-b", "dev"},
		{"config", "user.email", "diagfix@test"},
		{"config", "user.name", "diagfix test"},
	} {
		if out, err := exec.Command("git", append([]string{"-C", repo}, cmd...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", cmd, err, out)
		}
	}
	rcCommit(t, repo, "package.json", `{"version":"1.13.0"}`, "init", rcT0)
	rcCommit(t, repo, "src/RoomChatPage.kt", strings.Repeat("// line\n", 150), "android sources", rcT0)
	return repo
}

// rcCluster 造含单 issue 的簇（matchClusterBranch 与簇固定的输入）。
func rcCluster(fp, issue string) *Cluster {
	return &Cluster{
		Fingerprint: fp,
		Issues:      []*ClusterIssue{{Issue: Issue{ID: issue}}},
		RepresentID: issue,
	}
}

// rcStack 是夹具崩溃堆栈（归一化指纹 = IndexOutOfBoundsException|…RoomChatPageKt#RoomChatPage）。
const rcStack = "java.lang.IndexOutOfBoundsException: index 1, size 1\n\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$9$1.invokeSuspend(RoomChatPage.kt:140)"

// rcSnapshotFile 写 diagserve 离线夹具 JSON；同 message+stack 的多个 entry 聚簇时自然并簇。
// path 为空时写 t.TempDir()。返回夹具路径。
func rcSnapshotFile(t *testing.T, path string, entries ...rcSnapIssue) string {
	t.Helper()
	snap := Snapshot{CapturedAt: time.Now().UTC().Format(time.RFC3339), List: ListResult{}, Shows: map[string]ShowResult{}}
	for _, e := range entries {
		occ := e.Occurred.Format(time.RFC3339)
		iss := Issue{
			ID: e.ID, Platform: "dsh_android", Kind: "crash", Title: "t", Status: "open",
			EventCount: 1, FirstSeenAt: occ, LastSeenAt: occ, LastAppVersion: e.Version,
		}
		snap.List.Issues = append(snap.List.Issues, iss)
		snap.Shows[e.ID] = ShowResult{Issue: iss, Events: []Event{{
			ID: "e1-" + e.ID[:4], Platform: "dsh_android", Kind: "crash",
			OccurredAt: occ, AppVersionName: e.Version, AppVersionCode: 11300,
			Message: e.Message, StackTrace: e.Stack,
		}}}
	}
	b, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	if path == "" {
		path = filepath.Join(t.TempDir(), "snap.json")
	}
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

// rcSnapIssue 是夹具里的单 issue 描述。
type rcSnapIssue struct {
	ID       string
	Version  string
	Occurred time.Time
	Message  string
	Stack    string
}

func rcSnapIssueOf(id, version string, occurred time.Time) rcSnapIssue {
	return rcSnapIssue{ID: id, Version: version, Occurred: occurred,
		Message: "java.lang.IndexOutOfBoundsException: index 1, size 1", Stack: rcStack}
}

// --- 用例 1（锁变异五之外的③级主路径）：分支已删+branch_tip 空+dev 有含
// 「pca <短号>」提交且提交时间（%ct）晚于 CreatedAt → approved=true、写 merged_at、恰 1 条动作。
func TestReconcileDeletedMergedBranchHeals(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("abcd1234")
	branch := "fix/diag-abcd1234"
	sha := rcCommit(t, repo, "src/Hotfix.kt", "// fix\n", "fix: RoomChatPage 崩溃（pca abcd1234）", rcT0.Add(time.Hour))
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue}
	c := rcCluster("fp1", issue)
	actions, _ := reconcileState(repo, st, []*Cluster{c}, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if !rec.Approved {
		t.Fatal("对账应置 approved=true")
	}
	if rec.MergedAt == "" {
		t.Fatal("对账应写 merged_at")
	}
	if mt, err := time.Parse(time.RFC3339, rec.MergedAt); err != nil || !mt.Equal(rcT0.Add(time.Hour)) {
		t.Fatalf("merged_at 应为提交时间 %s，实际 %q（err=%v）", rcT0.Add(time.Hour), rec.MergedAt, err)
	}
	if len(actions) != 1 {
		t.Fatalf("应恰 1 条动作，实际 %d: %+v", len(actions), actions)
	}
	if actions[0].Branch != branch || actions[0].Level != "log" || !actions[0].Approved || actions[0].Commit != sha {
		t.Fatalf("动作内容不符: %+v（期望 branch=%s level=log commit=%s）", actions[0], branch, sha)
	}
	if cs := st.Clusters["fp1"]; cs == nil || cs.LastStatus != "fixed-observing" {
		t.Fatalf("簇应对账固定 fixed-observing，实际 %+v", st.Clusters["fp1"])
	}
}

// --- 用例 2：合了没删（refs 在、末端 ≠ base_commit 且是 dev 祖先）→ 判已合入（②级）。
func TestReconcileMergedBranchRefExists(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("bbbb2222")
	branch := "fix/diag-bbbb2222"
	base := rcGit(t, repo, "rev-parse", "dev")
	rcGit(t, repo, "branch", branch)
	rcGit(t, repo, "checkout", branch)
	rcCommit(t, repo, "src/RefFix.kt", "// fix\n", "fix: 修复（fix/diag-bbbb2222）", rcT0.Add(time.Hour))
	rcGit(t, repo, "checkout", "dev")
	rcGitAt(t, repo, rcT0.Add(time.Hour), "merge", "--ff-only", branch)
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue, BaseCommit: base}
	actions, _ := reconcileState(repo, st, nil, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if !rec.Approved || rec.MergedAt == "" {
		t.Fatalf("合了没删应判已合入: approved=%v merged_at=%q", rec.Approved, rec.MergedAt)
	}
	if len(actions) != 1 || actions[0].Level != "ref" {
		t.Fatalf("应 1 条 ref 级动作，实际 %+v", actions)
	}
}

// --- 用例 3：删了没合（branch_tip 指向未合入提交且 dev 无相关消息）→ 状态零变化、零动作。
func TestReconcileDeletedNotMergedNoFalsePositive(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("cccc3333")
	branch := "fix/diag-cccc3333"
	rcGit(t, repo, "checkout", "-b", branch)
	tip := rcCommit(t, repo, "src/Wip.kt", "// wip\n", "wip: 未完成", rcT0.Add(time.Hour))
	rcGit(t, repo, "checkout", "dev")
	rcGit(t, repo, "branch", "-D", branch) // 删分支（未合并）
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue, BranchTip: tip}
	actions, abandoned := reconcileState(repo, st, nil, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if rec.Approved || rec.MergedAt != "" {
		t.Fatalf("删了没合不得误判: approved=%v merged_at=%q", rec.Approved, rec.MergedAt)
	}
	if len(actions) != 0 {
		t.Fatalf("应零动作，实际 %+v", actions)
	}
	found := false
	for _, b := range abandoned {
		if b == branch {
			found = true
		}
	}
	if !found {
		t.Fatalf("refs 不在且未判出已合入，应进已放弃集合: %v", abandoned)
	}
}

// --- 用例 4（锁变异八的字节一致面）：同一仓同一 state 连跑两次：第二次零动作且
// state 序列化字节一致（新字段零值不落盘）。
func TestReconcileIdempotent(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("dddd4444")
	branch := "fix/diag-dddd4444"
	rcCommit(t, repo, "src/Once.kt", "// fix\n", "fix: 一次修复（pca dddd4444）", rcT0.Add(time.Hour))
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue}
	c := rcCluster("fp1", issue)
	actions1, _ := reconcileState(repo, st, []*Cluster{c}, rcT0.Add(2*time.Hour))
	if len(actions1) != 1 {
		t.Fatalf("第一次应 1 条动作，实际 %d", len(actions1))
	}
	b1, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	actions2, _ := reconcileState(repo, st, []*Cluster{c}, rcT0.Add(2*time.Hour))
	if len(actions2) != 0 {
		t.Fatalf("第二次应零动作（幂等），实际 %+v", actions2)
	}
	b2, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if string(b1) != string(b2) {
		t.Fatalf("连跑两次 state 序列化字节应一致:\n第一次:\n%s\n第二次:\n%s", b1, b2)
	}
}

// --- 用例 5：无 base_commit/branch_tip/merged_at 字段的老 state JSON 可加载、
// 对账后仅新增有值字段、其余原样（omitempty：零值字段不出现在序列化输出）。
func TestReconcileLegacyStateCompat(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("eeee5555")
	branch := "fix/diag-eeee5555"
	rcCommit(t, repo, "src/Legacy.kt", "// fix\n", "fix: 旧修复（pca eeee5555）", rcT0.Add(time.Hour))
	dir := stateDir(repo)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	legacy := `{"branches":{"` + branch + `":{"created_at":"` + rcT0.Format(time.RFC3339) + `","issue":"` + issue + `","approved":false}}}`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	st, err := loadState(path)
	if err != nil {
		t.Fatalf("老 state 应可加载: %v", err)
	}
	actions, _ := reconcileState(repo, st, nil, rcT0.Add(2*time.Hour))
	if len(actions) != 1 {
		t.Fatalf("老 state 对账应产出 1 条动作，实际 %d", len(actions))
	}
	out, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	if !strings.Contains(s, `"merged_at"`) {
		t.Fatal("对账后应新增有值 merged_at 键")
	}
	if strings.Contains(s, "base_commit") || strings.Contains(s, "branch_tip") {
		t.Fatalf("零值新字段不得出现在序列化输出（omitempty 破坏）:\n%s", s)
	}
	if !strings.Contains(s, `"issue": "`+issue+`"`) {
		t.Fatalf("既有字段应原样保留:\n%s", s)
	}
}

// --- 用例 9（锁变异三）：分支存在且无新提交——tip == base_commit → 不判已合入、
// 零动作、approved 仍 false。
func TestReconcileFreshBranchNotMerged(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("ffff6666")
	branch := "fix/diag-ffff6666"
	base := rcGit(t, repo, "rev-parse", "dev")
	rcGit(t, repo, "branch", branch) // 刚建：tip == base_commit
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Add(30 * time.Minute).Format(time.RFC3339), Issue: issue, BaseCommit: base}
	actions, abandoned := reconcileState(repo, st, nil, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if rec.Approved || rec.MergedAt != "" {
		t.Fatalf("刚建未提交分支不得判已合入（M1 误判形态）: approved=%v merged_at=%q", rec.Approved, rec.MergedAt)
	}
	if len(actions) != 0 {
		t.Fatalf("应零动作，实际 %+v", actions)
	}
	for _, b := range abandoned {
		if b == branch {
			t.Fatalf("refs 在的分支不得进已放弃集合: %v", abandoned)
		}
	}
}

// --- 用例 10（锁变异五）：建分支之前的提交提到该短号 → 提交时间早于 CreatedAt，不判已合入。
func TestReconcilePreCreationCommitIgnored(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("gggg7777")
	branch := "fix/diag-gggg7777"
	// dev 上先有提及提交（rcT0+30m），rec.CreatedAt=rcT0+1h 晚于它
	rcCommit(t, repo, "src/Early.kt", "// x\n", "fix: 提及（pca gggg7777）", rcT0.Add(30*time.Minute))
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Add(time.Hour).Format(time.RFC3339), Issue: issue}
	actions, _ := reconcileState(repo, st, nil, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if rec.Approved || rec.MergedAt != "" || len(actions) != 0 {
		t.Fatalf("建分支前的提及提交不得命中（M3-a）: approved=%v merged_at=%q actions=%+v", rec.Approved, rec.MergedAt, actions)
	}
}

// --- 用例 11（锁变异六）：无关提交只含裸短号（无 pca/fix/diag- 前缀）→ 不判已合入；
// 含「pca <短号>」但只改 .strict-spec-driven/、tools/、docs/*.md 的提交不得命中
// （归档提交同构造型须被正向 app 路径要求挡住；终审阻塞 1-④）。
func TestReconcileBareShortIdIgnored(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("hhhh8888")
	branch := "fix/diag-hhhh8888"
	// a 裸短号（触 app 路径但消息无模式前缀；提交时间 rcT0+90m 必须晚于下方
	// CreatedAt=rcT0+1h——否则被③级时间下界挡掉、走不到裸短号过滤，变异六会被
	// 打废成假绿，副脑复审缺陷 1）
	rcCommit(t, repo, "src/Bare.kt", "// x\n", "fix: unrelated hhhh8888 reference", rcT0.Add(90*time.Minute))
	// b 归档形态：消息含 pca 前缀但只改 .strict-spec-driven/
	rcCommit(t, repo, ".strict-spec-driven/changes/archive/x/proposal.yaml", "schema: x\n", "fix: 归档 change（pca hhhh8888）", rcT0.Add(2*time.Hour))
	// c docs-only：消息含 fix/diag- 前缀但只改 docs/*.md
	rcCommit(t, repo, "docs/note.md", "note\n", "docs: 修复说明（fix/diag-hhhh8888）", rcT0.Add(3*time.Hour))
	// d tools-only：消息含 pca 前缀但只改 tools/
	rcCommit(t, repo, "tools/diagfix/note.txt", "x\n", "chore: 工具备注（pca hhhh8888）", rcT0.Add(4*time.Hour))
	// e 标准 git revert 形态（副脑评审阻塞 1 负例，真造提交不许只造字符串）：
	// 先造含短号的 fix 提交（提交时间 rcT0+30m 早于 CreatedAt，被③级时间下界挡住），
	// 再 git revert --no-edit（提交时间 rcT0+2h 晚于 CreatedAt、触及 app 路径、
	// 主题 `Revert "fix: 误修复（pca hhhh8888）"`——Revert 后是空格与引号无冒号），
	// 该回滚提交不得命中
	fixSha := rcCommit(t, repo, "src/RevertFix.kt", "// fix\n", "fix: 误修复（pca hhhh8888）", rcT0.Add(30*time.Minute))
	rcGitAt(t, repo, rcT0.Add(2*time.Hour), "revert", "--no-edit", fixSha)
	subject := rcGit(t, repo, "log", "-1", "--format=%s")
	if !strings.HasPrefix(subject, `Revert "`) {
		t.Fatalf("夹具应产生标准 git revert 主题（Revert 后空格+引号无冒号），实际 %q", subject)
	}
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Add(time.Hour).Format(time.RFC3339), Issue: issue}
	actions, _ := reconcileState(repo, st, nil, rcT0.Add(5*time.Hour))
	rec := st.Branches[branch]
	if rec.Approved || rec.MergedAt != "" || len(actions) != 0 {
		t.Fatalf("裸短号与文档/归档/工具目录提交不得命中（M3-b+终审阻塞 1-④）: approved=%v merged_at=%q actions=%+v", rec.Approved, rec.MergedAt, actions)
	}
}

// --- 用例 13（预审 S1）：approved=true 且缺 merged_at 的记录 → 对账补 merged_at、
// 对应簇获固定推导；不重复置位。
func TestReconcileApprovedWithoutMergedAt(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("iiii9999")
	branch := "fix/diag-iiii9999"
	rcCommit(t, repo, "src/Approved.kt", "// fix\n", "fix: 已批修复（pca iiii9999）", rcT0.Add(time.Hour))
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue, Approved: true}
	c := rcCluster("fp1", issue)
	actions, _ := reconcileState(repo, st, []*Cluster{c}, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if !rec.Approved {
		t.Fatal("approved 应保持 true")
	}
	if rec.MergedAt == "" {
		t.Fatal("应补记 merged_at")
	}
	if len(actions) != 1 {
		t.Fatalf("应 1 条动作，实际 %+v", actions)
	}
	if actions[0].Approved {
		t.Fatal("已 approved 的记录不得重复置位")
	}
	if cs := st.Clusters["fp1"]; cs == nil || cs.LastStatus != "fixed-observing" {
		t.Fatalf("簇应获固定推导，实际 %+v", st.Clusters["fp1"])
	}
}

// --- 用例 15（预审 S4-a）：reconcile 子命令默认只读，跑后 state 文件字节不变。
func TestReconcileSubcommandReadonly(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("jjjjaaaa")
	branch := "fix/diag-jjjjaaaa"
	rcCommit(t, repo, "src/RO.kt", "// fix\n", "fix: 只读对账（pca jjjjaaaa）", rcT0.Add(time.Hour))
	dir := stateDir(repo)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue}
	if err := saveState(path, st); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	out, code := runMainInSubprocess(t, []string{"reconcile", "--repo", repo})
	if code != 0 {
		t.Fatalf("reconcile 只读应退出 0，实际 %d；输出:\n%s", code, out)
	}
	if !strings.Contains(out, branch) {
		t.Fatalf("只读输出应包含将对账的分支 %s:\n%s", branch, out)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Fatalf("只读模式 state 字节必须不变:\n前:\n%s\n后:\n%s", before, after)
	}
}

// --- 用例 16（预审 S4-b）：--write 持 round.lock 应用并落盘。
func TestReconcileSubcommandWrite(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("kkkkbbbb")
	branch := "fix/diag-kkkkbbbb"
	rcCommit(t, repo, "src/W.kt", "// fix\n", "fix: 写入对账（pca kkkkbbbb）", rcT0.Add(time.Hour))
	dir := stateDir(repo)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue}
	if err := saveState(path, st); err != nil {
		t.Fatal(err)
	}
	out, code := runMainInSubprocess(t, []string{"reconcile", "--repo", repo, "--write"})
	if code != 0 {
		t.Fatalf("reconcile --write 应退出 0，实际 %d；输出:\n%s", code, out)
	}
	st2, err := loadState(path)
	if err != nil {
		t.Fatal(err)
	}
	rec := st2.Branches[branch]
	if rec == nil || !rec.Approved || rec.MergedAt == "" {
		t.Fatalf("--write 应把对账结果落盘: %+v", rec)
	}
	// 并发 TOCTOU 锁（副脑评审阻塞 2）：外部先持有 round.lock 时 --write 必须失败
	// 退出且不读不写 state（不许锁前读旧 state 再覆写 round 的并发落盘）
	lockF, err := os.OpenFile(filepath.Join(dir, "round.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if err := lockFile(lockF); err != nil {
		t.Fatal(err)
	}
	beforeLocked, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	outLocked, codeLocked := runMainInSubprocess(t, []string{"reconcile", "--repo", repo, "--write"})
	unlockFile(lockF)
	lockF.Close()
	if codeLocked == 0 {
		t.Fatalf("外部持锁时 --write 应失败退出（非 0），实际 %d；输出:\n%s", codeLocked, outLocked)
	}
	afterLocked, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(beforeLocked) != string(afterLocked) {
		t.Fatal("持锁拒绝时 state 字节不得变化")
	}
	// 断言①（副脑复审缺陷 2）：拒绝输出必须含 round.lock 且不得含「reconcile：」
	// 前缀——若锁被挪到 reconcileState 之后，会先打印「reconcile：无需对账…」再报
	// 锁错，此断言即可拦死；含「锁在 loadState 之后 reconcileState 之前」的同型变异
	if !strings.Contains(outLocked, "round.lock") {
		t.Fatalf("持锁拒绝输出应含 round.lock（锁必须在读 state 之前）:\n%s", outLocked)
	}
	if strings.Contains(outLocked, "reconcile：") {
		t.Fatalf("持锁拒绝时不得出现对账输出（reconcile： 前缀）——锁必须在 reconcileState 之前:\n%s", outLocked)
	}
	// 释放锁后 --write 应恢复成功（锁真正生效而非恒拒绝；须在非法 JSON 形态前跑，
	// 此时 state 仍有效）
	outRetry, codeRetry := runMainInSubprocess(t, []string{"reconcile", "--repo", repo, "--write"})
	if codeRetry != 0 {
		t.Fatalf("释放锁后 --write 应成功，实际 %d；输出:\n%s", codeRetry, outRetry)
	}
	// 断言②（更强形态）：持锁期间把 state.json 写成非法 JSON 再调 --write——正确实现
	// 先撞锁（报 round.lock）；若锁被挪到 loadState 之后，会先报「state.json 非法」，
	// 该形态也能一并拦死。t.Cleanup 保证断言失败也恢复原文件
	good, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.WriteFile(path, good, 0o600) })
	if err := os.WriteFile(path, []byte("{broken json"), 0o600); err != nil {
		t.Fatal(err)
	}
	lockF2, err := os.OpenFile(filepath.Join(dir, "round.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if err := lockFile(lockF2); err != nil {
		t.Fatal(err)
	}
	outBroken, codeBroken := runMainInSubprocess(t, []string{"reconcile", "--repo", repo, "--write"})
	unlockFile(lockF2)
	lockF2.Close()
	if codeBroken == 0 {
		t.Fatalf("持锁+非法 state 时 --write 应失败退出，实际 %d；输出:\n%s", codeBroken, outBroken)
	}
	if !strings.Contains(outBroken, "round.lock") {
		t.Fatalf("持锁时应报锁错而非读 state（锁必须在 loadState 之前）:\n%s", outBroken)
	}
	if strings.Contains(outBroken, "非法") {
		t.Fatalf("持锁时不得先 loadState（应报锁错而非 state.json 非法）:\n%s", outBroken)
	}
}

// --- 用例 17（预审 S4-c）：reconcile -h 退出 0、state 不动、无文件副作用。
func TestReconcileHelpZeroSideEffect(t *testing.T) {
	repo := rcMkRepo(t)
	dir := stateDir(repo)
	path := filepath.Join(dir, "state.json")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"branches":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(path)
	out, code := runMainInSubprocess(t, []string{"reconcile", "-h", "--repo", repo})
	if code != 0 {
		t.Fatalf("reconcile -h 应退出 0，实际 %d；输出:\n%s", code, out)
	}
	if !strings.Contains(out, "reconcile") {
		t.Fatalf("-h 应打印 reconcile 用法:\n%s", out)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("-h 不得动 state 文件: %v", err)
	}
	if string(before) != string(after) {
		t.Fatal("reconcile -h 不得改 state 文件内容")
	}
	// state 不存在的仓：-h 也不得创建状态目录
	repo2 := rcMkRepo(t)
	if _, code2 := runMainInSubprocess(t, []string{"reconcile", "-h", "--repo", repo2}); code2 != 0 {
		t.Fatalf("reconcile -h（无 state）应退出 0，实际 %d", code2)
	}
	if _, err := os.Stat(stateDir(repo2)); !os.IsNotExist(err) {
		t.Fatal("reconcile -h 不得创建状态目录")
	}
}

// --- 用例 20（第三轮改 7，锁变异七）：旧记录无 base_commit + 刚建分支
// （tip==dev HEAD、其提交时间早于 CreatedAt）→ 不判已合入、零动作。
func TestReconcileLegacyRecordFreshBranchNotMerged(t *testing.T) {
	repo := rcMkRepo(t)
	issue := rcIssue("llllcccc")
	branch := "fix/diag-llllcccc"
	rcGit(t, repo, "branch", branch) // tip = dev HEAD（init 提交，committer rcT0）
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Add(time.Hour).Format(time.RFC3339), Issue: issue}
	actions, _ := reconcileState(repo, st, nil, rcT0.Add(2*time.Hour))
	rec := st.Branches[branch]
	if rec.Approved || rec.MergedAt != "" || len(actions) != 0 {
		t.Fatalf("旧记录无 base_commit 的刚建分支不得判已合入: approved=%v merged_at=%q actions=%+v", rec.Approved, rec.MergedAt, actions)
	}
}

// --- 用例 21（终审阻塞 1-②，锁变异九）：--no-ff 合并提交消息含「fix/diag-<短号>」
// 且 -m --first-parent 文件清单含 app 目录 → ③级命中；实现漏 -m --first-parent 时
// merge commit 列不出文件、本用例必须红。同消息但文件只碰 docs/ → 不命中。
func TestReconcileMergeCommitPathFilter(t *testing.T) {
	// a 正例：merge commit 触 src/
	repo := rcMkRepo(t)
	issue := rcIssue("mmmmyyyy")
	branch := "fix/diag-mmmmyyyy"
	rcGit(t, repo, "checkout", "-b", branch)
	rcCommit(t, repo, "src/MergeFix.kt", "// fix\n", "fix: 合并修复", rcT0.Add(time.Hour))
	rcGit(t, repo, "checkout", "dev")
	rcGitAt(t, repo, rcT0.Add(2*time.Hour), "merge", "--no-ff", branch, "-m", "merge fix/diag-mmmmyyyy")
	rcGit(t, repo, "branch", "-D", branch) // 合并收尾删分支：②级失效，走③级
	st := newState()
	st.Branches[branch] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue}
	actions, _ := reconcileState(repo, st, nil, rcT0.Add(3*time.Hour))
	rec := st.Branches[branch]
	if !rec.Approved || rec.MergedAt == "" {
		t.Fatalf("--no-ff 合并提交（触 app 目录）应被③级命中: approved=%v merged_at=%q actions=%+v", rec.Approved, rec.MergedAt, actions)
	}
	if len(actions) != 1 || actions[0].Level != "log" {
		t.Fatalf("应 1 条 log 级动作，实际 %+v", actions)
	}
	// b 负例：同消息但只碰 docs/
	repo2 := rcMkRepo(t)
	issue2 := rcIssue("nnnnzzzz")
	branch2 := "fix/diag-nnnnzzzz"
	rcGit(t, repo2, "checkout", "-b", branch2)
	rcCommit(t, repo2, "docs/merge-note.md", "note\n", "docs: 合并说明", rcT0.Add(time.Hour))
	rcGit(t, repo2, "checkout", "dev")
	rcGitAt(t, repo2, rcT0.Add(2*time.Hour), "merge", "--no-ff", branch2, "-m", "merge fix/diag-nnnnzzzz")
	rcGit(t, repo2, "branch", "-D", branch2)
	st2 := newState()
	st2.Branches[branch2] = &BranchRecord{CreatedAt: rcT0.Format(time.RFC3339), Issue: issue2}
	actions2, _ := reconcileState(repo2, st2, nil, rcT0.Add(3*time.Hour))
	rec2 := st2.Branches[branch2]
	if rec2.Approved || rec2.MergedAt != "" || len(actions2) != 0 {
		t.Fatalf("docs-only 的合并提交不得命中（正向 app 路径要求）: approved=%v merged_at=%q actions=%+v", rec2.Approved, rec2.MergedAt, actions2)
	}
}
