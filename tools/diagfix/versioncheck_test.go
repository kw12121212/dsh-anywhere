package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 版本匹配检查的失败回归族（diagfix-cooldown-version-check）：五态、预发布段比较、
// 基线缺失/不一致报错、runRound 降级不中断、各输出渲染、dry-run planJSON。

// fakeReaders 返回全部读取都失败的版本采集器（零 I/O）——用于「实际版本取不到」路径。
func fakeReaders(dsh, dsBot string) versionReaders {
	return versionReaders{
		dshExePath:   func() (string, error) { return "", os.ErrNotExist },
		evalSymlinks: func(string) (string, error) { return "", os.ErrNotExist },
		readPkgName:  func(string) (string, error) { return "", os.ErrNotExist },
		readPkgVer:   func(string) (string, error) { return "", os.ErrNotExist },
		dshFallback:  func() string { return "" },
		dsBotPkgPath: func() string { return "" },
	}
}

// fakeReadersWith 用内存 package.json 驱动真实采集路径（校验 DSH 包名）。
func fakeReadersWith(t *testing.T, dshName, dshVer, dsBotVer string) versionReaders {
	t.Helper()
	dir := t.TempDir()
	dshPkg := filepath.Join(dir, "dsh-pkg", "package.json")
	dsBotPkg := filepath.Join(dir, "ds-bot", "package.json")
	for p, obj := range map[string]map[string]string{
		dshPkg:   {"name": dshName, "version": dshVer},
		dsBotPkg: {"name": "ds-bot", "version": dsBotVer},
	} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(obj)
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	exe := filepath.Join(dir, "dsh-pkg", "lib", "bin.js")
	if err := os.MkdirAll(filepath.Dir(exe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("// bin"), 0o644); err != nil {
		t.Fatal(err)
	}
	return versionReaders{
		dshExePath:   func() (string, error) { return exe, nil },
		evalSymlinks: func(string) (string, error) { return exe, nil },
		readPkgName:  func(p string) (string, error) { return readPkgField(p, "name") },
		readPkgVer:   func(p string) (string, error) { return readPkgField(p, "version") },
		dshFallback:  func() string { return dshPkg },
		dsBotPkgPath: func() string { return dsBotPkg },
	}
}

// writeBaselines 在临时仓写入四端基线常量文件。
func writeBaselines(t *testing.T, repo, dsBot, dsh string) {
	t.Helper()
	files := map[string]string{
		"android/core/src/main/kotlin/work/keepwriting/core/DsbotVersions.kt": "object DsbotVersions {\n    val BASELINE_DS_BOT = \"" + dsBot + "\"\n    val BASELINE_DSH = \"" + dsh + "\"\n}\n",
		"src/main/dsbot/hello.ts":                        "export const BASELINE_DS_BOT = '" + dsBot + "'\nexport const BASELINE_DSH = '" + dsh + "'\n",
		"macos/Core/Sources/DshCore/DsbotVersions.swift": "public enum DsbotVersions {\n    public static let baselineDsBot = \"" + dsBot + "\"\n    public static let baselineDsh = \"" + dsh + "\"\n}\n",
		"windows/Core/Dsh.Core/DsbotHello.cs":            "public static class DsbotHello {\n    public const string BaselineDsBot = \"" + dsBot + "\";\n    public const string BaselineDsh = \"" + dsh + "\";\n}\n",
	}
	for rel, body := range files {
		p := filepath.Join(repo, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestVersionFiveStatesAreMutuallyExclusiveAndComplete(t *testing.T) {
	base := RepoBaselines{DsBot: "0.4.7", Dsh: "0.2.2-rc.3"}
	cases := []struct {
		name       string
		dsh, dsBot string
		want       VersionStatus
		wantAdvice bool
	}{
		{"取不到 DSH → 无法判定且无建议", "", "0.4.7", StatusUndetermined, false},
		{"完全一致", "0.2.2-rc.3", "0.4.7", StatusMatch, false},
		{"服务端更新（两侧均更高）", "0.3.0-rc.1", "0.4.12", StatusServerNewer, true},
		{"预发布段比较：0.2.2-rc.3 < 0.3.0-rc.1", "0.3.0-rc.1", "0.4.7", StatusServerNewer, true},
		{"服务端更旧（两侧均更低）", "0.2.1", "0.4.6", StatusServerOlder, true},
		{"混合偏离（一高一低）", "0.3.0-rc.1", "0.4.6", StatusMixed, true},
		{"混合偏离（一低一高）", "0.2.1", "0.4.12", StatusMixed, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := classifyVersions(base, InstalledVersions{DsBot: tc.dsBot, Dsh: tc.dsh})
			if got != tc.want {
				t.Fatalf("status=%s want %s", got, tc.want)
			}
			advice := versionAdvice(got, base, InstalledVersions{DsBot: tc.dsBot, Dsh: tc.dsh})
			if tc.wantAdvice && advice == "" {
				t.Fatalf("非一致非无法判定应有升级建议，实际为空")
			}
			if !tc.wantAdvice && advice != "" {
				t.Fatalf("完全一致/无法判定不应有升级建议，实际=%q", advice)
			}
		})
	}
	// 混合偏离话术分别指出哪侧偏新、哪侧偏旧及各自处置
	mixed := versionAdvice(StatusMixed, base, InstalledVersions{DsBot: "0.4.6", Dsh: "0.3.0-rc.1"})
	for _, want := range []string{"DSH 本机 0.3.0-rc.1 偏新", "DS-Bot 本机 0.4.6 偏旧", "建议升级服务端 DS-Bot"} {
		if !strings.Contains(mixed, want) {
			t.Errorf("混合偏离话术应含 %q，实际=%q", want, mixed)
		}
	}
	// 预发布段规则：无预发布段 > 有预发布段；预发布段数值段比数值
	for _, tc := range []struct {
		a, b string
		less bool
	}{
		{"0.2.2-rc.3", "0.2.2", true},
		{"0.3.0-rc.1", "0.3.0", true},
		{"1.0.0-alpha", "1.0.0-alpha.1", true},
		{"1.0.0-alpha.1", "1.0.0-alpha.beta", true},
		{"1.0.0-beta.2", "1.0.0-beta.11", true},
		{"1.0.0-rc.1", "1.0.0", true},
	} {
		less, ok := semverLess(tc.a, tc.b)
		if !ok || less != tc.less {
			t.Errorf("semverLess(%s,%s)=(%v,%v) want (%v,true)", tc.a, tc.b, less, ok, tc.less)
		}
	}
}

func TestVersionSemverLessInvalid(t *testing.T) {
	for _, bad := range []string{"", "abc", "1.2", "1.2.x", "v", "1.2.3-"} {
		if _, ok := semverLess(bad, "1.2.3"); ok {
			t.Errorf("非法版本 %q 不应可比", bad)
		}
	}
	if l, ok := semverLess("1.2.3+build.1", "1.2.3"); !ok || l {
		t.Errorf("构建元数据不参与比较：1.2.3+build.1 应等于 1.2.3，got (%v,%v)", l, ok)
	}
}

func TestVersionCompareOrders(t *testing.T) {
	for _, tc := range []struct {
		inst, base string
		want       int
	}{
		{"0.4.7", "0.4.7", 0},
		{"0.4.12", "0.4.7", 1},
		{"0.4.6", "0.4.7", -1},
		{"0.3.0-rc.1", "0.2.2-rc.3", 1},
	} {
		if c, ok := compareVersions(tc.inst, tc.base); !ok || c != tc.want {
			t.Errorf("compareVersions(%s,%s)=(%v,%v) want (%d,true)", tc.inst, tc.base, c, ok, tc.want)
		}
	}
}

func TestReadRepoBaselines(t *testing.T) {
	t.Run("四端齐全且一致", func(t *testing.T) {
		repo := t.TempDir()
		writeBaselines(t, repo, "0.4.7", "0.2.2-rc.3")
		got, err := readRepoBaselines(repo)
		if err != nil {
			t.Fatalf("应成功: %v", err)
		}
		if got != (RepoBaselines{DsBot: "0.4.7", Dsh: "0.2.2-rc.3"}) {
			t.Fatalf("got %+v", got)
		}
	})
	t.Run("任一文件缺失返回明确 error", func(t *testing.T) {
		repo := t.TempDir()
		writeBaselines(t, repo, "0.4.7", "0.2.2-rc.3")
		if err := os.Remove(filepath.Join(repo, "src", "main", "dsbot", "hello.ts")); err != nil {
			t.Fatal(err)
		}
		_, err := readRepoBaselines(repo)
		if err == nil || !strings.Contains(err.Error(), "electron") || !strings.Contains(err.Error(), "hello.ts") {
			t.Fatalf("缺失应报出端名与文件，got %v", err)
		}
	})
	t.Run("四处不一致返回明确 error", func(t *testing.T) {
		repo := t.TempDir()
		writeBaselines(t, repo, "0.4.7", "0.2.2-rc.3")
		// 改写 macOS 基线造成不一致
		p := filepath.Join(repo, "macos", "Core", "Sources", "DshCore", "DsbotVersions.swift")
		if err := os.WriteFile(p, []byte("public enum DsbotVersions {\n    public static let baselineDsBot = \"0.4.9\"\n    public static let baselineDsh = \"0.2.2-rc.3\"\n}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		_, err := readRepoBaselines(repo)
		if err == nil || !strings.Contains(err.Error(), "macos") || !strings.Contains(err.Error(), "不一致") {
			t.Fatalf("不一致应报出端名与差异，got %v", err)
		}
	})
	t.Run("仓库完全为空时报出四端均缺失", func(t *testing.T) {
		_, err := readRepoBaselines(t.TempDir())
		if err == nil {
			t.Fatal("空仓应报错")
		}
		for _, name := range []string{"android", "electron", "macos", "windows"} {
			if !strings.Contains(err.Error(), name) {
				t.Errorf("错误应点名 %s: %v", name, err)
			}
		}
	})
}

func TestBuildVersionCheckDegradedWhenBaselinesUnreadable(t *testing.T) {
	// roundRepo 式的仓不含四端基线文件：必须降级为无法判定并带 error，而不是 panic/退出
	vc := buildVersionCheck(t.TempDir(), fakeReaders("", ""))
	if vc.Status != StatusUndetermined || vc.Error == "" {
		t.Fatalf("应降级为无法判定并带 error，got %+v", vc)
	}
	if vc.Advice != "" {
		t.Fatalf("无法判定不得带升级建议")
	}
}

func TestBuildVersionCheckMissingInstalledNoAdvice(t *testing.T) {
	repo := t.TempDir()
	writeBaselines(t, repo, "0.4.7", "0.2.2-rc.3")
	// 取不到实际版本：无法判定、无建议、Error 指明哪一侧取不到
	vc := buildVersionCheck(repo, fakeReadersWith(t, "@deepseek-ai/dsh", "0.3.0-rc.1", ""))
	if vc.Status != StatusUndetermined || vc.Advice != "" || !strings.Contains(vc.Error, "DS-Bot") {
		t.Fatalf("got %+v", vc)
	}
	// 包名不符的 DSH 不被采信（防把别的包当 DSH）
	vc2 := buildVersionCheck(repo, fakeReadersWith(t, "not-the-dsh", "9.9.9", "0.4.7"))
	if vc2.Status != StatusUndetermined || vc2.InstalledDsh != "" {
		t.Fatalf("包名不符不应采信: %+v", vc2)
	}
}

func TestRenderVersionOutputs(t *testing.T) {
	vc := VersionCheck{
		Status: StatusServerNewer, BaselineDsBot: "0.4.7", BaselineDsh: "0.2.2-rc.3",
		InstalledDsBot: "0.4.12", InstalledDsh: "0.3.0-rc.1",
		Advice: "本机 DSH 0.3.0-rc.1 / DS-Bot 0.4.12 均不低于已测基线：App 已测基线已过时，建议随新版发布更新四端基线常量并回归验证",
	}
	md := renderVersionMD(&vc)
	for _, want := range []string{"## 版本匹配检查", "服务端更新", "DS-Bot 0.4.7 / DSH 0.2.2-rc.3", "DS-Bot 0.4.12 / DSH 0.3.0-rc.1", "处置建议"} {
		if !strings.Contains(md, want) {
			t.Errorf("report.md 版本节应含 %q:\n%s", want, md)
		}
	}
	sum := renderVersionSummary(&vc)
	if !strings.HasPrefix(sum, "版本匹配：服务端更新") {
		t.Errorf("summary 行前缀不符: %q", sum)
	}
	sec := renderVersionCardSection(&vc)
	if sec == nil || sec.Heading != "版本匹配检查" || len(sec.Items) < 3 {
		t.Fatalf("卡片 section 不完整: %+v", sec)
	}
	// nil 不渲染（向后兼容旧 Report）
	if renderVersionMD(nil) != "" || renderVersionSummary(nil) != "" || renderVersionCardSection(nil) != nil {
		t.Error("nil VersionCheck 不应渲染任何内容")
	}
}

func TestVersionCheckFeishuCardIsValidJSONAndRedacted(t *testing.T) {
	// 出站卡片必须合法 JSON，且字段级先过 RedactText：用现有规则能命中的形态验证
	//（token= 位于行首或 ASCII 分隔符之后；ts.net 主机名；Advice 与 Error 字段都过脱敏）。
	// 注：全角标点（如「；」「）」）之后的 token= 现有 reTokenKV 前瞻不命中，属
	// redact.go 既有缺口，不在本 change 范围（已单独上报），故此处不以其为断言。
	vc := VersionCheck{
		Status: StatusMixed, BaselineDsBot: "0.4.7", BaselineDsh: "0.2.2-rc.3",
		InstalledDsBot: "0.4.12", InstalledDsh: "0.3.0-rc.1",
		Advice: "DSH 本机 0.3.0-rc.1 偏新, token=abc123secret 应被脱敏, 主机 box.ts.net 应被脱敏",
		Error:  "四端基线读取失败: token=zzz999secret; 请检查",
	}
	rep := &Report{Date: "2026-12-14", Entries: []ReportEntry{}, VersionCheck: &vc}
	card := renderFeishuCardJSON(rep)
	var parsed map[string]any
	if err := json.Unmarshal([]byte(card), &parsed); err != nil {
		t.Fatalf("feishu-card.json 非法: %v\n%s", err, card)
	}
	for _, leaked := range []string{"abc123secret", "zzz999secret", "box.ts.net"} {
		if strings.Contains(card, leaked) {
			t.Fatalf("卡片应脱敏凭据与 ts.net 主机，泄漏 %q:\n%s", leaked, card)
		}
	}
	if !strings.Contains(card, "版本匹配检查") {
		t.Fatalf("卡片应有版本匹配检查 section:\n%s", card)
	}
}

func TestRoundRunDoesNotAbortWhenBaselinesUnreadable(t *testing.T) {
	// roundRepo 夹具不含四端基线：runRound 不得中断，版本检查降级并出现在各输出
	repo := roundRepo(t)
	orig := versionCheckReaders
	versionCheckReaders = fakeReaders("", "")
	defer func() { versionCheckReaders = orig }()

	if err := runRound(RoundOptions{Repo: repo, FromSnapshot: testSnapshot, NoNotify: true}); err != nil {
		t.Fatalf("基线不可读不应中断 runRound: %v", err)
	}
	stateDirPath := filepath.Join(filepath.Dir(repo), "repo-diag")
	rd := filepath.Join(stateDirPath, "reports", time.Now().Format("2006-01-02"))
	for _, f := range []string{"report.md", "summary-group.md", "feishu-card.json"} {
		b, err := os.ReadFile(filepath.Join(rd, f))
		if err != nil {
			t.Fatalf("读 %s: %v", f, err)
		}
		if !strings.Contains(string(b), "无法判定") {
			t.Errorf("%s 应含版本检查「无法判定」:\n%s", f, b)
		}
	}
	rj, err := os.ReadFile(filepath.Join(rd, "report.json"))
	if err != nil {
		t.Fatal(err)
	}
	var rep Report
	if err := json.Unmarshal(rj, &rep); err != nil {
		t.Fatal(err)
	}
	if rep.VersionCheck == nil || rep.VersionCheck.Error == "" {
		t.Fatalf("report.json 的 version_check 应带 error: %+v", rep.VersionCheck)
	}
	// reconcile 与分诊不受影响：报告照常产出
	if len(rep.Entries) == 0 {
		t.Fatal("分诊主流程不应受版本检查影响")
	}
}

func TestRoundRunVersionCheckInAllOutputs(t *testing.T) {
	// 夹具仓必须先提交基线文件：prepareWorktree 要求主仓工作树干净
	repo := roundRepo(t)
	writeBaselines(t, repo, "0.4.7", "0.2.2-rc.3")
	if out, err := exec.Command("git", "-C", repo, "add", "-A").CombinedOutput(); err != nil {
		t.Fatalf("git add: %v\n%s", err, out)
	}
	if out, err := exec.Command("git", "-C", repo, "commit", "-m", "baselines").CombinedOutput(); err != nil {
		t.Fatalf("git commit: %v\n%s", err, out)
	}
	orig := versionCheckReaders
	versionCheckReaders = fakeReadersWith(t, "@deepseek-ai/dsh", "0.3.0-rc", "0.4.12")
	defer func() { versionCheckReaders = orig }()

	if err := runRound(RoundOptions{Repo: repo, FromSnapshot: testSnapshot, NoNotify: true}); err != nil {
		t.Fatalf("runRound: %v", err)
	}
	rd := filepath.Join(filepath.Join(filepath.Dir(repo), "repo-diag"), "reports", time.Now().Format("2006-01-02"))
	for _, f := range []string{"report.md", "summary-group.md", "feishu-card.json"} {
		b, err := os.ReadFile(filepath.Join(rd, f))
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"服务端更新", "0.4.12", "0.3.0-rc"} {
			if !strings.Contains(string(b), want) {
				t.Errorf("%s 应含 %q", f, want)
			}
		}
	}
}

func TestPlanJSONVersionFieldAndNoStateWrite(t *testing.T) {
	repo := roundRepo(t)
	writeBaselines(t, repo, "0.4.7", "0.2.2-rc.3")
	orig := versionCheckReaders
	versionCheckReaders = fakeReadersWith(t, "@deepseek-ai/dsh", "0.3.0-rc", "0.4.12")
	defer func() { versionCheckReaders = orig }()

	dir := filepath.Join(filepath.Dir(repo), "repo-diag")
	out := captureStdout(t, func() {
		if err := runRound(RoundOptions{DryRun: true, Repo: repo, FromSnapshot: testSnapshot}); err != nil {
			t.Errorf("dry-run: %v", err)
		}
	})
	var plan map[string]any
	if err := json.Unmarshal([]byte(out), &plan); err != nil {
		t.Fatalf("planJSON 非法: %v\n%s", err, out)
	}
	vc, ok := plan["version_check"].(map[string]any)
	if !ok {
		t.Fatalf("planJSON 应含 version_check 字段:\n%s", out)
	}
	if vc["status"] != string(StatusServerNewer) {
		t.Fatalf("status=%v", vc["status"])
	}
	if _, err := os.Stat(filepath.Join(dir, "state.json")); !os.IsNotExist(err) {
		t.Errorf("dry-run 不得写 state.json（stat err=%v）", err)
	}
}

func captureStdout(t *testing.T, fn func()) string {
	t.Helper()
	orig := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = w
	done := make(chan string, 1)
	go func() {
		var sb strings.Builder
		buf := make([]byte, 64*1024)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				sb.Write(buf[:n])
			}
			if err != nil {
				break
			}
		}
		done <- sb.String()
	}()
	defer func() {
		os.Stdout = orig
		w.Close()
	}()
	fn()
	w.Close()
	os.Stdout = orig
	return <-done
}
