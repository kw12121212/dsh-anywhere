package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// RoundOptions 是 round 子命令的全部参数。
type RoundOptions struct {
	DryRun       bool
	Repo         string
	DiagserveBin string
	RulesPath    string
	FromSnapshot string
	NotifyForce  bool
	NoNotify     bool
}

// parseRoundFlags 解析 round 参数；-h 打印用法后返回 help=true（调用方直接退出 0，零副作用）。
func parseRoundFlags(args []string) (RoundOptions, int, bool) {
	var opts RoundOptions
	fs := flag.NewFlagSet("round", flag.ContinueOnError)
	fs.Usage = func() { fmt.Print(roundUsage) }
	fs.BoolVar(&opts.DryRun, "dry-run", false, "只读模式：不落盘不发消息，stdout 输出计划 JSON")
	fs.StringVar(&opts.Repo, "repo", "/home/wx766/Code/dsh-anywhere", "仓库路径")
	fs.StringVar(&opts.DiagserveBin, "diagserve-bin", "", "diagserve 可执行路径（默认 ~/.local/bin/diagserve，兜底 PATH）")
	fs.StringVar(&opts.RulesPath, "rules", "", "外部 rules.json 覆盖内嵌默认")
	fs.StringVar(&opts.FromSnapshot, "from-snapshot", "", "离线夹具路径，替代真实 diagserve 采集")
	fs.BoolVar(&opts.NotifyForce, "notify-force", false, "当日已通知也强制重发")
	fs.BoolVar(&opts.NoNotify, "no-notify", false, "准备轮模式：落盘报告与状态但不推送飞书（修复后最终轮不带此开关推送一次；与 --notify-force 互斥）")
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return opts, 0, true
		}
		return opts, 2, false
	}
	if opts.NoNotify && opts.NotifyForce {
		fmt.Fprintln(os.Stderr, "错误：--no-notify 与 --notify-force 语义相反（不推送 vs 强制重发），不能同时指定")
		return opts, 2, false
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(os.Stderr, "round 不接受位置参数: %v\n", fs.Args())
		return opts, 2, false
	}
	return opts, 0, false
}

// versionCheckReaders 是版本采集的 I/O 注入点：生产为 defaultVersionReaders()，
// 测试通过 runRoundWithReaders 换成假实现。
var versionCheckReaders = defaultVersionReaders()

// runRound 执行一轮流水线：collect → cluster → triage → select → prepare → report → notify。
// --dry-run 全程只读：不取锁、不落盘、不发消息，stdout 输出计划 JSON。
// 正常路径：round.lock 非阻塞锁 → state → 幂等 worktree → 报告四件 → notify-feishu。
func runRound(opts RoundOptions) error {
	now := time.Now()
	rules, err := loadRules(opts.RulesPath)
	if err != nil {
		return err
	}
	currentVersion, err := readCurrentVersion(opts.Repo)
	if err != nil {
		return fmt.Errorf("读当前版本失败: %w", err)
	}
	// 1. collect
	col, err := collectIssues(opts.DiagserveBin, opts.FromSnapshot)
	if err != nil {
		return err
	}
	// 2. cluster
	clusters := buildClusters(col)
	// 3. triage
	triaged := triageAll(clusters, rules, currentVersion, now)
	// 状态目录（仓库外同级）
	dir := stateDir(opts.Repo)

	var st *State
	var release func()
	if opts.DryRun {
		st = newState() // dry-run 不读不写 state
	} else {
		release, err = acquireLock(dir)
		if err != nil {
			return err
		}
		defer release()
		st, err = loadState(filepath.Join(dir, "state.json"))
		if err != nil {
			return fmt.Errorf("读 state 失败: %w", err)
		}
	}
	// 状态对账（在读 state 后、选候选前；reconcile-hook-before-select）：分支记录与
	// git 真实状态比对，已合入自动置 approved 并固定簇，让当轮选择闸门立即生效；
	// dry-run 不读 state 也不对账（零副作用不变）
	var reconciled []ReconcileAction
	var abandonedBranches []string
	if !opts.DryRun {
		reconciled, abandonedBranches = reconcileState(opts.Repo, st, clusters, now)
		for _, a := range reconciled {
			fmt.Fprintf(os.Stderr, "状态对账：%s → %s\n", a.Branch, a.Note)
		}
	}
	// 3.5 可定位性预检（diagfix-locate-precheck）：选择前对通过状态闸门的缺陷候选跑正式
	// 定位的同一函数（locateClusterFn），无可映射帧者打 Unlocatable，selectIssue 据此跳过：
	// 不占名额、不写 not-attempted、不进冷却。dry-run 同样预检（只读），零副作用不变
	precheckLocatability(opts.Repo, clusters, triaged, st, rules, now)
	// 4. select（单次串行恰 0 或 1）
	sel := selectIssue(clusters, triaged, st, rules, currentVersion, now)
	// 5. prepare（幂等 worktree；定位失败不建分支）
	var worktree, branch string
	var selectedLocations []Location
	if sel != nil {
		selectedLocations = locateClusterFn(opts.Repo, sel.Cluster)
	}
	if !opts.DryRun && sel != nil {
		if len(selectedLocations) == 0 {
			// 定位失败不建分支：簇记 not-attempted（7 天冷却），不动仓库
			cs := st.clusters(sel.Cluster.Fingerprint)
			if cs.FirstSeen == "" && !sel.Cluster.FirstSeen.IsZero() {
				cs.FirstSeen = sel.Cluster.FirstSeen.UTC().Format(time.RFC3339)
			}
			cs.LastVerdict = "not-attempted"
			cs.VerdictAt = now.UTC().Format(time.RFC3339)
			fmt.Fprintf(os.Stderr, "选中簇 %s 定位失败：%s\n", shortFingerprint(sel.Cluster.Fingerprint), notAttemptedReason(sel.Cluster))
		} else {
			worktree, branch, err = prepareWorktree(opts.Repo, dir, sel.Cluster.RepresentID, st, now)
			if err != nil {
				return fmt.Errorf("准备 worktree 失败: %w", err)
			}
			// 当日配额（block ≤3、普通 ≤1）：该 issue 今日首次流转才计数，同日重跑不重复
			today := now.Format("2006-01-02")
			if rec, ok := st.Branches[branch]; !ok || rec.LastFlowDate != today {
				st.bumpQuota(today, sel.Triage.Severity)
				if rec != nil {
					rec.LastFlowDate = today
				}
			}
			fmt.Fprintf(os.Stderr, "已备 worktree %s（分支 %s）\n", worktree, branch)
		}
	}
	// 6. report
	rep := generateReport(col, clusters, triaged, sel, st, rules, opts.Repo, worktree, currentVersion, now)
	rep.Reconciled = reconciled
	// 版本匹配检查（只读、零副作用；dry-run 与正式轮同一份结果）：readRepoBaselines
	// 报错不中断分诊主流程，降级为「无法判定」并把原因显式带到各输出
	//（baseline-error-non-blocking）
	vc := buildVersionCheck(opts.Repo, versionCheckReaders)
	if vc.Error != "" {
		fmt.Fprintf(os.Stderr, "版本匹配检查：%s（%s）\n", vc.Status, vc.Error)
	}
	rep.VersionCheck = &vc
	if opts.DryRun {
		plan := buildPlanJSON(col, clusters, triaged, sel, st, rules, opts.Repo, currentVersion, now)
		out, err := json.MarshalIndent(plan, "", "  ")
		if err != nil {
			return err
		}
		// dry-run 的 planJSON 输出同一份版本检查字段（只读，不读不写 state）
		if rep.VersionCheck != nil {
			var planAny map[string]any
			if err := json.Unmarshal(out, &planAny); err != nil {
				return err
			}
			planAny["version_check"] = rep.VersionCheck
			out, err = json.MarshalIndent(planAny, "", "  ")
			if err != nil {
				return err
			}
		}
		fmt.Println(string(out))
		return nil
	}
	// 更新簇状态表（四态转移基准）+ 结论记录；abandonedBranches 是对账输出的已放弃
	// 分支集合（refs 不在且未判出已合入），供防回退守卫放行降级
	updateClusterStates(st, clusters, rep, now, abandonedBranches, rules)
	reportDir, err := writeReportFiles(dir, rep, sel)
	if err != nil {
		return fmt.Errorf("写报告失败: %w", err)
	}
	// 先持久化 state（分支登记、当日配额、簇四态与冷却）：通知失败也不丢本轮状态
	if err := saveState(filepath.Join(dir, "state.json"), st); err != nil {
		return fmt.Errorf("写 state 失败: %w", err)
	}
	// 7. notify（当日默认一次，--notify-force 覆盖；--no-notify 准备轮跳过推送）；
	// 失败仅报推送未发，报告与状态已落
	cardPath := filepath.Join(reportDir, "feishu-card.json")
	if opts.NoNotify {
		// 准备轮：只落盘不推送，也不记当日已通知（最终轮不带此开关时仍会推）
		fmt.Fprintf(os.Stderr, "准备轮：报告已落盘（%s），未推送飞书\n", reportDir)
		return nil
	}
	sent, err := runNotify(st, cardPath, opts.NotifyForce, now)
	if err != nil {
		return fmt.Errorf("通知失败（报告已生成于 %s，本轮状态已落盘）: %w", reportDir, err)
	}
	// 通知成功：记当日已通知并再落盘
	if err := saveState(filepath.Join(dir, "state.json"), st); err != nil {
		return fmt.Errorf("写 state 失败: %w", err)
	}
	if sent {
		fmt.Fprintf(os.Stderr, "日报已推送（%s）\n", cardPath)
	}
	fmt.Fprintf(os.Stderr, "round 完成：报告在 %s\n", reportDir)
	return nil
}

// updateClusterStates 更新簇状态表：首末时间、本轮四态、结论与冷却时间戳。
// abandonedBranches 是 reconcileState 输出的已放弃分支集合（refs 不在且未判出已
// 合入）；防回退守卫据其放行被放弃分支的簇降级回池（不再永久锁死在 suggest-merge）。
// rules 供冷却判定 inCooldown 使用（与 selectIssue 同一实现、同一口径）。
func updateClusterStates(st *State, clusters []*Cluster, rep *Report, now time.Time, abandonedBranches []string, rules Rules) {
	abandoned := map[string]bool{}
	for _, b := range abandonedBranches {
		abandoned[b] = true
	}
	byFp := map[string]*ReportEntry{}
	for i := range rep.Entries {
		byFp[rep.Entries[i].Fingerprint] = &rep.Entries[i]
	}
	for _, c := range clusters {
		cs := st.clusters(c.Fingerprint)
		if !c.FirstSeen.IsZero() {
			if cs.FirstSeen == "" {
				cs.FirstSeen = c.FirstSeen.UTC().Format(time.RFC3339)
			}
			cs.LastSeen = c.LastSeen.UTC().Format(time.RFC3339)
		}
		if e, ok := byFp[c.Fingerprint]; ok {
			// 防回退守卫（预审 M2 方案 a+第三轮改 2，最小改动）：本轮 verdict 为
			// suggest-observe 且上一轮为 suggest-merge 时该簇整段状态更新跳过——
			// LastStatus 与 LastVerdict 同时保持、VerdictAt 与 FixedAt 不动——除非该簇
			// 本轮出现 recurring（修后新事件回池是既定语义），或经 matchClusterBranch
			// 判定其关联分支在已放弃分支集合内（guard-release-for-abandoned-branch：
			// 分支确已放弃时保护变成永久锁死，放行降级回池重选）。守卫集合只留
			// suggest-merge：fixed-observing 是 LastStatus 的值、写在 verdict 集合里
			// 永远不命中。守卫只管 state 字段、不改报告行（报告行由报告层语义渲染）。
			if e.Verdict == "suggest-observe" && cs.LastVerdict == "suggest-merge" &&
				e.RoundStatus != "recurring" {
				relName, _ := matchClusterBranch(c, st.Branches)
				if !abandoned[relName] {
					continue
				}
			}
			// 上一轮结论：VerdictAt 只在本轮写入的结论与它不同时刷新（先留副本再改写）
			prevVerdict := cs.LastVerdict
			cs.LastStatus = e.RoundStatus
			// 定位失败的簇保留 not-attempted 结论（7 天冷却依据）：round 层定位
			// 失败分支已写入 not-attempted；只要本轮没有产出建议合并（未回填有效
			// fix-attempt），且「本轮确实选中了该簇」或「该簇仍处于 not-attempted 的
			// 有效冷却期内」，就不被报告的 suggest-observe 覆写——否则冷却死码；
			// 冷却已届满或 verdict_at 为空却落选的簇不保留，由报告层结论覆写
			//（diagfix-locate-precheck：未选中的簇不得继承 state 里的旧 not-attempted）
			writtenVerdict := e.Verdict
			if e.Triage.Class == ClassDefect && e.NotAttempted &&
				cs.LastVerdict == "not-attempted" && e.Verdict != "suggest-merge" &&
				(e.Selected || inCooldown(cs, rules, now)) {
				writtenVerdict = "not-attempted"
			}
			cs.LastVerdict = writtenVerdict
			// VerdictAt 只在结论变化、或旧 state 缺 verdict_at（空串兜底）时刷新
			//（verdict-at-on-change）：每轮无条件刷新会让同结论的冷却永不届满
			if writtenVerdict != prevVerdict || cs.VerdictAt == "" {
				cs.VerdictAt = now.UTC().Format(time.RFC3339)
			}
			// FixedAt 刷新收紧（终审阻塞 2）：仅本轮真正产出新修复提案（verdict
			// suggest-merge）时刷新；branchMerged 被动观察轮不动 FixedAt——复发基准
			// 由 rec.merged_at 承载，否则每天 09:30 都把 FixedAt 推成当天，吞掉延迟
			// 上报的复发并破坏跨轮幂等
			if e.Verdict == "suggest-merge" {
				cs.FixedAt = now.UTC().Format(time.RFC3339)
			}
		}
	}
}

// planJSON 是 --dry-run 的输出契约（只读零副作用）。
type planJSON struct {
	DryRun            bool             `json:"dry_run"`
	NoWriteEffects    bool             `json:"no_write_effects"`
	Date              string           `json:"date"`
	CurrentVersion    string           `json:"current_version"`
	TotalOpen         int              `json:"total_open"`
	ClusterStats      map[string]int   `json:"cluster_stats"`
	Selected          *SelectedInfo    `json:"selected"`
	PlannedBranch     string           `json:"planned_branch"`
	PlannedWorktree   string           `json:"planned_worktree"`
	NoLocatableDefect bool             `json:"no_locatable_defect"` // 当日缺陷候选全部不可定位：未选中、未耗配额、未进冷却
	Quota             planQuota        `json:"quota"`
	Clusters          []planClusterRow `json:"clusters"`
}

type planQuota struct {
	Date       string `json:"date"`
	BlockUsed  int    `json:"block_used"`
	NormalUsed int    `json:"normal_used"`
	BlockMax   int    `json:"block_max"`
	NormalMax  int    `json:"normal_max"`
}

type planClusterRow struct {
	Fingerprint        string      `json:"fingerprint"`
	Represent          string      `json:"represent_issue"`
	Class              TriageClass `json:"class"`
	Severity           string      `json:"severity,omitempty"`
	Verdict            string      `json:"verdict"`
	NotAttemptedReason string      `json:"not_attempted_reason,omitempty"`
	Unlocatable        bool        `json:"unlocatable,omitempty"`
	EventCount         int         `json:"event_count"`
}

// buildPlanJSON 组装 dry-run 计划。
func buildPlanJSON(col *Collected, clusters []*Cluster, triaged map[string]*TriageInfo, sel *Selection,
	st *State, rules Rules, repo, currentVersion string, now time.Time) *planJSON {
	p := &planJSON{
		DryRun:         true,
		NoWriteEffects: true,
		Date:           now.Format("2006-01-02"),
		CurrentVersion: currentVersion,
		TotalOpen:      len(col.Issues),
		ClusterStats:   map[string]int{},
	}
	var rep *Report
	{
		// 复用报告条目逻辑生成 verdict（不落盘）
		rep = generateReport(col, clusters, triaged, sel, st, rules, "", "", currentVersion, now)
	}
	// 当日缺陷候选全部被预检剔除（边界由 allDefectsUnlocatable 界定）：计划里明示，
	// 此时 selected 必为空、不耗配额
	p.NoLocatableDefect = rep.NoLocatableDefect
	byFp := map[string]*ReportEntry{}
	for i := range rep.Entries {
		byFp[rep.Entries[i].Fingerprint] = &rep.Entries[i]
	}
	for _, c := range clusters {
		info := triaged[c.Fingerprint]
		if info == nil {
			continue
		}
		key := string(info.Class)
		if info.Class == ClassDefect {
			key = "defect-" + info.Severity
		}
		p.ClusterStats[key]++
		row := planClusterRow{
			Fingerprint: c.Fingerprint,
			Represent:   c.RepresentID,
			Class:       info.Class,
			Severity:    info.Severity,
			Unlocatable: info.Unlocatable,
			EventCount:  c.EventCount,
		}
		if e, ok := byFp[c.Fingerprint]; ok {
			row.Verdict = e.Verdict
			row.NotAttemptedReason = e.NotAttemptedReason
		}
		p.Clusters = append(p.Clusters, row)
	}
	if sel != nil {
		short := sel.Cluster.RepresentID[:8]
		p.Selected = &SelectedInfo{
			Issue:       sel.Cluster.RepresentID,
			Fingerprint: sel.Cluster.Fingerprint,
			Severity:    sel.Triage.Severity,
		}
		p.PlannedBranch = "fix/diag-" + short
		p.PlannedWorktree = filepath.Join(stateDir(repo), "worktrees", "fix-"+short)
	}
	date := now.Format("2006-01-02")
	dc := st.dailyCount(date)
	p.Quota = planQuota{
		Date: date, BlockUsed: dc.Block, NormalUsed: dc.Normal,
		BlockMax: rules.Quota.BlockPerDay, NormalMax: rules.Quota.NormalPerDay,
	}
	return p
}

// clusters 取或建簇状态行。
func (s *State) clusters(fp string) *ClusterState {
	cs, ok := s.Clusters[fp]
	if !ok {
		cs = &ClusterState{}
		s.Clusters[fp] = cs
	}
	return cs
}
