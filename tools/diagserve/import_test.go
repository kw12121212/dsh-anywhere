package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

// TestImportTier1PreservesIDsAndCounts 覆盖 history-import-id-preserving（import-preserves-ids-and-counts）：
// 使用 diagfix 同源夹具（含 open + 1 条模拟 resolved + 2 条非 dsh android）经注入 pcaRunner 走一级导出，
// 验证原 id/状态/事件数/时间戳原样保留、非 dsh 平台被过滤、分页完整、重复导入幂等、对 pca 仅只读命令。
func TestImportTier1PreservesIDsAndCounts(t *testing.T) {
	snap := loadDiagfixSnapshot(t)
	allIssues := make([]Issue, len(snap.List.Issues))
	copy(allIssues, snap.List.Issues)
	shows := make(map[string]IssueDetail, len(snap.Shows))
	for k, v := range snap.Shows {
		shows[k] = v
	}

	// 把第一条 dsh issue 设为 resolved，测试 open+resolved 双向导出与保留
	resolvedAt := "2026-12-07T10:00:00.000Z"
	resolvedID := ""
	wantDshCount := 0
	wantEventTotal := 0
	for i := range allIssues {
		if validPlatform(allIssues[i].Platform) {
			if resolvedID == "" {
				allIssues[i].Status = StatusResolved
				allIssues[i].ResolvedAt = &resolvedAt
				allIssues[i].Version = 2
				resolvedID = allIssues[i].ID
				d := shows[resolvedID]
				d.Issue = allIssues[i]
				shows[resolvedID] = d
			}
			wantDshCount++
			wantEventTotal += len(shows[allIssues[i].ID].Events)
		}
	}

	var invoked [][]string
	runner := func(bin string, args ...string) ([]byte, error) {
		invoked = append(invoked, append([]string{bin}, args...))
		if len(args) >= 2 && args[0] == "diag" && args[1] == "list" {
			status, platform, cursor := "", "", ""
			for i := 2; i < len(args); i++ {
				switch args[i] {
				case "--status":
					status = args[i+1]
					i++
				case "--platform":
					platform = args[i+1]
					i++
				case "--cursor":
					cursor = args[i+1]
					i++
				}
			}
			var matched []Issue
			for _, iss := range allIssues {
				if status != "" && status != "all" && iss.Status != status {
					continue
				}
				if platform != "" && platform != "all" && iss.Platform != platform {
					continue
				}
				matched = append(matched, iss)
			}
			// 对 dsh_android open 模拟 2 页分页（每页 5 条）
			start := 0
			if cursor == "page2" {
				start = 5
			}
			page := IssuePage{Issues: []Issue{}}
			if start < len(matched) {
				end := len(matched)
				if status == "open" && platform == PlatformDshAndroid && start == 0 && len(matched) > 5 {
					end = 5
					page.NextCursor = "page2"
				}
				page.Issues = matched[start:end]
			}
			return json.Marshal(page)
		}
		if len(args) >= 3 && args[0] == "diag" && args[1] == "show" {
			d, ok := shows[args[2]]
			if !ok {
				return nil, errors.New("not found")
			}
			return json.Marshal(d)
		}
		return nil, errors.New("unexpected pca command")
	}

	deps := importDeps{
		runPca:     runner,
		resolvePca: func(string) (string, error) { return "/fake/pca", nil },
		httpClient: newHTTPClient(),
	}

	// 验证 --store 直写模式
	storePath := filepath.Join(t.TempDir(), "imported.json")
	var out, errb bytes.Buffer
	code := runImport("", "", "", storePath, true, deps, &out, &errb)
	if code != 0 {
		t.Fatalf("import 失败(%d): %s", code, errb.String())
	}
	var rep ImportReport
	if err := json.Unmarshal(out.Bytes(), &rep); err != nil {
		t.Fatalf("import 输出非法 JSON: %v\n%s", err, out.String())
	}
	if rep.TierUsed != "tier1_cli_status" || rep.Scope != "all" || !rep.Verified {
		t.Fatalf("导入摘要异常: %+v", rep)
	}
	if rep.ExportedIssues != wantDshCount || rep.ImportedIssues != wantDshCount || rep.VerifiedIssues != wantDshCount {
		t.Fatalf("导入与核对条数不符: got=%+v want=%d", rep, wantDshCount)
	}
	if rep.ExportedResolvedIssues != 1 || rep.ExportedOpenIssues != wantDshCount-1 {
		t.Fatalf("open/resolved 分布不符: %+v", rep)
	}
	if rep.VerifiedEvents != wantEventTotal {
		t.Fatalf("核对事件总数不符: got=%d want=%d", rep.VerifiedEvents, wantEventTotal)
	}

	// 核对 pca 只收到了只读命令（list / show）
	for _, cmd := range invoked {
		if len(cmd) < 3 || cmd[1] != "diag" || (cmd[2] != "list" && cmd[2] != "show") {
			t.Errorf("对 pca 调用了非只读命令: %v", cmd)
		}
	}

	// 确认原 id、时间戳、事件计数、resolved 状态逐条原样保留，且非 dsh 平台未导入
	st, err := OpenStore(storePath, discardLogger())
	if err != nil {
		t.Fatal(err)
	}
	allPage, _ := st.List(Query{Status: "all", Limit: 200})
	if len(allPage.Issues) != wantDshCount {
		t.Fatalf("存储中应恰有 %d 条 dsh issue，实际 %d", wantDshCount, len(allPage.Issues))
	}
	var openSample IssueDetail
	var resolvedSample IssueDetail
	for _, want := range allIssues {
		if !validPlatform(want.Platform) {
			if _, err := st.Get(want.ID); err == nil {
				t.Errorf("非 dsh issue %s (%s) 不应被导入", want.ID, want.Platform)
			}
			continue
		}
		got, err := st.Get(want.ID)
		if err != nil {
			t.Fatalf("导出 dsh issue %s 未按原 id 保留: %v", want.ID, err)
		}
		if got.Issue.FirstSeenAt != want.FirstSeenAt ||
			got.Issue.LastSeenAt != want.LastSeenAt ||
			got.Issue.EventCount != want.EventCount ||
			got.Issue.Status != want.Status ||
			got.Issue.LastAppVersion != want.LastAppVersion {
			t.Errorf("issue %s 导入后时间戳或摘要字段失真: got=%+v want=%+v", want.ID, got.Issue, want)
		}
		if want.ID == resolvedID {
			resolvedSample = got
		} else if openSample.Issue.ID == "" && len(got.Events) > 0 {
			openSample = got
		}
	}
	if resolvedSample.Issue.Status != StatusResolved || resolvedSample.Issue.ResolvedAt == nil {
		t.Fatalf("resolved issue 未按原 id/状态保留: %+v", resolvedSample)
	}

	// 迁移后指纹连续性：同指纹新事件必须并入原 imported open issue id（不裂簇），
	// 且晚于 resolved_at 的同指纹新事件必须按原 id 自动重开已导入的 resolved issue。
	openEv := openSample.Events[0]
	followOpen := Report{
		ID:             fixedUUID(950),
		Kind:           openEv.Kind,
		Platform:       openEv.Platform,
		OccurredAt:     "2026-12-08T15:00:00.000Z",
		AppVersionName: "1.14.1",
		AppVersionCode: 11401,
		Device:         openEv.Device,
		OSVersion:      openEv.OSVersion,
		Thread:         openEv.Thread,
		Message:        openEv.Message,
		StackTrace:     openEv.StackTrace,
		Breadcrumbs:    []string{"post-migration"},
	}
	if res, err := st.Submit([]Report{followOpen}, Source{}); err != nil || res.Accepted != 1 {
		t.Fatalf("迁移后提交同指纹新事件失败: %+v %v", res, err)
	}
	afterOpen, err := st.Get(openSample.Issue.ID)
	if err != nil {
		t.Fatal(err)
	}
	if afterOpen.Issue.EventCount != openSample.Issue.EventCount+1 {
		t.Errorf("同指纹新事件应并入原 imported issue %s（event_count %d -> %d），实际 %d",
			openSample.Issue.ID, openSample.Issue.EventCount, openSample.Issue.EventCount+1, afterOpen.Issue.EventCount)
	}
	afterPage, _ := st.List(Query{Status: "all", Limit: 200})
	if len(afterPage.Issues) != wantDshCount {
		t.Fatalf("同指纹新事件不得裂出新 issue，期望总计 %d，实际 %d", wantDshCount, len(afterPage.Issues))
	}

	resEv := resolvedSample.Events[0]
	reopenEv := Report{
		ID:             fixedUUID(951),
		Kind:           resEv.Kind,
		Platform:       resEv.Platform,
		OccurredAt:     "2026-12-08T16:00:00.000Z", // 晚于 resolvedAt 2026-12-07T10:00:00.000Z
		AppVersionName: "1.14.1",
		AppVersionCode: 11401,
		Device:         resEv.Device,
		OSVersion:      resEv.OSVersion,
		Thread:         resEv.Thread,
		Message:        resEv.Message,
		StackTrace:     resEv.StackTrace,
		Breadcrumbs:    []string{"reopen-after-import"},
	}
	if res, err := st.Submit([]Report{reopenEv}, Source{}); err != nil || res.Accepted != 1 {
		t.Fatalf("迁移后提交重开事件失败: %+v %v", res, err)
	}
	reopened, err := st.Get(resolvedID)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Issue.Status != StatusOpen || reopened.Issue.ResolvedAt != nil || reopened.Issue.EventCount != resolvedSample.Issue.EventCount+1 {
		t.Fatalf("已导入 resolved issue %s 收到更晚同指纹事件应按原 id 重开为 open，实际: %+v", resolvedID, reopened.Issue)
	}

	// 再次对全新未改动导入库重跑导入验证幂等（全部跳过，核对仍通过）
	idemStorePath := filepath.Join(t.TempDir(), "idempotent.json")
	out.Reset()
	errb.Reset()
	if code := runImport("", "", "", idemStorePath, true, deps, &out, &errb); code != 0 {
		t.Fatalf("首次导入失败(%d): %s", code, errb.String())
	}
	out.Reset()
	errb.Reset()
	if code := runImport("", "", "", idemStorePath, true, deps, &out, &errb); code != 0 {
		t.Fatalf("幂等重导失败(%d): %s", code, errb.String())
	}
	var rep2 ImportReport
	if err := json.Unmarshal(out.Bytes(), &rep2); err != nil {
		t.Fatal(err)
	}
	if rep2.ImportedIssues != 0 || rep2.SkippedExistingIssues != wantDshCount || !rep2.Verified {
		t.Fatalf("重复导入应全部跳过且核对通过: %+v", rep2)
	}

	// 验证 --server HTTP 模式导入到运行中的 diagserve
	liveStore, _, _ := openTestStore(t)
	srv := httptest.NewServer(NewHandler(liveStore, discardLogger()).Routes())
	defer srv.Close()
	out.Reset()
	errb.Reset()
	if code := runImport("", "", srv.URL, "", true, deps, &out, &errb); code != 0 {
		t.Fatalf("HTTP 模式导入失败(%d): %s", code, errb.String())
	}
	var repHTTP ImportReport
	if err := json.Unmarshal(out.Bytes(), &repHTTP); err != nil || repHTTP.ImportedIssues != wantDshCount || !repHTTP.Verified {
		t.Fatalf("HTTP 导入摘要异常: %s", out.String())
	}
}

// TestImportTier2DefaultFallback 覆盖二级实测顺序：--status resolved 失败时退到去掉 --status 的默认全量导出。
func TestImportTier2DefaultFallback(t *testing.T) {
	openIss := Issue{
		ID: fixedUUID(901), Platform: PlatformDshAndroid, Kind: KindError, Title: "open-item",
		Status: StatusOpen, EventCount: 1, FirstSeenAt: "2026-12-08T01:00:00.000Z", LastSeenAt: "2026-12-08T01:00:00.000Z",
		LastAppVersion: "1.14.0", Version: 1, CreatedAt: "2026-12-08T01:00:00.000Z",
	}
	resAt := "2026-12-08T02:00:00.000Z"
	resIss := Issue{
		ID: fixedUUID(902), Platform: PlatformDshDesktop, Kind: KindCrash, Title: "resolved-item",
		Status: StatusResolved, EventCount: 1, FirstSeenAt: "2026-12-08T01:00:00.000Z", LastSeenAt: "2026-12-08T01:00:00.000Z",
		LastAppVersion: "1.14.0", ResolvedAt: &resAt, Version: 2, CreatedAt: "2026-12-08T01:00:00.000Z",
	}
	shows := map[string]IssueDetail{
		openIss.ID: {Issue: openIss, Events: []Event{{ID: fixedUUID(911), Platform: openIss.Platform, Kind: openIss.Kind, OccurredAt: openIss.FirstSeenAt, ReceivedAt: openIss.FirstSeenAt, AppVersionName: "1.14.0", Message: "open-item", Breadcrumbs: []string{}}}},
		resIss.ID:  {Issue: resIss, Events: []Event{{ID: fixedUUID(912), Platform: resIss.Platform, Kind: resIss.Kind, OccurredAt: resIss.FirstSeenAt, ReceivedAt: resIss.FirstSeenAt, AppVersionName: "1.14.0", Message: "resolved-item", Breadcrumbs: []string{}}}},
	}

	runner := func(_ string, args ...string) ([]byte, error) {
		joined := strings.Join(args, " ")
		if strings.Contains(joined, "--status resolved") {
			return nil, errors.New("unknown status resolved")
		}
		if strings.Contains(joined, "--platform") {
			return nil, errors.New("unknown flag --platform")
		}
		if args[0] == "diag" && args[1] == "list" {
			if strings.Contains(joined, "--status open") {
				return json.Marshal(IssuePage{Issues: []Issue{openIss}})
			}
			// 无 --status 默认返回全部（含非 dsh 噪音条以验证过滤）
			foreign := openIss
			foreign.ID = fixedUUID(999)
			foreign.Platform = "android"
			return json.Marshal(IssuePage{Issues: []Issue{openIss, resIss, foreign}})
		}
		if args[0] == "diag" && args[1] == "show" {
			return json.Marshal(shows[args[2]])
		}
		return nil, errors.New("unexpected")
	}

	deps := importDeps{
		runPca:     runner,
		resolvePca: func(string) (string, error) { return "/fake/pca", nil },
		httpClient: newHTTPClient(),
	}
	storePath := filepath.Join(t.TempDir(), "t2.json")
	var out, errb bytes.Buffer
	if code := runImport("", "", "", storePath, true, deps, &out, &errb); code != 0 {
		t.Fatalf("Tier2 导入失败(%d): %s", code, errb.String())
	}
	var rep ImportReport
	if err := json.Unmarshal(out.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if rep.TierUsed != "tier2_cli_default" || rep.Scope != "all" || rep.ImportedIssues != 2 || rep.ExportedResolvedIssues != 1 || !rep.Verified {
		t.Fatalf("Tier2 结果不符: %+v", rep)
	}
}

// TestImportTier3LoopbackHTTPFallback 覆盖三级实测顺序：CLI 不可用时走本机 loopback GET /api/diagnostics/issues。
func TestImportTier3LoopbackHTTPFallback(t *testing.T) {
	resAt := "2026-12-08T02:00:00.000Z"
	iss := Issue{
		ID: fixedUUID(921), Platform: PlatformDshAndroid, Kind: KindError, Title: "from-loopback",
		Status: StatusResolved, EventCount: 2, FirstSeenAt: "2026-12-08T01:00:00.000Z", LastSeenAt: "2026-12-08T01:30:00.000Z",
		LastAppVersion: "1.14.0", ResolvedAt: &resAt, Version: 2, CreatedAt: "2026-12-08T01:00:00.000Z",
	}
	detail := IssueDetail{
		Issue: iss,
		Events: []Event{{
			ID: fixedUUID(922), Platform: iss.Platform, Kind: iss.Kind,
			OccurredAt: iss.LastSeenAt, ReceivedAt: iss.LastSeenAt,
			AppVersionName: "1.14.0", Message: "from-loopback", Breadcrumbs: []string{},
		}},
	}

	pcaMux := http.NewServeMux()
	pcaMux.HandleFunc("GET /api/diagnostics/issues", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("platform") == PlatformDshAndroid {
			writeJSON(w, http.StatusOK, IssuePage{Issues: []Issue{iss}})
			return
		}
		writeJSON(w, http.StatusOK, IssuePage{Issues: []Issue{}})
	})
	pcaMux.HandleFunc("GET /api/diagnostics/issues/"+iss.ID, func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, detail)
	})
	pcaSrv := httptest.NewServer(pcaMux)
	defer pcaSrv.Close()

	deps := importDeps{
		runPca:     func(string, ...string) ([]byte, error) { return nil, errors.New("cli unavailable") },
		resolvePca: func(string) (string, error) { return "", errors.New("pca not found") },
		httpClient: pcaSrv.Client(),
	}

	// 非 loopback --pca-server 必须拒绝（退出码 2）
	var out, errb bytes.Buffer
	if code := runImport("", "http://192.168.1.2:18790", "", filepath.Join(t.TempDir(), "x.json"), true, deps, &out, &errb); code != exitUsage {
		t.Fatalf("非 loopback --pca-server 应退出 2，实际 %d", code)
	}

	storePath := filepath.Join(t.TempDir(), "t3.json")
	out.Reset()
	errb.Reset()
	if code := runImport("", pcaSrv.URL, "", storePath, true, deps, &out, &errb); code != 0 {
		t.Fatalf("Tier3 导入失败(%d): %s", code, errb.String())
	}
	var rep ImportReport
	if err := json.Unmarshal(out.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if rep.TierUsed != "tier3_loopback_http" || rep.Scope != "all" || rep.ImportedIssues != 1 || !rep.Verified {
		t.Fatalf("Tier3 结果不符: %+v", rep)
	}
}

// TestImportOpenOnlyFallback 覆盖三级全失败时退回仅迁 open 并输出复发检测失效告警。
func TestImportOpenOnlyFallback(t *testing.T) {
	openIss := Issue{
		ID: fixedUUID(931), Platform: PlatformDshDesktop, Kind: KindError, Title: "only-open",
		Status: StatusOpen, EventCount: 1, FirstSeenAt: "2026-12-08T01:00:00.000Z", LastSeenAt: "2026-12-08T01:00:00.000Z",
		LastAppVersion: "1.14.0", Version: 1, CreatedAt: "2026-12-08T01:00:00.000Z",
	}
	detail := IssueDetail{
		Issue: openIss,
		Events: []Event{{
			ID: fixedUUID(932), Platform: openIss.Platform, Kind: openIss.Kind,
			OccurredAt: openIss.FirstSeenAt, ReceivedAt: openIss.FirstSeenAt,
			AppVersionName: "1.14.0", Message: "only-open", Breadcrumbs: []string{},
		}},
	}

	runner := func(_ string, args ...string) ([]byte, error) {
		joined := strings.Join(args, " ")
		if args[0] == "diag" && args[1] == "list" && strings.Contains(joined, "--status open") {
			if strings.Contains(joined, "--platform dsh_android") {
				return json.Marshal(IssuePage{Issues: []Issue{}})
			}
			return json.Marshal(IssuePage{Issues: []Issue{openIss}})
		}
		if args[0] == "diag" && args[1] == "show" && args[2] == openIss.ID {
			return json.Marshal(detail)
		}
		return nil, errors.New("resolved unsupported")
	}
	// loopback HTTP 也失败（503）
	deadPca := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer deadPca.Close()

	deps := importDeps{
		runPca:     runner,
		resolvePca: func(string) (string, error) { return "/fake/pca", nil },
		httpClient: deadPca.Client(),
	}
	storePath := filepath.Join(t.TempDir(), "open-only.json")
	var out, errb bytes.Buffer
	if code := runImport("", deadPca.URL, "", storePath, true, deps, &out, &errb); code != 0 {
		t.Fatalf("open_only 兜底应成功(%d): %s", code, errb.String())
	}
	var rep ImportReport
	if err := json.Unmarshal(out.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if rep.TierUsed != "fallback_open_only" || rep.Scope != "open_only" || rep.ImportedIssues != 1 || !rep.Verified {
		t.Fatalf("open_only 摘要异常: %+v", rep)
	}
	if !strings.Contains(errb.String(), "复发检测失效") {
		t.Errorf("退回 open_only 必须在 stderr 输出复发检测失效告警，实际: %s", errb.String())
	}
}

// TestImportValidateLoopbackURLIPv6 验证 validateLoopbackURL 接受 IPv6 loopback（[::1]）且拒绝公网 IPv6 与凭据 URL。
func TestImportValidateLoopbackURLIPv6(t *testing.T) {
	allowed := []string{
		"http://127.0.0.1:18790",
		"http://localhost:18790",
		"http://[::1]:18790",
		"http://[::1]",
	}
	for _, raw := range allowed {
		if err := validateLoopbackURL(raw); err != nil {
			t.Errorf("合法 loopback URL %q 应通过，实际: %v", raw, err)
		}
	}
	rejected := []string{
		"http://[2001:db8::1]:18790",
		"http://192.168.1.2:18790",
		"http://user:pass@127.0.0.1:18790",
		"http://127.0.0.1:18790?token=secret",
	}
	for _, raw := range rejected {
		err := validateLoopbackURL(raw)
		if err == nil {
			t.Errorf("非法 URL %q 必须被拒绝", raw)
			continue
		}
		if strings.Contains(err.Error(), "pass") || strings.Contains(err.Error(), "secret") {
			t.Errorf("错误信息不得回显凭据或 token: %v", err)
		}
	}
}

// TestImportTier2WithoutResolvedFallsThroughToTier3 验证二级默认列表不含 resolved 时不盲目宣称 all，
// 继续尝试三级 loopback HTTP 补齐 resolved 历史。
func TestImportTier2WithoutResolvedFallsThroughToTier3(t *testing.T) {
	openIss := Issue{
		ID: fixedUUID(961), Platform: PlatformDshAndroid, Kind: KindError, Title: "open-only-in-cli",
		Status: StatusOpen, EventCount: 1, FirstSeenAt: "2026-12-08T01:00:00.000Z", LastSeenAt: "2026-12-08T01:00:00.000Z",
		LastAppVersion: "1.14.0", Version: 1, CreatedAt: "2026-12-08T01:00:00.000Z",
	}
	resAt := "2026-12-08T02:00:00.000Z"
	resIss := Issue{
		ID: fixedUUID(962), Platform: PlatformDshDesktop, Kind: KindCrash, Title: "resolved-only-in-http",
		Status: StatusResolved, EventCount: 1, FirstSeenAt: "2026-12-08T01:00:00.000Z", LastSeenAt: "2026-12-08T01:00:00.000Z",
		LastAppVersion: "1.14.0", ResolvedAt: &resAt, Version: 2, CreatedAt: "2026-12-08T01:00:00.000Z",
	}
	shows := map[string]IssueDetail{
		openIss.ID: {Issue: openIss, Events: []Event{{ID: fixedUUID(971), Platform: openIss.Platform, Kind: openIss.Kind, OccurredAt: openIss.FirstSeenAt, ReceivedAt: openIss.FirstSeenAt, AppVersionName: "1.14.0", Message: openIss.Title, Breadcrumbs: []string{}}}},
		resIss.ID:  {Issue: resIss, Events: []Event{{ID: fixedUUID(972), Platform: resIss.Platform, Kind: resIss.Kind, OccurredAt: resIss.FirstSeenAt, ReceivedAt: resIss.FirstSeenAt, AppVersionName: "1.14.0", Message: resIss.Title, Breadcrumbs: []string{}}}},
	}

	runner := func(_ string, args ...string) ([]byte, error) {
		joined := strings.Join(args, " ")
		if strings.Contains(joined, "--status resolved") {
			return nil, errors.New("resolved unsupported")
		}
		if args[0] == "diag" && args[1] == "list" {
			// 默认输出只返回 open（模拟不支持默认返回 resolved 的旧 CLI）
			if strings.Contains(joined, "--platform dsh_desktop") {
				return json.Marshal(IssuePage{Issues: []Issue{}})
			}
			return json.Marshal(IssuePage{Issues: []Issue{openIss}})
		}
		if args[0] == "diag" && args[1] == "show" {
			return json.Marshal(shows[args[2]])
		}
		return nil, errors.New("unexpected")
	}

	pcaMux := http.NewServeMux()
	pcaMux.HandleFunc("GET /api/diagnostics/issues", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("platform") {
		case PlatformDshAndroid:
			writeJSON(w, http.StatusOK, IssuePage{Issues: []Issue{openIss}})
		case PlatformDshDesktop:
			writeJSON(w, http.StatusOK, IssuePage{Issues: []Issue{resIss}})
		default:
			writeJSON(w, http.StatusOK, IssuePage{Issues: []Issue{}})
		}
	})
	pcaMux.HandleFunc("GET /api/diagnostics/issues/{id}", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, shows[r.PathValue("id")])
	})
	pcaSrv := httptest.NewServer(pcaMux)
	defer pcaSrv.Close()

	deps := importDeps{
		runPca:     runner,
		resolvePca: func(string) (string, error) { return "/fake/pca", nil },
		httpClient: pcaSrv.Client(),
	}
	storePath := filepath.Join(t.TempDir(), "t2-to-t3.json")
	var out, errb bytes.Buffer
	if code := runImport("", pcaSrv.URL, "", storePath, true, deps, &out, &errb); code != 0 {
		t.Fatalf("Tier2->Tier3 回退失败(%d): %s", code, errb.String())
	}
	var rep ImportReport
	if err := json.Unmarshal(out.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if rep.TierUsed != "tier3_loopback_http" || rep.Scope != "all" || rep.ExportedResolvedIssues != 1 || rep.ImportedIssues != 2 || !rep.Verified {
		t.Fatalf("应穿透到 Tier3 补齐 resolved，实际: %+v", rep)
	}
}
