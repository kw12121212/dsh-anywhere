package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// resolveNotifyBin notify-feishu 可执行路径：~/.local/bin 优先，PATH 兜底。
func resolveNotifyBin() (string, error) {
	home, err := os.UserHomeDir()
	if err == nil {
		def := filepath.Join(home, ".local", "bin", "notify-feishu")
		if _, err := os.Stat(def); err == nil {
			return def, nil
		}
	}
	if p, err := exec.LookPath("notify-feishu"); err == nil {
		return p, nil
	}
	return "", fmt.Errorf("找不到 notify-feishu（~/.local/bin 与 PATH）")
}

// sendNotify 按团队规范发送：exec notify-feishu card --json <file>；
// dryRun 时一律 notify-feishu card --dry-run 只校验不发送（测试与演练路径）。
func sendNotify(cardPath string, dryRun bool) error {
	bin, err := resolveNotifyBin()
	if err != nil {
		return err
	}
	args := []string{"card", "--json", cardPath}
	if dryRun {
		args = append(args, "--dry-run")
	}
	cmd := exec.Command(bin, args...)
	cmd.Env = append(os.Environ(), "LANG=C.UTF-8")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("notify-feishu card %s: %w（输出: %s）", cardPath, err, string(out))
	}
	return nil
}

// runNotify 日报推送：当日已通知默认跳过，--notify-force 覆盖；
// 发送成功才记 state.Notified[date]=true。
func runNotify(st *State, cardPath string, force bool, now time.Time) (sent bool, err error) {
	date := now.Format("2006-01-02")
	if st.Notified[date] && !force {
		return false, nil
	}
	if err := sendNotify(cardPath, false); err != nil {
		return false, err
	}
	st.Notified[date] = true
	return true, nil
}
