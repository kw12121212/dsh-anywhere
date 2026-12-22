package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"time"
)

var errRefused = errors.New("家里拒绝了连接：设备证书未获准，或家里主机不在线")

// connect 建立到公网 SSH 数据口的连接，出示设备证书，再把标准输入输出接到家里 sshd。
func connect(ctx context.Context, addr string, conf *tls.Config, in io.Reader, out io.Writer) error {
	raw, err := (&net.Dialer{Timeout: agentDialTimeout}).DialContext(ctx, "tcp4", addr)
	if err != nil {
		return errors.New("连不上公网中转")
	}
	defer raw.Close()
	defer context.AfterFunc(ctx, func() { raw.Close() })()
	_ = raw.SetDeadline(time.Now().Add(handshakeTimeout * 2))
	conn := tls.Client(raw, conf)
	if err := conn.HandshakeContext(ctx); err != nil {
		var ce *tls.CertificateVerificationError
		if errors.As(err, &ce) {
			return errors.New("对方不是家里主机：证书校验失败")
		}
		return errRefused
	}
	_ = raw.SetDeadline(time.Time{})
	go func() {
		if _, err := io.Copy(conn, in); err == nil {
			_ = conn.CloseWrite()
		}
	}()
	// 以家里一侧结束为准；标准输入可能一直阻塞，不等它。
	n, err := io.Copy(out, conn)
	if n == 0 {
		return errRefused // TLS 1.3 下证书被拒要到首次读才显现；sshd 总会先发横幅
	}
	if err != nil {
		return errors.New("连接中断")
	}
	return nil
}
