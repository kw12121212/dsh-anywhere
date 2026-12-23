package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"reflect"
	"strings"
	"time"
)

// runCommand 运行外部命令并返回标准输出，测试里换成假的。只有本文件使用它。
var runCommand = func(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).Output()
}

const (
	commandTimeout = 20 * time.Second
	unmapHint      = "sudo -n tailscale serve --tcp=" + remoteEnrollPort + " off"
)

// tailnetMapping 是登记命令存续期间唯一的一条临时映射（access-gateway-security/live-changes-only-in-rendered-steps 的例外）：
// tailnet 上的 13083 → 本机 13083，带 PROXY v2。其他映射只读取核对，从不改动。
type tailnetMapping struct {
	baseline []byte
	tried    bool // 已经执行过新增命令，不论成败都要核对并撤销
}

// tailscale 不随登记命令取消：中断之后仍要能撤销。
func tailscale(sudo bool, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), commandTimeout)
	defer cancel()
	if sudo {
		return runCommand(ctx, "sudo", append([]string{"-n", "tailscale"}, args...)...)
	}
	return runCommand(ctx, "tailscale", args...)
}

func serveStatus() ([]byte, map[string]any, error) {
	raw, err := tailscale(false, "serve", "status", "--json")
	var m map[string]any
	if err != nil || json.Unmarshal(raw, &m) != nil {
		return nil, nil, errors.New("读不到 tailscale serve 的状态")
	}
	return raw, m, nil
}

// usesPort 查找任何一层里指向登记端口的映射，包括前台会话与服务。
func usesPort(v any) bool {
	switch v := v.(type) {
	case map[string]any:
		for k, sub := range v {
			if k == remoteEnrollPort || strings.HasSuffix(k, ":"+remoteEnrollPort) || usesPort(sub) {
				return true
			}
		}
	case []any:
		for _, sub := range v {
			if usesPort(sub) {
				return true
			}
		}
	}
	return false
}

// withoutOurs 去掉本命令新增的那一条；内容不是预期写法时 ok 为假。
func withoutOurs(m map[string]any) (rest map[string]any, ok bool) {
	tcp, _ := m["TCP"].(map[string]any)
	want := map[string]any{"TCPForward": remoteEnrollListen, "ProxyProtocol": float64(2)}
	if !reflect.DeepEqual(tcp[remoteEnrollPort], any(want)) {
		return nil, false
	}
	delete(tcp, remoteEnrollPort)
	if len(tcp) == 0 {
		delete(m, "TCP")
	}
	return m, !usesPort(m)
}

func (t *tailnetMapping) sameAsBaseline(m map[string]any) bool {
	var base map[string]any
	_ = json.Unmarshal(t.baseline, &base)
	return len(m) == 0 && len(base) == 0 || reflect.DeepEqual(m, base)
}

func digest(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// check 记下执行前的状态；端口已被占用时拒绝，不改动任何映射。
func (t *tailnetMapping) check() error {
	raw, m, err := serveStatus()
	if err != nil {
		return err
	}
	if usesPort(m) {
		return fmt.Errorf("tailnet 上的 %s 已有映射，未做任何改动；确认是上次残留后先手工撤销：%s", remoteEnrollPort, unmapHint)
	}
	t.baseline = raw
	return nil
}

// add 新增映射，并确认其他映射没有变化。
func (t *tailnetMapping) add() error {
	t.tried = true
	if _, err := tailscale(true, "serve", "--bg", "--tcp="+remoteEnrollPort, "--proxy-protocol=2", "tcp://"+remoteEnrollListen); err != nil {
		return errors.New("新增 tailnet 映射失败")
	}
	_, m, err := serveStatus()
	if err != nil {
		return err
	}
	if rest, ok := withoutOurs(m); !ok || !t.sameAsBaseline(rest) {
		return errors.New("新增映射后的 tailnet 状态与预期不符")
	}
	return nil
}

// remove 撤销映射并核对回到执行前。只撤销本命令新增的那一条，写法不同的映射不碰。
func (t *tailnetMapping) remove(out io.Writer) error {
	if !t.tried {
		return nil
	}
	for i := range 3 {
		if i > 0 {
			time.Sleep(retryPause)
		}
		raw, m, err := serveStatus()
		if err == nil && !usesPort(m) {
			if !t.sameAsBaseline(m) {
				return fmt.Errorf("%s 映射已撤销，但其他映射与执行前不同，请人工核对 tailscale serve status --json", remoteEnrollPort)
			}
			fmt.Fprintf(out, "%s 映射已撤销，其他映射与执行前一致（执行前 SHA-256 %s，现在 %s）\n", remoteEnrollPort, digest(t.baseline), digest(raw))
			return nil
		}
		if err == nil {
			if _, ours := withoutOurs(m); !ours {
				return fmt.Errorf("%s 上出现了不是本命令新增的映射，没有动它，请人工核对", remoteEnrollPort)
			}
		}
		_, _ = tailscale(true, "serve", "--tcp="+remoteEnrollPort, "off")
	}
	// 最后一次撤销之后再看一眼
	if _, m, err := serveStatus(); err == nil && !usesPort(m) && t.sameAsBaseline(m) {
		fmt.Fprintf(out, "%s 映射已撤销，其他映射与执行前一致\n", remoteEnrollPort)
		return nil
	}
	return fmt.Errorf("%s 映射没有撤销干净，请立即手工执行：%s", remoteEnrollPort, unmapHint)
}

var retryPause = time.Second
