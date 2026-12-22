package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
)

var (
	errNotAllowed = errors.New("证书不在允许列表")
	errALPN       = errors.New("协议不匹配")
)

func loadPool(path string) (*x509.CertPool, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(b) {
		return nil, fmt.Errorf("%s 中没有可用的证书", path)
	}
	return pool, nil
}

// serverSideTLS 是两处服务端（控制口、ssh 接入）共用的配置：TLS 1.3、强制客户端证书、
// 关闭会话票据，允许列表在 VerifyConnection 中判断（relay-security/tls-revocation-in-verify-connection）。
func serverSideTLS(certFile, keyFile string, clientCAs *x509.CertPool, alpn string, allow func(*x509.Certificate) error) *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		// 每次握手重读，证书续期后无需重启。
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			c, err := tls.LoadX509KeyPair(certFile, keyFile)
			return &c, err
		},
		ClientAuth:             tls.RequireAndVerifyClientCert,
		ClientCAs:              clientCAs,
		NextProtos:             []string{alpn},
		SessionTicketsDisabled: true,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if cs.NegotiatedProtocol != alpn {
				return errALPN
			}
			if len(cs.PeerCertificates) == 0 {
				return errNotAllowed
			}
			return allow(cs.PeerCertificates[0])
		},
	}
}

// clientSideTLS 供 agent 与 connect 使用：只信任给定 CA，并核对服务端名称。
func clientSideTLS(caFile, certFile, keyFile, serverName, alpn string) (*tls.Config, error) {
	pool, err := loadPool(caFile)
	if err != nil {
		return nil, err
	}
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, err
	}
	return &tls.Config{
		MinVersion:   tls.VersionTLS13,
		RootCAs:      pool,
		Certificates: []tls.Certificate{cert},
		ServerName:   serverName,
		NextProtos:   []string{alpn},
	}, nil
}

func allowNames(names []string) func(*x509.Certificate) error {
	return func(c *x509.Certificate) error {
		if !slices.Contains(names, c.Subject.CommonName) {
			return errNotAllowed
		}
		return nil
	}
}

func fingerprint(c *x509.Certificate) string {
	sum := sha256.Sum256(c.Raw)
	return hex.EncodeToString(sum[:])
}

// allowedByFile 每次都重读允许文件：每行一个证书 SHA-256（64 位十六进制），# 开头为注释。
// 文件缺失或任何一行不合法都整体拒绝。
func allowedByFile(path, fp string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return errNotAllowed
	}
	found := false
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		raw, err := hex.DecodeString(line)
		if err != nil || len(raw) != sha256.Size {
			return errNotAllowed
		}
		found = found || strings.EqualFold(line, fp)
	}
	if sc.Err() != nil || !found {
		return errNotAllowed
	}
	return nil
}
