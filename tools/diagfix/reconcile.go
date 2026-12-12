package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// reconcile.go — 状态对账（diagfix-state-reconcile）。
//
// state 只写不校的根治：每轮 round 在读 state 后、选候选前，把分支记录与 git
// 真实状态比对——修复提交已进 dev 的自动置 approved=true、簇固定 fixed-observing、
// 移出「待处置」；同时输出已放弃分支集合（refs 不在且未判出已合入）供防回退守卫放行。
// 本工具永不合并、永不 push、永不打 tag（RUNBOOK 红线），对账只读 git 事实。

// ReconcileAction 是一条对账动作（report.json 的 reconciled 字段与 report.md/summary-group.md 对账节）。
type ReconcileAction struct {
	Branch   string `json:"branch"`
	Issue    string `json:"issue"`
	Level    string `json:"level,omitempty"` // 命中级别：tip / ref / log
	Commit   string `json:"commit,omitempty"`
	MergedAt string `json:"merged_at,omitempty"`
	Approved bool   `json:"approved,omitempty"` // 是否本轮置位 approved（补 merged_at 不置位）
	Note     string `json:"note"`
}

// appPathPrefixes 是正向 app 路径要求（终审阻塞 1）：③级命中提交必须触及至少一个。
// 正向要求天然排除 .strict-spec-driven/、tools/、docs/、*.md 与升版提交。
var appPathPrefixes = []string{"android/", "macos/", "windows/", "src/"}

// reconcileState 对账：遍历 state 分支记录做末端提交三级解析，判定已合入并写回
// state；同时输出已放弃分支集合（refs 不在且三级均未判出已合入，含 branch_tip 为空、
// 无已知末端的现实放弃形态）供防回退守卫放行。幂等：已 approved 且有 merged_at 的
// 记录跳过（连跑两次零新增动作、state 序列化字节一致）。返回（动作列表，已放弃分支名集合）。
func reconcileState(repo string, st *State, clusters []*Cluster, now time.Time) ([]ReconcileAction, []string) {
	var actions []ReconcileAction
	abandoned := []string{}
	for _, branch := range sortedBranchNames(st.Branches) {
		rec := st.Branches[branch]
		needApprove := !rec.Approved
		needMergedAt := rec.Approved && rec.MergedAt == "" // 预审 S1：approved=true 缺 merged_at 只补不置位
		if !needApprove && !needMergedAt {
			continue // 对账已完成：幂等跳过
		}
		commit, when, level, ok := resolveReconcileTip(repo, branch, rec)
		merged := false
		if ok {
			// ③级（git log dev）天然是 dev 祖先；①②级统一以 is-ancestor 判定
			//（design：已合入只认 merge-base --is-ancestor，不认引用存在性）
			if level == "log" || isDevAncestor(repo, commit) {
				merged = true
			}
		}
		// 已放弃分支集合：refs/heads 引用不在且对账三级均未判出已合入
		if !branchExists(repo, branch) && !merged {
			abandoned = append(abandoned, branch)
		}
		if !merged {
			continue // 三级都解析不到保守不判，留在待处置由老板处置
		}
		mergedAt := when.UTC().Format(time.RFC3339)
		action := ReconcileAction{
			Branch:   branch,
			Issue:    rec.Issue,
			Level:    level,
			Commit:   commit,
			MergedAt: mergedAt,
		}
		if needApprove {
			rec.Approved = true
			action.Approved = true
		}
		// 簇固定（经 matchClusterBranch 簇内任一 issue 匹配）：pin 当轮选择闸门
		//（status-derived-every-round：跨轮固定靠 roundStatus branchMerged 每轮重推；
		// 预审 S1 的 approved=true 缺 merged_at 形态同样要 pin——对应簇获固定推导）
		for _, c := range clusters {
			if name, hit := matchClusterBranch(c, st.Branches); hit != nil && name == branch {
				st.clusters(c.Fingerprint).LastStatus = "fixed-observing"
			}
		}
		if needApprove {
			action.Note = fmt.Sprintf("已合入 dev（%s 级命中 %s），approved=false → true，簇固定 fixed-observing", level, shortSha(commit))
		} else {
			action.Note = fmt.Sprintf("已合入 dev（%s 级命中 %s），补记 merged_at，簇固定 fixed-observing", level, shortSha(commit))
		}
		rec.MergedAt = mergedAt
		actions = append(actions, action)
	}
	return actions, abandoned
}

// resolveReconcileTip 末端提交三级解析（预审 M3 收紧+第三轮改 6 细化+终审阻塞 1）：
// ①BranchRecord.branch_tip 字段；②refs/heads 现存末端——仅当有「分叉/新提交证据」
// 才采纳（有 base_commit 时 tip ≠ base_commit；旧记录无 base_commit 时提交时间晚于
// rec.CreatedAt 兜底）；③dev 上消息含「pca <短号>」「diagserve <短号>」或
// 「fix/diag-<短号>」的提交。三级都解析不到返回 ok=false（保守不判已合入）。
func resolveReconcileTip(repo, branch string, rec *BranchRecord) (string, time.Time, string, bool) {
	created := parseTime(rec.CreatedAt)
	// ① branch_tip 字段（现实形态恒空——跨日复用与 -b 路径都不写；防御层）
	if rec.BranchTip != "" && tipHasNewEvidence(repo, rec.BranchTip, rec, created) && isDevAncestor(repo, rec.BranchTip) {
		return rec.BranchTip, commitTime(repo, rec.BranchTip), "tip", true
	}
	// ② refs/heads 现存末端（合了没删形态）
	if branchExists(repo, branch) {
		out, err := runGit(repo, "rev-parse", "refs/heads/"+branch)
		if err == nil {
			tip := strings.TrimSpace(out)
			if tip != "" && tipHasNewEvidence(repo, tip, rec, created) && isDevAncestor(repo, tip) {
				return tip, commitTime(repo, tip), "ref", true
			}
		}
	}
	// ③ dev 上消息命中的提交
	return findLogCommit(repo, rec.Issue, created)
}

// tipHasNewEvidence 判定候选末端是否有「分叉/新提交证据」（预审 M1 判定级守卫）：
// 刚建未提交与合了没删两种形态 tip 都等于 merge-base、is-ancestor 恒真，不加守卫
// 每个刚选中的簇下一轮就被误判已合入。基点依据建分支瞬间记录的 base_commit；
// 旧记录无 base_commit 时以提交时间晚于 rec.CreatedAt 作等价下界。
func tipHasNewEvidence(repo, tip string, rec *BranchRecord, created time.Time) bool {
	if rec.BaseCommit != "" {
		return tip != rec.BaseCommit
	}
	if created.IsZero() {
		return false
	}
	ct := commitTime(repo, tip)
	return !ct.IsZero() && ct.After(created)
}

// findLogCommit ③级：dev 上消息含「pca <短号>」「diagserve <短号>」或「fix/diag-<短号>」
// 的提交——时间下界用提交时间 %ct（晚于 rec.CreatedAt；rebase 只会把提交时间往后推、
// 方向安全，作者时间可被改早不采用）、按 --reverse --topo-order 拓扑序取最早一条
// （不按时间戳排：时间戳并列或乱序时拓扑序的「最早」语义仍确定）、正向 app 路径要求
// （diff-tree -m --first-parent 列文件须触及 android/macos/windows/src 之一）、
// 排除 revert 提交、不设裸短号兜底（防归档/文档提交误配）。
func findLogCommit(repo, issueID string, created time.Time) (string, time.Time, string, bool) {
	if len(issueID) < 8 || created.IsZero() {
		return "", time.Time{}, "", false
	}
	short := issueID[:8]
	args := []string{"log", "dev", "--reverse", "--topo-order", "--format=%H%x1f%ct%x1f%s",
		"--grep=pca " + short, "--grep=diagserve " + short, "--grep=fix/diag-" + short}
	out, err := runGit(repo, args...)
	if err != nil {
		return "", time.Time{}, "", false
	}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.SplitN(line, "\x1f", 3)
		if len(parts) != 3 {
			continue
		}
		sha, subject := parts[0], parts[2]
		// 排除 revert 提交：标准 git revert 自动生成的主题是 `Revert "…"`（Revert
		// 后是空格与引号、无冒号），团队 revert: 前缀惯例也要挡——统一小写后匹配
		// revert: / revert(空格) / revert( 三种形态（副脑评审阻塞 1）
		lower := strings.ToLower(strings.TrimSpace(subject))
		if strings.HasPrefix(lower, "revert:") || strings.HasPrefix(lower, "revert ") || strings.HasPrefix(lower, "revert(") {
			continue
		}
		var ct int64
		if _, err := fmt.Sscanf(parts[1], "%d", &ct); err != nil {
			continue
		}
		when := time.Unix(ct, 0)
		if !when.After(created) { // 时间下界：建分支之前的提及提交不算
			continue
		}
		if !touchesAppPath(repo, sha) { // 正向 app 路径要求
			continue
		}
		return sha, when, "log", true
	}
	return "", time.Time{}, "", false
}

// touchesAppPath 以 git diff-tree --no-renames --no-commit-id --name-only -r
// -m --first-parent 列文件判定是否触及 app 代码目录。-m --first-parent 必须带：
// merge commit 不带该旗标输出 0 行、带后才有 first-parent 视角文件清单。
func touchesAppPath(repo, sha string) bool {
	out, err := runGit(repo, "diff-tree", "--no-renames", "--no-commit-id", "--name-only", "-r", "-m", "--first-parent", sha)
	if err != nil {
		return false
	}
	for _, f := range strings.Split(out, "\n") {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		for _, p := range appPathPrefixes {
			if strings.HasPrefix(f, p) {
				return true
			}
		}
	}
	return false
}

// isDevAncestor 「已合入」只认 git merge-base --is-ancestor commit dev
// （merged-by-ancestor-not-ref-existence：分支存在性无法区分「合了没删」与「删了没合」）。
func isDevAncestor(repo, commit string) bool {
	_, err := runGit(repo, "merge-base", "--is-ancestor", commit, "dev")
	return err == nil
}

// commitTime 提交时间 %ct。
func commitTime(repo, sha string) time.Time {
	out, err := runGit(repo, "show", "-s", "--format=%ct", sha)
	if err != nil {
		return time.Time{}
	}
	var ct int64
	if _, err := fmt.Sscanf(strings.TrimSpace(out), "%d", &ct); err != nil {
		return time.Time{}
	}
	return time.Unix(ct, 0)
}

// branchMatchesCluster 底层判定：rec.Issue 前 8 位与簇内任一 issue 前 8 位相等。
func branchMatchesCluster(rec *BranchRecord, c *Cluster) bool {
	if rec == nil || c == nil || len(rec.Issue) < 8 {
		return false
	}
	short := rec.Issue[:8]
	for _, ci := range c.Issues {
		if len(ci.Issue.ID) >= 8 && ci.Issue.ID[:8] == short {
			return true
		}
	}
	return false
}

// matchClusterBranch 簇与分支记录的统一匹配（三处共用：reconcileState 簇固定、
// generateReport 的 branchMerged/branchUnapproved 查找、updateClusterStates 守卫
// 的已放弃分支关联）：簇内任一 issue 前 8 位与 rec.Issue 前 8 位相等即命中
// （预审 S2：簇 RepresentID 是最新事件所在 issue 的 ID，簇聚合会漂移，直比会漏配）；
// 多条命中按分支名排序取第一条，保证确定性。未命中返回空串与 nil。
func matchClusterBranch(c *Cluster, branches map[string]*BranchRecord) (string, *BranchRecord) {
	for _, b := range sortedBranchNames(branches) {
		if branchMatchesCluster(branches[b], c) {
			return b, branches[b]
		}
	}
	return "", nil
}

func parseTime(s string) time.Time {
	t, _ := time.Parse(time.RFC3339, s)
	return t
}

func shortSha(sha string) string {
	if len(sha) > 8 {
		return sha[:8]
	}
	return sha
}

// sortedBranchNames 分支名排序（map 遍历确定性依据）。
func sortedBranchNames(branches map[string]*BranchRecord) []string {
	names := make([]string, 0, len(branches))
	for b := range branches {
		names = append(names, b)
	}
	sort.Strings(names)
	return names
}

// ReconcileOptions 是 reconcile 子命令的全部参数。
type ReconcileOptions struct {
	Repo  string
	Write bool
}

// parseReconcileFlags 解析 reconcile 参数；-h 打印用法后返回 help=true
// （调用方直接退出 0，零副作用）。
func parseReconcileFlags(args []string) (ReconcileOptions, int, bool) {
	var opts ReconcileOptions
	fs := flag.NewFlagSet("reconcile", flag.ContinueOnError)
	fs.Usage = func() { fmt.Print(reconcileUsage) }
	fs.StringVar(&opts.Repo, "repo", "/home/wx766/Code/dsh-anywhere", "仓库路径")
	fs.BoolVar(&opts.Write, "write", false, "应用对账结果并落盘（默认只读，跑后 state 文件字节不变）")
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return opts, 0, true
		}
		return opts, 2, false
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(os.Stderr, "reconcile 不接受位置参数: %v\n", fs.Args())
		return opts, 2, false
	}
	return opts, 0, false
}

// runReconcile reconcile 子命令：默认只读打印将对账的分支、解析到的提交与动作，
// 跑后 state 文件字节不变；--write 持 round.lock 应用并 saveState。
// 簇固定需要本轮聚簇数据，子命令不带采集（clusters=nil），只做分支层对账——
// round 内自动对账是全功能路径，不依赖本子命令（subcommand-read-default-write-optin）。
func runReconcile(opts ReconcileOptions) error {
	dir := stateDir(opts.Repo)
	path := filepath.Join(dir, "state.json")
	// --write 先持 round.lock 再读 state（副脑评审阻塞 2，TOCTOU）：若锁前读、锁后
	// 写，round 在窗口内落盘的新分支/配额/通知记录会被锁前读出的旧 state 覆盖丢失；
	// 只读模式保持不抢锁、零副作用
	var release func()
	if opts.Write {
		var err error
		release, err = acquireLock(dir)
		if err != nil {
			return err
		}
		defer release()
	}
	if _, err := os.Stat(path); os.IsNotExist(err) {
		fmt.Fprintln(os.Stderr, "reconcile：state.json 不存在，无分支记录可对账")
		return nil
	}
	st, err := loadState(path)
	if err != nil {
		return err
	}
	actions, abandoned := reconcileState(opts.Repo, st, nil, time.Now())
	if len(actions) == 0 {
		fmt.Fprintln(os.Stderr, "reconcile：无需对账（0 条动作）")
	}
	for _, a := range actions {
		fmt.Fprintf(os.Stderr, "reconcile：%s（issue %s）→ %s\n", a.Branch, a.Issue, a.Note)
	}
	for _, b := range abandoned {
		fmt.Fprintf(os.Stderr, "reconcile：分支 %s 已放弃（refs 不在且未判出已合入），供防回退守卫放行\n", b)
	}
	if !opts.Write {
		fmt.Fprintln(os.Stderr, "reconcile：只读模式，state 未改动；确认无误后加 --write 应用")
		return nil
	}
	if err := saveState(path, st); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "reconcile：--write 已落盘 %s（%d 条动作）\n", path, len(actions))
	return nil
}
