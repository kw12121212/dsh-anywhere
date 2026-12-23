package tstunnel

import (
	"encoding/json"
	"testing"
	"time"

	"tailscale.com/tailcfg"
)

// 无 tag 的节点注册后，控制面会随网络配置下发 SSH 规则。Go 1.27 的 encoding/json 不认
// tailcfg.SSHAction.SessionDuration 上的 format 标签，整份 MapResponse 解析失败，隧道停在
// NeedsLogin 直到超时（2026-12-23 真机诊断）。构建脚本因此固定 Go 版本；本测试守住这份数据能解析。
func TestMapResponseSSHJSON(t *testing.T) {
	const body = `{"SSHPolicy":{"rules":[{"principals":[{"any":true}],"sshUsers":{"*":"="},"action":{"accept":true,"sessionDuration":3600000000000}}]}}`
	var resp tailcfg.MapResponse
	if err := json.Unmarshal([]byte(body), &resp); err != nil {
		t.Fatalf("解析带 SSH 规则的 MapResponse 失败: %v", err)
	}
	if resp.SSHPolicy == nil || len(resp.SSHPolicy.Rules) != 1 || resp.SSHPolicy.Rules[0].Action == nil {
		t.Fatalf("SSH 规则没有解析出来: %+v", resp.SSHPolicy)
	}
	if got := resp.SSHPolicy.Rules[0].Action.SessionDuration; got != time.Hour {
		t.Fatalf("SessionDuration = %v，期望 1h", got)
	}
}
