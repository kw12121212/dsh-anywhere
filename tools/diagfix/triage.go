package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// TriageClass 是簇的分诊类别。
type TriageClass string

const (
	ClassOutScope TriageClass = "out-of-scope"   // 平台范围外（android/windows_host 等），只报告不进选择
	ClassEnvNoise TriageClass = "env-noise"      // 环境噪音：结论固定建议不修，不占配额不动代码
	ClassStale    TriageClass = "stale-no-repro" // 历史无当前版本复现
	ClassDefect   TriageClass = "defect-candidate"
)

// TriageInfo 是一个簇的分诊结论。
type TriageInfo struct {
	Class              TriageClass `json:"class"`
	Severity           string      `json:"severity,omitempty"` // block / normal（仅 defect）
	MatchedPattern     string      `json:"matched_pattern,omitempty"`
	HasCurrentVersion  bool        `json:"has_current_version"`
	DaysSinceLastEvent int         `json:"days_since_last_event"`
	Unlocatable        bool        `json:"unlocatable,omitempty"` // 可定位性预检剔除（无可映射帧）：不占名额、不写 not-attempted、不进冷却
}

// readCurrentVersion 当前版本从仓库 package.json 读取（版本号唯一登记处）。
func readCurrentVersion(repo string) (string, error) {
	b, err := os.ReadFile(filepath.Join(repo, "package.json"))
	if err != nil {
		return "", fmt.Errorf("读 %s/package.json: %w", repo, err)
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(b, &pkg); err != nil {
		return "", fmt.Errorf("package.json 非法: %w", err)
	}
	if pkg.Version == "" {
		return "", fmt.Errorf("package.json 缺 version")
	}
	return pkg.Version, nil
}

// triageCluster 分诊单个簇：平台范围 → 环境噪音（不受版本影响）→ 当前版本有无 → 代码缺陷候选。
func triageCluster(c *Cluster, rules Rules, currentVersion string, now time.Time) *TriageInfo {
	info := &TriageInfo{}
	// 每簇最近无新事件天数（降权排序与报告用）
	if !c.LastSeen.IsZero() {
		info.DaysSinceLastEvent = int(now.Sub(c.LastSeen).Hours() / 24)
	}
	// 平台范围
	inScope := false
	for _, p := range rules.Platforms {
		if c.Platforms[p] {
			inScope = true
			break
		}
	}
	if !inScope {
		info.Class = ClassOutScope
		return info
	}
	// 环境噪音：归一化精确前缀匹配，不受版本影响（lesson denied-not-found-91f049：禁宽泛子串）
	for _, ci := range c.Issues {
		for _, ev := range ci.Events {
			norm := normalizeMessage(ev.Message)
			for _, pat := range rules.EnvNoisePatterns {
				normPat := normalizeMessage(pat)
				if strings.HasPrefix(norm, normPat) {
					info.Class = ClassEnvNoise
					info.MatchedPattern = pat
					return info
				}
			}
		}
	}
	// 当前版本复现判断
	if currentVersion != "" {
		info.HasCurrentVersion = c.VersionDist[currentVersion] > 0
	}
	if !info.HasCurrentVersion {
		info.Class = ClassStale
		return info
	}
	// 代码缺陷候选：crash/native_crash → block 级；error → 普通级
	info.Class = ClassDefect
	if c.Kind == "crash" {
		info.Severity = "block"
	} else {
		info.Severity = "normal"
	}
	return info
}

// triageAll 分诊全部簇，按指纹键返回。
func triageAll(clusters []*Cluster, rules Rules, currentVersion string, now time.Time) map[string]*TriageInfo {
	out := map[string]*TriageInfo{}
	for _, c := range clusters {
		out[c.Fingerprint] = triageCluster(c, rules, currentVersion, now)
	}
	return out
}

// Selection 是单次 round 的唯一选中（或空）。
type Selection struct {
	Cluster *Cluster
	Triage  *TriageInfo
}

// selectIssue 单次 round 串行恰输出 0 或 1 个：
// 候选按当前版本事件数与最近发生时间排序取第一，跳过配额已满与冷却中的，
// 第一个配额允许的候选入选；环境噪音不占配额不动代码，永不入选。
func selectIssue(clusters []*Cluster, triaged map[string]*TriageInfo, st *State, rules Rules, currentVersion string, now time.Time) *Selection {
	type cand struct {
		c    *Cluster
		info *TriageInfo
		curN int
	}
	var cands []cand
	for _, c := range clusters {
		info := triaged[c.Fingerprint]
		if info == nil || info.Class != ClassDefect {
			continue
		}
		// 可定位性预检剔除（diagfix-locate-precheck）：无可映射帧的簇不占名额、不写
		// not-attempted、不进冷却；标志由 runRound 在选择前经 precheckLocatability 打上
		if info.Unlocatable {
			continue
		}
		if !selectable(st.Clusters[c.Fingerprint], rules, now) {
			continue
		}
		var curN int
		for _, ci := range c.Issues {
			for _, ev := range ci.Events {
				if ev.AppVersionName == currentVersion {
					curN++
				}
			}
		}
		cands = append(cands, cand{c: c, info: info, curN: curN})
	}
	// 排序：当前版本事件数 desc → 最近发生时间 desc → 指纹（稳定）
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].curN != cands[j].curN {
			return cands[i].curN > cands[j].curN
		}
		if !cands[i].c.LastSeen.Equal(cands[j].c.LastSeen) {
			return cands[i].c.LastSeen.After(cands[j].c.LastSeen)
		}
		return cands[i].c.Fingerprint < cands[j].c.Fingerprint
	})
	date := now.Format("2006-01-02")
	for _, cd := range cands {
		if st.quotaAllows(date, cd.info.Severity, rules) {
			return &Selection{Cluster: cd.c, Triage: cd.info}
		}
		// 该档配额已满：继续找下一档（block 满后 normal 仍可按配额流转）
	}
	return nil
}

// selectable 是 selectIssue 的状态闸门（diagfix-locate-precheck 从候选循环抽出，供预检与
// 选择共用同一实现）：cs 为 nil 即通过；已产出待审候选（建议合并）或修复后观察中的簇
// 不再流转；冷却中的 suggest-no-fix / not-attempted 不再选。复发（recurring）优先回池。
func selectable(cs *ClusterState, rules Rules, now time.Time) bool {
	if cs == nil {
		return true
	}
	if cs.LastStatus != "recurring" {
		// 已产出待审候选（建议合并）或修复后观察中的簇不再流转——否则
		// block ≤3/天 配额卡死在第 1 条；复发时状态变 recurring 自然回池
		if cs.LastVerdict == "suggest-merge" || cs.LastStatus == "fixed-observing" {
			return false
		}
	}
	// 冷却：已给不修或无法定位结论的簇 cooldown_days 天内不再选
	if inCooldown(cs, rules, now) {
		return cs.LastVerdict != "suggest-no-fix" && cs.LastVerdict != "not-attempted"
	}
	return true
}

// inCooldown 冷却判定（selectIssue 跳过冷却簇与 updateClusterStates 保留 not-attempted
// 用同一函数，状态层与选择层不各算一套）：VerdictAt 非空、LastStatus 非 recurring、
// 可解析，且距今小于 CooldownDays 天。
func inCooldown(cs *ClusterState, rules Rules, now time.Time) bool {
	if cs == nil || cs.VerdictAt == "" || cs.LastStatus == "recurring" {
		return false
	}
	vt, err := time.Parse(time.RFC3339, cs.VerdictAt)
	return err == nil && now.Sub(vt).Hours()/24 < float64(rules.CooldownDays)
}

// precheckLocatability 可定位性预检（diagfix-locate-precheck）：runRound 在 selectIssue
// 之前调用。对每个通过状态闸门的缺陷候选跑正式定位的同一函数（locateClusterFn），
// 返回 0 条 Location 即在分诊结论上打 Unlocatable——selectIssue 据此跳过：不占当日
// 名额、不写 not-attempted、不进冷却。repo 为空直接跳过磁盘预检（无仓库的纯配额/排序/
// 冷却单测行为不变）。返回 eligible（进入预检的缺陷候选数）与 rejected（被剔除数）。
func precheckLocatability(repo string, clusters []*Cluster, triaged map[string]*TriageInfo,
	st *State, rules Rules, now time.Time) (eligible, rejected int) {
	if repo == "" {
		return 0, 0
	}
	for _, c := range clusters {
		info := triaged[c.Fingerprint]
		if info == nil || info.Class != ClassDefect {
			continue
		}
		if !selectable(st.Clusters[c.Fingerprint], rules, now) {
			continue
		}
		eligible++
		if len(locateClusterFn(repo, c)) == 0 {
			info.Unlocatable = true
			rejected++
		}
	}
	return eligible, rejected
}
