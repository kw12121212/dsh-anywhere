package main

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
)

//go:embed rules.json
var defaultRulesJSON []byte

// Rules 是可经 --rules 覆盖的分诊规则表（默认值内嵌 rules.json）。
type Rules struct {
	Platforms            []string           `json:"platforms"`
	EnvNoisePatterns     []string           `json:"env_noise_patterns"`
	Quota                Quota              `json:"quota"`
	CooldownDays         int                `json:"cooldown_days"`
	DemoteDays           int                `json:"demote_days"`
	UnapprovedBranchDays int                `json:"unapproved_branch_days"`
	DeviceVerification   DeviceVerification `json:"device_verification"`
}

// Quota 是当日按严重度分档的配额（红线 2）。
type Quota struct {
	BlockPerDay  int `json:"block_per_day"`
	NormalPerDay int `json:"normal_per_day"`
}

// DeviceVerification 是真机验证事实（运维 2026-12-07 实测查清，允许异机型验证）。
type DeviceVerification struct {
	VerifierModel  string `json:"verifier_model"`
	VerifierAPI    int    `json:"verifier_api"`
	VerifierSerial string `json:"verifier_serial"`
	AdbPath        string `json:"adb_path"`
	OriginModel    string `json:"origin_model"`
	OriginAPI      int    `json:"origin_api"`
}

// loadRules 加载规则：path 为空用内嵌默认，非空读文件；必填项缺失 fail-loud。
func loadRules(path string) (Rules, error) {
	var rules Rules
	data := defaultRulesJSON
	if path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			return rules, fmt.Errorf("读规则文件 %s: %w", path, err)
		}
		data = b
	}
	if err := json.Unmarshal(data, &rules); err != nil {
		return rules, fmt.Errorf("解析规则 JSON: %w", err)
	}
	if len(rules.Platforms) == 0 {
		return rules, fmt.Errorf("规则 platforms 为空")
	}
	if len(rules.EnvNoisePatterns) == 0 {
		return rules, fmt.Errorf("规则 env_noise_patterns 为空")
	}
	if rules.Quota.BlockPerDay < 0 || rules.Quota.NormalPerDay < 0 {
		return rules, fmt.Errorf("规则 quota 不能为负")
	}
	if rules.CooldownDays <= 0 {
		rules.CooldownDays = 7
	}
	if rules.DemoteDays <= 0 {
		rules.DemoteDays = 14
	}
	if rules.UnapprovedBranchDays <= 0 {
		rules.UnapprovedBranchDays = 3
	}
	return rules, nil
}
