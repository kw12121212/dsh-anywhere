package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// writeNotifyStub 在 bin 目录写 notify-feishu 桩：Unix 写 shell 脚本，Windows 写 .cmd
// （Windows 无法执行无扩展名脚本，resolveNotifyBin 的 ~/.local/bin 探测落空后由 PATH 的 LookPath 找到）。
// markerPath 非空时每次被调用都往该文件追加一行 called。
func writeNotifyStub(t *testing.T, binDir string, code int, stderr string, markerPath string) {
	t.Helper()
	var name, body string
	if runtime.GOOS == "windows" {
		name = "notify-feishu.cmd"
		body = "@echo off\r\n"
		if markerPath != "" {
			body += fmt.Sprintf("echo called >> \"%s\"\r\n", markerPath)
		}
		if stderr != "" {
			body += fmt.Sprintf("echo \"%s\" 1>&2\r\n", stderr)
		}
		body += fmt.Sprintf("exit /b %d\r\n", code)
	} else {
		name = "notify-feishu"
		body = "#!/bin/sh\n"
		if markerPath != "" {
			body += fmt.Sprintf("echo called >> %s\n", escapeShell(markerPath))
		}
		if stderr != "" {
			body += fmt.Sprintf("echo '%s' >&2\n", stderr)
		}
		body += fmt.Sprintf("exit %d\n", code)
	}
	if err := os.WriteFile(filepath.Join(binDir, name), []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
}

// TestNotifyCardValid 真实 spawn 冒烟：notify-feishu card --dry-run 校验卡片合法（不发送）。
func TestNotifyCardValid(t *testing.T) {
	if _, err := resolveNotifyBin(); err != nil {
		t.Skipf("本机未安装 notify-feishu，跳过真实 spawn 冒烟: %v", err)
	}
	rep, _, _, _ := reportFixture(t)
	card := renderFeishuCardJSON(rep)
	dir := t.TempDir()
	path := filepath.Join(dir, "feishu-card.json")
	if err := os.WriteFile(path, []byte(card), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := sendNotify(path, true); err != nil {
		t.Fatalf("真实 notify-feishu card --dry-run 校验应通过（卡片 schema 合法）: %v", err)
	}
}

// TestNotifyCardRejectsBadJSON 非法卡片必须被 notify-feishu 拒绝（非零退出）。
func TestNotifyCardRejectsBadJSON(t *testing.T) {
	if _, err := resolveNotifyBin(); err != nil {
		t.Skipf("本机未安装 notify-feishu，跳过真实 spawn 冒烟: %v", err)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "bad.json")
	os.WriteFile(path, []byte("{not json"), 0o644)
	if err := sendNotify(path, true); err == nil {
		t.Fatal("非法卡片 JSON 应被 notify-feishu --dry-run 拒绝")
	}
}

// TestNotifyCardSchema 卡片结构符合团队规范字段（title/tone/subtitle/kpis/sections/footer/link）。
func TestNotifyCardSchema(t *testing.T) {
	rep, _, _, _ := reportFixture(t)
	var card cardJSON
	if err := json.Unmarshal([]byte(renderFeishuCardJSON(rep)), &card); err != nil {
		t.Fatal(err)
	}
	if card.Title == "" || card.Tone == "" || card.Subtitle == "" {
		t.Errorf("卡片缺 title/tone/subtitle: %+v", card)
	}
	if len(card.Kpis) == 0 {
		t.Error("卡片应有 kpis")
	}
	if len(card.Sections) == 0 {
		t.Error("卡片应有 sections")
	}
	if card.Footer == "" {
		t.Error("卡片应有 footer")
	}
	for _, s := range card.Sections {
		if s.Type == "" || s.Heading == "" {
			t.Errorf("section 应有 type 与 heading: %+v", s)
		}
	}
}

// TestNotifySkipSameDay 当日已通知默认跳过（不发送、state 不变）；--notify-force 覆盖重发。
func TestNotifySkipSameDay(t *testing.T) {
	now := time.Now()
	dir := t.TempDir()
	// notify-feishu 用 HOME 指向桩（resolveNotifyBin 优先 ~/.local/bin）
	home := t.TempDir()
	binDir := filepath.Join(home, ".local", "bin")
	os.MkdirAll(binDir, 0o755)
	// Windows 的 os.UserHomeDir 读 USERPROFILE；桩在 Windows 上是 .cmd，~/.local/bin 的无扩展名探测落空后
	// 由 PATH 的 LookPath 按 PATHEXT 找到，所以 bin 目录同时进 PATH。
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	// 第一版桩：被调用即失败（用于断言"跳过路径没被调用"）
	writeNotifyStub(t, binDir, 9, "must-not-run", "")

	st := newState()
	path := filepath.Join(dir, "card.json")
	os.WriteFile(path, []byte(`{"title":"t"}`), 0o644)
	// 当日已通知 → 跳过（桩 exit 9 不会触发）
	st.Notified[now.Format("2006-01-02")] = true
	sent, err := runNotify(st, path, false, now)
	if err != nil || sent {
		t.Fatalf("当日已通知应默认跳过: sent=%v err=%v", sent, err)
	}
	// force 覆盖 → 真实 exec 桩（exit 9 失败被报出）
	sent, err = runNotify(st, path, true, now)
	if err == nil || sent {
		t.Fatalf("force 路径应真实 exec 桩并失败: sent=%v err=%v", sent, err)
	}
	// 未通知的日期 + 会成功的桩 → 发送并记录
	writeNotifyStub(t, binDir, 0, "", "")
	st2 := newState()
	sent, err = runNotify(st2, path, false, now)
	if err != nil || !sent || !st2.Notified[now.Format("2006-01-02")] {
		t.Fatalf("发送成功应记录当日已通知: sent=%v err=%v notified=%v", sent, err, st2.Notified)
	}
}
