package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// requestEnrollment 在本机生成私钥，提交公钥与证明，等待家里终端确认。
// addr 为注册口地址；证书按 serverName（规范主机名）校验，而不是按 IP。
func requestEnrollment(ctx context.Context, addr, serverName, token string, roots *x509.CertPool, show func(fingerprint string)) (*ecdsa.PrivateKey, *enrollResponse, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	spki, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return nil, nil, err
	}
	proof, err := ecdsa.SignASN1(rand.Reader, key, proofMessage(token, spki))
	if err != nil {
		return nil, nil, err
	}
	show(fingerprint(spki)) // 供人与家里终端显示的指纹核对
	body, _ := json.Marshal(enrollRequest{token, base64.StdEncoding.EncodeToString(spki), base64.StdEncoding.EncodeToString(proof)})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+serverName+"/enroll", bytes.NewReader(body))
	if err != nil {
		return nil, nil, errors.New("注册地址不正确")
	}
	tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, ServerName: serverName, MinVersion: tls.VersionTLS12},
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "tcp4", addr)
		}}
	defer tr.CloseIdleConnections()
	resp, err := tr.RoundTrip(req)
	if err != nil {
		var ce *tls.CertificateVerificationError
		if errors.As(err, &ce) {
			return nil, nil, errors.New("对方不是家里主机：证书校验失败")
		}
		return nil, nil, errors.New("连不上家里电脑，请确认在家里局域网且登记命令仍在运行")
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	var ok struct {
		enrollResponse
		Error string `json:"error"`
	}
	if json.Unmarshal(raw, &ok) != nil || resp.StatusCode != http.StatusOK || !ok.OK {
		if ok.Error == "" {
			ok.Error = "家里电脑返回了无法识别的内容"
		}
		return nil, nil, errors.New(ok.Error)
	}
	if err := checkIssued(&key.PublicKey, ok.CertChain); err != nil {
		return nil, nil, err
	}
	return key, &ok.enrollResponse, nil
}

// checkIssued 确认返回的是「设备证书 + 签发它的 CA」，且设备证书用的是本机公钥。
func checkIssued(pub *ecdsa.PublicKey, chain []string) error {
	bad := errors.New("家里电脑返回的证书与本机密钥不符")
	if len(chain) != 2 {
		return bad
	}
	var certs [2]*x509.Certificate
	for i, p := range chain {
		block, _ := pem.Decode([]byte(p))
		if block == nil {
			return bad
		}
		c, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return bad
		}
		certs[i] = c
	}
	if !pub.Equal(certs[0].PublicKey) || (&deviceCA{cert: certs[1]}).verify(certs[0]) != nil {
		return bad
	}
	return nil
}

// enrollToFiles 供电脑命令行使用：写出 device.pem 与 device-key.pem。目录里已有任一文件时拒绝。
func enrollToFiles(ctx context.Context, code, caFile, outDir string, show func(string)) (string, error) {
	lan, origin, token, err := parseCode(code)
	if err != nil {
		return "", err
	}
	if token == "" {
		return "", errors.New("这一行只有地址，没有注册码；请粘贴登记命令打印的完整内容")
	}
	if strings.Contains(code, ";enrollhost=") {
		return "", errors.New("这是给手机用的远程登记码；电脑只能在家里局域网登记")
	}
	roots, err := loadPool(caFile)
	if err != nil {
		return "", err
	}
	certPath, keyPath := filepath.Join(outDir, "device.pem"), filepath.Join(outDir, "device-key.pem")
	for _, p := range []string{certPath, keyPath} {
		if _, err := os.Lstat(p); err == nil {
			return "", fmt.Errorf("%s 已存在，未做任何改动", p)
		}
	}
	if err := os.MkdirAll(outDir, 0o700); err != nil {
		return "", err
	}
	key, resp, err := requestEnrollment(ctx, net.JoinHostPort(lan, enrollPort), origin, token, roots, show)
	if err != nil {
		return "", err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}
	if err := writeFileAtomic(keyPath, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		return "", err
	}
	if err := writeFileAtomic(certPath, []byte(strings.Join(resp.CertChain, "")), 0o644); err != nil {
		os.Remove(keyPath) // 不留下没有证书的私钥
		return "", err
	}
	return resp.DeviceID, nil
}
