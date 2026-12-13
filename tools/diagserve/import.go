package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

type pcaRunner func(bin string, args ...string) ([]byte, error)

type importDeps struct {
	runPca     pcaRunner
	resolvePca func(explicit string) (string, error)
	httpClient *http.Client
}

func defaultImportDeps() importDeps {
	return importDeps{
		runPca:     execPcaCommand,
		resolvePca: resolvePcaBin,
		httpClient: newHTTPClient(),
	}
}

// ImportReport 是 diagserve import 的执行与回查核对结果。
type ImportReport struct {
	TierUsed               string `json:"tier_used"`
	Scope                  string `json:"scope"`
	ExportedIssues         int    `json:"exported_issues"`
	ExportedOpenIssues     int    `json:"exported_open_issues"`
	ExportedResolvedIssues int    `json:"exported_resolved_issues"`
	ExportedEvents         int    `json:"exported_events"`
	ImportedIssues         int    `json:"imported_issues"`
	SkippedExistingIssues  int    `json:"skipped_existing_issues"`
	ImportedEvents         int    `json:"imported_events"`
	VerifiedIssues         int    `json:"verified_issues"`
	VerifiedEvents         int    `json:"verified_events"`
	Verified               bool   `json:"verified"`
}

type exportedBundle struct {
	Tier  string
	Scope string
	Items []IssueDetail
}

// resolvePcaBin 按顺序查找 pca 可执行文件：显式 --pca-bin > ~/.local/bin/pca > PATH。
func resolvePcaBin(explicit string) (string, error) {
	if explicit != "" {
		if _, err := os.Stat(explicit); err != nil {
			return "", fmt.Errorf("pca-bin 不存在: %s", explicit)
		}
		return explicit, nil
	}
	if home, err := os.UserHomeDir(); err == nil {
		def := filepath.Join(home, ".local", "bin", "pca")
		if _, err := os.Stat(def); err == nil {
			return def, nil
		}
	}
	if p, err := exec.LookPath("pca"); err == nil {
		return p, nil
	}
	return "", errors.New("找不到 pca（试过 --pca-bin、~/.local/bin/pca 与 PATH）")
}

func execPcaCommand(bin string, args ...string) ([]byte, error) {
	cmd := exec.Command(bin, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s %v: %w（stderr: %s）", bin, args, err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

// validateLoopbackURL 确保三级兜底直连 pca 的 HTTP 地址仅限本机 loopback（含 IPv6 [::1]）。
func validateLoopbackURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("pca-server 地址非法（须为不含凭据与查询参数的本机 http/https 基地址）")
	}
	host := u.Hostname()
	port := u.Port()
	if port == "" {
		port = "80"
	}
	return validateLoopbackListen(net.JoinHostPort(host, port))
}

func runImport(pcaBin, pcaServer, serverFlag, storeFlag string, asJSON bool, deps importDeps, stdout, stderr io.Writer) int {
	if serverFlag != "" && storeFlag != "" {
		fmt.Fprintln(stderr, "diagserve import: --server 与 --store 不能同时指定")
		return exitUsage
	}
	if pcaServer == "" {
		pcaServer = defaultPcaURL
	}
	pcaServer = strings.TrimRight(pcaServer, "/")
	if err := validateLoopbackURL(pcaServer); err != nil {
		fmt.Fprintf(stderr, "diagserve import: %v\n", err)
		return exitUsage
	}

	var targetBase string
	if storeFlag == "" {
		targetBase = resolveServerURL(serverFlag)
		if err := validateBaseURL(targetBase); err != nil {
			fmt.Fprintf(stderr, "diagserve import: %v\n", err)
			return exitUsage
		}
	}

	bundle, err := exportFromPca(pcaBin, pcaServer, deps, stderr)
	if err != nil {
		fmt.Fprintf(stderr, "diagserve import: 导出 pca 历史失败: %v\n", err)
		return exitFailure
	}
	if bundle.Scope == "open_only" {
		fmt.Fprintln(stderr, "警告：三级导出策略均未能获取 resolved 历史，已退回仅迁 open（已修待观察簇复发会被当新出现，复发检测失效）")
	}

	var stats ImportStats
	var verifyCount, verifyEvents int
	if storeFlag != "" {
		store, openErr := OpenStore(storeFlag, discardLogger())
		if openErr != nil {
			fmt.Fprintf(stderr, "diagserve import: %v\n", openErr)
			return exitFailure
		}
		stats, err = store.Import(bundle.Items)
		if err != nil {
			fmt.Fprintf(stderr, "diagserve import: 写入存储失败: %v\n", err)
			return exitFailure
		}
		verifyCount, verifyEvents, err = verifyImportedStore(store, bundle.Items)
	} else {
		client := deps.httpClient
		if client == nil {
			client = newHTTPClient()
		}
		code, data, reqErr := httpPostJSON(client, targetBase, "/api/diagnostics/import", importRequest{Items: bundle.Items})
		if reqErr != nil {
			fmt.Fprintf(stderr, "diagserve import: 提交导入失败: %v\n", reqErr)
			return exitFailure
		}
		if code != http.StatusOK {
			fmt.Fprintln(stderr, formatHTTPError("diagserve import", code, data))
			return exitFailure
		}
		if err := json.Unmarshal(data, &stats); err != nil {
			fmt.Fprintf(stderr, "diagserve import: 解析导入响应失败: %v\n", err)
			return exitFailure
		}
		verifyCount, verifyEvents, err = verifyImportedHTTP(client, targetBase, bundle.Items)
	}
	if err != nil {
		fmt.Fprintf(stderr, "diagserve import: 导入后核对失败: %v\n", err)
		return exitFailure
	}

	rep := ImportReport{
		TierUsed:              bundle.Tier,
		Scope:                 bundle.Scope,
		ExportedIssues:        len(bundle.Items),
		ImportedIssues:        stats.ImportedIssues,
		SkippedExistingIssues: stats.SkippedExistingIssues,
		ImportedEvents:        stats.ImportedEvents,
		VerifiedIssues:        verifyCount,
		VerifiedEvents:        verifyEvents,
		Verified:              true,
	}
	for _, it := range bundle.Items {
		if it.Issue.Status == StatusResolved {
			rep.ExportedResolvedIssues++
		} else {
			rep.ExportedOpenIssues++
		}
		rep.ExportedEvents += len(it.Events)
	}

	if asJSON {
		if err := writeJSONOut(stdout, rep); err != nil {
			fmt.Fprintf(stderr, "diagserve import: 输出 JSON 失败: %v\n", err)
			return exitFailure
		}
		return exitOK
	}
	fmt.Fprintf(stdout, "导入完成（%s / scope=%s）：导出 %d 条 issue（open=%d, resolved=%d, events=%d），新导入 %d、已存在跳过 %d；核对一致（%d issue / %d event）。\n",
		rep.TierUsed, rep.Scope, rep.ExportedIssues, rep.ExportedOpenIssues, rep.ExportedResolvedIssues,
		rep.ExportedEvents, rep.ImportedIssues, rep.SkippedExistingIssues, rep.VerifiedIssues, rep.VerifiedEvents)
	return exitOK
}

// exportFromPca 按 pca-export-scope 决定的三级顺序只读导出 dsh 两平台历史 issue 与事件：
// ① pca diag list --status resolved --json + --status open --json
// ② pca diag list --json（去 --status 默认全量）
// ③ pca 主机本机 loopback GET /api/diagnostics/issues
// 三级均无法取到 resolved 且 open 成功时，才退回 open_only。
func exportFromPca(pcaBinFlag, pcaServer string, deps importDeps, stderr io.Writer) (exportedBundle, error) {
	bin, binErr := deps.resolvePca(pcaBinFlag)
	var openIssues []Issue
	var openErr error
	var tier1Err, tier2Err, tier3Err error

	if binErr == nil {
		// ① 尝试 CLI --status open 与 --status resolved
		openIssues, openErr = listPcaIssuesCLI(deps.runPca, bin, "open")
		resolvedIssues, resErr := listPcaIssuesCLI(deps.runPca, bin, "resolved")
		if openErr == nil && resErr == nil {
			combined := mergeUniqueDshIssues(openIssues, resolvedIssues)
			details, err := fetchPcaShowsCLI(deps.runPca, bin, combined)
			if err == nil {
				return exportedBundle{Tier: "tier1_cli_status", Scope: "all", Items: details}, nil
			}
			tier1Err = err
		} else {
			tier1Err = firstErr(resErr, openErr)
		}

		// ② 尝试去掉 --status 的默认全量输出；若默认输出未返回任何 resolved，继续尝试三级 loopback HTTP 以免漏迁
		allIssues, defErr := listPcaIssuesCLI(deps.runPca, bin, "")
		if defErr == nil {
			combined := mergeUniqueDshIssues(allIssues, openIssues)
			if hasResolvedIssue(combined) {
				details, err := fetchPcaShowsCLI(deps.runPca, bin, combined)
				if err == nil {
					return exportedBundle{Tier: "tier2_cli_default", Scope: "all", Items: details}, nil
				}
				tier2Err = err
			} else {
				tier2Err = errors.New("默认输出未包含任何 resolved 条目，需进一步向三级 loopback HTTP 核实")
			}
		} else {
			tier2Err = defErr
		}
	} else {
		tier1Err = binErr
		tier2Err = binErr
	}

	// ③ 走本机 loopback HTTP GET /api/diagnostics/issues（只读）
	client := deps.httpClient
	if client == nil {
		client = newHTTPClient()
	}
	details, httpErr := exportPcaViaLoopbackHTTP(client, pcaServer)
	if httpErr == nil {
		return exportedBundle{Tier: "tier3_loopback_http", Scope: "all", Items: details}, nil
	}
	tier3Err = httpErr

	// 三级全失败：若至少 CLI open 可用，退回仅迁 open
	if binErr == nil && openErr == nil {
		filtered := mergeUniqueDshIssues(openIssues)
		details, err := fetchPcaShowsCLI(deps.runPca, bin, filtered)
		if err == nil {
			fmt.Fprintf(stderr, "diagserve import: resolved 导出三级均失败（t1=%v; t2=%v; t3=%v）\n", tier1Err, tier2Err, tier3Err)
			return exportedBundle{Tier: "fallback_open_only", Scope: "open_only", Items: details}, nil
		}
		return exportedBundle{}, fmt.Errorf("open_only 兜底拉取详情失败: %w", err)
	}

	return exportedBundle{}, fmt.Errorf("三级导出均失败（t1=%v; t2=%v; t3=%v）", tier1Err, tier2Err, tier3Err)
}

func hasResolvedIssue(issues []Issue) bool {
	for _, iss := range issues {
		if iss.Status == StatusResolved {
			return true
		}
	}
	return false
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// listPcaIssuesCLI 分页调用 `pca diag list`，仅保留 dsh_android / dsh_desktop / dsh_office 平台。
// 优先带 --platform 减少拉取量；若 pca 不支持 --platform 参数则自动回退不带 --platform 后本地过滤。
func listPcaIssuesCLI(run pcaRunner, bin, status string) ([]Issue, error) {
	byPlatform, err := listPcaIssuesCLIScoped(run, bin, status)
	if err == nil {
		return byPlatform, nil
	}
	// 回退：不传 --platform，由本地过滤 dsh 两平台。
	return listPcaIssuesCLIFiltered(run, bin, status, "")
}

func listPcaIssuesCLIScoped(run pcaRunner, bin, status string) ([]Issue, error) {
	var all []Issue
	for _, plat := range []string{PlatformDshAndroid, PlatformDshDesktop, PlatformDshOffice} {
		items, err := listPcaIssuesCLIFiltered(run, bin, status, plat)
		if err != nil {
			return nil, err
		}
		all = append(all, items...)
	}
	return all, nil
}

func listPcaIssuesCLIFiltered(run pcaRunner, bin, status, platform string) ([]Issue, error) {
	var out []Issue
	cursor := ""
	seenCursors := map[string]bool{}
	for {
		args := []string{"diag", "list"}
		if status != "" {
			args = append(args, "--status", status)
		}
		if platform != "" {
			args = append(args, "--platform", platform)
		}
		if cursor != "" {
			args = append(args, "--cursor", cursor)
		}
		args = append(args, "--json")

		raw, err := run(bin, args...)
		if err != nil {
			return nil, err
		}
		var page IssuePage
		if err := json.Unmarshal(raw, &page); err != nil {
			return nil, fmt.Errorf("pca diag list 输出不是合法 JSON: %w", err)
		}
		for _, iss := range page.Issues {
			if validPlatform(iss.Platform) {
				out = append(out, iss)
			}
		}
		if page.NextCursor == "" {
			break
		}
		if seenCursors[page.NextCursor] {
			return nil, fmt.Errorf("pca diag list 分页游标循环: %q", page.NextCursor)
		}
		seenCursors[page.NextCursor] = true
		cursor = page.NextCursor
	}
	return out, nil
}

func mergeUniqueDshIssues(groups ...[]Issue) []Issue {
	seen := map[string]bool{}
	var out []Issue
	for _, g := range groups {
		for _, iss := range g {
			if !validPlatform(iss.Platform) || seen[iss.ID] {
				continue
			}
			seen[iss.ID] = true
			out = append(out, iss)
		}
	}
	return out
}

func fetchPcaShowsCLI(run pcaRunner, bin string, issues []Issue) ([]IssueDetail, error) {
	details := make([]IssueDetail, 0, len(issues))
	for _, iss := range issues {
		if !validUUID(iss.ID) {
			return nil, fmt.Errorf("pca 返回非法 issue id: %q", iss.ID)
		}
		raw, err := run(bin, "diag", "show", iss.ID, "--json")
		if err != nil {
			return nil, fmt.Errorf("pca diag show %s 失败: %w", iss.ID, err)
		}
		var d IssueDetail
		if err := json.Unmarshal(raw, &d); err != nil {
			return nil, fmt.Errorf("pca diag show %s 输出不是合法 JSON: %w", iss.ID, err)
		}
		if d.Issue.ID != iss.ID {
			return nil, fmt.Errorf("pca diag show 返回 id %q 与请求 %q 不一致", d.Issue.ID, iss.ID)
		}
		if d.Events == nil {
			d.Events = []Event{}
		}
		details = append(details, d)
	}
	return details, nil
}

func exportPcaViaLoopbackHTTP(client *http.Client, pcaServer string) ([]IssueDetail, error) {
	var allIssues []Issue
	for _, plat := range []string{PlatformDshAndroid, PlatformDshDesktop, PlatformDshOffice} {
		cur := ""
		seenCursors := map[string]bool{}
		for {
			q := url.Values{"status": {"all"}, "platform": {plat}}
			if cur != "" {
				q.Set("cursor", cur)
			}
			code, data, err := httpGetJSON(client, pcaServer, "/api/diagnostics/issues?"+q.Encode())
			if err != nil {
				return nil, err
			}
			if code != http.StatusOK {
				return nil, errors.New(formatHTTPError("pca loopback list", code, data))
			}
			var page IssuePage
			if err := json.Unmarshal(data, &page); err != nil {
				return nil, fmt.Errorf("pca loopback list JSON 非法: %w", err)
			}
			for _, iss := range page.Issues {
				if validPlatform(iss.Platform) {
					allIssues = append(allIssues, iss)
				}
			}
			if page.NextCursor == "" {
				break
			}
			if seenCursors[page.NextCursor] {
				return nil, fmt.Errorf("pca loopback 分页游标循环: %q", page.NextCursor)
			}
			seenCursors[page.NextCursor] = true
			cur = page.NextCursor
		}
	}
	issues := mergeUniqueDshIssues(allIssues)
	details := make([]IssueDetail, 0, len(issues))
	for _, iss := range issues {
		if !validUUID(iss.ID) {
			return nil, fmt.Errorf("pca loopback 返回非法 issue id: %q", iss.ID)
		}
		d, err := getDetailFromHTTP(client, pcaServer, iss.ID)
		if err != nil {
			return nil, fmt.Errorf("pca loopback show %s 失败: %w", iss.ID, err)
		}
		if d.Issue.ID != iss.ID {
			return nil, fmt.Errorf("pca loopback show 返回 id %q 与请求 %q 不一致", d.Issue.ID, iss.ID)
		}
		details = append(details, d)
	}
	return details, nil
}

func verifyImportedStore(store *Store, exported []IssueDetail) (int, int, error) {
	return verifyImportedWith(exported, func(id string) (IssueDetail, error) {
		return store.Get(id)
	})
}

func verifyImportedHTTP(client *http.Client, baseURL string, exported []IssueDetail) (int, int, error) {
	return verifyImportedWith(exported, func(id string) (IssueDetail, error) {
		return getDetailFromHTTP(client, baseURL, id)
	})
}

func verifyImportedWith(exported []IssueDetail, fetch func(id string) (IssueDetail, error)) (int, int, error) {
	verifiedEvents := 0
	for _, want := range exported {
		got, err := fetch(want.Issue.ID)
		if err != nil {
			return 0, 0, fmt.Errorf("核对 issue %s 失败: %w", want.Issue.ID, err)
		}
		if got.Issue.ID != want.Issue.ID ||
			got.Issue.Platform != want.Issue.Platform ||
			got.Issue.Kind != want.Issue.Kind ||
			got.Issue.Status != want.Issue.Status ||
			got.Issue.EventCount != want.Issue.EventCount {
			return 0, 0, fmt.Errorf("issue %s 导入后摘要字段不一致: got=%+v want=%+v", want.Issue.ID, got.Issue, want.Issue)
		}
		wantEvents := len(want.Events)
		if wantEvents > KeepEventsPerIssue {
			wantEvents = KeepEventsPerIssue
		}
		if len(got.Events) != wantEvents {
			return 0, 0, fmt.Errorf("issue %s 导入后保留事件数不一致: got=%d want=%d", want.Issue.ID, len(got.Events), wantEvents)
		}
		verifiedEvents += len(got.Events)
	}
	return len(exported), verifiedEvents, nil
}
