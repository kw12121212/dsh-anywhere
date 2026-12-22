package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

const (
	relayCAValidity   = 10 * 365 * 24 * time.Hour
	relayLeafValidity = 730 * 24 * time.Hour
)

type keyPair struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

func issue(tmpl *x509.Certificate, parent *keyPair, validity time.Duration) (keyPair, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return keyPair{}, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return keyPair{}, err
	}
	tmpl.SerialNumber = serial
	tmpl.NotBefore = time.Now().Add(-5 * time.Minute)
	tmpl.NotAfter = tmpl.NotBefore.Add(validity)
	tmpl.BasicConstraintsValid = true
	signer, signKey := tmpl, key
	if parent != nil {
		signer, signKey = parent.cert, parent.key
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, signer, &key.PublicKey, signKey)
	if err != nil {
		return keyPair{}, err
	}
	cert, err := x509.ParseCertificate(der)
	return keyPair{cert, key}, err
}

func newCA(cn string) (keyPair, error) {
	return issue(&x509.Certificate{
		Subject: pkix.Name{CommonName: cn}, IsCA: true, MaxPathLenZero: true,
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
	}, nil, relayCAValidity)
}

func newLeaf(ca keyPair, cn string, usage x509.ExtKeyUsage, ips []net.IP, dns []string, validity time.Duration) (keyPair, error) {
	return issue(&x509.Certificate{
		Subject: pkix.Name{CommonName: cn}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{usage}, IPAddresses: ips, DNSNames: dns,
	}, &ca, validity)
}

// save 先写临时文件再改名；私钥只有本人可读。
func (p keyPair) save(certPath, keyPath string) error {
	der, err := x509.MarshalPKCS8PrivateKey(p.key)
	if err != nil {
		return err
	}
	write := func(path, typ string, der []byte, mode os.FileMode) error {
		tmp := path + ".tmp"
		if err := os.WriteFile(tmp, pem.EncodeToMemory(&pem.Block{Type: typ, Bytes: der}), mode); err != nil {
			return err
		}
		return os.Rename(tmp, path)
	}
	if err := write(keyPath, "PRIVATE KEY", der, 0o600); err != nil {
		return err
	}
	return write(certPath, "CERTIFICATE", p.cert.Raw, 0o644)
}

func loadCA(certPath, keyPath string) (keyPair, error) {
	bad := fmt.Errorf("%s 或对应私钥无法解析", certPath)
	cb, err := os.ReadFile(certPath)
	if err != nil {
		return keyPair{}, err
	}
	kb, err := os.ReadFile(keyPath)
	if err != nil {
		return keyPair{}, err
	}
	c, _ := pem.Decode(cb)
	k, _ := pem.Decode(kb)
	if c == nil || k == nil {
		return keyPair{}, bad
	}
	cert, err := x509.ParseCertificate(c.Bytes)
	if err != nil {
		return keyPair{}, bad
	}
	key, err := x509.ParsePKCS8PrivateKey(k.Bytes)
	if err != nil {
		return keyPair{}, bad
	}
	ec, ok := key.(*ecdsa.PrivateKey)
	if !ok {
		return keyPair{}, bad
	}
	if pub, ok := cert.PublicKey.(*ecdsa.PublicKey); !ok || !pub.Equal(&ec.PublicKey) {
		return keyPair{}, fmt.Errorf("%s 与私钥不是一对", certPath)
	}
	return keyPair{cert, ec}, nil
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return !errors.Is(err, fs.ErrNotExist)
}

// makePKI 生成中转 CA 与两张叶证书。已有 CA 就沿用；已有叶证书只有 renew 时才重签。
func makePKI(dir string, serverIP net.IP, agentID string, renew bool) error {
	p := func(name string) string { return filepath.Join(dir, name) }
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil { // 目录可能早已存在且权限更宽
		return err
	}
	if !renew {
		for _, f := range []string{"relay-ca.pem", "relay-ca-key.pem", "server.pem", "server-key.pem", "agent.pem", "agent-key.pem"} {
			if exists(p(f)) {
				return fmt.Errorf("%s 已存在，未做任何改动；只续期叶证书请加 --renew", p(f))
			}
		}
		ca, err := newCA("dsh-relay CA")
		if err != nil {
			return err
		}
		if err := ca.save(p("relay-ca.pem"), p("relay-ca-key.pem")); err != nil {
			return err
		}
	}
	ca, err := loadCA(p("relay-ca.pem"), p("relay-ca-key.pem"))
	if err != nil {
		return err
	}
	srv, err := newLeaf(ca, "dsh-relay-server", x509.ExtKeyUsageServerAuth, []net.IP{serverIP}, nil, relayLeafValidity)
	if err != nil {
		return err
	}
	if err := srv.save(p("server.pem"), p("server-key.pem")); err != nil {
		return err
	}
	ag, err := newLeaf(ca, agentID, x509.ExtKeyUsageClientAuth, nil, nil, relayLeafValidity)
	if err != nil {
		return err
	}
	return ag.save(p("agent.pem"), p("agent-key.pem"))
}
