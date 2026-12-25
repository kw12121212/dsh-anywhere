package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 控制 socket 上每行一个 JSON。请求一行，随后是若干事件，以 done 或 error 结束。
type controlRequest struct {
	Op    string `json:"op"`
	ID    string `json:"id,omitempty"`
	Label string `json:"label,omitempty"`
	SSH   bool   `json:"ssh,omitempty"`
	// 远程一次性登记
	Remote bool `json:"remote,omitempty"`
}

type controlEvent struct {
	Event       string       `json:"event"`
	Message     string       `json:"message,omitempty"`
	Code        string       `json:"code,omitempty"`
	Fingerprint string       `json:"fingerprint,omitempty"`
	Source      string       `json:"source,omitempty"`
	Attempt     int          `json:"attempt,omitempty"` // 第几次录入配对码
	Devices     []deviceInfo `json:"devices,omitempty"`
}

type controlServer struct {
	st *store
	g  *gateway // 离线改文件时为 nil
	en *enroller
}

func (c *controlServer) listen(dir string) (net.Listener, error) {
	path := filepath.Join(dir, socketFile)
	if conn, err := net.Dial("unix", path); err == nil {
		conn.Close()
		return nil, errors.New("已有一个网关进程在运行")
	}
	_ = os.Remove(path) // 上次异常退出留下的残留
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil { // 目录本身已是 0700
		ln.Close()
		return nil, err
	}
	return ln, nil
}

func (c *controlServer) serve(ctx context.Context, ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			ctx, cancel := context.WithCancel(ctx)
			defer cancel()
			r := bufio.NewReader(io.LimitReader(conn, 64<<10))
			line, err := r.ReadBytes('\n')
			var req controlRequest
			if err != nil || json.Unmarshal(line, &req) != nil {
				return
			}
			enc := json.NewEncoder(conn)
			answers := make(chan string)
			go func() { // 命令退出时连接断开，随即取消正在进行的登记
				defer cancel()
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					select {
					case answers <- strings.TrimSpace(line):
					case <-ctx.Done():
						return
					}
				}
			}()
			c.handle(ctx, req, func(e controlEvent) error { return enc.Encode(e) }, answers)
		}()
	}
}

func (c *controlServer) handle(ctx context.Context, req controlRequest, emit func(controlEvent) error, answers <-chan string) {
	msg, devices, err := c.do(ctx, req, emit, answers)
	if err != nil {
		_ = emit(controlEvent{Event: "error", Message: err.Error()})
		return
	}
	_ = emit(controlEvent{Event: "done", Message: msg, Devices: devices})
}

func (c *controlServer) do(ctx context.Context, req controlRequest, emit func(controlEvent) error, answers <-chan string) (string, []deviceInfo, error) {
	switch req.Op {
	case "list":
		return "", c.st.list(), nil
	case "revoke":
		err, n := c.st.revoke(req.ID), 0
		if errors.Is(err, errNoDevice) {
			return "", nil, err
		}
		if c.g != nil { // 写盘失败也先断开
			n = c.g.disconnect(req.ID, "")
			c.g.log.Info("device_revoked", "device_id", req.ID, "disconnected", n, "saved", err == nil)
		}
		if err != nil {
			return "", nil, fmt.Errorf("吊销没有完整保存，请排除原因后重试：%w", err)
		}
		return fmt.Sprintf("已吊销 %s，断开 %d 条连接，会话已注销", req.ID, n), nil, nil
	case "sessions-revoke":
		n, err := c.st.dropSessions(req.ID)
		if c.g != nil {
			c.g.disconnect(req.ID, "")
			c.g.log.Info("sessions_revoked", "device_id", req.ID, "count", n, "saved", err == nil)
		}
		if err != nil {
			return "", nil, err
		}
		return fmt.Sprintf("已注销 %d 个会话", n), nil, nil
	case "totp":
		label, secret, err := c.st.totpSecret(req.ID)
		if err != nil {
			return "", nil, err
		}
		return "", nil, emit(controlEvent{Event: "totp", Code: totpURI(label, secret)})
	case "enroll":
		if c.en == nil {
			return "", nil, errors.New("网关没有在运行，无法登记设备")
		}
		if req.Remote && req.SSH {
			return "", nil, errRemoteSSH
		}
		label, err := checkLabel(req.Label)
		if err != nil {
			return "", nil, err
		}
		// ask 发出一个需要终端作答的事件并等待；ok 为假表示没有等到
		ask := func(ctx context.Context, e controlEvent) (answer string, ok bool) {
			if emit(e) != nil {
				return "", false
			}
			select {
			case a := <-answers:
				return a, true
			case <-ctx.Done():
				return "", false
			}
		}
		id, err := c.en.run(ctx, enrollOptions{label: label, ssh: req.SSH, remote: req.Remote,
			ready: func(code string) error { return emit(controlEvent{Event: "ready", Code: code}) },
			confirm: func(ctx context.Context, fp, src string) bool {
				a, ok := ask(ctx, controlEvent{Event: "confirm", Fingerprint: fp, Source: src})
				return ok && (a == "y" || a == "Y")
			},
			pair: func(ctx context.Context, attempt int) (string, bool) {
				return ask(ctx, controlEvent{Event: "pair", Attempt: attempt})
			}})
		if err != nil {
			return "", nil, err
		}
		return "登记完成，设备 ID：" + id, nil, nil
	}
	return "", nil, errors.New("未知操作")
}

// settleTimeout 是命令中断后等网关报告实际结果的最长时间；网关自己收尾最多约 5 秒。
const settleTimeout = 10 * time.Second

// controlCall 向运行中的网关发请求；网关没有运行时直接操作状态文件（登记除外）。
// ctx 取消时只是不再作答，仍等网关说明结果：确认之后可能已经在签发。
func controlCall(ctx context.Context, dir string, req controlRequest, on func(controlEvent) (answer string)) error {
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", filepath.Join(dir, socketFile))
	if err != nil {
		st, err := openStore(dir, nowFunc)
		if err != nil {
			return err
		}
		var failed error
		(&controlServer{st: st}).handle(ctx, req, func(e controlEvent) error {
			if e.Event == "error" {
				failed = errors.New(e.Message)
			} else {
				on(e)
			}
			return nil
		}, nil)
		return failed
	}
	defer conn.Close()
	defer context.AfterFunc(ctx, func() {
		_ = conn.SetReadDeadline(time.Now().Add(settleTimeout))
		_ = conn.(*net.UnixConn).CloseWrite() // 网关读到结尾就取消登记
	})()
	if err := json.NewEncoder(conn).Encode(req); err != nil {
		return errors.New("与网关通信失败")
	}
	dec := json.NewDecoder(conn)
	for { // 等人作答时继续收消息，这样窗口超时、对方断开或命令中断都能立即结束
		var e controlEvent
		if err := dec.Decode(&e); err != nil {
			if req.Op == "enroll" {
				return errors.New("网关没有说明结果就断开了，设备可能已经登记，请用 dsh-authgw device list 核对")
			}
			return errors.New("网关提前断开了连接")
		}
		if e.Event == "error" {
			return errors.New(e.Message)
		}
		if e.Event == "confirm" || e.Event == "pair" {
			go func() {
				if a := on(e); a != "" {
					fmt.Fprintln(conn, a)
				}
			}()
			continue
		}
		on(e)
		if e.Event == "done" {
			return nil
		}
	}
}
