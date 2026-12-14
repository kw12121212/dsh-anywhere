package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// ReportEntry 是 report.json 的每条目：字段固定必填（验收 b 清单全部）。
// 未尝试修复的条目必须显式填 not_attempted 加原因，不许留空。
type ReportEntry struct {
	DiagID                  string                    `json:"diag_id"`
	Platform                string                    `json:"platform"`
	Kind                    string                    `json:"kind"`
	VersionDist             map[string]int            `json:"version_distribution"`
	EventCount              int                       `json:"event_count"`
	FirstSeenAt             string                    `json:"first_seen_at"`
	LastSeenAt              string                    `json:"last_seen_at"`
	Fingerprint             string                    `json:"fingerprint"`
	RoundStatus             string                    `json:"round_status"` // new / recurring / fixed-observing / observing-<N>d
	DaysSinceLastEvent      int                       `json:"days_since_last_event"`
	Triage                  *TriageInfo               `json:"triage"`
	Locations               []Location                `json:"location"`
	NotAttempted            bool                      `json:"not_attempted"`
	NotAttemptedReason      string                    `json:"not_attempted_reason,omitempty"`
	RootCause               string                    `json:"root_cause"`
	ChangeSummary           string                    `json:"change_summary"`
	TestEvidence            *TestEvidence             `json:"test_evidence,omitempty"`
	Risk                    string                    `json:"risk"`
	Verdict                 string                    `json:"verdict"` // suggest-merge / suggest-observe / suggest-no-fix
	NeedsDeviceVerification bool                      `json:"needs_device_verification"`
	DeviceVerification      *DeviceVerificationReport `json:"device_verification,omitempty"`
	Selected                bool                      `json:"selected"` // 本轮确实选中了该簇（diagfix-locate-precheck：not-attempted 只在本轮选中或仍在有效冷却期时保留）
}

// DeviceVerificationReport 真机验证标注：验证机与原机型号或 API 不一致时必须含异机型标注。
type DeviceVerificationReport struct {
	VerifierModel    string `json:"verifier_model"`
	VerifierAPI      int    `json:"verifier_api"`
	OriginModel      string `json:"origin_model"`
	OriginAPI        int    `json:"origin_api"`
	CrossModelNote   string `json:"cross_model_note"`
	OriginReproduced bool   `json:"origin_reproduced"`
	Steps            string `json:"steps"`
}

// TestEvidence 测试证据：改前失败与改后通过的真实命令与输出。
type TestEvidence struct {
	BeforeFail CommandOutput `json:"before_fail"`
	AfterPass  CommandOutput `json:"after_pass"`
}

type CommandOutput struct {
	Command string `json:"command"`
	Output  string `json:"output"`
}

// FixAttempt 是 worktree 内回填的修复尝试工作单（RUNBOOK 模板）。
type FixAttempt struct {
	DiagID             string                    `json:"diag_id"`
	Locations          []Location                `json:"location"`
	RootCause          string                    `json:"root_cause"`
	ChangeSummary      string                    `json:"change_summary"`
	TestEvidence       TestEvidence              `json:"test_evidence"`
	Risk               string                    `json:"risk"`
	ChangedFiles       []string                  `json:"changed_files"`
	DeviceVerification *DeviceVerificationReport `json:"device_verification"`
}

// PendingBranchInfo 是超 3 天未批准分支的待处置登记。
type PendingBranchInfo struct {
	Branch    string `json:"branch"`
	CreatedAt string `json:"created_at"`
	Issue     string `json:"issue"`
	AgeDays   int    `json:"age_days"`
}

// Report 是一轮的完整报告（report.json 原值保留；出站 md/card 过脱敏）。
type Report struct {
	Date              string              `json:"date"`
	GeneratedAt       string              `json:"generated_at"`
	CurrentVersion    string              `json:"current_version"`
	TotalOpen         int                 `json:"total_open"`
	ClusterCount      int                 `json:"cluster_count"`
	Entries           []ReportEntry       `json:"entries"`
	Selected          *SelectedInfo       `json:"selected"`
	PendingBranches   []PendingBranchInfo `json:"pending_branches"`
	Reconciled        []ReconcileAction   `json:"reconciled,omitempty"`    // 本轮状态对账动作（零动作不渲染不落键）
	VersionCheck      *VersionCheck       `json:"version_check,omitempty"` // 版本匹配检查（只读；基线取不到时为无法判定并带 error）
	NoLocatableDefect bool                `json:"no_locatable_defect"`     // 本轮未选中任何簇，且当日进入预检的缺陷候选不少于 1 条并全部被预检剔除（无可映射帧）
}

// SelectedInfo 是本轮选中（0 或 1）。
type SelectedInfo struct {
	Issue       string `json:"issue"`
	Fingerprint string `json:"fingerprint"`
	Severity    string `json:"severity"`
	Branch      string `json:"branch,omitempty"`
	Worktree    string `json:"worktree,omitempty"`
}

// roundStatus 四态转移（state.json 簇状态表驱动）：
// state 无记录 → new；fix-attempt 本轮回填且有证据 → fixed-observing；
// branchMerged（分支记录已批准且 merged_at 可解析）→ 每轮从 git 事实推导
// fixed-observing，仅修后新事件晚于 max(merged_at, FixedAt) 才转 recurring（t2 实装）；
// 上一态 fixed-observing 且本轮又有新事件 → recurring（仅当分支已获批合并——
// 未批准分支的簇不因现网新事件复发重选撞自己的 worktree，批准后复发才回池）；
// 其余 → observing-<N>d。
func roundStatus(c *Cluster, cs *ClusterState, fixAttempted bool, branchMerged bool, mergedAt string, branchUnapproved bool, now time.Time) string {
	if fixAttempted {
		return "fixed-observing"
	}
	// branchMerged：已合入簇每轮从 git 事实（rec.Approved + merged_at）持续推导
	// fixed-observing（status-derived-every-round：一次性 pin 下一轮就被 observing-Nd
	// 覆盖，固定必须每轮重推）；仅修后新事件晚于 max(merged_at, FixedAt) 才转
	// recurring 回池（第三轮改 4：合并后又重选修复时 FixedAt 更晚，只用 merged_at
	// 会把修复期内旧事件误判复发、形成重选循环）
	if branchMerged {
		if m, err := time.Parse(time.RFC3339, mergedAt); err == nil {
			cutoff := m
			if cs != nil {
				if f, ferr := time.Parse(time.RFC3339, cs.FixedAt); ferr == nil && f.After(cutoff) {
					cutoff = f
				}
			}
			if !c.LastSeen.IsZero() && c.LastSeen.After(cutoff) {
				return "recurring"
			}
			return "fixed-observing"
		}
	}
	if cs == nil {
		return "new"
	}
	switch cs.LastStatus {
	case "fixed-observing":
		if !branchUnapproved && !c.LastSeen.IsZero() {
			if fixedAt, err := time.Parse(time.RFC3339, cs.FixedAt); err == nil && c.LastSeen.After(fixedAt) {
				return "recurring"
			}
		}
	case "recurring", "new", "observing":
	}
	// observing-<N>d：N = 距簇最近事件天数（state.LastSeen 兜底）
	ref := c.LastSeen
	if ref.IsZero() {
		if lastSeen, err := time.Parse(time.RFC3339, cs.LastSeen); err == nil {
			ref = lastSeen
		}
	}
	if !ref.IsZero() {
		d := int(now.Sub(ref).Hours() / 24)
		return fmt.Sprintf("observing-%dd", d)
	}
	return "observing"
}

// loadFixAttempt 读 worktree 内回填的 fix-attempt.json。
// 文件不存在返回 (nil, nil)；存在但 JSON 损坏返回错误——损坏的回填绝不静默当作无回填。
func loadFixAttempt(worktree string) (*FixAttempt, error) {
	if worktree == "" {
		return nil, nil
	}
	b, err := os.ReadFile(filepath.Join(worktree, "fix-attempt.json"))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var fa FixAttempt
	if err := json.Unmarshal(b, &fa); err != nil {
		return nil, fmt.Errorf("fix-attempt.json 损坏（非法 JSON）: %w", err)
	}
	return &fa, nil
}

// validateFixAttempt fix-attempt 双层校验的第二层（红线 3 可执行化）：
// 缺仓库内文件行定位或缺改前失败加改后通过证据时拒绝产出建议合并。
// 触及 android/app、macos/App、windows/App 的条目 needs_device_verification 强制 true，
// 验证机与原机型号或 API 不一致时必须含异机型标注（缺标注校验失败）。
func validateFixAttempt(repo string, fa *FixAttempt, rules Rules) (ok bool, deviceRequired bool, reason string) {
	if fa == nil {
		return false, false, "无 fix-attempt 回填"
	}
	if len(fa.Locations) == 0 {
		return false, false, "缺仓库内文件行定位"
	}
	for _, l := range fa.Locations {
		if l.File == "" || l.Line <= 0 {
			return false, false, "文件行定位不完整"
		}
		// 路径穿越防护：仅接受仓库相对的本地路径（拒绝对路径与 .. 逃逸）
		if !filepath.IsLocal(l.File) {
			return false, false, fmt.Sprintf("定位路径 %s 非仓库内相对路径（拒绝穿越）", l.File)
		}
		full := filepath.Join(repo, l.File)
		info, err := os.Stat(full)
		if err != nil {
			return false, false, fmt.Sprintf("定位文件 %s 不在仓库内", l.File)
		}
		if info.IsDir() {
			return false, false, fmt.Sprintf("定位路径 %s 是目录不是文件", l.File)
		}
		// 行号必须为正且不超过文件实际行数（防伪造行号绕过有效定位）
		if l.Line > countLines(full) {
			return false, false, fmt.Sprintf("定位行号 %d 超出 %s 文件行数", l.Line, l.File)
		}
	}
	// 改动文件清单同样拒绝穿越路径
	for _, f := range fa.ChangedFiles {
		if !filepath.IsLocal(f) {
			return false, false, fmt.Sprintf("改动文件路径 %s 非仓库内相对路径（拒绝穿越）", f)
		}
	}
	if fa.TestEvidence.BeforeFail.Command == "" || fa.TestEvidence.BeforeFail.Output == "" ||
		fa.TestEvidence.AfterPass.Command == "" || fa.TestEvidence.AfterPass.Output == "" {
		return false, false, "缺改前失败加改后通过测试证据"
	}
	// 真机验证判定
	for _, f := range fa.ChangedFiles {
		for _, hot := range []string{"android/app/", "macos/App/", "windows/App/"} {
			if strings.HasPrefix(f, hot) {
				deviceRequired = true
			}
		}
	}
	if deviceRequired {
		dv := fa.DeviceVerification
		if dv == nil {
			return false, true, "触及 app 层却缺真机验证标注"
		}
		if dv.VerifierModel == "" || dv.OriginModel == "" || dv.Steps == "" {
			return false, true, "真机验证标注不完整（验证机/原机/步骤必填）"
		}
		if dv.VerifierModel != dv.OriginModel || dv.VerifierAPI != dv.OriginAPI {
			if !strings.Contains(dv.CrossModelNote, "异机型验证") || !strings.Contains(dv.CrossModelNote, "原机未复现") {
				return false, true, "验证机与原机不一致时必须标注异机型验证与原机未复现"
			}
			if dv.OriginReproduced {
				return false, true, "原机未复现时 origin_reproduced 必须为 false"
			}
		}
	}
	return true, deviceRequired, ""
}

// unlocatableReason 预检剔除的未尝试理由（diagfix-locate-precheck）：无可映射帧，
// 不占名额、不进冷却（与「真选中后才定位失败」的 notAttemptedReason 区分）。
const unlocatableReason = "未尝试：无可映射帧，不占名额（归一化应用帧无法映射到仓库内真实源文件，已跳过、不进入冷却）"

// buildEntry 组装单簇条目。
func buildEntry(c *Cluster, info *TriageInfo, cs *ClusterState, sel *Selection, locations []Location,
	fa *FixAttempt, faValid bool, faReason string, branchMerged bool, mergedAt string, branchUnapproved bool, rules Rules, now time.Time) ReportEntry {
	e := ReportEntry{
		DiagID:             c.RepresentID,
		Kind:               c.Kind,
		VersionDist:        c.VersionDist,
		EventCount:         c.EventCount,
		FirstSeenAt:        c.FirstSeen.UTC().Format(time.RFC3339),
		LastSeenAt:         c.LastSeen.UTC().Format(time.RFC3339),
		Fingerprint:        c.Fingerprint,
		DaysSinceLastEvent: info.DaysSinceLastEvent,
		Triage:             info,
		Locations:          locations,
		RootCause:          "未尝试：本轮未对该簇发起修复尝试",
		ChangeSummary:      "未尝试：无改动",
		Risk:               "未评估：未尝试修复",
	}
	// 平台取代表 issue 平台
	for _, ci := range c.Issues {
		if ci.Issue.ID == c.RepresentID {
			e.Platform = ci.Issue.Platform
		}
	}
	// 四态（未批准分支的簇不转 recurring）
	e.RoundStatus = roundStatus(c, cs, faValid, branchMerged, mergedAt, branchUnapproved, now)

	isSelected := sel != nil && sel.Cluster.Fingerprint == c.Fingerprint

	switch {
	case info.Class == ClassEnvNoise:
		// 红线 5：环境噪音结论固定建议不修（预期瞬时状态），本 change 不实现任何降级
		e.Verdict = "suggest-no-fix"
		e.NotAttempted = true
		e.NotAttemptedReason = fmt.Sprintf("未尝试：环境噪音（命中模式「%s」，预期瞬时状态，降噪须单独成类单独评审）", info.MatchedPattern)
	case info.Class == ClassOutScope:
		e.Verdict = "suggest-no-fix"
		e.NotAttempted = true
		e.NotAttemptedReason = "未尝试：平台范围外（非 dsh-anywhere 相关平台），只报告不进选择"
	case info.Class == ClassStale:
		e.Verdict = "suggest-observe"
		e.NotAttempted = true
		e.NotAttemptedReason = "未尝试：簇内无当前版本事件，历史无当前版本复现，观察即可"
	default: // defect
		if info.Unlocatable {
			// 预检剔除（diagfix-locate-precheck）：无可映射帧，不占名额、不进冷却
			e.Verdict = "suggest-observe"
			e.NotAttempted = true
			e.NotAttemptedReason = unlocatableReason
		} else if fa != nil {
			if faValid {
				e.RootCause = fa.RootCause
				e.ChangeSummary = fa.ChangeSummary
				e.TestEvidence = &fa.TestEvidence
				e.Risk = fa.Risk
				e.Verdict = "suggest-merge"
				if fa.DeviceVerification != nil {
					e.DeviceVerification = fa.DeviceVerification
				}
				for _, f := range fa.ChangedFiles {
					for _, hot := range []string{"android/app/", "macos/App/", "windows/App/"} {
						if strings.HasPrefix(f, hot) {
							e.NeedsDeviceVerification = true
						}
					}
				}
			} else {
				e.Verdict = "suggest-observe"
				e.NotAttempted = true
				e.NotAttemptedReason = "未尝试：fix-attempt 校验未通过——" + faReason
				e.RootCause = fa.RootCause
			}
		} else if branchMerged {
			// 已合入簇 verdict 取 suggest-observe、写明已合入（merged-verdict-observe-
			// with-reason）：suggest-merge 的语义是等待老板批准合并，已合入簇若保留会
			// 永远出现在待审批列表；「不回退」的实质伤害（被重选、被列为等待修复/
			// 待处置）由 fixed-observing 状态闸门关死
			e.Verdict = "suggest-observe"
			e.NotAttempted = true
			e.NotAttemptedReason = "未尝试：修复分支已合入 dev（对账确认，合并时间 " + mergedAt + "）；继续观察"
		} else if isSelected {
			if fa == nil && faReason != "" && !strings.Contains(faReason, "无 fix-attempt 回填") {
				// fix-attempt 存在但损坏：显式拒绝原因（「无回填」是正常未修复，不算损坏）
				e.Verdict = "suggest-observe"
				e.NotAttempted = true
				e.NotAttemptedReason = "未尝试：" + faReason
			} else if len(locations) > 0 {
				e.Verdict = "suggest-observe"
				e.NotAttempted = true
				e.NotAttemptedReason = "未尝试：本轮已备 worktree 与分支，等待按 RUNBOOK 走 /strict-spec-bugfix 修复并回填 fix-attempt.json"
			} else {
				e.Verdict = "suggest-observe"
				e.NotAttempted = true
				e.NotAttemptedReason = notAttemptedReason(c)
			}
		} else {
			e.Verdict = "suggest-observe"
			e.NotAttempted = true
			e.NotAttemptedReason = "未尝试：单次串行一个 issue，本轮配额与排序未选中本簇，等待后续轮次"
		}
	}
	_ = rules
	return e
}

// sortEntries 报告按最近无新事件天数降权排序（默认 14 天，rules.json 可配）：
// 超过 demote_days 无新事件的簇降权排后；组内 block 级与当前版本活跃优先。
func sortEntries(entries []ReportEntry, rules Rules) {
	sevRank := map[string]int{"block": 0, "normal": 1, "": 2}
	sort.SliceStable(entries, func(i, j int) bool {
		di := entries[i].DaysSinceLastEvent >= rules.DemoteDays
		dj := entries[j].DaysSinceLastEvent >= rules.DemoteDays
		if di != dj {
			return !di // 未降权在前
		}
		si, sj := sevRank[entries[i].Triage.Severity], sevRank[entries[j].Triage.Severity]
		if si != sj {
			return si < sj
		}
		return entries[i].LastSeenAt > entries[j].LastSeenAt
	})
}

// pendingBranches 超过 unapproved_branch_days 未批准的分支（不自动删除，单列待处置）。
func pendingBranches(st *State, rules Rules, now time.Time) []PendingBranchInfo {
	var out []PendingBranchInfo
	for branch, rec := range st.Branches {
		if rec.Approved {
			continue
		}
		created, err := time.Parse(time.RFC3339, rec.CreatedAt)
		if err != nil {
			continue
		}
		age := int(now.Sub(created).Hours() / 24)
		if age > rules.UnapprovedBranchDays {
			out = append(out, PendingBranchInfo{Branch: branch, CreatedAt: rec.CreatedAt, Issue: rec.Issue, AgeDays: age})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].AgeDays > out[j].AgeDays })
	return out
}

// generateReport 组装整轮报告（含 fix-attempt 校验与四态）。
func generateReport(col *Collected, clusters []*Cluster, triaged map[string]*TriageInfo, sel *Selection,
	st *State, rules Rules, repo, worktree, currentVersion string, now time.Time) *Report {
	rep := &Report{
		Date:           now.Format("2006-01-02"),
		GeneratedAt:    now.UTC().Format(time.RFC3339),
		CurrentVersion: currentVersion,
		TotalOpen:      len(col.Issues),
		ClusterCount:   len(clusters),
	}
	var selBranch, selWt string
	if sel != nil {
		if rec, ok := st.Branches["fix/diag-"+sel.Cluster.RepresentID[:8]]; ok {
			selBranch = rec2BranchName(rec, sel.Cluster.RepresentID)
		}
		selWt = worktree
		rep.Selected = &SelectedInfo{
			Issue:       sel.Cluster.RepresentID,
			Fingerprint: sel.Cluster.Fingerprint,
			Severity:    sel.Triage.Severity,
			Branch:      selBranch,
			Worktree:    selWt,
		}
	}
	for _, c := range clusters {
		info := triaged[c.Fingerprint]
		if info == nil {
			continue
		}
		cs := st.Clusters[c.Fingerprint]
		var locations []Location
		var fa *FixAttempt
		faValid, faReason := false, ""
		isSelected := sel != nil && sel.Cluster.Fingerprint == c.Fingerprint
		if info.Class == ClassDefect && (isSelected || cs != nil) {
			// 选中簇：先定位（跳过外部内联帧）；已有 worktree 的簇读 fix-attempt
			// 预检已判无可映射帧的簇不再重复定位（同一函数，结果必然为空）
			if !info.Unlocatable {
				locations = locateClusterFn(repo, c)
			}
			if isSelected {
				// 赋值给外层 fa（不得用 := 遮蔽——出块后 buildEntry 靠它产出建议合并）
				var faLoadErr error
				fa, faLoadErr = loadFixAttempt(worktree)
				if faLoadErr != nil {
					// 损坏的回填显式拒绝，绝不静默当作无回填
					faValid, faReason = false, "fix-attempt.json 读取失败——"+faLoadErr.Error()
					fa = nil
				} else {
					var devReq bool
					faValid, devReq, faReason = validateFixAttempt(repo, fa, rules)
					_ = devReq
				}
			}
		}
		// 分支记录关联判定统一走 matchClusterBranch（终审阻塞 3：簇内任一 issue
		// 匹配，防 RepresentID 漂移漏配；branchMerged、branchUnapproved、对账簇固定、
		// 守卫关联四处同一实现，消灭同轮口径分叉）
		_, rec := matchClusterBranch(c, st.Branches)
		branchUnapproved := rec != nil && !rec.Approved
		branchMerged, mergedAt := false, ""
		if rec != nil && rec.Approved && rec.MergedAt != "" {
			if mt, err := time.Parse(time.RFC3339, rec.MergedAt); err == nil {
				branchMerged = true
				mergedAt = mt.Format(time.RFC3339)
			}
		}
		entry := buildEntry(c, info, cs, sel, locations, fa, faValid, faReason, branchMerged, mergedAt, branchUnapproved, rules, now)
		entry.Selected = isSelected
		if info.Class == ClassDefect && !info.HasCurrentVersion {
			// stale 簇不应到这里（分诊已归类），防御性处理
			entry.Verdict = "suggest-observe"
		}
		rep.Entries = append(rep.Entries, entry)
	}
	sortEntries(rep.Entries, rules)
	rep.NoLocatableDefect = allDefectsUnlocatable(clusters, triaged, sel, st, rules, now)
	rep.PendingBranches = pendingBranches(st, rules, now)
	return rep
}

// allDefectsUnlocatable 「今日无可定位缺陷」的精确边界（no-locatable-defect-boundary）：
// sel 非空时恒为 false（被选中即证明存在通过预检的可定位候选）。这条守卫必须显式写出、
// 不能靠事后重算 eligible：generateReport 运行时，选中且定位失败的簇已被 round.go 写成
// not-attempted 且 verdict_at 为本轮时刻，selectable 对它变为 false、不再计入；若同时存在
// 不可定位的兄弟簇就会误判为「全部不可定位」。sel 为空时：当日至少 1 条 defect 候选通过
// 状态闸门进入预检（与 selectIssue 的候选集合同一口径），且全部被预检剔除（带 Unlocatable）。
// 当日没有 defect 候选、或候选全在待审/观察中被闸门挡下时为 false——那两种情况走原
// 「无可流转候选或当日配额已满」文案。
func allDefectsUnlocatable(clusters []*Cluster, triaged map[string]*TriageInfo, sel *Selection, st *State, rules Rules, now time.Time) bool {
	if sel != nil {
		// 本轮选中了通过预检的簇：即使它正式定位失败，也不是「今日无可定位缺陷」
		return false
	}
	eligible, unlocatable := 0, 0
	for _, c := range clusters {
		info := triaged[c.Fingerprint]
		if info == nil || info.Class != ClassDefect || !selectable(st.Clusters[c.Fingerprint], rules, now) {
			continue
		}
		eligible++
		if info.Unlocatable {
			unlocatable++
		}
	}
	return eligible >= 1 && eligible == unlocatable
}

func rec2BranchName(rec *BranchRecord, issueID string) string {
	return "fix/diag-" + issueID[:8]
}

// writeReportFiles 落盘四件产物：report.json（原值，0600 仅本地）、report.md、
// summary-group.md、feishu-card.json（出站全部脱敏；卡片在字段级先脱敏再 Marshal）。
func writeReportFiles(dir string, rep *Report, sel *Selection) (reportDir string, err error) {
	reportDir = filepath.Join(dir, "reports", rep.Date)
	if err := os.MkdirAll(reportDir, 0o700); err != nil {
		return "", err
	}
	// report.json：本地原值（排障用），含未脱敏数据故 0600
	rj, err := json.MarshalIndent(rep, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(reportDir, "report.json"), rj, 0o600); err != nil {
		return "", err
	}
	// report.md / summary-group.md：纯文本全文脱敏；feishu-card.json 字段级脱敏后 Marshal
	md := RedactText(renderReportMD(rep))
	if err := os.WriteFile(filepath.Join(reportDir, "report.md"), []byte(md), 0o644); err != nil {
		return "", err
	}
	summary := RedactText(renderSummaryMD(rep))
	if err := os.WriteFile(filepath.Join(reportDir, "summary-group.md"), []byte(summary), 0o644); err != nil {
		return "", err
	}
	card := renderFeishuCardJSON(rep)
	if err := os.WriteFile(filepath.Join(reportDir, "feishu-card.json"), []byte(card), 0o644); err != nil {
		return "", err
	}
	return reportDir, nil
}
