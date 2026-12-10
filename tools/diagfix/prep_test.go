package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// makeTempRepo 建临时 git 仓库夹具：dev 分支、package.json、src/RoomChatPage.kt。
func makeTempRepo(t *testing.T) string {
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
		c := exec.Command("git", append([]string{"-C", repo}, cmd...)...)
		if err := c.Run(); err != nil {
			t.Fatalf("git %v: %v", cmd, err)
		}
	}
	os.WriteFile(filepath.Join(repo, "package.json"), []byte(`{"version":"1.13.0"}`), 0o644)
	kt := make([]string, 150)
	for i := range kt {
		kt[i] = fmt.Sprintf("// line %d", i+1)
	}
	os.WriteFile(filepath.Join(repo, "src", "RoomChatPage.kt"), []byte(strings.Join(kt, "\n")+"\n"), 0o644)
	c := exec.Command("git", "-C", repo, "add", "package.json", "src/RoomChatPage.kt")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	c = exec.Command("git", "-C", repo, "commit", "-m", "init")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	return repo
}

// TestPrepLocate 源码定位前置校验：仓库文件帧定位成功、LazyDsl 外部帧跳过、行号越界跳过。
func TestPrepLocate(t *testing.T) {
	repo := makeTempRepo(t)
	stack := strings.Join([]string{
		"java.lang.IndexOutOfBoundsException: index: 1, size: 0",
		"\tat androidx.compose.foundation.lazy.LazyLayoutKt.measure(LazyLayout.kt:141)",
		"\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$lambda$98$$inlined$items$default$3.invoke(LazyDsl.kt:177)",
		"\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$9$1.invokeSuspend(RoomChatPage.kt:140)",
	}, "\n")
	locs := locateFrames(repo, stack)
	if len(locs) != 1 {
		t.Fatalf("应恰好 1 条定位（LazyDsl 与 androidx 帧跳过），实际 %d: %+v", len(locs), locs)
	}
	l := locs[0]
	// 仓库内相对路径由 filepath 拼出，Windows 上是反斜杠；比较前统一成正斜杠。
	if filepath.ToSlash(l.File) != "src/RoomChatPage.kt" || l.Line != 140 {
		t.Errorf("定位应为 src/RoomChatPage.kt:140，实际 %+v", l)
	}
	if l.Frame != "work.keepwriting.dshanywhere.RoomChatPageKt#RoomChatPage" {
		t.Errorf("归一化帧错误: %q", l.Frame)
	}
	// 行号越界：跳过
	stack2 := "\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$9$1.invokeSuspend(RoomChatPage.kt:9999)"
	if locs := locateFrames(repo, stack2); len(locs) != 0 {
		t.Errorf("行号 9999 越界应跳过，实际 %+v", locs)
	}
	// 非 Kt 类文件也支持（java/ts）
	os.WriteFile(filepath.Join(repo, "src", "ApiClient.java"), []byte("// x\n"), 0o644)
	stack3 := "\tat work.keepwriting.core.ApiClient.enc(ApiClient.java:1)"
	if locs := locateFrames(repo, stack3); len(locs) != 1 || filepath.ToSlash(locs[0].File) != "src/ApiClient.java" {
		t.Errorf("非 Kt 类应同样定位，实际 %+v", locs)
	}
	// 全部为外部帧 → 空（簇记 not-attempted）
	if locs := locateFrames(repo, "\tat work.keepwriting.dshanywhere.X$Y.invoke(LazyDsl.kt:1)"); len(locs) != 0 {
		t.Errorf("全外部帧应无定位，实际 %+v", locs)
	}
}

// TestPrepGuards 前置守卫：脏仓拒绝、活跃 change 超标拒绝、正常放行。
func TestPrepGuards(t *testing.T) {
	repo := makeTempRepo(t)
	if err := guardRepoClean(repo); err != nil {
		t.Fatalf("干净仓应放行: %v", err)
	}
	os.WriteFile(filepath.Join(repo, "dirty.txt"), []byte("x"), 0o644)
	if err := guardRepoClean(repo); err == nil {
		t.Error("脏仓应拒绝")
	}
	os.Remove(filepath.Join(repo, "dirty.txt"))

	// 无 strict 目录：放行
	if err := guardActiveChanges(repo); err != nil {
		t.Fatalf("无 strict 目录应放行: %v", err)
	}
	// 2 个活跃 change、1 个在实施：放行
	changes := filepath.Join(repo, ".strict-spec-driven", "changes")
	mk := func(name, tasks string) {
		os.MkdirAll(filepath.Join(changes, name), 0o755)
		os.WriteFile(filepath.Join(changes, name, "tasks.yaml"), []byte(tasks), 0o644)
	}
	mk("a", "sections:\n  t1:\n    status: complete\n  t2:\n    status: pending\n")
	mk("b", "sections:\n  t1:\n    status: pending\n")
	if err := guardActiveChanges(repo); err != nil {
		t.Errorf("2 活跃 1 在实施应放行，实际: %v", err)
	}
	// 3 个活跃：拒绝
	mk("c", "sections:\n  t1:\n    status: pending\n")
	if err := guardActiveChanges(repo); err == nil {
		t.Error("3 个活跃 change 应拒绝")
	}
	// 2 个在实施：拒绝
	os.RemoveAll(filepath.Join(changes, "c"))
	os.WriteFile(filepath.Join(changes, "b", "tasks.yaml"), []byte("sections:\n  t1:\n    status: complete\n  t2:\n    status: pending\n"), 0o644)
	if err := guardActiveChanges(repo); err == nil {
		t.Error("2 个在实施应拒绝（同时仅 1 个在实施）")
	}
	// archive 目录不计入
	os.MkdirAll(filepath.Join(changes, "archive", "old"), 0o755)
	os.WriteFile(filepath.Join(changes, "archive", "old", "tasks.yaml"), []byte("sections:\n  t1:\n    status: complete\n  t2:\n    status: pending\n"), 0o644)
	os.RemoveAll(filepath.Join(changes, "b"))
	if err := guardActiveChanges(repo); err != nil {
		t.Errorf("archive 不计入活跃数，应放行: %v", err)
	}
}

// TestPrepWorktree 建 worktree 与短分支 fix/diag-<id前8位>，断言 --repo 全仓 porcelain 前后为空（零写仓）。
func TestPrepWorktree(t *testing.T) {
	repo := makeTempRepo(t)
	before, _ := runGit(repo, "status", "--porcelain")
	if strings.TrimSpace(before) != "" {
		t.Fatalf("夹具仓初始应干净，实际 %q", before)
	}
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	st := newState()
	now := time.Now()
	id := "276b4910-a1e7-4745-bfbc-f667f87ce0e1"
	wt, branch, err := prepareWorktree(repo, dir, id, st, now)
	if err != nil {
		t.Fatalf("prepareWorktree 失败: %v", err)
	}
	if branch != "fix/diag-276b4910" {
		t.Errorf("分支名应为 fix/diag-276b4910，实际 %s", branch)
	}
	if wt != filepath.Join(dir, "worktrees", "fix-276b4910") {
		t.Errorf("worktree 路径不符: %s", wt)
	}
	if _, err := os.Stat(filepath.Join(wt, "package.json")); err != nil {
		t.Errorf("worktree 应检出文件: %v", err)
	}
	// 分支确实创建且基于 dev
	out, _ := runGit(repo, "branch", "--list", "fix/diag-276b4910")
	if !strings.Contains(out, "fix/diag-276b4910") {
		t.Errorf("分支未创建: %q", out)
	}
	// 零写仓：主仓 porcelain 前后为空
	after, _ := runGit(repo, "status", "--porcelain")
	if strings.TrimSpace(after) != "" {
		t.Errorf("prepareWorktree 不得污染主仓 porcelain，实际:\n%s", after)
	}
	// 未批准分支已登记创建时间
	rec, ok := st.Branches["fix/diag-276b4910"]
	if !ok || rec.CreatedAt == "" || rec.Approved {
		t.Errorf("分支应登记创建时间且未批准: %+v", rec)
	}

	// 幂等：同日重跑按 state 复用不重建（worktree 数不变）
	wtList := func() int {
		out, _ := runGit(repo, "worktree", "list", "--porcelain")
		return strings.Count(out, "worktree ")
	}
	n1 := wtList()
	wt2, _, err := prepareWorktree(repo, dir, id, st, now)
	if err != nil {
		t.Fatalf("同日重跑应复用: %v", err)
	}
	if wt2 != wt || wtList() != n1 {
		t.Error("同日重跑应复用不重建")
	}
}

// TestPrepRefuseDirtyWorktree 已有 worktree 存在未提交改动时拒绝覆盖并报错。
func TestPrepRefuseDirtyWorktree(t *testing.T) {
	repo := makeTempRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	st := newState()
	now := time.Now()
	id := "b1c7d5db-4002-4ae7-95e2-a68933cec099"
	_, _, err := prepareWorktree(repo, dir, id, st, now)
	if err != nil {
		t.Fatal(err)
	}
	// 制造未提交改动
	wt := filepath.Join(dir, "worktrees", "fix-b1c7d5db")
	os.WriteFile(filepath.Join(wt, "uncommitted.txt"), []byte("x"), 0o644)
	// 跨日（重置登记为昨天）触发覆盖路径
	st.Branches["fix/diag-b1c7d5db"].CreatedAt = now.AddDate(0, 0, -1).UTC().Format(time.RFC3339)
	if _, _, err := prepareWorktree(repo, dir, id, st, now); err == nil {
		t.Error("worktree 有未提交改动应拒绝覆盖")
	} else if !strings.Contains(err.Error(), "未提交改动") {
		t.Errorf("错误应点明未提交改动: %v", err)
	}
}

// TestPrepLock round.lock 非阻塞 flock：抢锁失败立即报错。
func TestPrepLock(t *testing.T) {
	dir := t.TempDir()
	release, err := acquireLock(dir)
	if err != nil {
		t.Fatalf("第一把锁应成功: %v", err)
	}
	defer release()
	if _, err := acquireLock(dir); err == nil {
		t.Fatal("第二把锁应立即失败（非阻塞）")
	} else if !strings.Contains(err.Error(), "另一轮") {
		t.Errorf("锁错误应提示另一轮在跑: %v", err)
	}
}

// TestPrepStateAtomic state.json 临时文件加 rename 原子写：无 .tmp 残留、内容可读回。
func TestPrepStateAtomic(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	st := newState()
	st.Clusters["fp"] = &ClusterState{LastStatus: "new"}
	if err := saveState(path, st); err != nil {
		t.Fatalf("saveState: %v", err)
	}
	if _, err := os.Stat(path + ".tmp"); !os.IsNotExist(err) {
		t.Error("原子写后不应残留 .tmp 文件")
	}
	got, err := loadState(path)
	if err != nil {
		t.Fatal(err)
	}
	if got.Clusters["fp"] == nil || got.Clusters["fp"].LastStatus != "new" {
		t.Error("读回状态不符")
	}
	// 不存在 → 空状态（首轮）
	empty, err := loadState(filepath.Join(t.TempDir(), "none.json"))
	if err != nil || empty.Clusters == nil {
		t.Errorf("缺省应返回空状态: %v", err)
	}
}

// TestPrepStateDir 状态目录在仓库外同级。
func TestPrepStateDir(t *testing.T) {
	const repo = "/home/wx766/Code/dsh-anywhere"
	abs, err := filepath.Abs(repo)
	if err != nil {
		abs = repo
	}
	got := stateDir(repo)
	if filepath.Base(got) != "dsh-anywhere-diag" {
		t.Errorf("状态目录名应为 <仓库名>-diag，实际 %s", got)
	}
	if filepath.Dir(got) != filepath.Dir(abs) {
		t.Errorf("状态目录应与仓库同级（%s），实际 %s", filepath.Dir(abs), got)
	}
	if strings.HasPrefix(got, abs+string(os.PathSeparator)) {
		t.Errorf("状态目录不得落在仓库内: %s", got)
	}
}

// TestPrepWorktreeDirtyAllowsFixAttempt 阻塞 2① 回归锁：worktreeDirty 只放行
// 根目录 `?? fix-attempt.json`（RUNBOOK 工作单产物）；其余任何改动仍判脏。
func TestPrepWorktreeDirtyAllowsFixAttempt(t *testing.T) {
	repo := makeTempRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	st := newState()
	now := time.Now()
	wt, _, err := prepareWorktree(repo, dir, "b1c7d5db-4002-4ae7-95e2-a68933cec099", st, now)
	if err != nil {
		t.Fatal(err)
	}
	// 只有 fix-attempt.json：不脏（跨日复用不被工作单产物卡住）
	os.WriteFile(filepath.Join(wt, "fix-attempt.json"), []byte(`{"diag_id":"x"}`), 0o644)
	dirty, err := worktreeDirty(wt)
	if err != nil {
		t.Fatal(err)
	}
	if dirty {
		t.Error("仅 fix-attempt.json 应视为不脏（RUNBOOK 约定不提交）")
	}
	// 再加一个其他未跟踪文件：判脏
	os.WriteFile(filepath.Join(wt, "scratch.txt"), []byte("x"), 0o644)
	if dirty, _ = worktreeDirty(wt); !dirty {
		t.Error("其他未提交改动必须判脏")
	}
	// 代码文件改动：判脏
	os.Remove(filepath.Join(wt, "scratch.txt"))
	os.WriteFile(filepath.Join(wt, "src", "RoomChatPage.kt"), []byte("// hacked\n"), 0o644)
	if dirty, _ = worktreeDirty(wt); !dirty {
		t.Error("代码文件改动必须判脏")
	}
}

// TestPrepCrossDayWithFixAttempt 阻塞 2 端到端：跨日重选已有工作单回填的
// worktree 时复用不拒绝（旧行为会报「有未提交改动，拒绝覆盖」中断整轮）。
func TestPrepCrossDayWithFixAttempt(t *testing.T) {
	repo := makeTempRepo(t)
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	st := newState()
	now := time.Now()
	id := "b1c7d5db-4002-4ae7-95e2-a68933cec099"
	wt, branch, err := prepareWorktree(repo, dir, id, st, now)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(wt, "fix-attempt.json"), []byte(`{"diag_id":"x"}`), 0o644)
	// 跨日：登记时间改成昨天（sameDay=false 走跨日路径）
	st.Branches[branch].CreatedAt = now.AddDate(0, 0, -1).UTC().Format(time.RFC3339)
	wt2, branch2, err := prepareWorktree(repo, dir, id, st, now.AddDate(0, 0, 1))
	if err != nil {
		t.Fatalf("跨日重选含工作单回填的 worktree 应复用而非拒绝: %v", err)
	}
	if wt2 != wt || branch2 != branch {
		t.Errorf("跨日应复用同一 worktree 与分支: %s %s", wt2, branch2)
	}
}
