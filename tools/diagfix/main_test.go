package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestRulesEmbeddedLoad 冒烟：内嵌默认规则可加载且关键字段非默认零值（防 -v 零匹配假绿）。
func TestRulesEmbeddedLoad(t *testing.T) {
	rules, err := loadRules("")
	if err != nil {
		t.Fatalf("loadRules 内嵌默认失败: %v", err)
	}
	found := false
	for _, p := range rules.Platforms {
		if p == "dsh_android" {
			found = true
		}
	}
	if !found {
		t.Errorf("platforms 应含 dsh_android，实际 %v", rules.Platforms)
	}
	if rules.Quota.BlockPerDay != 3 || rules.Quota.NormalPerDay != 1 {
		t.Errorf("quota 应为 block 3 / normal 1，实际 %+v", rules.Quota)
	}
	if rules.DemoteDays != 14 {
		t.Errorf("demote_days 默认应 14，实际 %d", rules.DemoteDays)
	}
	if rules.DeviceVerification.VerifierModel != "Redmi Note 5" || rules.DeviceVerification.OriginModel != "PLR-AL50" {
		t.Errorf("真机验证事实缺失: %+v", rules.DeviceVerification)
	}
}

// TestRulesFileOverride 冒烟：--rules 外部文件覆盖生效。
func TestRulesFileOverride(t *testing.T) {
	path := t.TempDir() + "/rules.json"
	content := `{"platforms":["web"],"env_noise_patterns":["x"],"quota":{"block_per_day":1,"normal_per_day":0},"cooldown_days":2,"demote_days":5,"unapproved_branch_days":3}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	rules, err := loadRules(path)
	if err != nil {
		t.Fatalf("loadRules 外部文件失败: %v", err)
	}
	if len(rules.Platforms) != 1 || rules.Platforms[0] != "web" {
		t.Errorf("外部 platforms 未生效: %v", rules.Platforms)
	}
	if rules.Quota.BlockPerDay != 1 {
		t.Errorf("外部 quota 未生效: %+v", rules.Quota)
	}
}

// TestUsageSmoke 冒烟：diagfix -h 与 diagfix round -h 均打印用法退出 0 且零副作用（无文件产出）。
func TestUsageSmoke(t *testing.T) {
	for _, args := range [][]string{{"-h"}, {"--help"}, {"round", "-h"}, {"round", "--help"}} {
		out, code := runMainInSubprocess(t, args)
		if code != 0 {
			t.Errorf("runMain(%v) 退出码 %d，期望 0；输出:\n%s", args, code, out)
		}
		if !strings.Contains(out, "round") {
			t.Errorf("runMain(%v) 用法应含 round 子命令，输出:\n%s", args, out)
		}
		if strings.HasPrefix(args[0], "round") && !strings.Contains(out, "--dry-run") {
			t.Errorf("runMain(%v) round 用法应含 --dry-run，输出:\n%s", args, out)
		}
	}
}

// runMainInSubprocess 通过真实 exec 调用测试二进制里的 runMain（真实 spawn 冒烟）。
func runMainInSubprocess(t *testing.T, args []string) (string, int) {
	t.Helper()
	if os.Getenv("DIAGFIX_HELPER") == "1" {
		// helper 进程：把 "--" 之后的参数交给 runMain
		idx := -1
		for i, a := range os.Args {
			if a == "--" {
				idx = i
				break
			}
		}
		if idx < 0 || idx+1 >= len(os.Args) {
			os.Exit(2)
		}
		os.Exit(runMain(os.Args[idx+1:]))
	}
	cmd := exec.Command(os.Args[0], "-test.run=TestUsageSmoke")
	cmd.Env = append(os.Environ(), "DIAGFIX_HELPER=1")
	cmd.Args = append(cmd.Args, "--")
	cmd.Args = append(cmd.Args, args...)
	out, err := cmd.CombinedOutput()
	code := 0
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else {
			t.Fatalf("exec 失败: %v", err)
		}
	}
	return string(out), code
}

// TestUsageSmokeNoSideEffects 建议③ 回归锁：round -h 带任何参数都零副作用
// （不建状态目录）；非法 flag 与多余位置参数退出码 2。
func TestUsageSmokeNoSideEffects(t *testing.T) {
	repo := t.TempDir()
	// round -h --repo <tmp>：退出 0，不建 repo-diag 状态目录、不碰仓库
	out, code := runMainInSubprocess(t, []string{"round", "-h", "--repo", repo})
	if code != 0 {
		t.Errorf("round -h --repo 应退出 0，实际 %d；输出:\n%s", code, out)
	}
	stateDir := filepath.Dir(repo) + "/" + filepath.Base(repo) + "-diag"
	if _, err := os.Stat(stateDir); !os.IsNotExist(err) {
		t.Errorf("round -h 不得创建状态目录 %s", stateDir)
	}
	// round --unknown-flag：退出码 2
	_, code = runMainInSubprocess(t, []string{"round", "--unknown-flag"})
	if code != 2 {
		t.Errorf("未知 flag 应退出 2，实际 %d", code)
	}
	// round extra-arg：退出码 2
	_, code = runMainInSubprocess(t, []string{"round", "extra-arg"})
	if code != 2 {
		t.Errorf("多余位置参数应退出 2，实际 %d", code)
	}
	// 未知子命令：退出码 2
	_, code = runMainInSubprocess(t, []string{"frobnicate"})
	if code != 2 {
		t.Errorf("未知子命令应退出 2，实际 %d", code)
	}
}
