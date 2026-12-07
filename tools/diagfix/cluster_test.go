package main

import (
	"strings"
	"testing"
)

// TestClusterFixtureCounts 夹具锁定：17 条真实脱敏样本的聚簇计数。
// 崩溃 2 簇共 6 条（BotChatPageKt 3 条、RoomChatPageKt 3 条），1.11.0 与 1.13.0 同簇。
func TestClusterFixtureCounts(t *testing.T) {
	col, err := collectIssues("", testSnapshot)
	if err != nil {
		t.Fatal(err)
	}
	clusters := buildClusters(col)
	dshCrash := 0
	dshCrashIssues := 0
	for _, c := range clusters {
		if c.Kind != "crash" {
			continue
		}
		// 只数 dsh_android 平台的应用崩溃簇（android 平台 pca 自家单列）
		if !c.Platforms["dsh_android"] || len(c.Frames) == 0 {
			continue
		}
		dshCrash++
		dshCrashIssues += len(c.Issues)
	}
	if dshCrash != 2 {
		t.Errorf("dsh 应用崩溃应 2 簇，实际 %d", dshCrash)
	}
	if dshCrashIssues != 6 {
		t.Errorf("dsh 应用崩溃应共 6 条 issue，实际 %d", dshCrashIssues)
	}
	// RoomChatPageKt 簇 = b1c7d5db + 605346f1 + 5a02558f(1.11.0)
	// BotChatPageKt 簇 = 276b4910 + 71662011 + 69a30f8d(1.11.0)
	room := findClusterByFrame(clusters, "RoomChatPageKt#RoomChatPage")
	bot := findClusterByFrame(clusters, "BotChatPageKt#BotChatPage")
	if room == nil || bot == nil {
		t.Fatalf("应存在 RoomChat 与 BotChat 两个簇")
	}
	if room == bot {
		t.Fatal("BotChatPage 与 RoomChatPage 必须分开成两簇")
	}
	for _, id := range []string{"b1c7d5db", "605346f1", "5a02558f"} {
		if !clusterHasIssue(room, id) {
			t.Errorf("RoomChat 簇应含 issue %s（1.11.0 与 1.13.0 同簇，版本漂移不分裂）", id)
		}
	}
	for _, id := range []string{"276b4910", "71662011", "69a30f8d"} {
		if !clusterHasIssue(bot, id) {
			t.Errorf("BotChat 簇应含 issue %s", id)
		}
	}
	// 簇内版本分布与首末时间保留
	seenVersions := map[string]bool{}
	for v := range room.VersionDist {
		seenVersions[v] = true
	}
	if !seenVersions["1.13.0"] || !seenVersions["1.11.0"] {
		t.Errorf("RoomChat 簇版本分布应跨 1.11.0 与 1.13.0，实际 %v", room.VersionDist)
	}
	if room.FirstSeen.IsZero() || room.LastSeen.IsZero() {
		t.Error("簇应保留首末时间")
	}
}

// TestCluster71662011Joins 71662011 仅 1 条应用帧，与 276b4910 归同一簇。
func TestCluster71662011Joins(t *testing.T) {
	col, _ := collectIssues("", testSnapshot)
	clusters := buildClusters(col)
	bot := findClusterByFrame(clusters, "BotChatPageKt#BotChatPage")
	if bot == nil {
		t.Fatal("BotChat 簇应存在")
	}
	if !clusterHasIssue(bot, "71662011") || !clusterHasIssue(bot, "276b4910") {
		t.Error("71662011 与 276b4910 应同簇（缺 inlined items 帧不漏并）")
	}
}

// TestClusterErrorCounts error 类夹具计数：9 条 error 各自独立成簇
// （环境噪音 5、网络错误 4，互不合并）；平台范围外 2 条单列。
func TestClusterErrorCounts(t *testing.T) {
	col, _ := collectIssues("", testSnapshot)
	clusters := buildClusters(col)
	errClusters := 0
	for _, c := range clusters {
		if c.Kind == "error" {
			errClusters++
		}
	}
	if errClusters != 9 {
		t.Errorf("error 类应 9 个独立簇（噪音 5 + 网络错误 4，消息互不相同），实际 %d", errClusters)
	}
	// 平台范围外 2 条：android 平台 native_crash 与 crash
	androidEntries := 0
	for _, c := range clusters {
		if c.Platforms["android"] {
			androidEntries += len(c.Issues)
		}
	}
	if androidEntries != 2 {
		t.Errorf("android 平台应 2 条（范围外），实际 %d", androidEntries)
	}
}

// TestNormalizeFrame 合成正反例：行号、lambda 序号、协程内部类号漂移不漂指纹；
// 同文件不同顶层函数不误并；非应用帧不进指纹。
func TestNormalizeFrame(t *testing.T) {
	v113 := "\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$lambda$171$lambda$170$lambda$107$lambda$98$lambda$97$$inlined$items$default$3.invoke(LazyDsl.kt:177)"
	v111 := "\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$lambda$138$lambda$137$lambda$89$lambda$82$lambda$81$$inlined$items$default$3.invoke(LazyDsl.kt:112)"
	a, b := normalizeFrame(v113), normalizeFrame(v111)
	if a == "" || a != b {
		t.Errorf("同函数 lambda 序号与行号漂移必须同键: %q vs %q", a, b)
	}
	if a != "work.keepwriting.dshanywhere.RoomChatPageKt#RoomChatPage" {
		t.Errorf("归一化结果应归约到 包.文件类#顶层函数，实际 %q", a)
	}
	// 协程内部类号漂移（$1 → $2，invokeSuspend）
	c1 := "\tat work.keepwriting.dshanywhere.ChatRunKt$runPipeline$1.invokeSuspend(ChatRun.kt:8)"
	c2 := "\tat work.keepwriting.dshanywhere.ChatRunKt$runPipeline$2.invokeSuspend(ChatRun.kt:9)"
	if normalizeFrame(c1) != normalizeFrame(c2) {
		t.Errorf("协程内部类号漂移必须同键: %q vs %q", normalizeFrame(c1), normalizeFrame(c2))
	}
	// 同文件不同顶层函数不误并
	f1 := "\tat work.keepwriting.dshanywhere.RoomChatPageKt$RoomChatPage$1.invoke(RoomChatPage.kt:30)"
	f2 := "\tat work.keepwriting.dshanywhere.RoomChatPageKt$OtherFunc$1.invoke(RoomChatPage.kt:40)"
	if normalizeFrame(f1) == normalizeFrame(f2) {
		t.Errorf("同文件不同顶层函数不应误并: %q", normalizeFrame(f1))
	}
	// 非应用帧不进指纹
	if normalizeFrame("\tat androidx.compose.foundation.lazy.LazyListKt.measure(LazyList.kt:353)") != "" {
		t.Error("androidx 帧应被忽略")
	}
	if normalizeFrame("\tat dev.pca.apiclient.ApiClient.enc(ApiClient.kt:234)") != "" {
		t.Error("非 work.keepwriting 前缀帧应被忽略")
	}
	// 无 inlined 帧的缺帧形态仍归约同键
	noinline := "\tat work.keepwriting.dshanywhere.BotChatPageKt$BotChatPage$lambda$9$1.invoke(BotChatPage.kt:88)"
	if normalizeFrame(noinline) != "work.keepwriting.dshanywhere.BotChatPageKt#BotChatPage" {
		t.Errorf("缺 inlined 帧形态应归约同键，实际 %q", normalizeFrame(noinline))
	}
}

// TestNormalizeMessage error 消息归一化：数字、URL、主机名替换占位后精确匹配。
func TestNormalizeMessage(t *testing.T) {
	if normalizeMessage("聊天页加载失败（群聊，network）") == normalizeMessage("聊天页加载失败（私聊，network）") {
		t.Error("群聊与私聊是不同问题，不应合并")
	}
	if normalizeMessage("index: 198, size: 110") != normalizeMessage("index: 203, size: 0") {
		t.Error("数字漂移应归一化同键")
	}
	if normalizeMessage("harness 加载失败（连接失败）：https://gamepc.tail89569c.ts.net:13080/") !=
		normalizeMessage("harness 加载失败（连接失败）：https://other.tail999999c.ts.net:13080/") {
		t.Error("URL 与主机名应归一化占位")
	}
	if !strings.Contains(normalizeMessage("https://a.ts.net:1/"), "<URL>") {
		t.Error("URL 应替换占位")
	}
}

func findClusterByFrame(clusters []*Cluster, frame string) *Cluster {
	for _, c := range clusters {
		for _, f := range c.Frames {
			if strings.Contains(f, frame) {
				return c
			}
		}
	}
	return nil
}

func clusterHasIssue(c *Cluster, idPrefix string) bool {
	for _, ci := range c.Issues {
		if strings.HasPrefix(ci.Issue.ID, idPrefix) {
			return true
		}
	}
	return false
}
