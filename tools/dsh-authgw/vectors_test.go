package main

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

// TestSharedDeviceVectors 与手机、桌面端读同一份向量，保证两边算出同样的动态码与持有证明。
func TestSharedDeviceVectors(t *testing.T) {
	raw, err := os.ReadFile("../../testdata/device-auth-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		TOTP struct {
			Secret string `json:"secret_base32"`
			Codes  []struct {
				At   int64  `json:"unix_seconds"`
				Code string `json:"code"`
			} `json:"codes"`
		} `json:"totp"`
		Proof struct {
			Token  string `json:"token"`
			SPKI   string `json:"spki_base64"`
			Digest string `json:"message_sha256"`
			Finger string `json:"fingerprint_shown"`
		} `json:"enroll_proof"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	secret := []byte("12345678901234567890")
	if got := encodeSecret(secret); got != v.TOTP.Secret {
		t.Errorf("密钥编码 = %s", got)
	}
	if len(v.TOTP.Codes) < 6 {
		t.Fatalf("只读到 %d 个动态码样例", len(v.TOTP.Codes))
	}
	for _, c := range v.TOTP.Codes {
		if got := totpCode(secret, c.At/totpPeriod); got != c.Code {
			t.Errorf("%d 秒的动态码 = %s，应为 %s", c.At, got, c.Code)
		}
	}
	spki, err := base64.StdEncoding.DecodeString(v.Proof.SPKI)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := parseDeviceKey(spki); err != nil {
		t.Errorf("公钥样例不被网关接受：%v", err)
	}
	if got := hex.EncodeToString(proofMessage(v.Proof.Token, spki)); got != v.Proof.Digest {
		t.Errorf("持有证明摘要 = %s", got)
	}
	if got := shortFingerprint(fingerprint(spki)); got != v.Proof.Finger {
		t.Errorf("终端显示的指纹 = %s", got)
	}
}
