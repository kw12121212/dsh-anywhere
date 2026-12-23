package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"time"
)

const (
	day          = 24 * time.Hour
	leafValidity = 800 * day // 总跨度，含向前留的 5 分钟；苹果平台上限是 825 天
	renewBefore  = 90 * day
	backupYears  = 20
)

var serviceNames = []string{"gateway", "discovery", "ssh"}

type authority struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

func readPEM(path string) (*pem.Block, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	for block, rest := pem.Decode(b); block != nil; block, rest = pem.Decode(rest) {
		if block.Type != "EC PARAMETERS" { // openssl ecparam 会把参数段放在私钥前面
			return block, nil
		}
	}
	return nil, fmt.Errorf("%s 不是 PEM 文件", path)
}

func readCert(path string) (*x509.Certificate, error) {
	b, err := readPEM(path)
	if err != nil {
		return nil, err
	}
	if b.Type != "CERTIFICATE" {
		return nil, fmt.Errorf("%s 里不是证书", path)
	}
	return x509.ParseCertificate(b.Bytes)
}

func readKey(path string) (*ecdsa.PrivateKey, error) {
	b, err := readPEM(path)
	if err != nil {
		return nil, err
	}
	if k, err := x509.ParseECPrivateKey(b.Bytes); err == nil {
		return k, nil
	}
	if k, err := x509.ParsePKCS8PrivateKey(b.Bytes); err == nil {
		if ec, ok := k.(*ecdsa.PrivateKey); ok {
			return ec, nil
		}
	}
	return nil, fmt.Errorf("%s 不是可用的 ECDSA 私钥", path)
}

func loadAuthority(certPath, keyPath string, leafEnd time.Time) (*authority, error) {
	cert, err := readCert(certPath)
	if err != nil {
		return nil, fmt.Errorf("读取 CA 证书失败: %w", err)
	}
	key, err := readKey(keyPath)
	if err != nil {
		return nil, fmt.Errorf("读取 CA 私钥失败: %w", err)
	}
	switch pub, ok := cert.PublicKey.(*ecdsa.PublicKey); {
	case !cert.IsCA:
		return nil, errors.New("给出的证书不是 CA")
	case !ok || !pub.Equal(&key.PublicKey):
		return nil, errors.New("CA 证书与私钥不是一对")
	case cert.NotAfter.Before(leafEnd):
		return nil, fmt.Errorf("CA 在 %s 到期，不够签发 800 天的证书，请先更换 CA", cert.NotAfter.Format(time.DateOnly))
	}
	return &authority{cert, key}, nil
}

func serial() (*big.Int, error) { return rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127)) }

func (a *authority) issue(cn, host string, pub *ecdsa.PublicKey, now time.Time) ([]byte, error) {
	n, err := serial()
	if err != nil {
		return nil, err
	}
	start := now.Add(-5 * time.Minute)
	t := &x509.Certificate{SerialNumber: n, Subject: pkix.Name{CommonName: cn}, DNSNames: []string{host}, NotBefore: start, NotAfter: start.Add(leafValidity),
		BasicConstraintsValid: true, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	return x509.CreateCertificate(rand.Reader, t, a.cert, pub, a.key)
}

func encodeCert(der []byte) []byte {
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func encodeKey(k *ecdsa.PrivateKey) ([]byte, error) {
	der, err := x509.MarshalPKCS8PrivateKey(k)
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), err
}

func writeAtomic(path string, data []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// newDir 先在旁边的临时目录写好全部文件再改名，中途失败不留半套。目标已有内容时拒绝。
func newDir(dir string, fill func(tmp string) error) error {
	if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
		return fmt.Errorf("%s 不是空目录，不覆盖", dir)
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(dir), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := fill(tmp); err != nil {
		return err
	}
	if err := os.Remove(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.Rename(tmp, dir)
}

func issueCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	if !hostRe.MatchString(f["host"]) {
		return errUsage("--host 不是合法的主机名")
	}
	now := nowFunc()
	ca, err := loadAuthority(f["ca"], f["ca-key"], now.Add(leafValidity))
	if err != nil {
		return err
	}
	err = newDir(f["dir"], func(tmp string) error {
		for _, n := range serviceNames {
			key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
			if err != nil {
				return err
			}
			der, err := ca.issue("dsh-access "+n, f["host"], &key.PublicKey, now)
			if err != nil {
				return err
			}
			kb, err := encodeKey(key)
			if err != nil {
				return err
			}
			if err := errors.Join(writeAtomic(filepath.Join(tmp, n+"-key.pem"), kb, 0o600), writeAtomic(filepath.Join(tmp, n+".pem"), encodeCert(der), 0o644)); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		fmt.Fprintf(out, "已签发 %d 张证书到 %s\n", len(serviceNames), f["dir"])
	}
	return err
}

// readPair 确认证书与私钥成对。
func readPair(dir, name string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	c, err := readCert(filepath.Join(dir, name+".pem"))
	if err != nil {
		return nil, nil, err
	}
	k, err := readKey(filepath.Join(dir, name+"-key.pem"))
	if err != nil {
		return nil, nil, err
	}
	if pub, ok := c.PublicKey.(*ecdsa.PublicKey); !ok || !pub.Equal(&k.PublicKey) {
		return nil, nil, fmt.Errorf("%s 的证书与私钥不是一对", name)
	}
	if len(c.DNSNames) != 1 {
		return nil, nil, fmt.Errorf("%s 的证书不是本工具签发的", name)
	}
	return c, k, nil
}

func renewCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	now := nowFunc()
	ca, err := loadAuthority(f["ca"], f["ca-key"], now.Add(leafValidity))
	if err != nil {
		return err
	}
	var failed error
	for _, n := range serviceNames {
		c, k, err := readPair(f["dir"], n)
		if err == nil && c.NotAfter.Sub(now) >= renewBefore {
			fmt.Fprintf(out, "%s 有效到 %s，不用续期\n", n, c.NotAfter.Format(time.DateOnly))
			continue
		}
		var der []byte
		if err == nil {
			der, err = ca.issue(c.Subject.CommonName, c.DNSNames[0], &k.PublicKey, now)
		}
		if err == nil {
			err = writeAtomic(filepath.Join(f["dir"], n+".pem"), encodeCert(der), 0o644)
		}
		if err != nil { // 一张有问题不耽误其他证书
			failed = errors.Join(failed, err)
			continue
		}
		fmt.Fprintf(out, "%s 已续期\n", n)
	}
	return failed
}

// certProblem 核对配对、私钥权限、签发者、主机名和有效期。
func certProblem(dir, name string, ca *x509.Certificate, host string, now time.Time) (end time.Time, problem string) {
	c, _, err := readPair(dir, name)
	if err != nil {
		return end, "读不到或不配对"
	}
	if _, err := tls.LoadX509KeyPair(filepath.Join(dir, name+".pem"), filepath.Join(dir, name+"-key.pem")); err != nil {
		return end, "无法加载"
	}
	if st, err := os.Stat(filepath.Join(dir, name+"-key.pem")); err != nil || st.Mode().Perm()&0o077 != 0 {
		return c.NotAfter, "私钥对别人可读"
	}
	if now.After(c.NotAfter) {
		return c.NotAfter, "已过期"
	}
	if c.VerifyHostname(host) != nil {
		return c.NotAfter, "主机名不对"
	}
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	if _, err := c.Verify(x509.VerifyOptions{Roots: roots, CurrentTime: now}); err != nil {
		return c.NotAfter, "不是由指定的 LAN CA 签发，或该 CA 不可用"
	}
	if c.NotAfter.Sub(now) < renewBefore {
		return c.NotAfter, "该续期了，检查定时器"
	}
	return c.NotAfter, ""
}

func statusCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	ca, err := readCert(f["ca"])
	if err != nil {
		return err
	}
	bad := 0
	for _, n := range serviceNames {
		end, problem := certProblem(f["dir"], n, ca, f["host"], nowFunc())
		if problem == "" {
			fmt.Fprintf(out, "%s 正常，有效到 %s\n", n, end.Format(time.DateOnly))
			continue
		}
		bad++
		fmt.Fprintf(out, "%s %s\n", n, problem)
	}
	if bad > 0 {
		return fmt.Errorf("%d 张证书有问题", bad)
	}
	return nil
}

func backupCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	err := newDir(f["dir"], func(tmp string) error {
		key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return err
		}
		n, err := serial()
		if err != nil {
			return err
		}
		now := nowFunc()
		t := &x509.Certificate{SerialNumber: n, Subject: pkix.Name{CommonName: "dsh home backup CA"}, NotBefore: now.Add(-5 * time.Minute), NotAfter: now.AddDate(backupYears, 0, 0),
			IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign}
		der, err := x509.CreateCertificate(rand.Reader, t, t, &key.PublicKey, key)
		if err != nil {
			return err
		}
		kb, err := encodeKey(key)
		if err != nil {
			return err
		}
		return errors.Join(writeAtomic(filepath.Join(tmp, "backup-root-key.pem"), kb, 0o600), writeAtomic(filepath.Join(tmp, "backup-root.pem"), encodeCert(der), 0o644))
	})
	if err == nil {
		fmt.Fprintf(out, "备用根已生成在 %s。请把 backup-root-key.pem 转到离线介质，并从本机删除\n", f["dir"])
	}
	return err
}

func bundleCmd(f map[string]string, _ io.Reader, out io.Writer) error {
	var data []byte
	var certs []*x509.Certificate
	for _, p := range []string{f["root"], f["backup"]} {
		c, err := readCert(p)
		if err != nil {
			return err
		}
		if !c.IsCA || c.CheckSignatureFrom(c) != nil {
			return fmt.Errorf("%s 不是根证书", p)
		}
		if nowFunc().After(c.NotAfter) {
			return fmt.Errorf("%s 已过期", p)
		}
		certs = append(certs, c)
		data = append(data, encodeCert(c.Raw)...) // 只写重新编码的证书，不照抄文件内容
	}
	if certs[0].Equal(certs[1]) {
		return errors.New("在用的根与备用根是同一张")
	}
	if err := os.MkdirAll(filepath.Dir(f["out"]), 0o700); err != nil {
		return err
	}
	if err := writeAtomic(f["out"], data, 0o644); err != nil {
		return err
	}
	fmt.Fprintf(out, "已写出 %s，含 2 张公开根证书\n", f["out"])
	return nil
}
