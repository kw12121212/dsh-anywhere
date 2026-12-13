package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const cliHTTPTimeout = 15 * time.Second

func resolveServerURL(explicit string) string {
	if s := strings.TrimSpace(explicit); s != "" {
		return strings.TrimRight(s, "/")
	}
	if s := strings.TrimSpace(os.Getenv("DIAGSERVE_URL")); s != "" {
		return strings.TrimRight(s, "/")
	}
	return defaultServerURL
}

func validateBaseURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("服务地址非法（须为不含凭据与查询参数的 http:// 或 https:// 基地址）")
	}
	return nil
}

func newHTTPClient() *http.Client {
	return &http.Client{Timeout: cliHTTPTimeout}
}

func httpGetJSON(client *http.Client, baseURL, path string) (int, []byte, error) {
	req, err := http.NewRequest(http.MethodGet, baseURL+path, nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

func httpPostJSON(client *http.Client, baseURL, path string, payload any) (int, []byte, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequest(http.MethodPost, baseURL+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}

func formatHTTPError(prefix string, status int, body []byte) string {
	var eb errorBody
	if err := json.Unmarshal(body, &eb); err == nil && eb.Message != "" {
		return fmt.Sprintf("%s: HTTP %d (%s): %s", prefix, status, eb.Error, eb.Message)
	}
	msg := strings.TrimSpace(string(body))
	if msg == "" {
		return fmt.Sprintf("%s: HTTP %d", prefix, status)
	}
	return fmt.Sprintf("%s: HTTP %d: %s", prefix, status, msg)
}

func writeJSONOut(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	return enc.Encode(v)
}

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func execList(status, platform, cursor string, limit int, serverFlag, storeFlag string, asJSON bool, stdout, stderr io.Writer) int {
	if serverFlag != "" && storeFlag != "" {
		fmt.Fprintln(stderr, "diagserve list: --server 与 --store 不能同时指定")
		return exitUsage
	}
	switch status {
	case "open", "resolved", "all":
	default:
		fmt.Fprintf(stderr, "diagserve list: --status 只能是 open、resolved 或 all，收到 %q\n", status)
		return exitUsage
	}
	switch platform {
	case PlatformDshAndroid, PlatformDshDesktop, PlatformDshOffice, "all":
	default:
		fmt.Fprintf(stderr, "diagserve list: --platform 只能是 dsh_android、dsh_desktop、dsh_office 或 all，收到 %q\n", platform)
		return exitUsage
	}
	if limit < 0 || limit > maxPageSize {
		fmt.Fprintf(stderr, "diagserve list: --limit 必须在 1 到 %d 之间\n", maxPageSize)
		return exitUsage
	}

	singlePage := cursor != "" || limit > 0
	var page IssuePage
	var err error

	if storeFlag != "" {
		store, openErr := OpenStore(storeFlag, discardLogger())
		if openErr != nil {
			fmt.Fprintf(stderr, "diagserve list: %v\n", openErr)
			return exitFailure
		}
		if singlePage {
			page, err = store.List(Query{Status: status, Platform: platform, Cursor: cursor, Limit: limit})
		} else {
			page, err = listAllFromStore(store, status, platform)
		}
		if err != nil {
			fmt.Fprintf(stderr, "diagserve list: %v\n", err)
			return exitFailure
		}
	} else {
		baseURL := resolveServerURL(serverFlag)
		if err := validateBaseURL(baseURL); err != nil {
			fmt.Fprintf(stderr, "diagserve list: %v\n", err)
			return exitUsage
		}
		client := newHTTPClient()
		if singlePage {
			page, err = listPageFromHTTP(client, baseURL, status, platform, cursor, limit)
		} else {
			page, err = listAllFromHTTP(client, baseURL, status, platform)
		}
		if err != nil {
			fmt.Fprintf(stderr, "diagserve list: %v\n", err)
			return exitFailure
		}
	}

	if asJSON {
		if err := writeJSONOut(stdout, page); err != nil {
			fmt.Fprintf(stderr, "diagserve list: 输出 JSON 失败: %v\n", err)
			return exitFailure
		}
		return exitOK
	}

	if len(page.Issues) == 0 {
		fmt.Fprintln(stdout, "没有问题")
		return exitOK
	}
	for _, iss := range page.Issues {
		fmt.Fprintf(stdout, "%s  %-8s  %-12s  %-12s  %4d 次  %s  %s  %s\n",
			iss.ID, iss.Status, iss.Platform, iss.Kind, iss.EventCount,
			iss.LastSeenAt, orDash(iss.LastAppVersion), iss.Title)
	}
	if page.NextCursor != "" {
		fmt.Fprintf(stdout, "下一页：diagserve list --status %s --platform %s --cursor %s\n", status, platform, page.NextCursor)
	}
	return exitOK
}

func listAllFromStore(store *Store, status, platform string) (IssuePage, error) {
	all := IssuePage{Issues: []Issue{}}
	cur := ""
	for {
		p, err := store.List(Query{Status: status, Platform: platform, Cursor: cur, Limit: maxPageSize})
		if err != nil {
			return IssuePage{}, err
		}
		all.Issues = append(all.Issues, p.Issues...)
		if p.NextCursor == "" {
			break
		}
		cur = p.NextCursor
	}
	return all, nil
}

func listPageFromHTTP(client *http.Client, baseURL, status, platform, cursor string, limit int) (IssuePage, error) {
	q := url.Values{"status": {status}, "platform": {platform}}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	code, data, err := httpGetJSON(client, baseURL, "/api/diagnostics/issues?"+q.Encode())
	if err != nil {
		return IssuePage{}, err
	}
	if code != http.StatusOK {
		return IssuePage{}, errors.New(formatHTTPError("请求列表失败", code, data))
	}
	var page IssuePage
	if err := json.Unmarshal(data, &page); err != nil {
		return IssuePage{}, fmt.Errorf("无法解析服务响应: %w", err)
	}
	if page.Issues == nil {
		page.Issues = []Issue{}
	}
	return page, nil
}

func listAllFromHTTP(client *http.Client, baseURL, status, platform string) (IssuePage, error) {
	all := IssuePage{Issues: []Issue{}}
	cur := ""
	seenCursors := map[string]bool{}
	for {
		p, err := listPageFromHTTP(client, baseURL, status, platform, cur, maxPageSize)
		if err != nil {
			return IssuePage{}, err
		}
		all.Issues = append(all.Issues, p.Issues...)
		if p.NextCursor == "" {
			break
		}
		if seenCursors[p.NextCursor] {
			return IssuePage{}, fmt.Errorf("服务列表分页游标循环: %q", p.NextCursor)
		}
		seenCursors[p.NextCursor] = true
		cur = p.NextCursor
	}
	return all, nil
}

func execShow(id, serverFlag, storeFlag string, asJSON bool, stdout, stderr io.Writer) int {
	if serverFlag != "" && storeFlag != "" {
		fmt.Fprintln(stderr, "diagserve show: --server 与 --store 不能同时指定")
		return exitUsage
	}
	var detail IssueDetail
	var err error
	if storeFlag != "" {
		store, openErr := OpenStore(storeFlag, discardLogger())
		if openErr != nil {
			fmt.Fprintf(stderr, "diagserve show: %v\n", openErr)
			return exitFailure
		}
		detail, err = store.Get(id)
		if err != nil {
			fmt.Fprintf(stderr, "diagserve show: %v\n", err)
			return exitFailure
		}
	} else {
		baseURL := resolveServerURL(serverFlag)
		if err := validateBaseURL(baseURL); err != nil {
			fmt.Fprintf(stderr, "diagserve show: %v\n", err)
			return exitUsage
		}
		detail, err = getDetailFromHTTP(newHTTPClient(), baseURL, id)
		if err != nil {
			fmt.Fprintf(stderr, "diagserve show: %v\n", err)
			return exitFailure
		}
	}

	if asJSON {
		if err := writeJSONOut(stdout, detail); err != nil {
			fmt.Fprintf(stderr, "diagserve show: 输出 JSON 失败: %v\n", err)
			return exitFailure
		}
		return exitOK
	}

	writeIssueDetailHuman(stdout, detail)
	return exitOK
}

func getDetailFromHTTP(client *http.Client, baseURL, id string) (IssueDetail, error) {
	code, data, err := httpGetJSON(client, baseURL, "/api/diagnostics/issues/"+url.PathEscape(id))
	if err != nil {
		return IssueDetail{}, err
	}
	if code != http.StatusOK {
		return IssueDetail{}, errors.New(formatHTTPError("请求问题详情失败", code, data))
	}
	var detail IssueDetail
	if err := json.Unmarshal(data, &detail); err != nil {
		return IssueDetail{}, fmt.Errorf("无法解析服务响应: %w", err)
	}
	if detail.Events == nil {
		detail.Events = []Event{}
	}
	for i := range detail.Events {
		if detail.Events[i].Breadcrumbs == nil {
			detail.Events[i].Breadcrumbs = []string{}
		}
	}
	return detail, nil
}

func execStatus(id, targetStatus string, version int64, serverFlag, storeFlag string, asJSON bool, stdout, stderr io.Writer) int {
	if serverFlag != "" && storeFlag != "" {
		fmt.Fprintln(stderr, "diagserve status: --server 与 --store 不能同时指定")
		return exitUsage
	}
	if targetStatus != StatusOpen && targetStatus != StatusResolved {
		fmt.Fprintf(stderr, "diagserve status: 状态只能是 open 或 resolved，收到 %q\n", targetStatus)
		return exitUsage
	}
	if version < 0 {
		fmt.Fprintln(stderr, "diagserve status: --version 不能为负数")
		return exitUsage
	}

	var updated Issue
	var err error
	if storeFlag != "" {
		store, openErr := OpenStore(storeFlag, discardLogger())
		if openErr != nil {
			fmt.Fprintf(stderr, "diagserve status: %v\n", openErr)
			return exitFailure
		}
		updated, err = store.SetStatus(id, targetStatus, version)
		if err != nil {
			fmt.Fprintf(stderr, "diagserve status: %v\n", err)
			return exitFailure
		}
	} else {
		baseURL := resolveServerURL(serverFlag)
		if err := validateBaseURL(baseURL); err != nil {
			fmt.Fprintf(stderr, "diagserve status: %v\n", err)
			return exitUsage
		}
		code, data, reqErr := httpPostJSON(newHTTPClient(), baseURL,
			"/api/diagnostics/issues/"+url.PathEscape(id)+"/status",
			statusRequest{Status: targetStatus, Version: version})
		if reqErr != nil {
			fmt.Fprintf(stderr, "diagserve status: %v\n", reqErr)
			return exitFailure
		}
		if code != http.StatusOK {
			fmt.Fprintln(stderr, formatHTTPError("diagserve status", code, data))
			return exitFailure
		}
		if err := json.Unmarshal(data, &updated); err != nil {
			fmt.Fprintf(stderr, "diagserve status: 无法解析服务响应: %v\n", err)
			return exitFailure
		}
	}

	if asJSON {
		if err := writeJSONOut(stdout, updated); err != nil {
			fmt.Fprintf(stderr, "diagserve status: 输出 JSON 失败: %v\n", err)
			return exitFailure
		}
		return exitOK
	}

	fmt.Fprintf(stdout, "%s  status=%s  version=%d\n", updated.ID, updated.Status, updated.Version)
	return exitOK
}

func writeIssueDetailHuman(w io.Writer, d IssueDetail) {
	iss := d.Issue
	fmt.Fprintf(w, "问题 %s\n", iss.ID)
	fmt.Fprintf(w, "标题：%s\n", iss.Title)
	fmt.Fprintf(w, "平台：%s  类型：%s  状态：%s  次数：%d  version：%d\n",
		iss.Platform, iss.Kind, iss.Status, iss.EventCount, iss.Version)
	fmt.Fprintf(w, "首次：%s  最后：%s  最后版本：%s\n",
		iss.FirstSeenAt, iss.LastSeenAt, orDash(iss.LastAppVersion))
	if iss.ResolvedAt != nil {
		fmt.Fprintf(w, "解决于：%s\n", *iss.ResolvedAt)
	}
	for i, e := range d.Events {
		fmt.Fprintf(w, "\n=== 事件 %d/%d  %s ===\n", i+1, len(d.Events), e.ID)
		fmt.Fprintf(w, "平台：%s  类型：%s  发生：%s  接收：%s\n", e.Platform, e.Kind, e.OccurredAt, e.ReceivedAt)
		fmt.Fprintf(w, "版本：%s (%d)  设备：%s  系统：%s\n",
			orDash(e.AppVersionName), e.AppVersionCode, orDash(e.Device), orDash(e.OSVersion))
		fmt.Fprintf(w, "线程：%s  来源：%s %s\n", orDash(e.Thread), orDash(e.SourceNode), e.SourceLogin)
		fmt.Fprintf(w, "消息：%s\n", e.Message)
		if e.StackTrace != "" {
			fmt.Fprintln(w, "--- 堆栈 ---")
			fmt.Fprintln(w, e.StackTrace)
		}
		if len(e.Breadcrumbs) > 0 {
			fmt.Fprintf(w, "--- 最近日志（%d 条）---\n", len(e.Breadcrumbs))
			for _, line := range e.Breadcrumbs {
				fmt.Fprintln(w, line)
			}
		}
	}
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}
