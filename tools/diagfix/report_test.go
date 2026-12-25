package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// reportFixture 载入夹具并组装一次完整报告（含临时 repo 供定位）。
func reportFixture(t *testing.T) (*Report, []*Cluster, map[string]*TriageInfo, string) {
	t.Helper()
	repo := makeTempRepo(t)
	// 夹具定位需要同名源文件
	os.MkdirAll(filepath.Join(repo, "android", "app", "src", "main", "kotlin", "work", "keepwriting", "dshanywhere"), 0o755)
	for _, f := range []string{"RoomChatPage.kt", "BotChatPage.kt"} {
		os.WriteFile(filepath.Join(repo, "android", "app", "src", "main", "kotlin", "work", "keepwriting", "dshanywhere", f),
			[]byte(strings.Repeat("// x\n", 200)), 0o644)
	}
	col, err := collectIssues("", testSnapshot)
	if err != nil {
		t.Fatal(err)
	}
	clusters := buildClusters(col)
	rules, _ := loadRules("")
	triaged := triageAll(clusters, rules, "1.13.0", fixtureNow)
	st := newState()
	sel := selectIssue(clusters, triaged, st, rules, "1.13.0", fixtureNow)
	rep := generateReport(col, clusters, triaged, sel, st, rules, repo, "", "1.13.0", fixtureNow)
	return rep, clusters, triaged, repo
}

// TestReportFieldsComplete 字段完整性：每条目全部必填字段非空、结论三值之一、四态形态合法。
func TestReportFieldsComplete(t *testing.T) {
	rep, _, _, _ := reportFixture(t)
	if len(rep.Entries) != rep.ClusterCount || rep.TotalOpen != 17 {
		t.Fatalf("报告应覆盖全部簇：entries=%d clusters=%d total=17?%d", len(rep.Entries), rep.ClusterCount, rep.TotalOpen)
	}
	for _, e := range rep.Entries {
		switch {
		case e.DiagID == "", e.Platform == "", e.Kind == "":
			t.Errorf("条目缺 id/platform/kind: %+v", e)
		case len(e.VersionDist) == 0, e.EventCount == 0:
			t.Errorf("条目 %s 缺版本分布或次数", e.DiagID)
		case e.FirstSeenAt == "" || e.LastSeenAt == "":
			t.Errorf("条目 %s 缺首末时间", e.DiagID)
		case e.Fingerprint == "":
			t.Errorf("条目 %s 缺指纹", e.DiagID)
		case e.RootCause == "" || e.ChangeSummary == "" || e.Risk == "":
			t.Errorf("条目 %s 缺根因/改动摘要/风险", e.DiagID)
		}
		if e.Verdict != "suggest-merge" && e.Verdict != "suggest-observe" && e.Verdict != "suggest-no-fix" {
			t.Errorf("条目 %s 结论非法: %q", e.DiagID, e.Verdict)
		}
		if !strings.HasPrefix(e.RoundStatus, "new") && !strings.HasPrefix(e.RoundStatus, "recurring") &&
			!strings.HasPrefix(e.RoundStatus, "fixed-observing") && !strings.HasPrefix(e.RoundStatus, "observing") {
			t.Errorf("条目 %s 四态非法: %q", e.DiagID, e.RoundStatus)
		}
		if e.NotAttempted && e.NotAttemptedReason == "" {
			t.Errorf("条目 %s 未尝试必须显式填原因", e.DiagID)
		}
		if e.Triage == nil || e.Triage.DaysSinceLastEvent < 0 {
			t.Errorf("条目 %s 缺分诊证据或无新事件天数", e.DiagID)
		}
	}
}

// TestReportUnattemptedExplicit 未尝试条目显式填未尝试加原因；噪音结论固定建议不修（红线 5）。
func TestReportUnattemptedExplicit(t *testing.T) {
	rep, _, _, _ := reportFixture(t)
	noise := 0
	for _, e := range rep.Entries {
		if e.Triage.Class == ClassEnvNoise {
			noise++
			if e.Verdict != "suggest-no-fix" {
				t.Errorf("环境噪音 %s 结论必须固定建议不修，实际 %s", e.DiagID, e.Verdict)
			}
			if !e.NotAttempted || !strings.Contains(e.NotAttemptedReason, "环境噪音") {
				t.Errorf("噪音条目 %s 必须显式未尝试+原因", e.DiagID)
			}
		}
	}
	if noise != 5 {
		t.Errorf("夹具噪音条目应 5，实际 %d", noise)
	}
	// 无可修时说明每条为什么不修：全部条目要么有结论原因（Verdict 描述），要么 NotAttemptedReason
	for _, e := range rep.Entries {
		if e.Verdict == "suggest-observe" && !e.NotAttempted {
			t.Errorf("观察条目 %s 未尝试时必须有原因", e.DiagID)
		}
	}
}

// TestReportStatusTransition 四态转移单测：new → observing → fixed-observing → recurring。
func TestReportStatusTransition(t *testing.T) {
	now := fixtureNow
	c := &Cluster{
		Fingerprint: "fp", Kind: "crash", VersionDist: map[string]int{"1.13.0": 1},
		Platforms: map[string]bool{"dsh_android": true},
		LastSeen:  now.Add(-time.Hour),
	}
	// 无 state → new
	if got := roundStatus(c, nil, false, false, "", false, now); got != "new" {
		t.Errorf("无记录应 new，实际 %s", got)
	}
	// 有记录且无新事件 → observing-<N>d（N 按簇最近事件算）
	cs := &ClusterState{LastStatus: "new", LastSeen: now.AddDate(0, 0, -3).Format(time.RFC3339)}
	cStale := &Cluster{Fingerprint: "fp", LastSeen: now.AddDate(0, 0, -3)}
	if got := roundStatus(cStale, cs, false, false, "", false, now); got != "observing-3d" {
		t.Errorf("3 天无新事件应 observing-3d，实际 %s", got)
	}
	// 本轮回填 fix-attempt → fixed-observing
	if got := roundStatus(c, cs, true, false, "", false, now); got != "fixed-observing" {
		t.Errorf("回填修复应 fixed-observing，实际 %s", got)
	}
	// fixed-observing 后又出现新事件 → recurring
	cs2 := &ClusterState{LastStatus: "fixed-observing", FixedAt: now.AddDate(0, 0, -2).Format(time.RFC3339), LastSeen: now.AddDate(0, 0, -3).Format(time.RFC3339)}
	cLastAfter := &Cluster{Fingerprint: "fp", LastSeen: now.Add(-time.Hour)}
	if got := roundStatus(cLastAfter, cs2, false, false, "", false, now); got != "recurring" {
		t.Errorf("修后又有新事件应 recurring，实际 %s", got)
	}
	// 修后无新事件 → 观察中
	cNoNew := &Cluster{Fingerprint: "fp", LastSeen: now.AddDate(0, 0, -5)}
	if got := roundStatus(cNoNew, cs2, false, false, "", false, now); got != "observing-5d" {
		t.Errorf("修后无新事件应观察中，实际 %s", got)
	}
	// 未批准分支：fixed-observing 后又有新事件也不转 recurring（不撞自己 worktree）
	if got := roundStatus(cLastAfter, cs2, false, false, "", true, now); got == "recurring" {
		t.Error("未批准分支的簇不应转 recurring（等老板批准后再回池）")
	}
	// 已批准分支：同条件正常转 recurring
	if got := roundStatus(cLastAfter, cs2, false, false, "", false, now); got != "recurring" {
		t.Errorf("已批准分支修后又有新事件应 recurring，实际 %s", got)
	}
}

// TestReportFixAttemptGate fix-attempt 缺定位或缺测试证据时拒绝产出建议合并（红线 3 第二层）。
func TestReportFixAttemptGate(t *testing.T) {
	repo := makeTempRepo(t)
	rules, _ := loadRules("")
	mk := func(fa *FixAttempt) *FixAttempt { return fa }
	_ = mk
	// 无 fix-attempt → 拒绝
	ok, _, reason := validateFixAttempt(repo, nil, rules)
	if ok || reason != "无 fix-attempt 回填" {
		t.Errorf("无回填应拒绝: %v %q", ok, reason)
	}
	// 缺定位
	ok, _, reason = validateFixAttempt(repo, &FixAttempt{
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "x", Output: "fail"},
			AfterPass:  CommandOutput{Command: "x", Output: "pass"},
		},
	}, rules)
	if ok || !strings.Contains(reason, "文件行定位") {
		t.Errorf("缺定位应拒绝: %v %q", ok, reason)
	}
	// 定位文件不在仓库
	ok, _, _ = validateFixAttempt(repo, &FixAttempt{
		Locations: []Location{{File: "no/such.kt", Line: 3}},
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "x", Output: "fail"},
			AfterPass:  CommandOutput{Command: "x", Output: "pass"},
		},
	}, rules)
	if ok {
		t.Error("定位文件不在仓库应拒绝")
	}
	// 有定位缺测试证据
	ok, _, reason = validateFixAttempt(repo, &FixAttempt{
		Locations: []Location{{File: "src/RoomChatPage.kt", Line: 3}},
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "x", Output: ""},
			AfterPass:  CommandOutput{Command: "x", Output: "pass"},
		},
	}, rules)
	if ok || !strings.Contains(reason, "测试证据") {
		t.Errorf("缺改前失败证据应拒绝: %v %q", ok, reason)
	}
	// 齐备且不动 app 层 → 通过、无需真机
	fa := &FixAttempt{
		Locations: []Location{{File: "src/RoomChatPage.kt", Line: 3}},
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "x", Output: "fail"},
			AfterPass:  CommandOutput{Command: "x", Output: "pass"},
		},
		ChangedFiles: []string{"src/RoomChatPage.kt"},
	}
	ok, devReq, reason := validateFixAttempt(repo, fa, rules)
	if !ok || devReq || reason != "" {
		t.Errorf("非 app 层齐备应通过: %v %v %q", ok, devReq, reason)
	}
}

// TestReportDeviceVerification 触及 android/app 强制真机验证；异机型缺标注校验失败。
func TestReportDeviceVerification(t *testing.T) {
	repo := makeTempRepo(t)
	rules, _ := loadRules("")
	base := FixAttempt{
		Locations: []Location{{File: "src/RoomChatPage.kt", Line: 3}},
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "x", Output: "fail"},
			AfterPass:  CommandOutput{Command: "x", Output: "pass"},
		},
		RootCause: "rc", ChangeSummary: "cs", Risk: "r",
	}
	// 触及 android/app：必须真机验证
	fa := base
	fa.ChangedFiles = []string{"android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt"}
	ok, devReq, reason := validateFixAttempt(repo, &fa, rules)
	if ok || !devReq {
		t.Errorf("触及 android/app 应要求真机验证: ok=%v devReq=%v reason=%q", ok, devReq, reason)
	}
	if !strings.Contains(reason, "真机验证") {
		t.Errorf("拒绝原因应点真机验证缺失: %q", reason)
	}
	// 填了真机标注但异机型缺标注 → 失败
	fa.DeviceVerification = &DeviceVerificationReport{
		VerifierModel: "Redmi Note 5", VerifierAPI: 28,
		OriginModel: "PLR-AL50", OriginAPI: 31,
		Steps: "adb install & reproduce",
	}
	ok, _, reason = validateFixAttempt(repo, &fa, rules)
	if ok || !strings.Contains(reason, "异机型") {
		t.Errorf("异机型缺标注应失败: %v %q", ok, reason)
	}
	// 补齐异机型标注与原机未复现 → 通过
	fa.DeviceVerification.CrossModelNote = "异机型验证（验证机 Redmi Note 5 / API 28 vs 原机 PLR-AL50 / API 31），原机未复现"
	fa.DeviceVerification.OriginReproduced = false
	ok, devReq, reason = validateFixAttempt(repo, &fa, rules)
	if !ok || !devReq || reason != "" {
		t.Errorf("异机型标注齐备应通过: %v %v %q", ok, devReq, reason)
	}
	// 原机复现标记矛盾 → 失败
	fa.DeviceVerification.OriginReproduced = true
	if ok, _, _ := validateFixAttempt(repo, &fa, rules); ok {
		t.Error("原机未复现时 origin_reproduced=true 应失败")
	}
}

// TestReportDemoteSort 降权排序：最近无新事件超 14 天的簇排后（默认 14 天，rules 可配）。
func TestReportDemoteSort(t *testing.T) {
	rules, _ := loadRules("")
	now := fixtureNow
	mk := func(id string, days int, severity string) ReportEntry {
		last := now.AddDate(0, 0, -days)
		platform := "dsh_android"
		_ = platform
		return ReportEntry{
			DiagID: id, Platform: "dsh_android", Kind: "crash",
			VersionDist: map[string]int{"1.13.0": 1}, EventCount: 1,
			FirstSeenAt: last.Format(time.RFC3339), LastSeenAt: last.Format(time.RFC3339),
			Fingerprint: "fp-" + id, RoundStatus: "new",
			DaysSinceLastEvent: days,
			Triage:             &TriageInfo{Class: ClassDefect, Severity: severity, DaysSinceLastEvent: days},
			RootCause:          "r", ChangeSummary: "c", Risk: "k", Verdict: "suggest-observe",
		}
	}
	entries := []ReportEntry{
		mk("old-block", 30, "block"), // 30 天 → 降权
		mk("new-block", 1, "block"),
		mk("old-normal", 20, "normal"), // 降权
		mk("new-normal", 2, "normal"),
	}
	sortEntries(entries, rules)
	got := []string{entries[0].DiagID, entries[1].DiagID, entries[2].DiagID, entries[3].DiagID}
	want := []string{"new-block", "new-normal", "old-block", "old-normal"}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("排序不符: got %v want %v", got, want)
			break
		}
	}
	// rules 可配：demote_days=2 时 3 天的也降权
	rules2, _ := loadRules("")
	rules2.DemoteDays = 2
	entries2 := []ReportEntry{mk("a", 3, "block"), mk("b", 1, "block")}
	sortEntries(entries2, rules2)
	if entries2[0].DiagID != "b" {
		t.Errorf("demote_days=2 时 3 天无新事件应降权排后")
	}
}

// TestReportPendingBranches 存在超 3 天未批准分支时必须渲染待处置节（分支、创建时间、涉及 issue）。
func TestReportPendingBranches(t *testing.T) {
	rules, _ := loadRules("")
	now := fixtureNow
	st := newState()
	st.Branches["fix/diag-aaaaaaaa"] = &BranchRecord{
		CreatedAt: now.AddDate(0, 0, -5).UTC().Format(time.RFC3339), Issue: "aaaaaaaa-rest", Approved: false,
	}
	st.Branches["fix/diag-bbbbbbbb"] = &BranchRecord{
		CreatedAt: now.AddDate(0, 0, -1).UTC().Format(time.RFC3339), Issue: "bbbbbbbb-rest", Approved: false,
	}
	st.Branches["fix/diag-cccccccc"] = &BranchRecord{
		CreatedAt: now.AddDate(0, 0, -9).UTC().Format(time.RFC3339), Issue: "cccccccc-rest", Approved: true,
	}
	pb := pendingBranches(st, rules, now)
	if len(pb) != 1 {
		t.Fatalf("只有 5 天未批准分支应单列，实际 %d: %+v", len(pb), pb)
	}
	if pb[0].Branch != "fix/diag-aaaaaaaa" || pb[0].AgeDays != 5 {
		t.Errorf("待处置分支信息不符: %+v", pb[0])
	}
	// 渲染断言：report.md 含待处置节
	rep := &Report{
		Date: "2026-12-07", CurrentVersion: "1.13.0", TotalOpen: 1, ClusterCount: 1,
		PendingBranches: pb,
		Entries: []ReportEntry{{
			DiagID: "x", Platform: "dsh_android", Kind: "error", VersionDist: map[string]int{"1.13.0": 1},
			EventCount: 1, FirstSeenAt: "t", LastSeenAt: "t", Fingerprint: "f", RoundStatus: "new",
			Triage: &TriageInfo{Class: ClassEnvNoise, DaysSinceLastEvent: 0}, Verdict: "suggest-no-fix",
			RootCause: "r", ChangeSummary: "c", Risk: "k", NotAttempted: true, NotAttemptedReason: "环境噪音",
		}},
	}
	md := renderReportMD(rep)
	if !strings.Contains(md, "待处置") || !strings.Contains(md, "fix/diag-aaaaaaaa") || !strings.Contains(md, "5") {
		t.Errorf("超期分支必须渲染待处置节（分支/天数）:\n%s", md)
	}
	// 无超期分支不渲染该节
	rep.PendingBranches = nil
	if strings.Contains(renderReportMD(rep), "待处置") {
		t.Error("无超期分支不应渲染待处置节")
	}
}

// TestReportRedact 出站脱敏正反例与变体绕过断言（对齐 DiagText.sanitize 同源清单 + 扩展）。
func TestReportRedact(t *testing.T) {
	cases := []struct {
		name, in, want string
	}{
		{"token 查询参数", "see https://x.io/a?token=abc123&b=1", "see https://x.io/a?token=***&b=1"},
		{"URL user:pass", "https://user:secret@host/p", "https://***:***@host/p"},
		{"Authorization Bearer", "Authorization: Bearer eyJhbGciOi.x", "Authorization: Bearer ***"},
		{"Authorization Basic", "authorization: Basic dXNlcjpwYXNz", "authorization: Basic ***"},
		{"dsb_ 令牌", "key dsb_Ab12Cd34Ef56Gh78x", "key dsb_***"},
		{"DSH_SECRET KV", "DSH_SECRET_FOO=barbaz", "DSH_SECRET_FOO=***"},
		{"JSON secret 字段", `{"api_key": "val123"}`, `{"api_key": "***"}`},
		{"passphrase KV", `passphrase="my pass"`, `passphrase=***`},
		{"ts.net 主机", "来自 home.example.ts.net:13080", "来自 <HOST>:13080"},
		{"ts.net 大小写", "HOME.EXAMPLE.TS.NET 端口", "<HOST> 端口"},
		{"ts.net 尾点", "node phone.example.ts.net. done", "node <HOST> done"},
		{"私有 IP", "peer 100.100.1.2 down", "peer <PRIV-IP> down"},
		{"邮箱", "login user@example.com here", "login <EMAIL> here"},
		{"邮箱 + 变体", "user a+b@x.com ok", "user <EMAIL> ok"},
		{"邮箱 %40 变体", "user john.doe%40mail.com ok", "user <EMAIL> ok"},
	}
	for _, c := range cases {
		got := RedactText(c.in)
		if got != c.want {
			t.Errorf("%s: RedactText(%q) = %q, want %q", c.name, c.in, got, c.want)
		}
	}
	// 反例：非 100.64/10 网段与普通文本不动
	if got := RedactText("100.63.1.2 and 100.128.1.2"); got != "100.63.1.2 and 100.128.1.2" {
		t.Errorf("100.63/100.128 不在 100.64.0.0/10 内，不应替换: %q", got)
	}
	if got := RedactText("index: 198, size: 110"); strings.Contains(got, "***") || strings.Contains(got, "<") {
		t.Errorf("普通崩溃消息不应误伤: %q", got)
	}
	// 变体绕过断言：大小写 token=、单引号 KV、混排
	if got := RedactText("url?TOKEN=xyz"); strings.Contains(got, "xyz") || !strings.Contains(got, "token=***") {
		t.Errorf("大小写变体 token= 应脱敏: %q", got)
	}
	if got := RedactText("secret='hunter2'"); !strings.Contains(got, "***") {
		t.Errorf("单引号 KV 凭据应脱敏: %q", got)
	}
}

// TestReportFilesWritten 四件产物落盘；出站三件过脱敏、report.json 保留原值。
func TestReportFilesWritten(t *testing.T) {
	rep, _, _, repo := reportFixture(t)
	// 注入含敏感信息的簇（模拟 title 带内网 URL 的真实形态）
	rep.Entries[0].RootCause = "来自 home.example.ts.net:13080，登录 user@example.com"
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	rdir, err := writeReportFiles(dir, rep, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"report.json", "report.md", "summary-group.md", "feishu-card.json"} {
		if _, err := os.Stat(filepath.Join(rdir, f)); err != nil {
			t.Errorf("产物 %s 未落盘: %v", f, err)
		}
	}
	// feishu-card.json 是合法 JSON 且过脱敏
	cb, _ := os.ReadFile(filepath.Join(rdir, "feishu-card.json"))
	var card cardJSON
	if err := json.Unmarshal(cb, &card); err != nil {
		t.Fatalf("feishu-card.json 非法: %v\ncard=%s", err, cb)
	}
	if card.Title == "" {
		t.Error("卡片必须有 title")
	}
	if strings.Contains(string(cb), "ts.net") {
		t.Errorf("卡片文本应脱敏 ts.net 主机: %s", cb)
	}
	// md 不含真实主机/邮箱
	mb, _ := os.ReadFile(filepath.Join(rdir, "report.md"))
	if strings.Contains(string(mb), "ts.net") || strings.Contains(string(mb), "@example.com") {
		t.Error("report.md 出站必须脱敏")
	}
	_ = fmt.Sprint()
}

// TestReportFixAttemptPathTraversal 修复 #4 回归锁：路径穿越、绝对路径、目录、
// 伪造行号都必须拒绝。
func TestReportFixAttemptPathTraversal(t *testing.T) {
	repo := makeTempRepo(t)
	rules, _ := loadRules("")
	base := FixAttempt{
		Locations: []Location{{File: "src/RoomChatPage.kt", Line: 3}},
		TestEvidence: TestEvidence{
			BeforeFail: CommandOutput{Command: "x", Output: "fail"},
			AfterPass:  CommandOutput{Command: "x", Output: "pass"},
		},
		ChangedFiles: []string{"src/RoomChatPage.kt"},
	}
	// 相对路径穿越
	fa := base
	fa.Locations[0].File = "../../../../etc/hosts"
	if ok, _, reason := validateFixAttempt(repo, &fa, rules); ok || !strings.Contains(reason, "穿越") {
		t.Errorf("路径穿越应拒绝: ok=%v reason=%q", ok, reason)
	}
	// 绝对路径
	fa.Locations[0].File = "/etc/hosts"
	if ok, _, reason := validateFixAttempt(repo, &fa, rules); ok || !strings.Contains(reason, "穿越") {
		t.Errorf("绝对路径应拒绝: ok=%v reason=%q", ok, reason)
	}
	// 行号超文件行数（RoomChatPage.kt 夹具 150 行）
	fa.Locations[0].File = "src/RoomChatPage.kt"
	fa.Locations[0].Line = 99999
	if ok, _, reason := validateFixAttempt(repo, &fa, rules); ok || !strings.Contains(reason, "超出") {
		t.Errorf("伪造行号应拒绝: ok=%v reason=%q", ok, reason)
	}
	// 改动文件清单穿越同样拒绝
	fa.Locations[0].Line = 3
	fa.ChangedFiles = []string{"../outside.kt"}
	if ok, _, reason := validateFixAttempt(repo, &fa, rules); ok || !strings.Contains(reason, "穿越") {
		t.Errorf("改动文件穿越应拒绝: ok=%v reason=%q", ok, reason)
	}
	// 合法路径仍通过
	fa.ChangedFiles = []string{"src/RoomChatPage.kt"}
	if ok, _, reason := validateFixAttempt(repo, &fa, rules); !ok {
		t.Errorf("合法回填应通过: %q", reason)
	}
}

// TestLocateZeroLineSkipped 修复 #4 回归锁：括号内无行号（line 0）不是有效定位证据。
func TestLocateZeroLineSkipped(t *testing.T) {
	repo := makeTempRepo(t)
	stack := "\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$1.invoke(RoomChatPage.kt)"
	if locs := locateFrames(repo, stack); len(locs) != 0 {
		t.Errorf("无行号帧应跳过不作为定位证据，实际 %+v", locs)
	}
}

// TestReportCardJSONSecretNoLeak 修复 #1 回归锁：卡片字段注入凭据原文（含转义引号
// JSON、%3D 编码、access_token）后，落盘卡片既是合法 JSON 又零原文泄漏。
func TestReportCardJSONSecretNoLeak(t *testing.T) {
	rep, _, _, repo := reportFixture(t)
	// 注入：JSON 转义引号凭据、passphrase 带空格 KV、%3D 编码 token、access_token
	needle := `leak1={"api_key":"SUPERSECRET123"} leak2=passphrase="my secret pass" ` +
		`leak3=https://x.io/?token%3DTOK999&x=1 leak4=access_token=ACC888 leak5=dsb_Ab12Cd34Ef78Gh90`
	for i := range rep.Entries {
		rep.Entries[i].RootCause = needle
		rep.Entries[i].NotAttemptedReason = needle
	}
	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	rdir, err := writeReportFiles(dir, rep, nil)
	if err != nil {
		t.Fatal(err)
	}
	cb, err := os.ReadFile(filepath.Join(rdir, "feishu-card.json"))
	if err != nil {
		t.Fatal(err)
	}
	// 合法 JSON（先脱敏字段再 Marshal 的语义保证）
	var card cardJSON
	if err := json.Unmarshal(cb, &card); err != nil {
		t.Fatalf("落盘卡片必须是合法 JSON: %v\n%s", err, cb)
	}
	// 零原文泄漏
	for _, secret := range []string{"SUPERSECRET123", "my secret pass", "TOK999", "ACC888", "Ab12Cd34Ef78Gh90"} {
		if strings.Contains(string(cb), secret) {
			t.Errorf("卡片泄漏凭据原文 %q", secret)
		}
	}
	// report.md / summary-group.md 同样零泄漏
	mb, _ := os.ReadFile(filepath.Join(rdir, "report.md"))
	sb, _ := os.ReadFile(filepath.Join(rdir, "summary-group.md"))
	for _, f := range []struct {
		name string
		b    []byte
	}{{"report.md", mb}, {"summary-group.md", sb}} {
		for _, secret := range []string{"SUPERSECRET123", "TOK999", "ACC888"} {
			if strings.Contains(string(f.b), secret) {
				t.Errorf("%s 泄漏凭据原文 %q", f.name, secret)
			}
		}
	}
}
