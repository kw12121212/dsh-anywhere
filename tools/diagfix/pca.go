package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"time"
)

// Issue 是 diagserve list 返回的聚合 issue（契约以实测为准，无 app_version 键）。
type Issue struct {
	ID             string `json:"id"`
	Platform       string `json:"platform"`
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	Status         string `json:"status"`
	EventCount     int    `json:"event_count"`
	FirstSeenAt    string `json:"first_seen_at"`
	LastSeenAt     string `json:"last_seen_at"`
	LastAppVersion string `json:"last_app_version"`
}

// Event 是 diagserve show 返回的单条事件；事件层真实键名是
// app_version_name / app_version_code（实测无 app_version 键）。
type Event struct {
	ID             string   `json:"id"`
	Platform       string   `json:"platform"`
	Kind           string   `json:"kind"`
	OccurredAt     string   `json:"occurred_at"`
	ReceivedAt     string   `json:"received_at"`
	AppVersionName string   `json:"app_version_name"`
	AppVersionCode int64    `json:"app_version_code"`
	Device         string   `json:"device"`
	OSVersion      string   `json:"os_version"`
	Thread         string   `json:"thread"`
	Message        string   `json:"message"`
	StackTrace     string   `json:"stack_trace"`
	Breadcrumbs    []string `json:"breadcrumbs"`
	SourceNode     string   `json:"source_node"`
	SourceLogin    string   `json:"source_login"`
}

// ListResult 是 `diagserve list --status open --json` 的输出。
type ListResult struct {
	Issues []Issue `json:"issues"`
}

// ShowResult 是 `diagserve show <id> --json` 的输出。
type ShowResult struct {
	Issue  Issue   `json:"issue"`
	Events []Event `json:"events"`
}

// Snapshot 是 --from-snapshot 离线夹具格式（与真实 exec 同一数据路径）。
type Snapshot struct {
	CapturedAt string                `json:"captured_at"`
	List       ListResult            `json:"list"`
	Shows      map[string]ShowResult `json:"shows"`
}

// Collected 是一轮采集的全部数据。
type Collected struct {
	Issues []Issue
	Shows  map[string]ShowResult
}

// resolveDiagserveBin 决定 diagserve 可执行路径：显式 --diagserve-bin 优先，其次 ~/.local/bin/diagserve，最后 PATH 兜底。
func resolveDiagserveBin(explicit string) (string, error) {
	if explicit != "" {
		if _, err := os.Stat(explicit); err != nil {
			return "", fmt.Errorf("diagserve-bin 不存在: %s", explicit)
		}
		return explicit, nil
	}
	home, err := os.UserHomeDir()
	if err == nil {
		def := filepath.Join(home, ".local", "bin", "diagserve")
		if _, err := os.Stat(def); err == nil {
			return def, nil
		}
	}
	if p, err := exec.LookPath("diagserve"); err == nil {
		return p, nil
	}
	return "", fmt.Errorf("找不到 diagserve（试过 --diagserve-bin、~/.local/bin/diagserve 与 PATH）")
}

// collectIssues 采集全部 open issue 与其事件：真实 exec diagserve 或离线夹具。
// 缺关键字段 fail-loud 非零失败——否则当前版本崩溃会被误判为历史问题。
func collectIssues(diagserveBin, fromSnapshot string) (*Collected, error) {
	if fromSnapshot != "" {
		return collectFromSnapshot(fromSnapshot)
	}
	bin, err := resolveDiagserveBin(diagserveBin)
	if err != nil {
		return nil, err
	}
	listBytes, err := runDiagserve(bin, "list", "--status", "open", "--json")
	if err != nil {
		return nil, fmt.Errorf("diagserve list 失败: %w", err)
	}
	var list ListResult
	if err := json.Unmarshal(listBytes, &list); err != nil {
		return nil, fmt.Errorf("diagserve list 输出不是合法 JSON: %w", err)
	}
	col := &Collected{Issues: list.Issues, Shows: map[string]ShowResult{}}
	if err := validateIssues(col.Issues); err != nil {
		return nil, err
	}
	for _, iss := range col.Issues {
		showBytes, err := runDiagserve(bin, "show", iss.ID, "--json")
		if err != nil {
			return nil, fmt.Errorf("diagserve show %s 失败: %w", iss.ID, err)
		}
		var show ShowResult
		if err := json.Unmarshal(showBytes, &show); err != nil {
			return nil, fmt.Errorf("diagserve show %s 输出不是合法 JSON: %w", iss.ID, err)
		}
		if err := validateShow(iss.ID, show); err != nil {
			return nil, err
		}
		col.Shows[iss.ID] = show
	}
	return col, nil
}

// runDiagserve 真实 exec diagserve 子命令并取 stdout（stderr 透传错误）。
func runDiagserve(bin string, args ...string) ([]byte, error) {
	cmd := exec.Command(bin, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s %v: %w（stderr: %s）", bin, args, err, stderr.String())
	}
	return out, nil
}

// collectFromSnapshot 走离线夹具，与真实 exec 同一校验路径。
func collectFromSnapshot(path string) (*Collected, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("读快照 %s: %w", path, err)
	}
	var snap Snapshot
	if err := json.Unmarshal(b, &snap); err != nil {
		return nil, fmt.Errorf("快照不是合法 JSON: %w", err)
	}
	col := &Collected{Issues: snap.List.Issues, Shows: snap.Shows}
	if err := validateIssues(col.Issues); err != nil {
		return nil, err
	}
	for _, iss := range col.Issues {
		show, ok := col.Shows[iss.ID]
		if !ok {
			return nil, fmt.Errorf("快照缺 issue %s 的 show 数据", iss.ID)
		}
		if err := validateShow(iss.ID, show); err != nil {
			return nil, err
		}
	}
	return col, nil
}

// issueIDRe 锁定合法 issue id 形态：防畸形数据触发 diagserve/git 选项注入或非法分支名。
var issueIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,}$`)

// validateIssues 校验 list 层关键字段（fail-loud）。
func validateIssues(issues []Issue) error {
	if len(issues) == 0 {
		return fmt.Errorf("diagserve 返回 0 条 open issue——契约异常，拒绝产出空报告")
	}
	for _, iss := range issues {
		switch {
		case iss.ID == "":
			return fmt.Errorf("issue 缺 id: %+v", iss)
		case !issueIDRe.MatchString(iss.ID):
			return fmt.Errorf("issue id 形态非法（仅允许字母数字_-，长度≥8）: %q", iss.ID)
		case iss.Platform == "":
			return fmt.Errorf("issue %s 缺 platform", iss.ID)
		case iss.Kind == "":
			return fmt.Errorf("issue %s 缺 kind", iss.ID)
		case iss.FirstSeenAt == "" || iss.LastSeenAt == "":
			return fmt.Errorf("issue %s 缺 first_seen_at/last_seen_at", iss.ID)
		case iss.LastAppVersion == "":
			return fmt.Errorf("issue %s 缺 last_app_version", iss.ID)
		}
		if _, err := time.Parse(time.RFC3339, iss.FirstSeenAt); err != nil {
			return fmt.Errorf("issue %s first_seen_at 非法: %w", iss.ID, err)
		}
		if _, err := time.Parse(time.RFC3339, iss.LastSeenAt); err != nil {
			return fmt.Errorf("issue %s last_seen_at 非法: %w", iss.ID, err)
		}
	}
	return nil
}

// validateShow 校验 show 层关键字段（fail-loud）；事件缺 app_version_name 是契约破坏。
func validateShow(issueID string, show ShowResult) error {
	if show.Issue.ID != issueID {
		return fmt.Errorf("show 返回 issue id %s 与请求 %s 不一致", show.Issue.ID, issueID)
	}
	if len(show.Events) == 0 {
		return fmt.Errorf("issue %s 0 条事件", issueID)
	}
	for _, ev := range show.Events {
		switch {
		case ev.OccurredAt == "":
			return fmt.Errorf("issue %s 事件缺 occurred_at", issueID)
		case ev.AppVersionName == "":
			return fmt.Errorf("issue %s 事件缺 app_version_name（diagserve 契约破坏，当前版本判断会失真）", issueID)
		case ev.Message == "":
			return fmt.Errorf("issue %s 事件缺 message", issueID)
		}
		if _, err := time.Parse(time.RFC3339, ev.OccurredAt); err != nil {
			return fmt.Errorf("issue %s 事件 occurred_at 非法: %w", issueID, err)
		}
	}
	return nil
}
