package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const updateLatestName = "latest.json"

// 更新资产严格白名单：仅放行 latest.json、原生三件（Android APK、macOS universal zip、Windows installer exe
// 与各自 .sha256 sidecar）与 Electron 三平台 dsh-office_ 五类安装包（含可选 .sha256），
// 杜绝目录列举、路径穿越、临时文件与诊断存储泄漏。
var (
	androidUpdateAssetRe = regexp.MustCompile(`^DSH-Anywhere-\d+\.\d+\.\d+\.apk(\.sha256)?$`)
	macosUpdateAssetRe   = regexp.MustCompile(`^dsh-anywhere_\d+\.\d+\.\d+_macos_universal\.zip(\.sha256)?$`)
	windowsUpdateAssetRe = regexp.MustCompile(`^dsh-anywhere_\d+\.\d+\.\d+_windows_amd64_installer\.exe(\.sha256)?$`)
	officeUpdateAssetRe  = regexp.MustCompile(`^dsh-office_\d+\.\d+\.\d+_(windows_amd64_setup\.exe|macos_universal\.(dmg|zip)|linux_amd64\.(AppImage|deb))(\.sha256)?$`)
)

// defaultUpdatesDir 返回默认更新目录 ~/.local/share/dsh-diagserve/updates（不创建目录）。
func defaultUpdatesDir() (string, error) {
	if env := strings.TrimSpace(os.Getenv("DIAGSERVE_UPDATES_DIR")); env != "" {
		return env, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("无法确定用户主目录: %w", err)
	}
	return filepath.Join(home, ".local", "share", "dsh-diagserve", "updates"), nil
}

// isAllowedUpdateAsset 判定文件名是否命中自更新严格白名单（原生三件 + Electron dsh-office_ 五类）。
func isAllowedUpdateAsset(name string) bool {
	if name == "" || strings.ContainsAny(name, `/\`) {
		return false
	}
	if name == updateLatestName {
		return true
	}
	return androidUpdateAssetRe.MatchString(name) ||
		macosUpdateAssetRe.MatchString(name) ||
		windowsUpdateAssetRe.MatchString(name) ||
		officeUpdateAssetRe.MatchString(name)
}

// serveUpdates 提供 GET/HEAD /dsh-updates/<name> 只读静态分发，原生支持 Range 断点续传与 If-Modified-Since。
func (h *Handler) serveUpdates(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	if raw := strings.ToLower(r.URL.RawPath); strings.Contains(raw, "%2f") || strings.Contains(raw, "%5c") {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/dsh-updates/")
	// 大体积安装包在移动网/DERP 中继下可能超过默认 30s WriteTimeout，取消本请求写超时而不影响诊断 JSON 接口。
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	h.serveAsset(w, r, name)
}

// serveAsset 分发一个更新文件；管理入口与对外入口共用。
func (h *Handler) serveAsset(w http.ResponseWriter, r *http.Request, name string) {
	if h.updatesDir == "" || !isAllowedUpdateAsset(name) {
		http.NotFound(w, r)
		return
	}
	f, fi, err := openUpdateAsset(h.updatesDir, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	// 续传靠 ETag 判断是不是同一个文件（design: update-etag）。
	w.Header().Set("ETag", fmt.Sprintf(`"%x-%x-%x"`, fi.ModTime().UnixNano(), changeStamp(fi), fi.Size()))
	if name == updateLatestName {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	}
	http.ServeContent(w, r, name, fi.ModTime(), f)
}

// openUpdateAsset 只打开更新目录内的普通文件：先看目录项本身，再限定在目录内打开，
// 并核对打开的就是刚才看到的那个文件，避免中途被换成符号链接。
func openUpdateAsset(dir, name string) (*os.File, os.FileInfo, error) {
	before, err := os.Lstat(filepath.Join(dir, name))
	if err != nil {
		return nil, nil, err
	}
	if !before.Mode().IsRegular() {
		return nil, nil, os.ErrNotExist
	}
	f, err := os.OpenInRoot(dir, name)
	if err != nil {
		return nil, nil, err
	}
	fi, err := f.Stat()
	if err != nil || !os.SameFile(before, fi) {
		f.Close()
		return nil, nil, errors.Join(err, os.ErrNotExist)
	}
	return f, fi, nil
}
