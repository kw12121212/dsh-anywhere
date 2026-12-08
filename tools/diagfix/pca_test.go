package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testSnapshot = "testdata/snapshot.json"

// TestPcaSnapshotLoad 快照采集：17 条 issue 全部带 show，事件字段齐全。
func TestPcaSnapshotLoad(t *testing.T) {
	col, err := collectIssues("", testSnapshot)
	if err != nil {
		t.Fatalf("快照采集失败: %v", err)
	}
	if len(col.Issues) != 17 {
		t.Errorf("快照应 17 条 issue，实际 %d", len(col.Issues))
	}
	if len(col.Shows) != 17 {
		t.Errorf("快照应 17 份 show，实际 %d", len(col.Shows))
	}
	for _, iss := range col.Issues {
		show := col.Shows[iss.ID]
		if show.Issue.ID != iss.ID {
			t.Errorf("show %s 与 issue 不一致", iss.ID)
		}
		for _, ev := range show.Events {
			if ev.AppVersionName == "" || ev.OccurredAt == "" || ev.Message == "" {
				t.Errorf("issue %s 事件缺关键字段: %+v", iss.ID, ev)
			}
		}
	}
	// 契约锁定：事件字段键名是 app_version_name（不是 app_version）
	var snapRaw map[string]json.RawMessage
	b, _ := os.ReadFile(testSnapshot)
	json.Unmarshal(b, &snapRaw)
	if !strings.Contains(string(b), `"app_version_name"`) {
		t.Error("夹具应保留 app_version_name 键（契约锁定）")
	}
	if strings.Contains(string(b), `"app_version":`) {
		t.Error("夹具不应出现 app_version 键（实测契约无此键）")
	}
}

// TestPcaSnapshotFailLoud 缺关键字段必须 fail-loud：事件缺 app_version_name 时报错。
func TestPcaSnapshotFailLoud(t *testing.T) {
	dir := t.TempDir()
	b, err := os.ReadFile(testSnapshot)
	if err != nil {
		t.Fatal(err)
	}
	// 把第一个事件的 app_version_name 改名为坏键
	bad := strings.Replace(string(b), `"app_version_name"`, `"app_version"`, 1)
	path := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(path, []byte(bad), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := collectIssues("", path); err == nil {
		t.Fatal("缺 app_version_name 应 fail-loud 报错，实际成功")
	} else if !strings.Contains(err.Error(), "app_version_name") {
		t.Errorf("错误信息应点名 app_version_name，实际: %v", err)
	}
}

// TestPcaSnapshotMissingShow 快照缺某条 show 必须报错。
func TestPcaSnapshotMissingShow(t *testing.T) {
	dir := t.TempDir()
	b, _ := os.ReadFile(testSnapshot)
	var snap Snapshot
	json.Unmarshal(b, &snap)
	delete(snap.Shows, snap.List.Issues[0].ID)
	path := filepath.Join(dir, "hole.json")
	nb, _ := json.Marshal(snap)
	os.WriteFile(path, nb, 0o644)
	if _, err := collectIssues("", path); err == nil {
		t.Fatal("缺 show 应报错")
	}
}

// TestPcaExecSmoke 真实 spawn 冒烟：桩 diagserve 二进制（脚本）走真实 exec 采集路径。
func TestPcaExecSmoke(t *testing.T) {
	b, _ := os.ReadFile(testSnapshot)
	var snap Snapshot
	json.Unmarshal(b, &snap)
	listJSON, _ := json.Marshal(snap.List)
	dir := t.TempDir()
	// 桩 diagserve：按参数分发 list 与 show
	shows := map[string]string{}
	for id, sh := range snap.Shows {
		j, _ := json.Marshal(sh)
		shows[id] = string(j)
	}
	script := "#!/bin/sh\n"
	script += fmt.Sprintf("if [ \"$1\" = \"list\" ]; then printf '%%s' '%s'; exit 0; fi\n", escapeShell(string(listJSON)))
	for id, sj := range shows {
		script += fmt.Sprintf("if [ \"$1\" = \"show\" ] && [ \"$2\" = \"%s\" ]; then printf '%%s' '%s'; exit 0; fi\n", id, escapeShell(sj))
	}
	script += "echo 'unexpected args' >&2; exit 1\n"
	stub := filepath.Join(dir, "diagserve-stub")
	os.WriteFile(stub, []byte(script), 0o755)
	col, err := collectIssues(stub, "")
	if err != nil {
		t.Fatalf("exec 桩采集失败: %v", err)
	}
	if len(col.Issues) != 17 || len(col.Shows) != 17 {
		t.Errorf("exec 桩应采到 17+17，实际 %d+%d", len(col.Issues), len(col.Shows))
	}
}

// TestPcaExecFail 退出码非 0 / 非法 JSON 必须 fail-loud。
func TestPcaExecFail(t *testing.T) {
	dir := t.TempDir()
	badExit := filepath.Join(dir, "diagserve-bad-exit")
	os.WriteFile(badExit, []byte("#!/bin/sh\nexit 1\n"), 0o755)
	if _, err := collectIssues(badExit, ""); err == nil {
		t.Fatal("退出码 1 应报错")
	}
	badJSON := filepath.Join(dir, "diagserve-bad-json")
	os.WriteFile(badJSON, []byte("#!/bin/sh\necho 'not json'\n"), 0o755)
	if _, err := collectIssues(badJSON, ""); err == nil {
		t.Fatal("非法 JSON 应报错")
	}
}

// TestPcaResolveBin --diagserve-bin 优先、缺失时报错清晰。
func TestPcaResolveBin(t *testing.T) {
	dir := t.TempDir()
	stub := filepath.Join(dir, "mydiagserve")
	os.WriteFile(stub, []byte("#!/bin/sh\nexit 0\n"), 0o755)
	got, err := resolveDiagserveBin(stub)
	if err != nil || got != stub {
		t.Errorf("显式 --diagserve-bin 应优先: %s %v", got, err)
	}
	if _, err := resolveDiagserveBin(filepath.Join(dir, "no-such")); err == nil {
		t.Error("不存在的 --diagserve-bin 应报错")
	}
}

func escapeShell(s string) string {
	return strings.ReplaceAll(s, "'", `'\''`)
}
