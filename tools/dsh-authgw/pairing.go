package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// 远程登记的配对码：手机预检通过后自己生成并只显示在屏幕上，终端录入。
// 双方只交换绑定注册码的承诺；明文码不进网关，码与承诺都不写日志、不落盘。
const pairAttempts = 3 // 一个窗口里最多错几次

var (
	pairCodePattern   = regexp.MustCompile(`^[0-9]{6}$`)
	pairCommitPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

	errPairFailed = fmt.Errorf("配对码连续 %d 次不正确，本次登记已作废", pairAttempts)
	errNoPairCode = errors.New("没有输入配对码，已取消")
)

// pairCommit 与 Android core 用同一份 testdata/enroll-pair-vectors.json 核对。
func pairCommit(token, code string) string {
	sum := sha256.Sum256([]byte("dsh-enroll-pair-v1\x00" + token + "\x00" + code))
	return hex.EncodeToString(sum[:])
}

// readPairCode 读到恰好 6 位数字为止；格式不对只在本地重新提示，不算一次尝试。输入从不写回输出。
func readPairCode(in *bufio.Reader, out io.Writer, attempt int) (string, error) {
	if attempt > 1 {
		fmt.Fprintln(out, "配对码不正确，请确认是手机上正在显示的那一个。")
	}
	for {
		fmt.Fprintf(out, "请输入老板私聊发来的手机屏幕配对码（第 %d/%d 次）：", attempt, pairAttempts)
		line, err := in.ReadString('\n')
		fmt.Fprintln(out)
		if code := strings.TrimSpace(line); pairCodePattern.MatchString(code) {
			return code, nil
		}
		if err != nil {
			return "", errNoPairCode
		}
		fmt.Fprintln(out, "配对码是 6 位数字，请重新输入（不计次数）。")
	}
}
