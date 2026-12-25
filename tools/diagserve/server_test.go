package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestLoopbackEnforcement 锁定 tech/diagnostics 规则 diagserve-tailnet-exposure-only：
// serve 仅允许监听本机 loopback，任何通配或公网地址均被拒绝。
func TestLoopbackEnforcement(t *testing.T) {
	allowed := []string{
		"127.0.0.1:18791",
		"127.0.0.1:0",
		"localhost:18791",
		"[::1]:18791",
		"127.0.0.2:18791",
	}
	for _, addr := range allowed {
		if err := validateLoopbackListen(addr); err != nil {
			t.Errorf("loopback 地址 %q 应被允许，实际报错: %v", addr, err)
		}
	}

	rejected := []string{
		":18791",
		"0.0.0.0:18791",
		"[::]:18791",
		"192.168.1.10:18791",
		"100.64.0.5:18791",
		"example.com:18791",
		"127.0.0.1",
		"127.0.0.1:",
	}
	for _, addr := range rejected {
		if err := validateLoopbackListen(addr); err == nil {
			t.Errorf("非 loopback 地址 %q 必须被拒绝", addr)
		}
	}
}

// TestHTTPReceiveAndQueryRoundtrip 覆盖 HTTP 接收、幂等、4xx 整批拒绝（外平台/21 份/>1 MiB/未知字段）、
// 日志拒绝计数与无凭据日志、查询与状态变更端点。
func TestHTTPReceiveAndQueryRoundtrip(t *testing.T) {
	st, _, _ := openTestStore(t)
	var logBuf bytes.Buffer
	h := NewHandler(st, slog.New(slog.NewJSONHandler(&logBuf, nil)))
	srv := httptest.NewServer(h.Routes())
	defer srv.Close()

	do := func(method, path string, body string, headers map[string]string) (int, []byte) {
		t.Helper()
		var r io.Reader
		if body != "" {
			r = strings.NewReader(body)
		}
		req, err := http.NewRequest(method, srv.URL+path, r)
		if err != nil {
			t.Fatal(err)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, b
	}

	// 1. healthz
	if code, _ := do(http.MethodGet, "/healthz", "", nil); code != http.StatusOK {
		t.Fatalf("/healthz 应 200，实际 %d", code)
	}

	// 2. 合法批量提交（dsh_android + dsh_desktop）与幂等重复提交
	r1 := testReport(fixedUUID(801), PlatformDshAndroid, KindCrash, "2026-12-08T10:00:00Z", "1.14.0", "oom", "")
	r2 := testReport(fixedUUID(802), PlatformDshDesktop, KindError, "2026-12-08T10:05:00Z", "1.14.0", "load failed", "")
	payload, _ := json.Marshal(submitRequest{Reports: []Report{r1, r2}})

	code, body := do(http.MethodPost, "/api/diagnostics/reports", string(payload), map[string]string{
		"Authorization": "Bearer super-secret-should-never-appear",
	})
	if code != http.StatusOK {
		t.Fatalf("合法提交应 200，实际 %d: %s", code, body)
	}
	var sr SubmitResult
	if err := json.Unmarshal(body, &sr); err != nil || sr.Accepted != 2 || sr.Duplicates != 0 {
		t.Fatalf("提交结果异常: %s", body)
	}
	// 重复提交同批次
	code, body = do(http.MethodPost, "/api/diagnostics/reports", string(payload), nil)
	if code != http.StatusOK {
		t.Fatalf("重复提交应 200，实际 %d: %s", code, body)
	}
	if err := json.Unmarshal(body, &sr); err != nil || sr.Accepted != 0 || sr.Duplicates != 2 {
		t.Fatalf("重复提交结果异常: %s", body)
	}

	// 3. 非 dsh 平台（android/web）整批 400 拒绝并递增日志拒绝计数
	badPlat, _ := json.Marshal(submitRequest{Reports: []Report{
		testReport(fixedUUID(803), "android", KindCrash, "2026-12-08T10:06:00Z", "1.0.0", "pca", ""),
	}})
	if code, _ := do(http.MethodPost, "/api/diagnostics/reports", string(badPlat), nil); code != http.StatusBadRequest {
		t.Errorf("非 dsh 平台应返回 400，实际 %d", code)
	}

	// 4. 21 份超限整批 400 拒绝
	batch21 := make([]Report, 21)
	for i := range batch21 {
		batch21[i] = testReport(fixedUUID(820+i), PlatformDshAndroid, KindError, "2026-12-08T10:07:00Z", "1.14.0", "bulk", "")
	}
	b21, _ := json.Marshal(submitRequest{Reports: batch21})
	if code, _ := do(http.MethodPost, "/api/diagnostics/reports", string(b21), nil); code != http.StatusBadRequest {
		t.Errorf("21 份批次应返回 400，实际 %d", code)
	}

	// 5. 请求体超过 1 MiB 返回 413（4xx）拒绝且不部分入库
	oversized := `{"reports":[{"id":"` + fixedUUID(899) + `","kind":"error","platform":"dsh_desktop","occurred_at":"2026-12-08T10:08:00Z","message":"` +
		strings.Repeat("a", MaxSubmitBytes+1024) + `"}]}`
	if code, _ := do(http.MethodPost, "/api/diagnostics/reports", oversized, nil); code != http.StatusRequestEntityTooLarge {
		t.Errorf("超 1 MiB 请求体应返回 413，实际 %d", code)
	}

	// 6. 未知字段 400 拒绝
	if code, _ := do(http.MethodPost, "/api/diagnostics/reports", `{"reports":[],"extra":true}`, nil); code != http.StatusBadRequest {
		t.Errorf("未知字段应返回 400，实际 %d", code)
	}

	if got := h.RejectedBatches(); got != 4 {
		t.Errorf("应记录 4 次被拒批次，实际 %d", got)
	}

	// 7. 查询列表只有此前 2 条合法 issue
	code, body = do(http.MethodGet, "/api/diagnostics/issues?status=open&token=secret-query-val", "", nil)
	if code != http.StatusOK {
		t.Fatalf("GET issues 失败: %d %s", code, body)
	}
	var page IssuePage
	if err := json.Unmarshal(body, &page); err != nil || len(page.Issues) != 2 {
		t.Fatalf("应恰有 2 条合法 issue，实际: %s", body)
	}

	// 8. 详情与状态变更（含 409 冲突检查）
	id := page.Issues[0].ID
	code, body = do(http.MethodGet, "/api/diagnostics/issues/"+id, "", nil)
	if code != http.StatusOK {
		t.Fatalf("GET detail 失败: %d %s", code, body)
	}
	var detail IssueDetail
	if err := json.Unmarshal(body, &detail); err != nil || detail.Issue.ID != id || len(detail.Events) != 1 {
		t.Fatalf("detail 异常: %s", body)
	}

	if code, _ := do(http.MethodPost, "/api/diagnostics/issues/"+id+"/status", `{"status":"resolved","version":9}`, nil); code != http.StatusConflict {
		t.Errorf("version 冲突应返回 409，实际 %d", code)
	}
	if code, body := do(http.MethodPost, "/api/diagnostics/issues/"+id+"/status", `{"status":"resolved","version":1}`, nil); code != http.StatusOK {
		t.Fatalf("resolved 失败: %d %s", code, body)
	}

	// 9. 服务日志不得包含任何凭据或 query token 值
	logs := logBuf.String()
	if strings.Contains(logs, "super-secret-should-never-appear") || strings.Contains(logs, "secret-query-val") {
		t.Errorf("服务日志不得记录请求头凭据或 query 参数值: %s", logs)
	}
	if !strings.Contains(logs, `"rejected_batches":4`) {
		t.Errorf("服务日志应包含被拒批次计数: %s", logs)
	}
}

// TestServeContextGracefulShutdown 真实 loopback TCP 监听与取消优雅退出冒烟。
func TestServeContextGracefulShutdown(t *testing.T) {
	storePath := filepath.Join(t.TempDir(), "serve.json")
	updatesDir := filepath.Join(t.TempDir(), "updates")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	addrCh := make(chan string, 1)
	errCh := make(chan error, 1)
	go func() {
		errCh <- serveContext(ctx, serveOptions{listen: "127.0.0.1:0", store: storePath, updates: updatesDir}, discardLogger(), func(l listening) {
			addrCh <- l.management
		})
	}()

	var addr string
	select {
	case addr = <-addrCh:
	case err := <-errCh:
		t.Fatalf("serveContext 提前退出: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("等待监听超时")
	}

	resp, err := http.Get("http://" + addr + "/healthz")
	if err != nil {
		t.Fatalf("请求 /healthz 失败: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/healthz 状态码=%d", resp.StatusCode)
	}

	cancel()
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("优雅退出应返回 nil，实际: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("等待优雅退出超时")
	}
}
