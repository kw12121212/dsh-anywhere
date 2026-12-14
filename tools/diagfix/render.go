package main

import (
	"encoding/json"
	"fmt"
	"strings"
)

// renderReportMD 人类可读报告（文本会过出站脱敏层）。
func renderReportMD(rep *Report) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# dsh-anywhere 诊断分诊日报 %s\n\n", rep.Date)
	fmt.Fprintf(&b, "- 当前版本：%s\n", rep.CurrentVersion)
	fmt.Fprintf(&b, "- open 条目：%d，聚簇后 %d 簇\n", rep.TotalOpen, rep.ClusterCount)
	if rep.Selected != nil {
		fmt.Fprintf(&b, "- 本轮选中：%s（%s 级）\n", rep.Selected.Issue, rep.Selected.Severity)
		if rep.Selected.Branch != "" {
			fmt.Fprintf(&b, "- 已备分支：%s\n", rep.Selected.Branch)
		}
	} else {
		b.WriteString("- 本轮选中：无（无可流转候选或当日配额已满）\n")
	}
	if rep.NoLocatableDefect {
		fmt.Fprintf(&b, "- %s\n", renderNoLocatableLine(rep))
	}
	b.WriteString("\n## 簇明细（按最近无新事件天数降权排序）\n\n")
	for i, e := range rep.Entries {
		fmt.Fprintf(&b, "### %d. %s\n\n", i+1, e.DiagID)
		fmt.Fprintf(&b, "- 平台/类别：%s / %s（%s，严重度 %s）\n", e.Platform, e.Kind, e.Triage.Class, e.Triage.Severity)
		fmt.Fprintf(&b, "- 版本分布：%s，共 %d 次\n", fmtVersions(e.VersionDist), e.EventCount)
		fmt.Fprintf(&b, "- 首次/最后出现：%s / %s\n", e.FirstSeenAt, e.LastSeenAt)
		fmt.Fprintf(&b, "- 堆栈指纹：%s\n", e.Fingerprint)
		fmt.Fprintf(&b, "- 本轮状态：%s（最近无新事件 %d 天）\n", e.RoundStatus, e.DaysSinceLastEvent)
		if len(e.Locations) > 0 {
			for _, l := range e.Locations {
				fmt.Fprintf(&b, "- 文件行定位：%s:%d（帧 %s）\n", l.File, l.Line, l.Frame)
			}
		}
		fmt.Fprintf(&b, "- 根因判断：%s\n", e.RootCause)
		fmt.Fprintf(&b, "- 改动摘要：%s\n", e.ChangeSummary)
		if e.TestEvidence != nil {
			fmt.Fprintf(&b, "- 测试证据（改前失败）：%s → %s\n", e.TestEvidence.BeforeFail.Command, firstLine(e.TestEvidence.BeforeFail.Output))
			fmt.Fprintf(&b, "- 测试证据（改后通过）：%s → %s\n", e.TestEvidence.AfterPass.Command, firstLine(e.TestEvidence.AfterPass.Output))
		}
		fmt.Fprintf(&b, "- 风险：%s\n", e.Risk)
		fmt.Fprintf(&b, "- 结论：%s\n", verdictCN(e.Verdict))
		if e.NotAttempted {
			fmt.Fprintf(&b, "- %s\n", e.NotAttemptedReason)
		}
		if e.NeedsDeviceVerification {
			dv := e.DeviceVerification
			if dv != nil {
				fmt.Fprintf(&b, "- 真机验证：验证机 %s / API %d；原机 %s / API %d\n", dv.VerifierModel, dv.VerifierAPI, dv.OriginModel, dv.OriginAPI)
				if dv.CrossModelNote != "" {
					fmt.Fprintf(&b, "  - %s\n", dv.CrossModelNote)
				}
				fmt.Fprintf(&b, "  - 原机是否复现：%v\n", dv.OriginReproduced)
			}
		}
		b.WriteString("\n")
	}
	// 版本匹配检查节（diagfix-cooldown-version-check）：四端已测基线 vs 本机实际
	b.WriteString(renderVersionMD(rep.VersionCheck))
	// 状态对账节：零动作不渲染（reconcile-visible-in-report）；feishu-card 不动
	if len(rep.Reconciled) > 0 {
		b.WriteString("## 状态对账\n\n")
		b.WriteString("以下分支记录已按 git 真实状态自动对账（幂等；删 worktree 与回填不回退）：\n\n")
		for _, a := range rep.Reconciled {
			fmt.Fprintf(&b, "- 分支 %s（issue %s）：%s\n", a.Branch, a.Issue, a.Note)
		}
		b.WriteString("\n")
	}
	// 待处置节：存在超 3 天未批准分支时必须渲染（分支、创建时间、涉及 issue），不自动删除
	if len(rep.PendingBranches) > 0 {
		b.WriteString("## 待处置：超期未批准分支\n\n")
		b.WriteString("以下分支超过留存期未获批准，待老板决定删或留（不自动删除）：\n\n")
		for _, p := range rep.PendingBranches {
			fmt.Fprintf(&b, "- 分支 %s（创建于 %s，已 %d 天，涉及 issue %s）\n", p.Branch, p.CreatedAt, p.AgeDays, p.Issue)
		}
		b.WriteString("\n")
	}
	return b.String()
}

// renderSummaryMD 群摘要（短，供会话粘贴，文本过脱敏）。
func renderSummaryMD(rep *Report) string {
	var b strings.Builder
	fmt.Fprintf(&b, "【诊断日报 %s】diagserve open %d 条 → %d 簇；", rep.Date, rep.TotalOpen, rep.ClusterCount)
	noise, stale, oos, defect := 0, 0, 0, 0
	for _, e := range rep.Entries {
		switch e.Triage.Class {
		case ClassEnvNoise:
			noise++
		case ClassStale:
			stale++
		case ClassOutScope:
			oos++
		case ClassDefect:
			defect++
		}
	}
	fmt.Fprintf(&b, "噪音 %d / 历史无复现 %d / 范围外 %d / 缺陷候选 %d；", noise, stale, oos, defect)
	if rep.Selected != nil {
		fmt.Fprintf(&b, "本轮流转 issue %s（%s 级，分支 %s）。", rep.Selected.Issue, rep.Selected.Severity, rep.Selected.Branch)
	} else {
		b.WriteString("本轮无流转。")
		if rep.NoLocatableDefect {
			fmt.Fprintf(&b, "%s。", renderNoLocatableLine(rep))
		}
	}
	if len(rep.PendingBranches) > 0 {
		fmt.Fprintf(&b, "⚠ %d 条超期未批准分支待处置。", len(rep.PendingBranches))
	}
	if len(rep.Reconciled) > 0 {
		fmt.Fprintf(&b, "状态对账 %d 条（已合入分支自动置已批准，簇固定观察）。", len(rep.Reconciled))
	}
	if line := renderVersionSummary(rep.VersionCheck); line != "" {
		fmt.Fprintf(&b, "%s。", line)
	}
	b.WriteString("\n")
	return b.String()
}

// cardJSON 是 notify-feishu card 的固定 schema（title/tone/subtitle/kpis/sections/footer/link）。
type cardJSON struct {
	Title    string        `json:"title"`
	Tone     string        `json:"tone,omitempty"`
	Subtitle string        `json:"subtitle,omitempty"`
	Kpis     []cardKpi     `json:"kpis,omitempty"`
	Sections []cardSection `json:"sections,omitempty"`
	Footer   string        `json:"footer,omitempty"`
	Link     *cardLink     `json:"link,omitempty"`
}

type cardKpi struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

type cardSection struct {
	Type    string   `json:"type"`
	Heading string   `json:"heading"`
	Items   []string `json:"items,omitempty"`
}

type cardLink struct {
	Text string `json:"text"`
	URL  string `json:"url"`
}

// renderFeishuCardJSON 飞书卡片 JSON（按团队规范：结构化数据交给 notify-feishu 渲染）。
// 每个字符串字段在进入结构体前过 RedactText，再 json.Marshal——
// 绝不对已序列化的 JSON 做正则替换（转义引号会让凭据正则失效并打坏 JSON 语法）。
func renderFeishuCardJSON(rep *Report) string {
	card := cardJSON{
		Title:    RedactText(fmt.Sprintf("dsh-anywhere 诊断分诊日报 %s", rep.Date)),
		Tone:     "info",
		Subtitle: RedactText(fmt.Sprintf("当前版本 %s · diagserve open %d 条聚 %d 簇", rep.CurrentVersion, rep.TotalOpen, rep.ClusterCount)),
		Kpis:     []cardKpi{},
		Sections: []cardSection{},
		Footer:   "合并永远由老板批准后人工执行；本工具无 merge/push/tag 能力",
	}
	noise, stale, oos, defect, nofix, observe := 0, 0, 0, 0, 0, 0
	var fixable, watch []string
	for _, e := range rep.Entries {
		switch e.Triage.Class {
		case ClassEnvNoise:
			noise++
		case ClassStale:
			stale++
		case ClassOutScope:
			oos++
		case ClassDefect:
			defect++
		}
		switch e.Verdict {
		case "suggest-no-fix":
			nofix++
		case "suggest-observe":
			observe++
		}
		if e.Verdict == "suggest-merge" {
			fixable = append(fixable, fmt.Sprintf("%s：建议合并（%s）", e.DiagID, e.RootCause))
		}
	}
	card.Kpis = append(card.Kpis,
		cardKpi{Label: "缺陷候选", Value: fmt.Sprintf("%d", defect)},
		cardKpi{Label: "环境噪音", Value: fmt.Sprintf("%d", noise)},
		cardKpi{Label: "历史无复现", Value: fmt.Sprintf("%d", stale)},
		cardKpi{Label: "建议不修", Value: fmt.Sprintf("%d", nofix)},
	)
	if rep.Selected != nil {
		card.Sections = append(card.Sections, cardSection{
			Type:    "list",
			Heading: "本轮流转",
			Items:   []string{RedactText(fmt.Sprintf("issue %s（%s 级）已备 worktree 与分支 %s，待按 RUNBOOK 修复", rep.Selected.Issue, rep.Selected.Severity, rep.Selected.Branch))},
		})
	} else {
		flow := "无（无可流转候选或当日配额已满）"
		if rep.NoLocatableDefect {
			// 全部不可定位：「本轮流转」一节恰为固定文案（无原始诊断数据）
			flow = renderNoLocatableLine(rep)
		}
		card.Sections = append(card.Sections, cardSection{
			Type:    "text",
			Heading: "本轮流转",
			Items:   []string{flow},
		})
	}
	if len(fixable) > 0 {
		redacted := make([]string, 0, len(fixable))
		for _, s := range fixable {
			redacted = append(redacted, RedactText(s))
		}
		card.Sections = append(card.Sections, cardSection{Type: "list", Heading: "建议合并（等老板批准）", Items: redacted})
	}
	for _, e := range rep.Entries {
		if e.Triage.Class == ClassDefect && e.Verdict != "suggest-merge" {
			watch = append(watch, fmt.Sprintf("%s：%s", e.DiagID, e.NotAttemptedReason))
		}
	}
	if len(watch) > 0 {
		if len(watch) > 8 {
			watch = watch[:8]
			watch = append(watch, "……（详见 report.md）")
		}
		redacted := make([]string, 0, len(watch))
		for _, s := range watch {
			redacted = append(redacted, RedactText(s))
		}
		card.Sections = append(card.Sections, cardSection{Type: "list", Heading: "候选与观察（为什么不修见条目）", Items: redacted})
	}
	if sec := renderVersionCardSection(rep.VersionCheck); sec != nil {
		card.Sections = append(card.Sections, *sec)
	}
	if len(rep.PendingBranches) > 0 {
		items := []string{}
		for _, p := range rep.PendingBranches {
			items = append(items, RedactText(fmt.Sprintf("分支 %s（%d 天，issue %s）", p.Branch, p.AgeDays, p.Issue)))
		}
		card.Sections = append(card.Sections, cardSection{Type: "list", Heading: "⚠ 超期未批准分支待处置（不自动删除）", Items: items})
	}
	b, err := json.Marshal(card)
	if err != nil {
		return "{}"
	}
	return string(b)
}

// renderNoLocatableLine 全部不可定位时的固定文案（diagfix-locate-precheck；报告、群摘要与
// 飞书卡片「本轮流转」三处出口同一句）：N 为被预检剔除（Unlocatable）的条目数。
func renderNoLocatableLine(rep *Report) string {
	n := 0
	for _, e := range rep.Entries {
		if e.Triage != nil && e.Triage.Unlocatable {
			n++
		}
	}
	return fmt.Sprintf("今日无可定位缺陷：%d 个缺陷候选均无可映射帧，未占用名额、未进入冷却", n)
}

func fmtVersions(m map[string]int) string {
	if len(m) == 0 {
		return "-"
	}
	var parts []string
	for _, v := range sortedKeys(m) {
		parts = append(parts, fmt.Sprintf("%s×%d", v, m[v]))
	}
	return strings.Join(parts, ", ")
}

func sortedKeys(m map[string]int) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	for i := 0; i < len(keys); i++ {
		for j := i + 1; j < len(keys); j++ {
			if keys[j] < keys[i] {
				keys[i], keys[j] = keys[j], keys[i]
			}
		}
	}
	return keys
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

func verdictCN(v string) string {
	switch v {
	case "suggest-merge":
		return "建议合并（等老板批准后人工执行）"
	case "suggest-observe":
		return "建议观察"
	case "suggest-no-fix":
		return "建议不修"
	}
	return v
}
