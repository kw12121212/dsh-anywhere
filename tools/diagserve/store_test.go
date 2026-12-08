package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func testReport(id, platform, kind, occurredAt, version, msg, stack string) Report {
	return Report{
		ID:             id,
		Kind:           kind,
		Platform:       platform,
		OccurredAt:     occurredAt,
		AppVersionName: version,
		AppVersionCode: 11400,
		Device:         "TestDevice",
		OSVersion:      "Android 12",
		Thread:         "main",
		Message:        msg,
		StackTrace:     stack,
		Breadcrumbs:    []string{"step-1", "step-2"},
	}
}

func fixedUUID(n int) string {
	return fmt.Sprintf("00000000-0000-4000-8000-%012d", n)
}

func openTestStore(t *testing.T) (*Store, string, *bytes.Buffer) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "store.json")
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	st, err := OpenStore(path, logger)
	if err != nil {
		t.Fatalf("OpenStore 失败: %v", err)
	}
	return st, path, &logBuf
}

// TestSubmitIdempotent 覆盖 duplicate-report-id-once：同报告 id 重复提交只保留一份。
func TestSubmitIdempotent(t *testing.T) {
	st, _, _ := openTestStore(t)
	r := testReport(fixedUUID(1), PlatformDshAndroid, KindError, "2026-12-08T10:00:00Z", "1.14.0", "网络超时", "")

	res1, err := st.Submit([]Report{r}, Source{})
	if err != nil {
		t.Fatalf("首次提交失败: %v", err)
	}
	if res1.Accepted != 1 || res1.Duplicates != 0 {
		t.Fatalf("首次统计不符: %+v", res1)
	}

	res2, err := st.Submit([]Report{r}, Source{})
	if err != nil {
		t.Fatalf("重复提交应 2xx 成功: %v", err)
	}
	if res2.Accepted != 0 || res2.Duplicates != 1 {
		t.Fatalf("重复提交统计不符: %+v", res2)
	}

	page, err := st.List(Query{Status: "open"})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Issues) != 1 || page.Issues[0].EventCount != 1 {
		t.Fatalf("重复提交后应只有 1 条 issue 且计数为 1，实际: %+v", page.Issues)
	}
	detail, err := st.Get(page.Issues[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Events) != 1 || detail.Events[0].ID != r.ID {
		t.Fatalf("重复提交后应只保留 1 条事件，实际: %+v", detail.Events)
	}
}

// TestSubmitSameFingerprintCluster 覆盖 same-fingerprint-one-issue：行号与 lambda 序号漂移归一到同 issue，
// 跨平台不合并，迟到旧事件不覆盖最新版本号但更新 first_seen_at。
func TestSubmitSameFingerprintCluster(t *testing.T) {
	st, _, _ := openTestStore(t)
	stack1 := "java.lang.IndexOutOfBoundsException: index: 10, size: 0\n" +
		"\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$1.invoke(RoomChatPage.kt:120)\n" +
		"\tat work.keepwriting.dshanywhere.RoomChatPageKt$$ExternalSyntheticLambda3.run(Unknown Source:4)"
	stack2 := "java.lang.IndexOutOfBoundsException: index: 99, size: 0\n" +
		"\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$7.invoke(RoomChatPage.kt:245)\n" +
		"\tat work.keepwriting.dshanywhere.RoomChatPageKt$$ExternalSyntheticLambda19.run(Unknown Source:12)"

	r1 := testReport(fixedUUID(10), PlatformDshAndroid, KindCrash, "2026-12-08T10:00:00Z", "1.13.0", "IndexOutOfBoundsException: 10", stack1)
	r2 := testReport(fixedUUID(11), PlatformDshAndroid, KindCrash, "2026-12-08T11:00:00Z", "1.14.0", "IndexOutOfBoundsException: 99", stack2)
	// 迟到的旧事件
	rOld := testReport(fixedUUID(12), PlatformDshAndroid, KindCrash, "2026-12-07T08:00:00Z", "1.11.0", "IndexOutOfBoundsException: 1", stack1)
	// 不同平台（dsh_desktop）不得与 dsh_android 归组
	rDesk := testReport(fixedUUID(13), PlatformDshDesktop, KindCrash, "2026-12-08T11:05:00Z", "1.14.0", "IndexOutOfBoundsException: 99", stack2)

	if _, err := st.Submit([]Report{r1, r2, rOld, rDesk}, Source{}); err != nil {
		t.Fatalf("Submit 失败: %v", err)
	}

	page, err := st.List(Query{Status: "all"})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Issues) != 2 {
		t.Fatalf("应归为 2 条 issue（dsh_android 1 + dsh_desktop 1），实际 %d", len(page.Issues))
	}

	androidPage, err := st.List(Query{Platform: PlatformDshAndroid})
	if err != nil || len(androidPage.Issues) != 1 {
		t.Fatalf("dsh_android 应有 1 条 issue: %+v %v", androidPage, err)
	}
	iss := androidPage.Issues[0]
	if iss.EventCount != 3 {
		t.Errorf("event_count 应为 3，实际 %d", iss.EventCount)
	}
	if iss.FirstSeenAt != "2026-12-07T08:00:00.000Z" {
		t.Errorf("first_seen_at 应被迟到旧事件拉早，实际 %s", iss.FirstSeenAt)
	}
	if iss.LastSeenAt != "2026-12-08T11:00:00.000Z" || iss.LastAppVersion != "1.14.0" {
		t.Errorf("last_seen_at/last_app_version 不应被旧事件覆盖，实际 %s / %s", iss.LastSeenAt, iss.LastAppVersion)
	}
}

// TestSubmitRetentionEvictsOldest 覆盖 retention-evicts-oldest：第 51 条事件到达后只保留最近 50 条，最旧淘汰，
// 但 event_count 仍为 51，且被淘汰的事件 id 重传仍幂等。
func TestSubmitRetentionEvictsOldest(t *testing.T) {
	st, _, _ := openTestStore(t)
	base := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)

	var oldest Report
	for i := 1; i <= 51; i++ {
		ts := base.Add(time.Duration(i) * time.Minute).Format(TimeLayout)
		r := testReport(fixedUUID(100+i), PlatformDshDesktop, KindError, ts, "1.14.0", "连接超时 100", "")
		if i == 1 {
			oldest = r
		}
		if _, err := st.Submit([]Report{r}, Source{}); err != nil {
			t.Fatalf("第 %d 条提交失败: %v", i, err)
		}
	}

	page, err := st.List(Query{})
	if err != nil || len(page.Issues) != 1 {
		t.Fatalf("应有 1 条 issue: %+v %v", page, err)
	}
	if page.Issues[0].EventCount != 51 {
		t.Errorf("event_count 应为 51，实际 %d", page.Issues[0].EventCount)
	}
	detail, err := st.Get(page.Issues[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Events) != KeepEventsPerIssue {
		t.Fatalf("保留事件数应为 %d，实际 %d", KeepEventsPerIssue, len(detail.Events))
	}
	// 最新在首、最旧（第 1 条）已被淘汰、第 2 条位于末尾
	if detail.Events[0].ID != fixedUUID(151) {
		t.Errorf("首条事件应为第 51 条，实际 %s", detail.Events[0].ID)
	}
	if detail.Events[49].ID != fixedUUID(102) {
		t.Errorf("末条事件应为第 2 条，实际 %s", detail.Events[49].ID)
	}
	for _, ev := range detail.Events {
		if ev.ID == oldest.ID {
			t.Fatalf("最旧事件 %s 应被淘汰，实际仍存在", oldest.ID)
		}
	}
	// 已淘汰的最旧事件重传仍保持幂等
	dupRes, err := st.Submit([]Report{oldest}, Source{})
	if err != nil {
		t.Fatalf("重传已淘汰事件不应报错: %v", err)
	}
	if dupRes.Accepted != 0 || dupRes.Duplicates != 1 {
		t.Errorf("重传已淘汰事件应记 duplicate=1，实际 %+v", dupRes)
	}
}

// TestResolvedReopensOnNewerEvent 覆盖 resolved-reopens-on-newer-event：
// 已解决 issue 收到更早的迟到事件保持 resolved，收到更晚事件自动重开为 open。
func TestResolvedReopensOnNewerEvent(t *testing.T) {
	st, _, _ := openTestStore(t)
	resolveTime := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st.now = func() time.Time { return resolveTime }

	r1 := testReport(fixedUUID(201), PlatformDshAndroid, KindError, "2026-12-08T10:00:00Z", "1.14.0", "聊天页加载失败", "")
	if _, err := st.Submit([]Report{r1}, Source{}); err != nil {
		t.Fatal(err)
	}
	page, _ := st.List(Query{})
	id := page.Issues[0].ID

	resolved, err := st.SetStatus(id, StatusResolved, 1)
	if err != nil {
		t.Fatalf("SetStatus resolved 失败: %v", err)
	}
	if resolved.Status != StatusResolved || resolved.ResolvedAt == nil || resolved.Version != 2 {
		t.Fatalf("resolved 状态异常: %+v", resolved)
	}

	// 早于 resolved_at 的迟到事件：只计数，不重开
	rLateOld := testReport(fixedUUID(202), PlatformDshAndroid, KindError, "2026-12-08T11:30:00Z", "1.14.0", "聊天页加载失败", "")
	if _, err := st.Submit([]Report{rLateOld}, Source{}); err != nil {
		t.Fatal(err)
	}
	afterOld, _ := st.Get(id)
	if afterOld.Issue.Status != StatusResolved || afterOld.Issue.EventCount != 2 {
		t.Fatalf("早于解决时间的事件不应重开 issue，实际: %+v", afterOld.Issue)
	}

	// 晚于 resolved_at 的新事件：自动重开为 open，清空 resolved_at，version+1
	rNewer := testReport(fixedUUID(203), PlatformDshAndroid, KindError, "2026-12-08T12:05:00Z", "1.14.1", "聊天页加载失败", "")
	if _, err := st.Submit([]Report{rNewer}, Source{}); err != nil {
		t.Fatal(err)
	}
	afterNew, _ := st.Get(id)
	if afterNew.Issue.Status != StatusOpen || afterNew.Issue.ResolvedAt != nil || afterNew.Issue.Version != 3 {
		t.Fatalf("更晚事件到达应自动重开为 open，实际: %+v", afterNew.Issue)
	}
	if afterNew.Issue.EventCount != 3 || afterNew.Events[0].ID != rNewer.ID {
		t.Fatalf("新事件应保留并计入总数: %+v", afterNew)
	}
}

// TestSubmitValidationRejectsWholeBatch 覆盖 foreign-platform-rejected 与 oversized-batch-rejected：
// 任一报告违反封闭集合或批次超限，整批拒绝且不部分入库。
func TestSubmitValidationRejectsWholeBatch(t *testing.T) {
	st, _, _ := openTestStore(t)
	valid := testReport(fixedUUID(300), PlatformDshAndroid, KindError, "2026-12-08T10:00:00Z", "1.14.0", "ok", "")

	cases := []struct {
		name      string
		reports   []Report
		wantInErr string
	}{
		{
			name:      "empty_batch",
			reports:   nil,
			wantInErr: "1 到 20",
		},
		{
			name:      "foreign_platform_android_mixed",
			reports:   []Report{valid, testReport(fixedUUID(301), "android", KindCrash, "2026-12-08T10:01:00Z", "1.0.0", "pca", "")},
			wantInErr: "platform",
		},
		{
			name:      "foreign_platform_web",
			reports:   []Report{testReport(fixedUUID(302), "web", KindUnhandled, "2026-12-08T10:01:00Z", "1.0.0", "web", "")},
			wantInErr: "platform",
		},
		{
			name:      "foreign_platform_desktop",
			reports:   []Report{testReport(fixedUUID(303), "desktop", KindError, "2026-12-08T10:01:00Z", "1.0.0", "desk", "")},
			wantInErr: "platform",
		},
		{
			name:      "foreign_platform_windows_host",
			reports:   []Report{testReport(fixedUUID(304), "windows_host", KindError, "2026-12-08T10:01:00Z", "1.0.0", "win", "")},
			wantInErr: "platform",
		},
		{
			name:      "empty_platform_rejected",
			reports:   []Report{testReport(fixedUUID(305), "", KindError, "2026-12-08T10:01:00Z", "1.0.0", "empty", "")},
			wantInErr: "platform",
		},
		{
			name:      "invalid_kind",
			reports:   []Report{valid, testReport(fixedUUID(306), PlatformDshDesktop, "panic", "2026-12-08T10:01:00Z", "1.14.0", "bad", "")},
			wantInErr: "kind",
		},
		{
			name:      "uppercase_uuid_rejected",
			reports:   []Report{testReport("00000000-0000-4000-8000-00000000030A", PlatformDshDesktop, KindError, "2026-12-08T10:01:00Z", "1.14.0", "bad", "")},
			wantInErr: "UUID",
		},
		{
			name:      "bad_timestamp",
			reports:   []Report{testReport(fixedUUID(308), PlatformDshDesktop, KindError, "not-a-date", "1.14.0", "bad", "")},
			wantInErr: "RFC3339",
		},
	}

	// 21 份超限批次
	tooMany := make([]Report, 21)
	for i := range tooMany {
		tooMany[i] = testReport(fixedUUID(400+i), PlatformDshAndroid, KindError, "2026-12-08T10:00:00Z", "1.14.0", "ok", "")
	}
	cases = append(cases, struct {
		name      string
		reports   []Report
		wantInErr string
	}{name: "21_reports_batch", reports: tooMany, wantInErr: "1 到 20"})

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := st.Submit(tc.reports, Source{})
			if err == nil {
				t.Fatalf("应拒绝非法批次")
			}
			var inv *InvalidError
			if !errors.As(err, &inv) {
				t.Errorf("应返回 *InvalidError（映射 400），实际 %T: %v", err, err)
			}
			if !strings.Contains(err.Error(), tc.wantInErr) {
				t.Errorf("错误应包含 %q，实际: %v", tc.wantInErr, err)
			}
		})
	}

	// 确认全程零部分入库
	page, err := st.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Issues) != 0 {
		t.Fatalf("被拒批次不得部分入库，实际写入 %d 条 issue", len(page.Issues))
	}
}

// TestStoreAtomicAndCorruptedRecovery 覆盖 store-write-interruption-tolerant / restart-with-corrupted-store。
func TestStoreAtomicAndCorruptedRecovery(t *testing.T) {
	t.Run("corrupted_without_backup_starts_empty_and_accepts", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "store.json")
		if err := os.WriteFile(path, []byte(`{"schema_version":1,"issues":[{"broken`), 0o600); err != nil {
			t.Fatal(err)
		}
		var logBuf bytes.Buffer
		st, err := OpenStore(path, slog.New(slog.NewJSONHandler(&logBuf, nil)))
		if err != nil {
			t.Fatalf("损坏存储不得阻断启动: %v", err)
		}
		if st.recoveredFrom != "empty" {
			t.Errorf("无备份时应按空库启动，recoveredFrom=%q", st.recoveredFrom)
		}
		if !strings.Contains(logBuf.String(), "按空库启动") {
			t.Errorf("应记录损坏告警日志，实际: %s", logBuf.String())
		}
		// 重启后可继续接收并正常持久化
		r := testReport(fixedUUID(501), PlatformDshDesktop, KindError, "2026-12-08T10:00:00Z", "1.14.0", "after-corrupt", "")
		if _, err := st.Submit([]Report{r}, Source{}); err != nil {
			t.Fatalf("损坏重启后继续接收失败: %v", err)
		}
		reopened, err := OpenStore(path, discardLogger())
		if err != nil {
			t.Fatal(err)
		}
		page, _ := reopened.List(Query{})
		if len(page.Issues) != 1 {
			t.Fatalf("再次重启后应完整保留新接收条目，实际 %d", len(page.Issues))
		}
	})

	t.Run("corrupted_primary_recovers_from_backup", func(t *testing.T) {
		st, path, _ := openTestStore(t)
		r1 := testReport(fixedUUID(502), PlatformDshAndroid, KindCrash, "2026-12-08T10:00:00Z", "1.14.0", "before-corrupt", "")
		if _, err := st.Submit([]Report{r1}, Source{}); err != nil {
			t.Fatal(err)
		}
		// 模拟外部把主存储文件截断损坏
		if err := os.WriteFile(path, []byte(`{"schema_version":1,"issues":`), 0o600); err != nil {
			t.Fatal(err)
		}
		var logBuf bytes.Buffer
		reopened, err := OpenStore(path, slog.New(slog.NewJSONHandler(&logBuf, nil)))
		if err != nil {
			t.Fatalf("损坏恢复失败: %v", err)
		}
		if reopened.recoveredFrom != "backup" {
			t.Errorf("有有效 .bak 时应从备份恢复，实际 recoveredFrom=%q", reopened.recoveredFrom)
		}
		page, _ := reopened.List(Query{})
		if len(page.Issues) != 1 || page.Issues[0].Title != "before-corrupt" {
			t.Fatalf("损坏前完整条目应保留，实际: %+v", page.Issues)
		}
	})

	t.Run("leftover_tmp_file_ignored_no_partial_entries", func(t *testing.T) {
		st, path, _ := openTestStore(t)
		r1 := testReport(fixedUUID(503), PlatformDshAndroid, KindError, "2026-12-08T10:00:00Z", "1.14.0", "complete", "")
		if _, err := st.Submit([]Report{r1}, Source{}); err != nil {
			t.Fatal(err)
		}
		// 模拟上次写盘中断遗留的半截临时文件
		tmpLeftover := filepath.Join(filepath.Dir(path), ".diagserve-interrupted.tmp")
		if err := os.WriteFile(tmpLeftover, []byte(`{"schema_version":1,"issues":[{"half`), 0o600); err != nil {
			t.Fatal(err)
		}
		reopened, err := OpenStore(path, discardLogger())
		if err != nil {
			t.Fatal(err)
		}
		page, _ := reopened.List(Query{})
		if len(page.Issues) != 1 || page.Issues[0].EventCount != 1 {
			t.Fatalf("遗留临时文件不得产生半份条目: %+v", page.Issues)
		}
	})

	t.Run("concurrent_mutex_serialization", func(t *testing.T) {
		st, path, _ := openTestStore(t)
		var wg sync.WaitGroup
		const workers = 10
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				ts := time.Date(2026, 12, 8, 10, idx, 0, 0, time.UTC).Format(TimeLayout)
				r := testReport(fixedUUID(600+idx), PlatformDshAndroid, KindError, ts, "1.14.0", "same concurrent error", "")
				if _, err := st.Submit([]Report{r}, Source{}); err != nil {
					t.Errorf("并发 Submit %d 失败: %v", idx, err)
				}
			}(i)
		}
		wg.Wait()
		reopened, err := OpenStore(path, discardLogger())
		if err != nil {
			t.Fatal(err)
		}
		page, _ := reopened.List(Query{})
		if len(page.Issues) != 1 || page.Issues[0].EventCount != workers {
			t.Fatalf("并发写入后应完整持久化 %d 条事件，实际: %+v", workers, page.Issues)
		}
		if runtime.GOOS != "windows" {
			if fi, err := os.Stat(path); err == nil && fi.Mode().Perm() != 0o600 {
				t.Errorf("store.json 权限应为 0600，实际 %v", fi.Mode().Perm())
			}
		}
	})

	t.Run("malformed_single_record_skipped_valid_records_kept", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "store.json")
		goodID := fixedUUID(650)
		raw := `{
			"schema_version": 1,
			"issues": [
				{"fingerprint": "bad", "issue": {"id": "not-a-uuid", "platform": "android", "kind": "error", "status": "open"}, "events": []},
				{"fingerprint": "", "issue": {"id": "` + goodID + `", "platform": "dsh_android", "kind": "error", "title": "kept", "status": "open", "event_count": 1, "first_seen_at": "2026-12-08T10:00:00.000Z", "last_seen_at": "2026-12-08T10:00:00.000Z", "last_app_version": "1.14.0", "version": 1, "created_at": "2026-12-08T10:00:00.000Z"}, "events": []}
			]
		}`
		if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		var logBuf bytes.Buffer
		st, err := OpenStore(path, slog.New(slog.NewJSONHandler(&logBuf, nil)))
		if err != nil {
			t.Fatalf("部分畸形记录不得阻断启动: %v", err)
		}
		page, _ := st.List(Query{})
		if len(page.Issues) != 1 || page.Issues[0].ID != goodID {
			t.Fatalf("应跳过畸形记录并保留完整记录 %s，实际: %+v", goodID, page.Issues)
		}
		if !strings.Contains(logBuf.String(), "跳过畸形") {
			t.Errorf("应记录跳过畸形记录日志: %s", logBuf.String())
		}
	})
}

// TestStorePaginationAndStatusConflict 验证游标分页与乐观锁冲突语义。
func TestStorePaginationAndStatusConflict(t *testing.T) {
	st, _, _ := openTestStore(t)
	for i := 1; i <= 5; i++ {
		ts := time.Date(2026, 12, 8, i, 0, 0, 0, time.UTC).Format(TimeLayout)
		r := testReport(fixedUUID(700+i), PlatformDshDesktop, KindError, ts, "1.14.0", fmt.Sprintf("unique-msg-%c", 'a'+i), "")
		if _, err := st.Submit([]Report{r}, Source{}); err != nil {
			t.Fatal(err)
		}
	}

	var collected []Issue
	cursor := ""
	for {
		p, err := st.List(Query{Limit: 2, Cursor: cursor})
		if err != nil {
			t.Fatalf("分页失败: %v", err)
		}
		collected = append(collected, p.Issues...)
		if p.NextCursor == "" {
			break
		}
		cursor = p.NextCursor
	}
	if len(collected) != 5 {
		t.Fatalf("分页收集总数应为 5，实际 %d", len(collected))
	}
	for i := 1; i < len(collected); i++ {
		if collected[i-1].LastSeenAt < collected[i].LastSeenAt {
			t.Errorf("分页应按 last_seen_at 倒序: %s < %s", collected[i-1].LastSeenAt, collected[i].LastSeenAt)
		}
	}

	// 乐观锁冲突检查
	id := collected[0].ID
	if _, err := st.SetStatus(id, StatusResolved, 99); err != ErrConflict {
		t.Errorf("版本不一致应返回 ErrConflict，实际: %v", err)
	}
	if _, err := st.SetStatus(id, StatusResolved, 0); err != nil {
		t.Errorf("version=0（CLI 无锁模式）应成功: %v", err)
	}
	// JSON 序列化里空切片不为 null
	emptyPage, _ := st.List(Query{Platform: PlatformDshAndroid})
	raw, _ := json.Marshal(emptyPage)
	if !strings.Contains(string(raw), `"issues":[]`) {
		t.Errorf("空列表应序列化为 [] 而非 null: %s", raw)
	}
}

// TestFingerprintDesktopAndSnapshotConsistency 锁定桌面端帧归一化（行列号、来源主机、产物哈希、pnpm 版本段）
// 以及 diagfix 同源夹具全部 dsh issue 的指纹一致性（同一 issue 内事件归出一致指纹，不同 issue 指纹互异）。
func TestFingerprintDesktopAndSnapshotConsistency(t *testing.T) {
	s1 := "TypeError: cannot read property\n" +
		"\tat render (https://host-a.ts.net/assets/index-AbC123de.js:12:34)\n" +
		"\tat run (node_modules/.pnpm/react-dom@19.3.0/node_modules/react-dom/index.mjs:100:5)"
	s2 := "TypeError: cannot read property\n" +
		"\tat render (https://host-b.ts.net/assets/index-ZzY987wx.js:99:1)\n" +
		"\tat run (node_modules/.pnpm/react-dom@19.4.1/node_modules/react-dom/index.mjs:210:8)"
	if fp1, fp2 := Fingerprint(PlatformDshDesktop, KindCrash, "TypeError", s1), Fingerprint(PlatformDshDesktop, KindCrash, "TypeError", s2); fp1 != fp2 {
		t.Errorf("dsh_desktop 同崩溃位置/哈希漂移应归一为同一指纹: %s vs %s", fp1, fp2)
	}

	snap := loadDiagfixSnapshot(t)
	seenFP := map[string]string{}
	for _, iss := range snap.List.Issues {
		if !validPlatform(iss.Platform) {
			continue
		}
		d := snap.Shows[iss.ID]
		if len(d.Events) == 0 {
			continue
		}
		fp0 := Fingerprint(d.Events[0].Platform, d.Events[0].Kind, d.Events[0].Message, d.Events[0].StackTrace)
		for _, ev := range d.Events[1:] {
			fp := Fingerprint(ev.Platform, ev.Kind, ev.Message, ev.StackTrace)
			if fp != fp0 {
				t.Errorf("issue %s 内事件指纹不一致: %s vs %s", iss.ID, fp0, fp)
			}
		}
		if prev, dup := seenFP[fp0]; dup {
			t.Errorf("不同 dsh issue %s 与 %s 计算出相同指纹 %s", prev, iss.ID, fp0)
		}
		seenFP[fp0] = iss.ID
	}
}
