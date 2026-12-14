package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// 版本匹配检查（diagfix-cooldown-version-check）：只读比对「四端客户端已测基线」与
// 「本机实际安装的 DSH / DS-Bot 版本」，结果挂进 Report 供日报与飞书卡片提示。
// 全程不写任何状态、不发任何请求；任何一步取不到都降级为「无法判定」，绝不误报。

// RepoBaselines 是从仓库四端源码解析出的已测基线（两值必已一致，否则拿不到本类型）。
type RepoBaselines struct {
	DsBot string
	Dsh   string
}

// VersionStatus 五态（互斥、完备）。
type VersionStatus string

const (
	StatusUndetermined VersionStatus = "无法判定"
	StatusMatch        VersionStatus = "完全一致"
	StatusServerNewer  VersionStatus = "服务端更新"
	StatusServerOlder  VersionStatus = "服务端更旧"
	StatusMixed        VersionStatus = "混合偏离"
)

// InstalledVersions 是本机实际安装的版本（取不到为空串）。
type InstalledVersions struct {
	DsBot string
	Dsh   string
}

// VersionCheck 是一轮的版本匹配检查结果（report.json 新字段，并渲染到各出站产物）。
type VersionCheck struct {
	Status         VersionStatus `json:"status"`
	BaselineDsBot  string        `json:"baseline_ds_bot,omitempty"`
	BaselineDsh    string        `json:"baseline_dsh,omitempty"`
	InstalledDsBot string        `json:"installed_ds_bot,omitempty"`
	InstalledDsh   string        `json:"installed_dsh,omitempty"`
	Advice         string        `json:"advice,omitempty"`
	Error          string        `json:"error,omitempty"`
}

var (
	// 四端基线常量在源码中的形态；只认这两个常量名，不硬编码任何基线值。
	// 每端一条精确正则：Kotlin `val BASELINE_X = "…"`、TS `export const BASELINE_X = '…'`、
	// Swift `public static let baselineX = "…"`、C# `public const string BaselineX = "…"`。
	reBaselineKotlinBot = regexp.MustCompile(`(?m)^\s*(?:const\s+)?val\s+BASELINE_DS_BOT\s*=\s*["']([^"']+)["']`)
	reBaselineKotlinDsh = regexp.MustCompile(`(?m)^\s*(?:const\s+)?val\s+BASELINE_DSH\s*=\s*["']([^"']+)["']`)
	reBaselineTSBot     = regexp.MustCompile(`(?m)^\s*(?:export\s+)?const\s+BASELINE_DS_BOT\s*=\s*["']([^"']+)["']`)
	reBaselineTSDsh     = regexp.MustCompile(`(?m)^\s*(?:export\s+)?const\s+BASELINE_DSH\s*=\s*["']([^"']+)["']`)
	reBaselineSwiftBot  = regexp.MustCompile(`(?m)^\s*public\s+static\s+let\s+baselineDsBot\s*=\s*"([^"]+)"`)
	reBaselineSwiftDsh  = regexp.MustCompile(`(?m)^\s*public\s+static\s+let\s+baselineDsh\s*=\s*"([^"]+)"`)
	reBaselineCsBot     = regexp.MustCompile(`(?m)^\s*public\s+const\s+string\s+BaselineDsBot\s*=\s*"([^"]+)"`)
	reBaselineCsDsh     = regexp.MustCompile(`(?m)^\s*public\s+const\s+string\s+BaselineDsh\s*=\s*"([^"]+)"`)
)

// repoBaselineFiles 四端基线常量所在文件（相对仓库根）。
var repoBaselineFiles = []struct {
	name  string
	rel   string
	reBot *regexp.Regexp
	reDsh *regexp.Regexp
}{
	{"android", "android/core/src/main/kotlin/work/keepwriting/core/DsbotVersions.kt", reBaselineKotlinBot, reBaselineKotlinDsh},
	{"electron", "src/main/dsbot/hello.ts", reBaselineTSBot, reBaselineTSDsh},
	{"macos", "macos/Core/Sources/DshCore/DsbotVersions.swift", reBaselineSwiftBot, reBaselineSwiftDsh},
	{"windows", "windows/Core/Dsh.Core/DsbotHello.cs", reBaselineCsBot, reBaselineCsDsh},
}

// readRepoBaselines 从仓库源码解析四端基线常量：任一文件缺失、常量找不到或四处不一致，
// 返回明确 error（baseline-error-non-blocking：调用方据此降级而不是中断主流程）。
func readRepoBaselines(repo string) (RepoBaselines, error) {
	var out RepoBaselines
	var first = true
	var problems []string
	for _, f := range repoBaselineFiles {
		b, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(f.rel)))
		if err != nil {
			problems = append(problems, fmt.Sprintf("%s 基线文件 %s 读取失败", f.name, f.rel))
			continue
		}
		src := string(b)
		mBot, mDsh := f.reBot.FindStringSubmatch(src), f.reDsh.FindStringSubmatch(src)
		if mBot == nil || mDsh == nil {
			problems = append(problems, fmt.Sprintf("%s 基线常量未在 %s 找到", f.name, f.rel))
			continue
		}
		if first {
			out = RepoBaselines{DsBot: mBot[1], Dsh: mDsh[1]}
			first = false
			continue
		}
		if out.DsBot != mBot[1] || out.Dsh != mDsh[1] {
			problems = append(problems, fmt.Sprintf("%s 基线（DS-Bot %s / DSH %s）与 android（DS-Bot %s / DSH %s）不一致",
				f.name, mBot[1], mDsh[1], out.DsBot, out.Dsh))
		}
	}
	if len(problems) > 0 {
		return RepoBaselines{}, fmt.Errorf("四端基线读取失败: %s", strings.Join(problems, "；"))
	}
	return out, nil
}

// versionReaders 是实际版本采集的 I/O 注入点（测试替换为假实现）。
type versionReaders struct {
	dshExePath   func() (string, error)       // exec.LookPath("dsh")
	evalSymlinks func(string) (string, error) // filepath.EvalSymlinks
	readPkgName  func(string) (string, error) // 读 package.json 的 name
	readPkgVer   func(string) (string, error) // 读 package.json 的 version
	dshFallback  func() string                // 兜底 DSH package.json 路径
	dsBotPkgPath func() string                // DS-Bot package.json 路径
}

func defaultVersionReaders() versionReaders {
	return versionReaders{
		dshExePath:   func() (string, error) { return exec.LookPath("dsh") },
		evalSymlinks: filepath.EvalSymlinks,
		readPkgName:  func(p string) (string, error) { return readPkgField(p, "name") },
		readPkgVer:   func(p string) (string, error) { return readPkgField(p, "version") },
		dshFallback: func() string {
			home, err := os.UserHomeDir()
			if err != nil {
				return ""
			}
			return filepath.Join(home, ".nvm", "current", "lib", "node_modules", "@deepseek-ai", "dsh", "package.json")
		},
		dsBotPkgPath: func() string {
			home, err := os.UserHomeDir()
			if err != nil {
				return ""
			}
			return filepath.Join(home, ".dsh", "profiles", "web", "node_modules", "ds-bot", "package.json")
		},
	}
}

func readPkgField(path, field string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	var pkg map[string]any
	if err := json.Unmarshal(b, &pkg); err != nil {
		return "", err
	}
	v, _ := pkg[field].(string)
	if v == "" {
		return "", fmt.Errorf("%s 缺 %s", path, field)
	}
	return v, nil
}

// installedDSHVersion 采样本机 DSH 版本：优先 dsh 可执行文件所在包的 package.json
// （校验包名 @deepseek-ai/dsh），兜底 ~/.nvm/current 下的全局安装；取不到返回空串。
func installedDSHVersion(r versionReaders) string {
	if exe, err := r.dshExePath(); err == nil && exe != "" {
		if real, err := r.evalSymlinks(exe); err == nil && real != "" {
			// 从可执行文件逐级上溯，找到含 package.json 且包名匹配的目录
			dir := filepath.Dir(real)
			for i := 0; i < 8; i++ {
				pj := filepath.Join(dir, "package.json")
				if name, err := r.readPkgName(pj); err == nil && name == "@deepseek-ai/dsh" {
					if v, err := r.readPkgVer(pj); err == nil {
						return v
					}
					return ""
				}
				parent := filepath.Dir(dir)
				if parent == dir {
					break
				}
				dir = parent
			}
		}
	}
	if pj := r.dshFallback(); pj != "" {
		if name, err := r.readPkgName(pj); err == nil && name == "@deepseek-ai/dsh" {
			if v, err := r.readPkgVer(pj); err == nil {
				return v
			}
		}
	}
	return ""
}

// installedDSBotVersion 采样本机 DS-Bot 版本；取不到返回空串。
func installedDSBotVersion(r versionReaders) string {
	pj := r.dsBotPkgPath()
	if pj == "" {
		return ""
	}
	if v, err := r.readPkgVer(pj); err == nil {
		return v
	}
	return ""
}

// semverParts 把版本串拆成 major/minor/patch 与预发布段；拆不出返回 false。
func semverParts(v string) ([3]int, []string, bool) {
	s := strings.TrimSpace(v)
	if s == "" {
		return [3]int{}, nil, false
	}
	s = strings.TrimPrefix(s, "v")
	var pre string
	hasPre := false
	if i := strings.IndexByte(s, '-'); i >= 0 {
		s, pre, hasPre = s[:i], s[i+1:], true
	}
	if s == "" {
		return [3]int{}, nil, false
	}
	// 构建元数据不参与比较
	if i := strings.IndexByte(s, '+'); i >= 0 {
		s = s[:i]
	}
	if i := strings.IndexByte(pre, '+'); i >= 0 {
		pre = pre[:i]
	}
	// 带了预发布分隔符却没有内容（`1.2.3-`、`1.2.3-+build`）非法
	if hasPre && pre == "" {
		return [3]int{}, nil, false
	}
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return [3]int{}, nil, false
	}
	var out [3]int
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return [3]int{}, nil, false
		}
		out[i] = n
	}
	if pre == "" {
		return out, nil, true
	}
	// 预发布段每个点分子串都不得为空（`1.2.3-`、`1.2.3-a..b` 都非法）
	for _, p := range strings.Split(pre, ".") {
		if p == "" {
			return [3]int{}, nil, false
		}
	}
	return out, strings.Split(pre, "."), true
}

// semverLess 报告 a < b（与 DsbotVersions.compare 对齐：先比三段数值；无预发布段 > 有；
// 预发布段按点分，数值段比数值、非数值段比字典序，短的是长的前缀时短的更小）。
// 任一串不是合法语义化版本时返回 (false, false)。
func semverLess(a, b string) (bool, bool) {
	am, ap, okA := semverParts(a)
	bm, bp, okB := semverParts(b)
	if !okA || !okB {
		return false, false
	}
	for i := 0; i < 3; i++ {
		if am[i] != bm[i] {
			return am[i] < bm[i], true
		}
	}
	switch {
	case len(ap) == 0 && len(bp) == 0:
		return false, true
	case len(ap) == 0:
		return false, true // a 无预发布段 → a 更大
	case len(bp) == 0:
		return true, true // b 无预发布段 → a 更小
	}
	for i := 0; i < len(ap) && i < len(bp); i++ {
		if ap[i] == bp[i] {
			continue
		}
		an, aerr := strconv.Atoi(ap[i])
		bn, berr := strconv.Atoi(bp[i])
		switch {
		case aerr == nil && berr == nil:
			return an < bn, true
		case aerr == nil:
			return true, true // 数值段 < 非数值段
		case berr == nil:
			return false, true
		default:
			return ap[i] < bp[i], true
		}
	}
	return len(ap) < len(bp), true
}

// compareVersions 单侧三路比较：-1 实际 < 基线，0 相等，1 实际 > 基线；非法返回 (0, false)。
func compareVersions(installed, baseline string) (int, bool) {
	if installed == baseline {
		return 0, true
	}
	less, ok := semverLess(installed, baseline)
	if !ok {
		return 0, false
	}
	if less {
		return -1, true
	}
	greater, ok := semverLess(baseline, installed)
	if !ok {
		return 0, false
	}
	if greater {
		return 1, true
	}
	return 0, true
}

// versionAdvice 升级建议话术：只有「非完全一致且非无法判定」才有，并说清升哪边。
func versionAdvice(status VersionStatus, base RepoBaselines, inst InstalledVersions) string {
	switch status {
	case StatusServerNewer:
		return fmt.Sprintf("本机 DSH %s / DS-Bot %s 均不低于已测基线（DSH %s / DS-Bot %s）：App 已测基线已过时，建议随新版发布更新四端基线常量并回归验证",
			inst.Dsh, inst.DsBot, base.Dsh, base.DsBot)
	case StatusServerOlder:
		return fmt.Sprintf("本机 DSH %s / DS-Bot %s 均不高于已测基线（DSH %s / DS-Bot %s）：建议升级服务端 DSH / DS-Bot 至基线版本",
			inst.Dsh, inst.DsBot, base.Dsh, base.DsBot)
	case StatusMixed:
		var parts []string
		if c, ok := compareVersions(inst.Dsh, base.Dsh); ok && c > 0 {
			parts = append(parts, fmt.Sprintf("DSH 本机 %s 偏新（基线 %s），App 已测基线已过时，建议更新基线并回归验证", inst.Dsh, base.Dsh))
		} else if ok && c < 0 {
			parts = append(parts, fmt.Sprintf("DSH 本机 %s 偏旧（基线 %s），建议升级服务端 DSH", inst.Dsh, base.Dsh))
		}
		if c, ok := compareVersions(inst.DsBot, base.DsBot); ok && c > 0 {
			parts = append(parts, fmt.Sprintf("DS-Bot 本机 %s 偏新（基线 %s），App 已测基线已过时，建议更新基线并回归验证", inst.DsBot, base.DsBot))
		} else if ok && c < 0 {
			parts = append(parts, fmt.Sprintf("DS-Bot 本机 %s 偏旧（基线 %s），建议升级服务端 DS-Bot", inst.DsBot, base.DsBot))
		}
		return "两侧偏离方向不一致——" + strings.Join(parts, "；")
	}
	return ""
}

// classifyVersions 五态互斥完备比对。
func classifyVersions(base RepoBaselines, inst InstalledVersions) VersionStatus {
	if inst.Dsh == "" || inst.DsBot == "" {
		return StatusUndetermined
	}
	cDsh, okD := compareVersions(inst.Dsh, base.Dsh)
	cBot, okB := compareVersions(inst.DsBot, base.DsBot)
	if !okD || !okB {
		return StatusUndetermined
	}
	if cDsh == 0 && cBot == 0 {
		return StatusMatch
	}
	if cDsh >= 0 && cBot >= 0 {
		return StatusServerNewer
	}
	if cDsh <= 0 && cBot <= 0 {
		return StatusServerOlder
	}
	return StatusMixed
}

// buildVersionCheck 组装一轮的版本检查结果。readRepoBaselines 报错不返回 error，
// 而是落成 StatusUndetermined + Error（baseline-error-non-blocking）。
func buildVersionCheck(repo string, r versionReaders) VersionCheck {
	base, err := readRepoBaselines(repo)
	if err != nil {
		return VersionCheck{Status: StatusUndetermined, Error: err.Error()}
	}
	inst := InstalledVersions{DsBot: installedDSBotVersion(r), Dsh: installedDSHVersion(r)}
	status := classifyVersions(base, inst)
	vc := VersionCheck{
		Status:         status,
		BaselineDsBot:  base.DsBot,
		BaselineDsh:    base.Dsh,
		InstalledDsBot: inst.DsBot,
		InstalledDsh:   inst.Dsh,
	}
	if status == StatusUndetermined {
		if inst.Dsh == "" || inst.DsBot == "" {
			missing := []string{}
			if inst.Dsh == "" {
				missing = append(missing, "DSH")
			}
			if inst.DsBot == "" {
				missing = append(missing, "DS-Bot")
			}
			vc.Error = "本机实际版本取不到（" + strings.Join(missing, "、") + "）"
		} else {
			vc.Error = "版本串不是合法语义化版本，无法比较"
		}
		return vc
	}
	vc.Advice = versionAdvice(status, base, inst)
	return vc
}

// renderVersionMD 版本检查在 report.md 的一节。
func renderVersionMD(vc *VersionCheck) string {
	if vc == nil {
		return ""
	}
	var b strings.Builder
	b.WriteString("## 版本匹配检查\n\n")
	fmt.Fprintf(&b, "- 结论：%s\n", vc.Status)
	if vc.BaselineDsBot != "" || vc.BaselineDsh != "" {
		fmt.Fprintf(&b, "- 已测基线：DS-Bot %s / DSH %s\n", vc.BaselineDsBot, vc.BaselineDsh)
	}
	if vc.InstalledDsBot != "" || vc.InstalledDsh != "" {
		fmt.Fprintf(&b, "- 本机实际：DS-Bot %s / DSH %s\n", vc.InstalledDsBot, vc.InstalledDsh)
	}
	if vc.Advice != "" {
		fmt.Fprintf(&b, "- 处置建议：%s\n", vc.Advice)
	}
	if vc.Error != "" {
		fmt.Fprintf(&b, "- 原因：%s\n", vc.Error)
	}
	b.WriteString("\n")
	return b.String()
}

// renderVersionSummary 版本检查在 summary-group.md 的一行。
func renderVersionSummary(vc *VersionCheck) string {
	if vc == nil {
		return ""
	}
	line := fmt.Sprintf("版本匹配：%s", vc.Status)
	if vc.Advice != "" {
		line += "（" + firstLine(vc.Advice) + "）"
	}
	if vc.Error != "" {
		line += "（" + vc.Error + "）"
	}
	return line
}

// renderVersionCardSection 版本检查的飞书卡片 section（items 逐条过 RedactText）。
func renderVersionCardSection(vc *VersionCheck) *cardSection {
	if vc == nil {
		return nil
	}
	items := []string{RedactText(fmt.Sprintf("结论：%s", vc.Status))}
	if vc.BaselineDsBot != "" || vc.BaselineDsh != "" {
		items = append(items, RedactText(fmt.Sprintf("已测基线：DS-Bot %s / DSH %s", vc.BaselineDsBot, vc.BaselineDsh)))
	}
	if vc.InstalledDsBot != "" || vc.InstalledDsh != "" {
		items = append(items, RedactText(fmt.Sprintf("本机实际：DS-Bot %s / DSH %s", vc.InstalledDsBot, vc.InstalledDsh)))
	}
	if vc.Advice != "" {
		items = append(items, RedactText("处置建议："+vc.Advice))
	}
	if vc.Error != "" {
		items = append(items, RedactText("原因："+vc.Error))
	}
	return &cardSection{Type: "list", Heading: "版本匹配检查", Items: items}
}
