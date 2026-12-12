package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// State 是流水线的仓库外状态（~/Code/dsh-anywhere-diag/state.json）。
// 簇状态表、当日配额、分支登记与通知记录都在这里；一律临时文件加 rename 原子写。
type State struct {
	Clusters map[string]*ClusterState `json:"clusters"`
	Daily    map[string]*DailyCount   `json:"daily"`
	Branches map[string]*BranchRecord `json:"branches"`
	Notified map[string]bool          `json:"notified"`
}

// ClusterState 是单个簇的跟踪状态（四态 + 结论冷却）。
type ClusterState struct {
	FirstSeen   string `json:"first_seen"`
	LastSeen    string `json:"last_seen"`
	LastStatus  string `json:"last_status"`  // new / recurring / fixed-observing / observing
	LastVerdict string `json:"last_verdict"` // suggest-no-fix / not-attempted / suggest-merge / suggest-observe
	VerdictAt   string `json:"verdict_at"`
	FixedAt     string `json:"fixed_at"`
}

// DailyCount 是当日按严重度分档的流转计数。
type DailyCount struct {
	Block  int `json:"block"`
	Normal int `json:"normal"`
}

// BranchRecord 是分支的生命周期登记（创建时间供 3 天留存标注）。
// base_commit/branch_tip/merged_at 是状态对账新增的可选字段：一律 omitempty，
// 旧 state 缺字段零值兼容，旧二进制忽略未知字段，零值不落盘（幂等字节一致依据）。
type BranchRecord struct {
	CreatedAt    string `json:"created_at"`
	Issue        string `json:"issue"`
	Approved     bool   `json:"approved"`
	LastFlowDate string `json:"last_flow_date"`        // 该 issue 最近一次计入当日配额的日期
	BaseCommit   string `json:"base_commit,omitempty"` // -b 新建分支路径记录的建分支前 dev HEAD（对账分叉守卫基点）
	BranchTip    string `json:"branch_tip,omitempty"`  // 末端提交一级解析来源（对账读取）
	MergedAt     string `json:"merged_at,omitempty"`   // 对账判定的合并时间（提交时间）
}

// newState 空状态。
func newState() *State {
	return &State{
		Clusters: map[string]*ClusterState{},
		Daily:    map[string]*DailyCount{},
		Branches: map[string]*BranchRecord{},
		Notified: map[string]bool{},
	}
}

// loadState 读状态；文件不存在返回空状态（首轮）。
func loadState(path string) (*State, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return newState(), nil
		}
		return nil, err
	}
	st := newState()
	if err := json.Unmarshal(b, st); err != nil {
		return nil, fmt.Errorf("state.json 非法: %w", err)
	}
	if st.Clusters == nil {
		st.Clusters = map[string]*ClusterState{}
	}
	if st.Daily == nil {
		st.Daily = map[string]*DailyCount{}
	}
	if st.Branches == nil {
		st.Branches = map[string]*BranchRecord{}
	}
	if st.Notified == nil {
		st.Notified = map[string]bool{}
	}
	return st, nil
}

// saveState 原子写：同目录临时文件（0600）→ fsync → rename，掉电不丢半截状态。
func saveState(path string, st *State) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// dailyCount 取当日计数（无则零值）。
func (s *State) dailyCount(date string) *DailyCount {
	c, ok := s.Daily[date]
	if !ok {
		c = &DailyCount{}
		s.Daily[date] = c
	}
	return c
}

// quotaAllows 判断某严重度当日配额是否还有余量。
func (s *State) quotaAllows(date string, severity string, rules Rules) bool {
	c := s.dailyCount(date)
	if severity == "block" {
		return c.Block < rules.Quota.BlockPerDay
	}
	return c.Normal < rules.Quota.NormalPerDay
}

// bumpQuota 当日流转计数 +1。
func (s *State) bumpQuota(date string, severity string) {
	c := s.dailyCount(date)
	if severity == "block" {
		c.Block++
	} else {
		c.Normal++
	}
}
