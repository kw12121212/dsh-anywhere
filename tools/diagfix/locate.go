package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Location 是一条定位证据：归一化帧映射到仓库内真实源文件且行号有效。
type Location struct {
	File     string `json:"file"`      // 仓库相对路径
	Line     int    `json:"line"`      // 代表事件堆栈的行号
	Frame    string `json:"frame"`     // 归一化帧（包.文件类#顶层函数）
	RawFrame string `json:"raw_frame"` // 原始帧行（审计用）
}

// locateFrames 源码定位前置校验（红线 3 可执行化的第一层）：
// 仅取括号内源文件名能在仓库源码匹配的应用帧（跳过 LazyDsl.kt 等外部内联帧），
// 支持 android/app 与 android/core 及非 Kt 类；行号须有效（≤ 文件总行数）。
// 全部帧定位不到 → 返回空切片（调用方记 not-attempted，不建分支）。
func locateFrames(repo, stack string) []Location {
	var out []Location
	for _, line := range strings.Split(stack, "\n") {
		norm := normalizeFrame(line)
		if norm == "" {
			continue
		}
		fileName, lineNo := parseParenFile(line)
		if fileName == "" {
			continue // 无括号信息的帧（Unknown Source 等）跳过
		}
		path := findRepoSource(repo, fileName)
		if path == "" {
			continue // LazyDsl.kt 等外部内联帧：仓库无此文件，跳过
		}
		// 行号必须为正且有效（≤ 文件总行数）：line==0（无行号括号）不是有效定位证据
		if lineNo <= 0 {
			continue
		}
		if n := countLines(filepath.Join(repo, path)); n > 0 && lineNo > n {
			continue // 行号越界：堆栈版本与仓库不一致，不作为定位证据
		}
		out = append(out, Location{File: path, Line: lineNo, Frame: norm, RawFrame: strings.TrimSpace(line)})
	}
	return out
}

// parseParenFile 从帧行括号内取 (File.kt:line)；无行号返回 line 0。
func parseParenFile(frameLine string) (string, int) {
	open := strings.Index(frameLine, "(")
	if open < 0 {
		return "", 0
	}
	inner := frameLine[open+1:]
	if close := strings.Index(inner, ")"); close >= 0 {
		inner = inner[:close]
	}
	lineNo := 0
	if c := strings.LastIndex(inner, ":"); c > 0 {
		if n, err := strconv.Atoi(inner[c+1:]); err == nil {
			lineNo = n
			inner = inner[:c]
		}
	}
	return inner, lineNo
}

var skipDirs = map[string]bool{
	".git": true, "node_modules": true, "build": true, "out": true,
	"dist": true, ".strict-spec-driven": true, ".gradle": true, ".idea": true,
}

// findRepoSource 在仓库源码树里按文件名找唯一匹配（跳过构建与依赖目录）。
// 多个同名文件时全部列出会噪声化，这里取第一个匹配并要求在 src/ 下。
func findRepoSource(repo, fileName string) string {
	found := ""
	filepath.WalkDir(repo, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if skipDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Name() == fileName && strings.Contains(filepath.ToSlash(path), "/src/") {
			rel, rerr := filepath.Rel(repo, path)
			if rerr == nil && (found == "" || rel < found) {
				found = rel
			}
		}
		return nil
	})
	return found
}

func countLines(path string) int {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	return strings.Count(string(b), "\n") + 1
}

// locateCluster 对簇跑定位：取代表 issue 最新事件堆栈。
// 定位失败返回空，簇记 not-attempted 加原因，不建分支。
func locateCluster(repo string, c *Cluster) []Location {
	ev := representativeEvent(c)
	if ev == nil {
		return nil
	}
	return locateFrames(repo, ev.StackTrace)
}

// locateClusterFn 是定位的注入点（diagfix-locate-precheck，同 versionCheckReaders 风格）：
// 生产为 locateCluster；可定位性预检、runRound 的正式定位与 generateReport 的定位三处
// 统一经它调用，保证同一簇一轮内只有一套判定。测试可替换它以制造确定性时序。
var locateClusterFn = locateCluster

// notAttemptedReason 生成定位失败的原因说明。
func notAttemptedReason(c *Cluster) string {
	return fmt.Sprintf("未尝试：簇 %s 的归一化应用帧无法映射到仓库内真实源文件（全部为外部内联帧或行号越界），定位失败不建分支", shortFingerprint(c.Fingerprint))
}

func shortFingerprint(fp string) string {
	if len(fp) > 48 {
		return fp[:48] + "…"
	}
	return fp
}
