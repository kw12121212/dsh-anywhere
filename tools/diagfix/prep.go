package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// stateDir 状态目录：仓库外同级 <repo名>-diag（不污染仓库工作树与 git status）。
func stateDir(repo string) string {
	abs, err := filepath.Abs(repo)
	if err != nil {
		abs = repo
	}
	return filepath.Join(filepath.Dir(abs), filepath.Base(abs)+"-diag")
}

// acquireLock 对 round.lock 取非阻塞 flock；抢锁失败立即非零退出（防 DSH 定时会话与人工撞车）。
// 状态目录 0700、锁文件 0600：只含本机用户数据，不对组/其他用户开放。
func acquireLock(dir string) (func(), error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, "round.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("另一轮 round 正在运行（round.lock 被占用），本次退出")
	}
	return func() {
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		f.Close()
	}, nil
}

// runGit 真实 exec git（仓库内子命令）。
func runGit(repo string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", repo}, args...)...)
	var out, errb strings.Builder
	cmd.Stdout = &out
	cmd.Stderr = &errb
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("git %v: %w（stderr: %s）", args, err, errb.String())
	}
	return out.String(), nil
}

// guardRepoClean 前置守卫一：主仓 git status 必须干净（遇他人脏树停手报 Chief）。
func guardRepoClean(repo string) error {
	out, err := runGit(repo, "status", "--porcelain")
	if err != nil {
		return err
	}
	if strings.TrimSpace(out) != "" {
		return fmt.Errorf("主仓工作树不干净（可能有他人未提交改动），停手报 Chief:\n%s", out)
	}
	return nil
}

// guardActiveChanges 前置守卫二：活跃 change ≤2 且同时仅 1 个在实施。
// 活跃 = .strict-spec-driven/changes/ 下非 archive 目录；在实施 = tasks.yaml 同时含 complete 与 pending。
func guardActiveChanges(repo string) error {
	dir := filepath.Join(repo, ".strict-spec-driven", "changes")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	active := 0
	implementing := 0
	for _, e := range entries {
		if !e.IsDir() || e.Name() == "archive" {
			continue
		}
		active++
		b, err := os.ReadFile(filepath.Join(dir, e.Name(), "tasks.yaml"))
		if err != nil {
			continue
		}
		s := string(b)
		if strings.Contains(s, "status: complete") && strings.Contains(s, "status: pending") {
			implementing++
		}
	}
	if active > 2 {
		return fmt.Errorf("活跃 change %d 个（上限 2），停手报 Chief", active)
	}
	if implementing > 1 {
		return fmt.Errorf("同时有 %d 个 change 在实施（上限 1），停手报 Chief", implementing)
	}
	return nil
}

// prepareWorktree 前置守卫三层全过后，对选中 issue 基于 dev 建 worktree 与短分支
// fix/diag-<id前8位>；同日重跑按 state 复用不重建；已有 worktree 存在未提交改动时拒绝覆盖。
// 返回 worktree 路径与分支名。
func prepareWorktree(repo, dir, issueID string, st *State, now time.Time) (string, string, error) {
	if len(issueID) < 8 {
		return "", "", fmt.Errorf("issue id 非法: %q", issueID)
	}
	short := issueID[:8]
	branch := "fix/diag-" + short
	wtPath := filepath.Join(dir, "worktrees", "fix-"+short)

	// 幂等：当日已有该分支登记 → 复用（不重建不覆盖；worktree 内修复中/已回填
	// fix-attempt.json 属预期状态，round 只读不碰）
	if rec, ok := st.Branches[branch]; ok && sameDay(rec.CreatedAt, now) {
		return wtPath, branch, nil
	}

	// 三层前置守卫（建分支前）
	if err := guardRepoClean(repo); err != nil {
		return "", "", err
	}
	if err := guardActiveChanges(repo); err != nil {
		return "", "", err
	}

	if _, err := os.Stat(wtPath); err == nil {
		// worktree 已存在（跨日）：未提交改动拒绝覆盖；干净则复用
		dirty, derr := worktreeDirty(wtPath)
		if derr != nil {
			return "", "", derr
		}
		if dirty {
			return "", "", fmt.Errorf("worktree %s 有未提交改动，拒绝覆盖", wtPath)
		}
	} else if branchExists(repo, branch) {
		// 分支已在但 worktree 目录缺失（如被手工删目录）：挂回既有分支，不用 -b 重建
		if _, err := runGit(repo, "worktree", "add", wtPath, branch); err != nil {
			return "", "", err
		}
	} else {
		if _, err := runGit(repo, "worktree", "add", wtPath, "-b", branch, "dev"); err != nil {
			return "", "", err
		}
	}
	// 未批准分支记创建时间（超 3 天在报告单列待处置，不自动删）；
	// LastFlowDate 由 round 层在计入当日配额时回填
	if _, ok := st.Branches[branch]; !ok {
		st.Branches[branch] = &BranchRecord{
			CreatedAt: now.UTC().Format(time.RFC3339),
			Issue:     issueID,
			Approved:  false,
		}
	}
	return wtPath, branch, nil
}

// branchExists 判断分支是否已存在于仓库。
func branchExists(repo, branch string) bool {
	_, err := runGit(repo, "show-ref", "--verify", "--quiet", "refs/heads/"+branch)
	return err == nil
}

// worktreeDirty 检查 worktree 是否有未提交改动。
// 唯一放行：worktree 根目录的未跟踪 fix-attempt.json（RUNBOOK 规定的工作单产物，
// 不提交进分支）——否则跨日重选已有回填的 worktree 会误判脏并中断整轮 round。
// 其余任何未提交/未跟踪改动仍严格判脏。
func worktreeDirty(wtPath string) (bool, error) {
	if _, err := os.Stat(wtPath); err != nil {
		return false, nil // 不存在视为不脏
	}
	out, err := runGit(wtPath, "status", "--porcelain")
	if err != nil {
		return false, err
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if line == "?? fix-attempt.json" {
			continue // 工作单产物：RUNBOOK 约定不提交
		}
		return true, nil
	}
	return false, nil
}

func sameDay(ts string, now time.Time) bool {
	t, err := time.Parse(time.RFC3339, ts)
	if err != nil {
		return false
	}
	y1, m1, d1 := t.Date()
	y2, m2, d2 := now.Date()
	return y1 == y2 && m1 == m2 && d1 == d2
}
