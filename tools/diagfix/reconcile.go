package main

import (
	"time"
)

// reconcile.go — 状态对账（diagfix-state-reconcile）。
//
// state 只写不校的根治：每轮 round 在读 state 后、选候选前，把分支记录与 git
// 真实状态比对——修复提交已进 dev 的自动置 approved=true、簇固定 fixed-observing、
// 移出「待处置」；同时输出已放弃分支集合（refs 不在且未判出已合入）供防回退守卫放行。
// 本工具永不合并、永不 push、永不打 tag（RUNBOOK 红线），对账只读 git 事实。

// ReconcileAction 是一条对账动作（report.json 的 reconciled 字段与 report.md/summary-group.md 对账节）。
type ReconcileAction struct {
	Branch   string `json:"branch"`
	Issue    string `json:"issue"`
	Level    string `json:"level,omitempty"` // 命中级别：tip / ref / log
	Commit   string `json:"commit,omitempty"`
	MergedAt string `json:"merged_at,omitempty"`
	Approved bool   `json:"approved,omitempty"` // 是否本轮置位 approved（补 merged_at 不置位）
	Note     string `json:"note"`
}

// reconcileState 对账：遍历 state 分支记录做末端提交三级解析，判定已合入并写回
// state；同时输出已放弃分支集合（refs 不在且三级均未判出已合入）供防回退守卫放行。
// 幂等：已 approved 且有 merged_at 的记录跳过；返回（动作列表，已放弃分支名集合）。
// t1 空签名（失败回归族先行）；t2 填实现。
func reconcileState(repo string, st *State, clusters []*Cluster, now time.Time) ([]ReconcileAction, []string) {
	return nil, nil
}

// matchClusterBranch 簇与分支记录的统一匹配（三处共用：reconcileState 簇固定、
// generateReport 的 branchMerged/branchUnapproved 查找、updateClusterStates 守卫
// 的已放弃分支关联）：簇内任一 issue ID 前 8 位与 rec.Issue 前 8 位相等即命中；
// 多条命中按分支名排序取第一条，保证确定性。未命中返回空串与 nil。
// t1 空签名；t2 填实现。
func matchClusterBranch(c *Cluster, branches map[string]*BranchRecord) (string, *BranchRecord) {
	return "", nil
}
