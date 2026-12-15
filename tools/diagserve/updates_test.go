package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTestUpdatesServer(t *testing.T, files map[string]string) (*httptest.Server, string) {
	t.Helper()
	dir := t.TempDir()
	for rel, content := range files {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	st, _, _ := openTestStore(t)
	h := NewHandler(st, discardLogger()).WithUpdatesDir(dir)
	srv := httptest.NewServer(h.Routes())
	t.Cleanup(srv.Close)
	return srv, dir
}

// TestUpdatesWhitelistAndIsolation 覆盖 whitelist-assets-served、non-whitelist-and-traversal-404、
// store-json-never-exposed 与 latest-json-no-cache。
func TestUpdatesWhitelistAndIsolation(t *testing.T) {
	files := map[string]string{
		"latest.json":                                              `{"version_name":"1.14.0","version_code":11400}`,
		"DSH-Anywhere-1.14.0.apk":                                  "APK-BINARY-PAYLOAD-0123456789",
		"DSH-Anywhere-1.14.0.apk.sha256":                           strings.Repeat("a", 64) + "  DSH-Anywhere-1.14.0.apk\n",
		"dsh-anywhere_1.14.0_macos_universal.zip":                  "MACOS-ZIP-PAYLOAD-0123456789",
		"dsh-anywhere_1.14.0_macos_universal.zip.sha256":           strings.Repeat("b", 64) + "  dsh-anywhere_1.14.0_macos_universal.zip\n",
		"dsh-anywhere_1.14.0_windows_amd64_installer.exe":          "WIN-EXE-PAYLOAD-0123456789",
		"dsh-anywhere_1.14.0_windows_amd64_installer.exe.sha256":   strings.Repeat("c", 64) + "  dsh-anywhere_1.14.0_windows_amd64_installer.exe\n",
		"DSH-Anywhere-1.14.0.apk.part":                             "partial",
		"latest.json.abcd.tmp":                                     "tmp",
		"secret.txt":                                               "top-secret",
		"store.json":                                               `{"schema_version":1,"issues":[]}`,
		"store.json.bak":                                           `{"schema_version":1,"issues":[]}`,
		"nested/DSH-Anywhere-1.14.0.apk":                           "nested-apk",
		"DSH-Anywhere-1.14.0.apk.sha256.exe":                       "bad-suffix",
	}
	srv, _ := newTestUpdatesServer(t, files)

	allowed := []string{
		"latest.json",
		"DSH-Anywhere-1.14.0.apk",
		"DSH-Anywhere-1.14.0.apk.sha256",
		"dsh-anywhere_1.14.0_macos_universal.zip",
		"dsh-anywhere_1.14.0_macos_universal.zip.sha256",
		"dsh-anywhere_1.14.0_windows_amd64_installer.exe",
		"dsh-anywhere_1.14.0_windows_amd64_installer.exe.sha256",
	}
	for _, name := range allowed {
		t.Run("GET_"+name, func(t *testing.T) {
			resp, err := http.Get(srv.URL + "/dsh-updates/" + name)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("GET /dsh-updates/%s 应返回 200，实际 %d", name, resp.StatusCode)
			}
			body, _ := io.ReadAll(resp.Body)
			if string(body) != files[name] {
				t.Errorf("GET /dsh-updates/%s 内容不一致: got=%q want=%q", name, string(body), files[name])
			}
			if name == "latest.json" {
				if cc := resp.Header.Get("Cache-Control"); !strings.Contains(cc, "no-cache") {
					t.Errorf("latest.json 应带 Cache-Control: no-cache，实际 %q", cc)
				}
			}
		})
		t.Run("HEAD_"+name, func(t *testing.T) {
			resp, err := http.Head(srv.URL + "/dsh-updates/" + name)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("HEAD /dsh-updates/%s 应返回 200，实际 %d", name, resp.StatusCode)
			}
			body, _ := io.ReadAll(resp.Body)
			if len(body) != 0 {
				t.Errorf("HEAD 响应体应为空，实际 %d 字节", len(body))
			}
		})
	}

	// 负例：全部必须 404，不暴露目录列表与诊断存储
	blocked := []string{
		"/dsh-updates/",
		"/dsh-updates/secret.txt",
		"/dsh-updates/DSH-Anywhere-1.14.0.apk.part",
		"/dsh-updates/latest.json.abcd.tmp",
		"/dsh-updates/store.json",
		"/dsh-updates/store.json.bak",
		"/dsh-updates/nested/DSH-Anywhere-1.14.0.apk",
		"/dsh-updates/..%2Fstore.json",
		"/dsh-updates/..%5Cstore.json",
		"/dsh-updates/DSH-Anywhere-1.14.0.apk.sha256.exe",
		"/dsh-updates/DSH-Anywhere-9.9.9.apk", // 合法命名但磁盘不存在
	}
	for _, path := range blocked {
		t.Run("404_"+path, func(t *testing.T) {
			resp, err := http.Get(srv.URL + path)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			body, _ := io.ReadAll(resp.Body)
			if resp.StatusCode != http.StatusNotFound {
				t.Errorf("GET %s 应返回 404，实际 %d（body=%q）", path, resp.StatusCode, string(body))
			}
			if strings.Contains(string(body), "top-secret") || strings.Contains(string(body), "schema_version") {
				t.Errorf("404 响应不得泄漏敏感内容: %q", string(body))
			}
		})
	}
}

// TestUpdatesOfficeAssetWhitelist 覆盖 Electron 三平台 dsh-office_ 五类安装包（含 .sha256 sidecar）
// 经自托管更新源 GET/HEAD 均 200 且内容与磁盘一致；旧前缀、非五类后缀、非法版本与嵌套路径均 404；
// 原生 dsh-anywhere_ 白名单照旧 200。
func TestUpdatesOfficeAssetWhitelist(t *testing.T) {
	files := map[string]string{
		"latest.json":                                     `{"version_name":"1.18.1","version_code":11801}`,
		"dsh-office_1.18.1_windows_amd64_setup.exe":       "OFFICE-SETUP-EXE-PAYLOAD",
		"dsh-office_1.18.1_windows_amd64_setup.exe.sha256": strings.Repeat("d", 64) + "  ./dsh-office_1.18.1_windows_amd64_setup.exe\n",
		"dsh-office_1.18.1_macos_universal.dmg":           "OFFICE-MACOS-DMG-PAYLOAD",
		"dsh-office_1.18.1_macos_universal.zip":           "OFFICE-MACOS-ZIP-PAYLOAD",
		"dsh-office_1.18.1_linux_amd64.AppImage":          "OFFICE-LINUX-APPIMAGE-PAYLOAD",
		"dsh-office_1.18.1_linux_amd64.deb":               "OFFICE-LINUX-DEB-PAYLOAD",
		// 磁盘上存在的反例：必须 404
		"dsh-office_1.18.1_linux_amd64.rpm":               "rpm-must-not-serve",
		"dsh-office_1.18.1_windows_amd64_installer.exe":   "old-suffix-must-not-serve",
		"dsh-office_1.18.1_macos_universal.pkg":           "pkg-must-not-serve",
		"dsh-office_x.y.z_linux_amd64.deb":               "bad-version-must-not-serve",
		"nested/dsh-office_1.18.1_linux_amd64.deb":        "nested-office-deb",
		// 原生产物照旧
		"dsh-anywhere_1.18.1_windows_amd64_installer.exe":  "NATIVE-INSTALLER-PAYLOAD",
	}
	srv, _ := newTestUpdatesServer(t, files)

	officeAllowed := []string{
		"dsh-office_1.18.1_windows_amd64_setup.exe",
		"dsh-office_1.18.1_windows_amd64_setup.exe.sha256",
		"dsh-office_1.18.1_macos_universal.dmg",
		"dsh-office_1.18.1_macos_universal.zip",
		"dsh-office_1.18.1_linux_amd64.AppImage",
		"dsh-office_1.18.1_linux_amd64.deb",
		// 原生白名单仍 200
		"dsh-anywhere_1.18.1_windows_amd64_installer.exe",
	}
	for _, name := range officeAllowed {
		t.Run("GET_"+name, func(t *testing.T) {
			resp, err := http.Get(srv.URL + "/dsh-updates/" + name)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("GET /dsh-updates/%s 应返回 200，实际 %d", name, resp.StatusCode)
			}
			body, _ := io.ReadAll(resp.Body)
			if string(body) != files[name] {
				t.Errorf("GET /dsh-updates/%s 内容不一致: got=%q want=%q", name, string(body), files[name])
			}
		})
		t.Run("HEAD_"+name, func(t *testing.T) {
			resp, err := http.Head(srv.URL + "/dsh-updates/" + name)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("HEAD /dsh-updates/%s 应返回 200，实际 %d", name, resp.StatusCode)
			}
			body, _ := io.ReadAll(resp.Body)
			if len(body) != 0 {
				t.Errorf("HEAD 响应体应为空，实际 %d 字节", len(body))
			}
		})
	}

	blocked := []string{
		"/dsh-updates/dsh-office_1.18.1_linux_amd64.rpm",
		"/dsh-updates/dsh-office_1.18.1_windows_amd64_installer.exe",
		"/dsh-updates/dsh-office_1.18.1_macos_universal.pkg",
		"/dsh-updates/dsh-office_x.y.z_linux_amd64.deb",
		"/dsh-updates/nested/dsh-office_1.18.1_linux_amd64.deb",
		"/dsh-updates/dsh-office_1.18.1_linux_amd64.deb.part",
		"/dsh-updates/dsh-office_1.18.1_linux_amd64.AppImage.exe",
	}
	for _, path := range blocked {
		t.Run("404_"+path, func(t *testing.T) {
			resp, err := http.Get(srv.URL + path)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			body, _ := io.ReadAll(resp.Body)
			if resp.StatusCode != http.StatusNotFound {
				t.Errorf("GET %s 应返回 404，实际 %d（body=%q）", path, resp.StatusCode, string(body))
			}
			for _, leak := range []string{"must-not-serve", "nested-office-deb"} {
				if strings.Contains(string(body), leak) {
					t.Errorf("404 响应不得泄漏磁盘内容: %q", string(body))
				}
			}
		})
	}
}

// TestUpdatesRangeAndConditional 覆盖 range-partial-content-206 与 If-Modified-Since 304。
func TestUpdatesRangeAndConditional(t *testing.T) {
	payload := "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	srv, _ := newTestUpdatesServer(t, map[string]string{
		"DSH-Anywhere-1.14.0.apk": payload,
	})

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/dsh-updates/DSH-Anywhere-1.14.0.apk", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Range", "bytes=0-15")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("Range 请求应返回 206，实际 %d", resp.StatusCode)
	}
	if string(body) != payload[:16] {
		t.Errorf("Range 前 16 字节不符: got=%q want=%q", string(body), payload[:16])
	}

	// If-Modified-Since 条件请求返回 304
	lastMod := resp.Header.Get("Last-Modified")
	if lastMod == "" {
		t.Fatal("响应应包含 Last-Modified 头")
	}
	req2, _ := http.NewRequest(http.MethodGet, srv.URL+"/dsh-updates/DSH-Anywhere-1.14.0.apk", nil)
	req2.Header.Set("If-Modified-Since", lastMod)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusNotModified {
		t.Errorf("If-Modified-Since 命中应返回 304，实际 %d", resp2.StatusCode)
	}
}

// TestUpdatesNonReadOnlyMethodsRejected 覆盖 non-get-method-405：非 GET/HEAD 返回 405 且不修改文件。
func TestUpdatesNonReadOnlyMethodsRejected(t *testing.T) {
	orig := `{"version_name":"1.14.0"}`
	srv, dir := newTestUpdatesServer(t, map[string]string{
		"latest.json": orig,
	})

	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		req, err := http.NewRequest(method, srv.URL+"/dsh-updates/latest.json", bytes.NewBufferString("overwrite"))
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Errorf("%s /dsh-updates/latest.json 应返回 405，实际 %d", method, resp.StatusCode)
		}
	}

	after, err := os.ReadFile(filepath.Join(dir, "latest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(after) != orig {
		t.Errorf("非只读请求后文件不得被改动: got=%q want=%q", string(after), orig)
	}
}

// TestServeHelpWithUpdatesDirZeroSideEffects 验证 serve -h --updates-dir 退出 0 且不创建目录。
func TestServeHelpWithUpdatesDirZeroSideEffects(t *testing.T) {
	updatesDir := filepath.Join(t.TempDir(), "should-not-create-updates")
	var out, errb bytes.Buffer
	code := runMain([]string{"serve", "-h", "--updates-dir", updatesDir}, &out, &errb)
	if code != 0 {
		t.Fatalf("serve -h --updates-dir 应退出 0，实际 %d: %s", code, errb.String())
	}
	if !strings.Contains(out.String(), "--updates-dir") {
		t.Errorf("serve -h 应包含 --updates-dir 参数说明:\n%s", out.String())
	}
	if _, err := os.Stat(updatesDir); !os.IsNotExist(err) {
		t.Errorf("serve -h 不得创建 updates 目录 %s", updatesDir)
	}
}

// TestDefaultUpdatesDirEnv 验证 DIAGSERVE_UPDATES_DIR 环境变量覆盖与默认回退路径。
func TestDefaultUpdatesDirEnv(t *testing.T) {
	t.Setenv("DIAGSERVE_UPDATES_DIR", "/custom/updates-dir")
	got, err := defaultUpdatesDir()
	if err != nil || got != "/custom/updates-dir" {
		t.Fatalf("环境变量应优先，实际 got=%q err=%v", got, err)
	}
	t.Setenv("DIAGSERVE_UPDATES_DIR", "")
	def, err := defaultUpdatesDir()
	if err != nil {
		t.Fatalf("默认回退失败: %v", err)
	}
	wantSuffix := filepath.Join(".local", "share", "dsh-diagserve", "updates")
	if !strings.HasSuffix(def, wantSuffix) {
		t.Errorf("默认目录应以 %q 结尾，实际 %q", wantSuffix, def)
	}
}

// TestUpdatesRejectsSymlink 验证纵深防御：即使目录内存在命中白名单名称的符号链接也返回 404。
func TestUpdatesRejectsSymlink(t *testing.T) {
	srv, dir := newTestUpdatesServer(t, map[string]string{})
	outside := filepath.Join(t.TempDir(), "outside.json")
	if err := os.WriteFile(outside, []byte(`{"secret":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	linkPath := filepath.Join(dir, "latest.json")
	if err := os.Symlink(outside, linkPath); err != nil {
		t.Skipf("当前环境不支持创建符号链接，跳过: %v", err)
	}
	resp, err := http.Get(srv.URL + "/dsh-updates/latest.json")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("符号链接应被拒绝返回 404，实际 %d", resp.StatusCode)
	}
}
