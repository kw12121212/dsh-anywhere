package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// diagfixSnapshot 复用 tools/diagfix/testdata/snapshot.json 同源夹具结构。
type diagfixSnapshot struct {
	CapturedAt string                 `json:"captured_at"`
	List       IssuePage              `json:"list"`
	Shows      map[string]IssueDetail `json:"shows"`
}

func loadDiagfixSnapshot(t *testing.T) diagfixSnapshot {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "diagfix", "testdata", "snapshot.json"))
	if err != nil {
		t.Fatalf("读取 diagfix 同源夹具失败: %v", err)
	}
	var snap diagfixSnapshot
	if err := json.Unmarshal(b, &snap); err != nil {
		t.Fatalf("解析 snapshot.json 失败: %v", err)
	}
	return snap
}

func runMainInSubprocess(t *testing.T, args []string) (string, int) {
	t.Helper()
	if os.Getenv("DIAGSERVE_HELPER") == "1" {
		idx := -1
		for i, a := range os.Args {
			if a == "--" {
				idx = i
				break
			}
		}
		if idx < 0 || idx+1 >= len(os.Args) {
			os.Exit(exitUsage)
		}
		os.Exit(runMain(os.Args[idx+1:], os.Stdout, os.Stderr))
	}
	cmd := exec.Command(os.Args[0], "-test.run=TestUsageHelpZeroSideEffects")
	cmd.Env = append(os.Environ(), "DIAGSERVE_HELPER=1")
	cmd.Args = append(cmd.Args, "--")
	cmd.Args = append(cmd.Args, args...)
	out, err := cmd.CombinedOutput()
	code := 0
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else {
			t.Fatalf("exec helper 失败: %v", err)
		}
	}
	return string(out), code
}

// TestUsageHelpZeroSideEffects 锁定 tech/go-package-layout 规则：
// 根命令与全部 5 个子命令支持 -h/--help 打印用法退出 0 且零副作用。
func TestUsageHelpZeroSideEffects(t *testing.T) {
	if os.Getenv("DIAGSERVE_HELPER") == "1" {
		runMainInSubprocess(t, nil)
		return
	}
	tmpStore := filepath.Join(t.TempDir(), "should-not-exist", "store.json")
	cases := [][]string{
		{"-h"},
		{"--help"},
		{"help"},
		{"serve", "-h", "--store", tmpStore},
		{"serve", "--help", "--listen", "0.0.0.0:1"},
		{"list", "-h", "--store", tmpStore},
		{"list", "--help"},
		{"show", "-h"},
		{"show", fixedUUID(1), "--help", "--store", tmpStore},
		{"status", "-h"},
		{"status", fixedUUID(1), "resolved", "--help", "--store", tmpStore},
		{"import", "-h", "--store", tmpStore},
		{"import", "--help"},
	}
	for _, args := range cases {
		out, code := runMainInSubprocess(t, args)
		if code != 0 {
			t.Errorf("diagserve %v 应退出 0，实际 %d；输出:\n%s", args, code, out)
		}
		if !strings.Contains(out, "用法:") {
			t.Errorf("diagserve %v 输出应含用法说明:\n%s", args, out)
		}
	}
	if _, err := os.Stat(filepath.Dir(tmpStore)); !os.IsNotExist(err) {
		t.Errorf("-h/--help 产生了磁盘副作用（目录 %s 被创建）", filepath.Dir(tmpStore))
	}

	// 非法参数与互斥参数退出码 2
	badCases := [][]string{
		{"unknown-cmd"},
		{"list", "--server", "http://127.0.0.1:18791", "--store", tmpStore},
		{"list", "--status", "bogus"},
		{"list", "--platform", "android"},
		{"show"},
		{"status", fixedUUID(1)},
		{"status", fixedUUID(1), "closed"},
		{"serve", "--listen", "0.0.0.0:18791"},
	}
	for _, args := range badCases {
		_, code := runMainInSubprocess(t, args)
		if code != exitUsage {
			t.Errorf("非法调用 diagserve %v 应退出 2，实际 %d", args, code)
		}
	}
}

// TestContractAlignmentWithDiagfixSnapshot 覆盖 query-cli-contract（list-open-filter-json、show-event-fields-json）：
// 用 diagfix 同源夹具锁定 list/show/status 的 --json 输出字节级契约，并验证非 dsh 平台被拒绝。
func TestContractAlignmentWithDiagfixSnapshot(t *testing.T) {
	snap := loadDiagfixSnapshot(t)
	var dshDetails []IssueDetail
	var foreignDetails []IssueDetail
	for _, iss := range snap.List.Issues {
		d, ok := snap.Shows[iss.ID]
		if !ok {
			t.Fatalf("夹具缺 %s 的 show", iss.ID)
		}
		if validPlatform(iss.Platform) {
			dshDetails = append(dshDetails, d)
		} else {
			foreignDetails = append(foreignDetails, d)
		}
	}
	if len(dshDetails) == 0 || len(foreignDetails) == 0 {
		t.Fatalf("期望夹具同时含 dsh(%d) 与非 dsh(%d) 样本", len(dshDetails), len(foreignDetails))
	}

	st, storePath, _ := openTestStore(t)
	// 非 dsh 平台样本必须被拒绝导入
	if _, err := st.Import(foreignDetails); err == nil {
		t.Fatal("非 dsh 平台历史条目必须被拒绝导入")
	}
	// 导入全部 dsh 样本
	stats, err := st.Import(dshDetails)
	if err != nil {
		t.Fatalf("导入 dsh 样本失败: %v", err)
	}
	if stats.ImportedIssues != len(dshDetails) {
		t.Fatalf("应导入 %d 条 dsh issue，实际 %+v", len(dshDetails), stats)
	}

	// 启动 HTTP serve 验证 --server 与 --store 两种 CLI 路径输出一致
	srv := httptest.NewServer(NewHandler(st, discardLogger()).Routes())
	defer srv.Close()

	// 先把第 1 条设为 resolved，验证 list --status open 只返回其余 open 条目
	resolvedID := dshDetails[0].Issue.ID
	var out, errb bytes.Buffer
	if code := runMain([]string{"status", resolvedID, "resolved", "--server", srv.URL, "--json"}, &out, &errb); code != 0 {
		t.Fatalf("status resolved 失败(%d): %s", code, errb.String())
	}
	var updated Issue
	if err := json.Unmarshal(out.Bytes(), &updated); err != nil || updated.Status != StatusResolved || updated.ResolvedAt == nil {
		t.Fatalf("status 输出异常: %s", out.String())
	}

	for _, mode := range []struct {
		name string
		flag string
		val  string
	}{
		{"http", "--server", srv.URL},
		{"store", "--store", storePath},
	} {
		t.Run(mode.name, func(t *testing.T) {
			out.Reset()
			errb.Reset()
			if code := runMain([]string{"list", "--status", "open", mode.flag, mode.val, "--json"}, &out, &errb); code != 0 {
				t.Fatalf("list open 失败(%d): %s", code, errb.String())
			}
			listRaw := out.String()
			if strings.Contains(listRaw, `"app_version":`) {
				t.Errorf("list 输出不得出现 app_version 键（契约锁定）")
			}
			var page IssuePage
			if err := json.Unmarshal(out.Bytes(), &page); err != nil {
				t.Fatalf("list 输出不是合法 JSON: %v", err)
			}
			if len(page.Issues) != len(dshDetails)-1 {
				t.Fatalf("open issue 应为 %d 条，实际 %d", len(dshDetails)-1, len(page.Issues))
			}
			for _, iss := range page.Issues {
				if iss.Status != StatusOpen {
					t.Errorf("list --status open 返回了非 open 条目: %+v", iss)
				}
				if iss.ID == resolvedID {
					t.Errorf("已 resolved 的 %s 不应出现在 open 列表", resolvedID)
				}
				if iss.ID == "" || iss.Platform == "" || iss.Kind == "" || iss.FirstSeenAt == "" || iss.LastSeenAt == "" || iss.LastAppVersion == "" {
					t.Errorf("issue 缺关键契约字段: %+v", iss)
				}
			}

			// resolved 过滤仅返回已解决那条
			out.Reset()
			errb.Reset()
			if code := runMain([]string{"list", "--status", "resolved", mode.flag, mode.val, "--json"}, &out, &errb); code != 0 {
				t.Fatalf("list resolved 失败(%d): %s", code, errb.String())
			}
			var resPage IssuePage
			if err := json.Unmarshal(out.Bytes(), &resPage); err != nil || len(resPage.Issues) != 1 || resPage.Issues[0].ID != resolvedID {
				t.Fatalf("list --status resolved 异常: %s", out.String())
			}

			// show --json 契约字段完整检查（含 app_version_name / app_version_code、无 app_version）
			targetID := page.Issues[0].ID
			out.Reset()
			errb.Reset()
			if code := runMain([]string{"show", targetID, mode.flag, mode.val, "--json"}, &out, &errb); code != 0 {
				t.Fatalf("show 失败(%d): %s", code, errb.String())
			}
			showRaw := out.String()
			if !strings.Contains(showRaw, `"app_version_name"`) || !strings.Contains(showRaw, `"app_version_code"`) {
				t.Errorf("show 输出应含 app_version_name 与 app_version_code: %s", showRaw)
			}
			if strings.Contains(showRaw, `"app_version":`) {
				t.Errorf("show 输出不得含 app_version 键: %s", showRaw)
			}
			// 检查事件层全部必需 JSON 键名
			var rawShow struct {
				Issue  map[string]any   `json:"issue"`
				Events []map[string]any `json:"events"`
			}
			if err := json.Unmarshal(out.Bytes(), &rawShow); err != nil || len(rawShow.Events) == 0 {
				t.Fatalf("show JSON 解析失败或事件为空: %v", err)
			}
			for _, key := range []string{"id", "platform", "kind", "title", "status", "event_count", "first_seen_at", "last_seen_at", "last_app_version"} {
				if _, ok := rawShow.Issue[key]; !ok {
					t.Errorf("show.issue 缺契约字段 %q", key)
				}
			}
			for _, key := range []string{"occurred_at", "received_at", "app_version_name", "app_version_code", "device", "os_version", "thread", "message", "stack_trace", "breadcrumbs", "source_node", "source_login"} {
				if _, ok := rawShow.Events[0][key]; !ok {
					t.Errorf("show.events[0] 缺契约字段 %q", key)
				}
			}
		})
	}

	// 恢复为 open
	out.Reset()
	errb.Reset()
	if code := runMain([]string{"status", resolvedID, "open", "--server", srv.URL, "--json"}, &out, &errb); code != 0 {
		t.Fatalf("status open 失败(%d): %s", code, errb.String())
	}
	var reopened Issue
	if err := json.Unmarshal(out.Bytes(), &reopened); err != nil || reopened.Status != StatusOpen || reopened.ResolvedAt != nil {
		t.Fatalf("重开后状态异常: %s", out.String())
	}
}

// TestGoPackageLayoutGuard 锁定 tech/go-package-layout 规则：独立 go.mod、零第三方依赖、package.json 不引用 tools/。
func TestGoPackageLayoutGuard(t *testing.T) {
	modBytes, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatalf("tools/diagserve 应含独立 go.mod: %v", err)
	}
	if strings.Contains(string(modBytes), "require") {
		t.Errorf("tools/diagserve 应仅使用 Go 标准库（go.mod 不含 require）:\n%s", modBytes)
	}
	pkgBytes, err := os.ReadFile(filepath.Join("..", "..", "package.json"))
	if err != nil {
		t.Fatalf("读根 package.json 失败: %v", err)
	}
	if strings.Contains(string(pkgBytes), "tools/") {
		t.Error("根 package.json 不得引用 tools/")
	}
	cfgBytes, err := os.ReadFile(filepath.Join("..", "..", ".strict-spec-driven", "config.yaml"))
	if err != nil {
		t.Fatalf("读 config.yaml 失败: %v", err)
	}
	if !strings.Contains(string(cfgBytes), "(cd tools/diagserve && go test ./...)") {
		t.Error("完整回归命令应含 (cd tools/diagserve && go test ./...)")
	}
	giBytes, err := os.ReadFile(filepath.Join("..", "..", ".gitignore"))
	if err != nil {
		t.Fatalf("读 .gitignore 失败: %v", err)
	}
	for _, pat := range []string{"tools/diagserve/diagserve", "tools/diagserve/diagserve.exe"} {
		if !strings.Contains(string(giBytes), pat) {
			t.Errorf(".gitignore 应忽略本地编译产物 %s", pat)
		}
	}
	for _, bin := range []string{"diagserve", "diagserve.exe"} {
		if _, err := os.Stat(bin); !os.IsNotExist(err) {
			t.Errorf("tools/diagserve/ 下不应残留编译产物 %s（正式安装应输出至 ~/.local/bin/）", bin)
		}
	}
}
