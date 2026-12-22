package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"time"
)

const (
	deviceCAValidity = 10 * 365 * 24 * time.Hour
	deviceValidity   = 365 * 24 * time.Hour
	renewBefore      = 60 * 24 * time.Hour
)

type deviceCA struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

func randomSerial() *big.Int {
	n, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		panic(err)
	}
	return n
}

func newDeviceCA(now time.Time) (*deviceCA, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	t := &x509.Certificate{SerialNumber: randomSerial(), Subject: pkix.Name{CommonName: "dsh-device CA"},
		NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(deviceCAValidity),
		IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign}
	der, err := x509.CreateCertificate(rand.Reader, t, t, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	cert, err := x509.ParseCertificate(der)
	return &deviceCA{cert, key}, err
}

func (ca *deviceCA) save(certPath, keyPath string) error {
	der, err := x509.MarshalPKCS8PrivateKey(ca.key)
	if err != nil {
		return err
	}
	if err := writeFileAtomic(keyPath, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		return err
	}
	return writeFileAtomic(certPath, certPEM(ca.cert.Raw), 0o644)
}

func certPEM(der []byte) []byte {
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func loadDeviceCA(certPath, keyPath string) (*deviceCA, error) {
	cb, err := os.ReadFile(certPath)
	if err != nil {
		return nil, err
	}
	if err := requirePrivate(keyPath); err != nil {
		return nil, err
	}
	kb, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, err
	}
	bad := errors.New("设备 CA 证书或私钥无法解析")
	c, _ := pem.Decode(cb)
	k, _ := pem.Decode(kb)
	if c == nil || k == nil {
		return nil, bad
	}
	cert, err := x509.ParseCertificate(c.Bytes)
	if err != nil {
		return nil, bad
	}
	key, err := x509.ParsePKCS8PrivateKey(k.Bytes)
	if err != nil {
		return nil, bad
	}
	ec, ok := key.(*ecdsa.PrivateKey)
	if pub, okPub := cert.PublicKey.(*ecdsa.PublicKey); !ok || !okPub || !pub.Equal(&ec.PublicKey) {
		return nil, bad
	}
	return &deviceCA{cert, ec}, nil
}

// issue 为设备公钥签发一年期客户端证书。证书里只放随机设备 ID，不放设备名。
func (ca *deviceCA) issue(id string, pub *ecdsa.PublicKey, now time.Time) (*x509.Certificate, error) {
	t := &x509.Certificate{SerialNumber: randomSerial(), Subject: pkix.Name{CommonName: id},
		NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(deviceValidity), BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}
	der, err := x509.CreateCertificate(rand.Reader, t, ca.cert, pub, ca.key)
	if err != nil {
		return nil, err
	}
	return x509.ParseCertificate(der)
}

func (ca *deviceCA) pool() *x509.CertPool {
	p := x509.NewCertPool()
	p.AddCert(ca.cert)
	return p
}

// verify 检查签发者与用途，但不检查叶证书是否过期：过期由逐请求检查返回明确错误码。
func (ca *deviceCA) verify(leaf *x509.Certificate) error {
	_, err := leaf.Verify(x509.VerifyOptions{Roots: ca.pool(), CurrentTime: leaf.NotAfter.Add(-time.Second),
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}})
	return err
}

func fingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}

// parseDeviceKey 只接受 ECDSA P-256 公钥。
func parseDeviceKey(spki []byte) (*ecdsa.PublicKey, error) {
	k, err := x509.ParsePKIXPublicKey(spki)
	if err != nil {
		return nil, errors.New("公钥无法解析")
	}
	pub, ok := k.(*ecdsa.PublicKey)
	if !ok || pub.Curve != elliptic.P256() {
		return nil, fmt.Errorf("只接受 ECDSA P-256 公钥")
	}
	return pub, nil
}

// proofMessage 是注册证明的签名内容：绑定用途、注册码与公钥。
func proofMessage(token string, spki []byte) []byte {
	sum := sha256.Sum256(append([]byte("dsh-enroll-v1\x00"+token+"\x00"), spki...))
	return sum[:]
}
