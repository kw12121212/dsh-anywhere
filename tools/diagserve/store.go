package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const storeSchemaVersion = 1

var (
	// ErrNotFound 表示 issue 不存在或 id 非法。
	ErrNotFound = errors.New("问题不存在")
	// ErrConflict 表示状态更新时的乐观锁 version 冲突。
	ErrConflict = errors.New("问题已被修改，请刷新后重试")
)

// Report 是四端客户端 POST /api/diagnostics/reports 提交的单份脱敏报告。
type Report struct {
	ID             string   `json:"id"`
	Kind           string   `json:"kind"`
	Platform       string   `json:"platform,omitempty"`
	OccurredAt     string   `json:"occurred_at"`
	AppVersionName string   `json:"app_version_name"`
	AppVersionCode int64    `json:"app_version_code"`
	Device         string   `json:"device"`
	OSVersion      string   `json:"os_version"`
	Thread         string   `json:"thread"`
	Message        string   `json:"message"`
	StackTrace     string   `json:"stack_trace"`
	Breadcrumbs    []string `json:"breadcrumbs"`
}

// Source 是事件来源元信息（本服务不做应用层 WhoIs，保留契约字段名兼容 diagfix）。
type Source struct {
	Login string
	Node  string
}

// SubmitResult 是批量提交的响应统计。
type SubmitResult struct {
	Accepted   int `json:"accepted"`
	Duplicates int `json:"duplicates"`
}

// Issue 是指纹聚合后的问题，JSON 字段名与 diagfix 消费的 pca 实测契约字节级一致。
type Issue struct {
	ID             string  `json:"id"`
	Platform       string  `json:"platform"`
	Kind           string  `json:"kind"`
	Title          string  `json:"title"`
	Status         string  `json:"status"`
	EventCount     int64   `json:"event_count"`
	FirstSeenAt    string  `json:"first_seen_at"`
	LastSeenAt     string  `json:"last_seen_at"`
	LastAppVersion string  `json:"last_app_version"`
	ResolvedAt     *string `json:"resolved_at"`
	Version        int64   `json:"version"`
	CreatedAt      string  `json:"created_at"`
}

// Event 是 issue 下保留的单条事件，JSON 字段名与 diagfix 消费契约字节级一致。
type Event struct {
	ID             string   `json:"id"`
	Platform       string   `json:"platform"`
	Kind           string   `json:"kind"`
	OccurredAt     string   `json:"occurred_at"`
	ReceivedAt     string   `json:"received_at"`
	AppVersionName string   `json:"app_version_name"`
	AppVersionCode int64    `json:"app_version_code"`
	Device         string   `json:"device"`
	OSVersion      string   `json:"os_version"`
	Thread         string   `json:"thread"`
	Message        string   `json:"message"`
	StackTrace     string   `json:"stack_trace"`
	Breadcrumbs    []string `json:"breadcrumbs"`
	SourceNode     string   `json:"source_node"`
	SourceLogin    string   `json:"source_login"`
}

// IssueDetail 是 show / GET /api/diagnostics/issues/{id} 的响应体。
type IssueDetail struct {
	Issue  Issue   `json:"issue"`
	Events []Event `json:"events"`
}

// IssuePage 是 list / GET /api/diagnostics/issues 的响应体。
type IssuePage struct {
	Issues     []Issue `json:"issues"`
	NextCursor string  `json:"next_cursor"`
}

// Query 是列表筛选与分页条件。
type Query struct {
	Status   string
	Platform string
	Cursor   string
	Limit    int
}

// ImportStats 是一次历史导入的统计结果。
type ImportStats struct {
	ImportedIssues        int `json:"imported_issues"`
	SkippedExistingIssues int `json:"skipped_existing_issues"`
	ImportedEvents        int `json:"imported_events"`
}

// IssueRecord 是持久化到 JSON 文件的单条 issue 完整记录（含服务端指纹与保留事件）。
type IssueRecord struct {
	Fingerprint string  `json:"fingerprint"`
	Issue       Issue   `json:"issue"`
	Events      []Event `json:"events"`
}

type storeFile struct {
	SchemaVersion int            `json:"schema_version"`
	Issues        []*IssueRecord `json:"issues"`
	SeenEventIDs  []string       `json:"seen_event_ids,omitempty"`
}

// Store 是单文件 JSON 存储，单进程 mutex 串行化写入、临时文件加重命名原子写、启动容忍损坏。
type Store struct {
	mu            sync.Mutex
	path          string
	now           func() time.Time
	logger        *slog.Logger
	records       map[string]*IssueRecord
	byFingerprint map[string]string
	seenEventIDs  map[string]struct{}
	recoveredFrom string // "" 正常 / "backup" 从 .bak 恢复 / "empty" 损坏后按空库启动
}

// defaultStorePath 返回默认存储路径 ~/.local/share/dsh-diagserve/store.json（不创建目录）。
func defaultStorePath() (string, error) {
	if env := strings.TrimSpace(os.Getenv("DIAGSERVE_STORE")); env != "" {
		return env, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("无法确定用户主目录: %w", err)
	}
	return filepath.Join(home, ".local", "share", "dsh-diagserve", "store.json"), nil
}

// OpenStore 打开单文件 JSON 存储；文件不存在按空库启动，损坏时先尝试 .bak 恢复，仍失败则按空库启动不阻断。
func OpenStore(path string, logger *slog.Logger) (*Store, error) {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}
	s := &Store{
		path:          path,
		now:           time.Now,
		logger:        logger,
		records:       map[string]*IssueRecord{},
		byFingerprint: map[string]string{},
		seenEventIDs:  map[string]struct{}{},
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			// 主文件缺失但存在有效 .bak 时恢复，否则按首次空库启动。
			if bakRaw, bakErr := os.ReadFile(backupPath(path)); bakErr == nil {
				if loadErr := s.loadBytes(bakRaw); loadErr == nil {
					s.recoveredFrom = "backup"
					s.logger.Warn("主存储文件缺失，已从备份恢复完整条目", "issues", len(s.records))
				}
			}
			return s, nil
		}
		return nil, fmt.Errorf("读取存储文件失败: %w", err)
	}

	if err := s.loadBytes(raw); err != nil {
		// 主文件损坏或写入中断：先尝试从 .bak 恢复完整条目，否则按空库继续，不崩溃不挂起。
		if bakRaw, bakErr := os.ReadFile(backupPath(path)); bakErr == nil {
			if loadErr := s.loadBytes(bakRaw); loadErr == nil {
				s.recoveredFrom = "backup"
				s.logger.Warn("主存储文件损坏，已从备份恢复完整条目", "error", err.Error(), "issues", len(s.records))
				return s, nil
			}
		}
		s.resetEmpty()
		s.recoveredFrom = "empty"
		s.logger.Warn("存储文件损坏且无可用备份，按空库启动", "error", err.Error())
		return s, nil
	}
	return s, nil
}

func backupPath(path string) string { return path + ".bak" }

func (s *Store) resetEmpty() {
	s.records = map[string]*IssueRecord{}
	s.byFingerprint = map[string]string{}
	s.seenEventIDs = map[string]struct{}{}
}

// loadBytes 解析 JSON 快照；顶层损坏返回错误，单条记录畸形则跳过并保留其余完整条目。
func (s *Store) loadBytes(raw []byte) error {
	var sf storeFile
	if err := json.Unmarshal(raw, &sf); err != nil {
		return err
	}
	if sf.SchemaVersion != storeSchemaVersion {
		return fmt.Errorf("不支持的存储 schema_version=%d", sf.SchemaVersion)
	}
	s.resetEmpty()
	skipped := 0
	for _, rec := range sf.Issues {
		if rec == nil || !validUUID(rec.Issue.ID) || !validPlatform(rec.Issue.Platform) ||
			!validKind(rec.Issue.Kind) || (rec.Issue.Status != StatusOpen && rec.Issue.Status != StatusResolved) {
			skipped++
			continue
		}
		if rec.Events == nil {
			rec.Events = []Event{}
		}
		for i := range rec.Events {
			if rec.Events[i].Breadcrumbs == nil {
				rec.Events[i].Breadcrumbs = []string{}
			}
			if rec.Events[i].ID != "" {
				s.seenEventIDs[rec.Events[i].ID] = struct{}{}
			}
		}
		sortEventsDesc(rec.Events)
		if len(rec.Events) > KeepEventsPerIssue {
			rec.Events = rec.Events[:KeepEventsPerIssue]
		}
		if rec.Fingerprint == "" {
			rec.Fingerprint = recordFingerprint(rec.Issue, rec.Events)
		}
		s.records[rec.Issue.ID] = rec
		s.registerFingerprintLocked(rec.Fingerprint, rec.Issue.ID)
	}
	for _, eid := range sf.SeenEventIDs {
		if eid != "" {
			s.seenEventIDs[eid] = struct{}{}
		}
	}
	if skipped > 0 {
		s.logger.Warn("存储加载时跳过畸形 issue 记录并保留其余完整条目", "skipped", skipped, "kept", len(s.records))
	}
	return nil
}

// registerFingerprintLocked 维护 fingerprint -> issueID 映射；遇同指纹多历史 issue 时优先指向 open/更晚者。
func (s *Store) registerFingerprintLocked(fp, id string) {
	if fp == "" {
		return
	}
	existingID, ok := s.byFingerprint[fp]
	if !ok || existingID == id {
		s.byFingerprint[fp] = id
		return
	}
	existing := s.records[existingID]
	cand := s.records[id]
	if existing == nil || cand == nil {
		s.byFingerprint[fp] = id
		return
	}
	if cand.Issue.Status == StatusOpen && existing.Issue.Status != StatusOpen {
		s.byFingerprint[fp] = id
		return
	}
	if cand.Issue.Status == existing.Issue.Status &&
		(cand.Issue.LastSeenAt > existing.Issue.LastSeenAt ||
			(cand.Issue.LastSeenAt == existing.Issue.LastSeenAt && cand.Issue.ID > existing.Issue.ID)) {
		s.byFingerprint[fp] = id
	}
}

func recordFingerprint(iss Issue, events []Event) string {
	if len(events) > 0 {
		ev := events[0]
		return Fingerprint(ev.Platform, ev.Kind, ev.Message, ev.StackTrace)
	}
	return Fingerprint(iss.Platform, iss.Kind, iss.Title, "")
}

// Submit 整批校验（任一非法整批 4xx 拒绝不写入），按报告 id 幂等写入、指纹聚簇、保留最近 50 事件、
// 已解决 issue 收到更晚事件自动重开。
func (s *Store) Submit(reports []Report, source Source) (SubmitResult, error) {
	if len(reports) == 0 || len(reports) > MaxReportsPerBatch {
		return SubmitResult{}, invalid("每批报告数必须在 1 到 %d 之间", MaxReportsPerBatch)
	}
	normalized := make([]Report, len(reports))
	for i, r := range reports {
		n, err := normalizeReport(r)
		if err != nil {
			return SubmitResult{}, err
		}
		normalized[i] = n
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	nowStr := s.now().UTC().Format(TimeLayout)
	var result SubmitResult

	// 在快照副本上应用变更，只有磁盘原子写成功后才提交到内存，防写盘失败导致内存与磁盘分裂。
	records := cloneRecordsMap(s.records)
	byFP := cloneStringMap(s.byFingerprint)
	seen := cloneSet(s.seenEventIDs)

	for _, r := range normalized {
		if _, dup := seen[r.ID]; dup {
			result.Duplicates++
			continue
		}
		fp := Fingerprint(r.Platform, r.Kind, r.Message, r.StackTrace)
		issueID, ok := byFP[fp]
		var rec *IssueRecord
		if ok {
			rec = records[issueID]
		}
		if rec == nil {
			var err error
			issueID, err = newUUID()
			if err != nil {
				return SubmitResult{}, fmt.Errorf("生成 issue id 失败: %w", err)
			}
			rec = &IssueRecord{
				Fingerprint: fp,
				Issue: Issue{
					ID:             issueID,
					Platform:       r.Platform,
					Kind:           r.Kind,
					Title:          issueTitle(r),
					Status:         StatusOpen,
					EventCount:     0,
					FirstSeenAt:    r.OccurredAt,
					LastSeenAt:     r.OccurredAt,
					LastAppVersion: r.AppVersionName,
					ResolvedAt:     nil,
					Version:        1,
					CreatedAt:      nowStr,
				},
				Events: []Event{},
			}
			records[issueID] = rec
			byFP[fp] = issueID
		}

		ev := Event{
			ID:             r.ID,
			Platform:       r.Platform,
			Kind:           r.Kind,
			OccurredAt:     r.OccurredAt,
			ReceivedAt:     nowStr,
			AppVersionName: r.AppVersionName,
			AppVersionCode: r.AppVersionCode,
			Device:         r.Device,
			OSVersion:      r.OSVersion,
			Thread:         r.Thread,
			Message:        r.Message,
			StackTrace:     r.StackTrace,
			Breadcrumbs:    append([]string{}, r.Breadcrumbs...),
			SourceNode:     source.Node,
			SourceLogin:    source.Login,
		}
		rec.Events = append(rec.Events, ev)
		sortEventsDesc(rec.Events)
		if len(rec.Events) > KeepEventsPerIssue {
			rec.Events = rec.Events[:KeepEventsPerIssue]
		}

		rec.Issue.EventCount++
		if r.OccurredAt < rec.Issue.FirstSeenAt {
			rec.Issue.FirstSeenAt = r.OccurredAt
		}
		if r.OccurredAt >= rec.Issue.LastSeenAt {
			rec.Issue.LastAppVersion = r.AppVersionName
			rec.Issue.LastSeenAt = r.OccurredAt
		}
		if rec.Issue.Status == StatusResolved && (rec.Issue.ResolvedAt == nil || r.OccurredAt > *rec.Issue.ResolvedAt) {
			rec.Issue.Status = StatusOpen
			rec.Issue.ResolvedAt = nil
			rec.Issue.Version++
		}

		seen[r.ID] = struct{}{}
		result.Accepted++
	}

	if result.Accepted > 0 {
		if err := s.persistAtomic(records, seen); err != nil {
			return SubmitResult{}, err
		}
		s.records = records
		s.byFingerprint = byFP
		s.seenEventIDs = seen
	}
	return result, nil
}

// List 按 last_seen_at DESC, id DESC 筛选并分页返回 issue 列表。
func (s *Store) List(q Query) (IssuePage, error) {
	status := q.Status
	if status == "all" {
		status = ""
	}
	if status != "" && status != StatusOpen && status != StatusResolved {
		return IssuePage{}, invalid("status 只能是 open、resolved 或 all")
	}
	platform := q.Platform
	if platform == "all" {
		platform = ""
	}
	if platform != "" && !validPlatform(platform) {
		return IssuePage{}, invalid("platform 只能是 dsh_android、dsh_desktop、dsh_office 或 all")
	}
	limit := q.Limit
	switch {
	case limit == 0:
		limit = defaultPageSize
	case limit < 0 || limit > maxPageSize:
		return IssuePage{}, invalid("limit 必须在 1 到 %d 之间", maxPageSize)
	}
	afterSeen, afterID := "", ""
	if q.Cursor != "" {
		var err error
		if afterSeen, afterID, err = decodeCursor(q.Cursor); err != nil {
			return IssuePage{}, err
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var matched []Issue
	for _, rec := range s.records {
		iss := rec.Issue
		if status != "" && iss.Status != status {
			continue
		}
		if platform != "" && iss.Platform != platform {
			continue
		}
		if afterSeen != "" {
			if !(iss.LastSeenAt < afterSeen || (iss.LastSeenAt == afterSeen && iss.ID < afterID)) {
				continue
			}
		}
		matched = append(matched, cloneIssue(iss))
	}
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].LastSeenAt != matched[j].LastSeenAt {
			return matched[i].LastSeenAt > matched[j].LastSeenAt
		}
		return matched[i].ID > matched[j].ID
	})

	page := IssuePage{Issues: []Issue{}}
	if len(matched) > limit {
		page.Issues = matched[:limit]
		last := page.Issues[limit-1]
		page.NextCursor = encodeCursor(last.LastSeenAt, last.ID)
	} else if len(matched) > 0 {
		page.Issues = matched
	}
	return page, nil
}

// Get 返回单个 issue 及其保留事件（按 occurred_at DESC, id DESC 排序）。
func (s *Store) Get(id string) (IssueDetail, error) {
	if !validUUID(id) {
		return IssueDetail{}, ErrNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.records[id]
	if !ok {
		return IssueDetail{}, ErrNotFound
	}
	events := make([]Event, len(rec.Events))
	for i, ev := range rec.Events {
		events[i] = cloneEvent(ev)
	}
	sortEventsDesc(events)
	return IssueDetail{
		Issue:  cloneIssue(rec.Issue),
		Events: events,
	}, nil
}

// SetStatus 把 issue 状态置为 open 或 resolved；version > 0 时检查乐观锁冲突。
func (s *Store) SetStatus(id, status string, version int64) (Issue, error) {
	if status != StatusOpen && status != StatusResolved {
		return Issue{}, invalid("status 只能是 open 或 resolved")
	}
	if version < 0 {
		return Issue{}, invalid("version 不能为负数")
	}
	if !validUUID(id) {
		return Issue{}, ErrNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	orig, ok := s.records[id]
	if !ok {
		return Issue{}, ErrNotFound
	}
	if version > 0 && orig.Issue.Version != version {
		return Issue{}, ErrConflict
	}

	records := cloneRecordsMap(s.records)
	rec := records[id]
	rec.Issue.Status = status
	rec.Issue.Version++
	if status == StatusResolved {
		ts := s.now().UTC().Format(TimeLayout)
		rec.Issue.ResolvedAt = &ts
	} else {
		rec.Issue.ResolvedAt = nil
	}

	if err := s.persistAtomic(records, s.seenEventIDs); err != nil {
		return Issue{}, err
	}
	s.records = records
	return cloneIssue(rec.Issue), nil
}

// Import 按原 issue id、时间戳、状态与事件原样导入历史条目（幂等：已存在的 issue id 跳过）。
func (s *Store) Import(items []IssueDetail) (ImportStats, error) {
	// 先整批校验再写入，避免半截导入。
	prepared := make([]*IssueRecord, 0, len(items))
	for _, item := range items {
		iss := item.Issue
		if !validUUID(iss.ID) {
			return ImportStats{}, invalid("导入 issue id 非法: %q", iss.ID)
		}
		if !validPlatform(iss.Platform) {
			return ImportStats{}, invalid("导入 issue %s 平台 %q 非 dsh 平台，拒绝导入", iss.ID, iss.Platform)
		}
		if !validKind(iss.Kind) {
			return ImportStats{}, invalid("导入 issue %s kind %q 不受支持", iss.ID, iss.Kind)
		}
		if iss.Status != StatusOpen && iss.Status != StatusResolved {
			return ImportStats{}, invalid("导入 issue %s status %q 非法", iss.ID, iss.Status)
		}
		firstSeen, err := normalizeTimestamp(iss.FirstSeenAt)
		if err != nil {
			return ImportStats{}, invalid("导入 issue %s first_seen_at 非法", iss.ID)
		}
		lastSeen, err := normalizeTimestamp(iss.LastSeenAt)
		if err != nil {
			return ImportStats{}, invalid("导入 issue %s last_seen_at 非法", iss.ID)
		}
		iss.FirstSeenAt = firstSeen
		iss.LastSeenAt = lastSeen
		if iss.CreatedAt != "" {
			if ct, err := normalizeTimestamp(iss.CreatedAt); err == nil {
				iss.CreatedAt = ct
			}
		} else {
			iss.CreatedAt = firstSeen
		}
		if iss.ResolvedAt != nil {
			rt, err := normalizeTimestamp(*iss.ResolvedAt)
			if err != nil {
				return ImportStats{}, invalid("导入 issue %s resolved_at 非法", iss.ID)
			}
			iss.ResolvedAt = &rt
		}
		if iss.Version <= 0 {
			iss.Version = 1
		}

		events := make([]Event, 0, len(item.Events))
		for _, ev := range item.Events {
			if ev.Platform == "" {
				ev.Platform = iss.Platform
			}
			if !validPlatform(ev.Platform) {
				return ImportStats{}, invalid("导入 issue %s 事件 %s 平台 %q 非法", iss.ID, ev.ID, ev.Platform)
			}
			if ev.Kind == "" {
				ev.Kind = iss.Kind
			}
			if !validKind(ev.Kind) {
				return ImportStats{}, invalid("导入 issue %s 事件 %s kind %q 非法", iss.ID, ev.ID, ev.Kind)
			}
			occ, err := normalizeTimestamp(ev.OccurredAt)
			if err != nil {
				return ImportStats{}, invalid("导入 issue %s 事件 %s occurred_at 非法", iss.ID, ev.ID)
			}
			ev.OccurredAt = occ
			if ev.ReceivedAt != "" {
				if rcv, err := normalizeTimestamp(ev.ReceivedAt); err == nil {
					ev.ReceivedAt = rcv
				}
			} else {
				ev.ReceivedAt = occ
			}
			if ev.Breadcrumbs == nil {
				ev.Breadcrumbs = []string{}
			} else {
				ev.Breadcrumbs = append([]string{}, ev.Breadcrumbs...)
			}
			events = append(events, ev)
		}
		sortEventsDesc(events)
		if len(events) > KeepEventsPerIssue {
			events = events[:KeepEventsPerIssue]
		}
		fp := recordFingerprint(iss, events)
		prepared = append(prepared, &IssueRecord{
			Fingerprint: fp,
			Issue:       cloneIssue(iss),
			Events:      events,
		})
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	records := cloneRecordsMap(s.records)
	seen := cloneSet(s.seenEventIDs)
	var stats ImportStats

	for _, rec := range prepared {
		if _, exists := records[rec.Issue.ID]; exists {
			stats.SkippedExistingIssues++
			continue
		}
		records[rec.Issue.ID] = rec
		stats.ImportedIssues++
		for _, ev := range rec.Events {
			if ev.ID != "" {
				seen[ev.ID] = struct{}{}
			}
			stats.ImportedEvents++
		}
	}

	if stats.ImportedIssues > 0 {
		if err := s.persistAtomic(records, seen); err != nil {
			return ImportStats{}, err
		}
		s.records = records
		s.seenEventIDs = seen
		s.byFingerprint = map[string]string{}
		for _, rec := range s.records {
			s.registerFingerprintLocked(rec.Fingerprint, rec.Issue.ID)
		}
	}
	return stats, nil
}

// persistAtomic 先写临时文件（0600）→ fsync → rename 替换主文件，再原子更新 .bak。
func (s *Store) persistAtomic(records map[string]*IssueRecord, seen map[string]struct{}) error {
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("创建存储目录失败: %w", err)
	}

	issues := make([]*IssueRecord, 0, len(records))
	for _, rec := range records {
		issues = append(issues, rec)
	}
	sort.Slice(issues, func(i, j int) bool {
		if issues[i].Issue.LastSeenAt != issues[j].Issue.LastSeenAt {
			return issues[i].Issue.LastSeenAt > issues[j].Issue.LastSeenAt
		}
		return issues[i].Issue.ID > issues[j].Issue.ID
	})

	seenList := make([]string, 0, len(seen))
	for id := range seen {
		seenList = append(seenList, id)
	}
	sort.Strings(seenList)

	payload, err := json.MarshalIndent(storeFile{
		SchemaVersion: storeSchemaVersion,
		Issues:        issues,
		SeenEventIDs:  seenList,
	}, "", "  ")
	if err != nil {
		return fmt.Errorf("序列化存储失败: %w", err)
	}
	payload = append(payload, '\n')

	if err := writeFileAtomic(s.path, payload); err != nil {
		return err
	}
	// 最佳努力同步备份文件：主文件已原子落盘，备份用于极端外部截断主文件时的完整恢复。
	if err := writeFileAtomic(backupPath(s.path), payload); err != nil {
		s.logger.Warn("更新存储备份文件失败", "error", err.Error())
	}
	return nil
}

// writeFileAtomic 同目录临时文件（0600）→ Write → Sync → Close → Rename。
func writeFileAtomic(target string, data []byte) error {
	dir := filepath.Dir(target)
	tmp, err := os.CreateTemp(dir, ".diagserve-*.tmp")
	if err != nil {
		return fmt.Errorf("创建临时文件失败: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("设置临时文件权限失败: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("写入临时文件失败: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("刷盘临时文件失败: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("关闭临时文件失败: %w", err)
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return fmt.Errorf("原子替换存储文件失败: %w", err)
	}
	cleanup = false
	return nil
}

func sortEventsDesc(events []Event) {
	sort.Slice(events, func(i, j int) bool {
		if events[i].OccurredAt != events[j].OccurredAt {
			return events[i].OccurredAt > events[j].OccurredAt
		}
		return events[i].ID > events[j].ID
	})
}

func encodeCursor(lastSeen, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(lastSeen + "\n" + id))
}

func decodeCursor(cursor string) (lastSeen, id string, err error) {
	raw, decodeErr := base64.RawURLEncoding.DecodeString(cursor)
	lastSeen, id, ok := strings.Cut(string(raw), "\n")
	if decodeErr != nil || !ok || !validUUID(id) {
		return "", "", invalid("cursor 无效")
	}
	if _, err := time.Parse(TimeLayout, lastSeen); err != nil {
		return "", "", invalid("cursor 无效")
	}
	return lastSeen, id, nil
}

func cloneIssue(iss Issue) Issue {
	cp := iss
	if iss.ResolvedAt != nil {
		v := *iss.ResolvedAt
		cp.ResolvedAt = &v
	}
	return cp
}

func cloneEvent(ev Event) Event {
	cp := ev
	if ev.Breadcrumbs == nil {
		cp.Breadcrumbs = []string{}
	} else {
		cp.Breadcrumbs = append([]string{}, ev.Breadcrumbs...)
	}
	return cp
}

func cloneRecordsMap(src map[string]*IssueRecord) map[string]*IssueRecord {
	dst := make(map[string]*IssueRecord, len(src))
	for k, rec := range src {
		evCopy := make([]Event, len(rec.Events))
		for i, ev := range rec.Events {
			evCopy[i] = cloneEvent(ev)
		}
		dst[k] = &IssueRecord{
			Fingerprint: rec.Fingerprint,
			Issue:       cloneIssue(rec.Issue),
			Events:      evCopy,
		}
	}
	return dst
}

func cloneStringMap(src map[string]string) map[string]string {
	dst := make(map[string]string, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func cloneSet(src map[string]struct{}) map[string]struct{} {
	dst := make(map[string]struct{}, len(src))
	for k := range src {
		dst[k] = struct{}{}
	}
	return dst
}
