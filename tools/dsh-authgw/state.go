package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	sessionIdle         = 7 * 24 * time.Hour
	sessionMax          = 30 * 24 * time.Hour
	touchInterval       = time.Hour
	maxSessionsPerDev   = 10
	stateFile           = "state.json"
	caCertFile          = "device-ca.pem"
	caKeyFile           = "device-ca-key.pem"
	socketFile          = "control.sock"
	exportDir           = "export"
	sshAllowFile        = "ssh-allow"
	devicesFile         = "devices.json"
	stateSchema         = 1
	statusActive        = "active"
	statusRevoked       = "revoked"
	deviceIDBytes       = 8
	maxLabelRunes       = 40
	devicesExportSchema = "dsh-devices/1"
)

var errNoDevice = errors.New("没有这个设备")

type deviceCert struct {
	SHA256   string    `json:"sha256"`
	NotAfter time.Time `json:"not_after"`
}

type upstreamLogin struct {
	Name     string    `json:"name"`
	Value    string    `json:"value"`
	IssuedAt time.Time `json:"issued_at"`
	Expires  time.Time `json:"expires"`
}

type device struct {
	ID         string         `json:"id"`
	Label      string         `json:"label"`
	SSH        bool           `json:"ssh"`
	Certs      []deviceCert   `json:"certs"` // 续期后最多两张，新证书首次使用时旧的作废
	TOTPSecret []byte         `json:"totp_secret,omitempty"`
	LastStep   int64          `json:"last_step"`
	Upstream   *upstreamLogin `json:"upstream,omitempty"`
	CreatedAt  time.Time      `json:"created_at"`
	LastSeenAt time.Time      `json:"last_seen_at"`
	RevokedAt  *time.Time     `json:"revoked_at,omitempty"`
}

type session struct {
	Hash      string    `json:"hash"`
	DeviceID  string    `json:"device_id"`
	CreatedAt time.Time `json:"created_at"`
	LastSeen  time.Time `json:"last_seen"`
}

func (s session) valid(now time.Time) bool {
	return now.Sub(s.LastSeen) < sessionIdle && now.Before(s.CreatedAt.Add(sessionMax))
}

type stateData struct {
	Schema   int       `json:"schema"`
	Devices  []*device `json:"devices"`
	Sessions []session `json:"sessions"`
}

// store 是全部持久状态的唯一读写入口。返回给调用方的都是副本。
type store struct {
	mu   sync.Mutex
	dir  string
	data stateData
	now  func() time.Time
}

func writeFileAtomic(path string, b []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if err := errors.Join(f.Chmod(mode), func() error { _, e := f.Write(b); return e }(), f.Sync(), f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// initState 建立状态目录、设备 CA 与空状态；已有任何一项就拒绝，避免覆盖。
func initState(dir string, now time.Time) error {
	for _, f := range []string{stateFile, caCertFile, caKeyFile} {
		if _, err := os.Lstat(filepath.Join(dir, f)); err == nil {
			return fmt.Errorf("%s 已存在，未做任何改动", filepath.Join(dir, f))
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	ca, err := newDeviceCA(now)
	if err != nil {
		return err
	}
	if err := ca.save(filepath.Join(dir, caCertFile), filepath.Join(dir, caKeyFile)); err != nil {
		return err
	}
	s := &store{dir: dir, data: stateData{Schema: stateSchema}, now: time.Now}
	return s.save()
}

func requirePrivate(path string) error {
	fi, err := os.Stat(path)
	if err != nil {
		return err
	}
	if tooOpen(fi.Mode()) {
		return fmt.Errorf("%s 的权限过宽，应只有本人可读写", path)
	}
	return nil
}

// openStore 读取状态。缺失、损坏、版本不符或权限过宽都直接报错，不当作空状态处理。
func openStore(dir string, now func() time.Time) (*store, error) {
	path := filepath.Join(dir, stateFile)
	if _, err := os.Stat(path); err != nil {
		return nil, fmt.Errorf("读不到状态文件，首次使用请先运行 dsh-authgw init：%w", err)
	}
	if err := errors.Join(requirePrivate(dir), requirePrivate(path)); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	s := &store{dir: dir, now: now}
	if err := json.Unmarshal(b, &s.data); err != nil || s.data.Schema != stateSchema {
		return nil, fmt.Errorf("%s 无法解析或版本不符", path)
	}
	return s, nil
}

func (s *store) save() error {
	b, err := json.MarshalIndent(s.data, "", " ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(s.dir, stateFile), b, 0o600)
}

type exportedDevice struct {
	SHA256   string    `json:"sha256"`
	DeviceID string    `json:"device_id"`
	Status   string    `json:"status"`
	NotAfter time.Time `json:"not_after"`
}

// export 原子写出给 dsh-relay agent 与发现服务使用的名单，不含设备名和任何密钥。
func (s *store) export() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.exportLocked()
}

func (s *store) exportLocked() error {
	dir := filepath.Join(s.dir, exportDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	var ssh strings.Builder
	ssh.WriteString("# 由 dsh-authgw 生成，请勿手改\n")
	list := []exportedDevice{}
	for _, d := range s.data.Devices {
		status := statusActive
		if d.RevokedAt != nil {
			status = statusRevoked
		}
		for _, c := range d.Certs {
			list = append(list, exportedDevice{c.SHA256, d.ID, status, c.NotAfter})
			if d.SSH && d.RevokedAt == nil {
				ssh.WriteString(c.SHA256 + "\n")
			}
		}
	}
	b, err := json.MarshalIndent(map[string]any{"schema": devicesExportSchema, "devices": list}, "", " ")
	if err != nil {
		return err
	}
	return errors.Join(
		writeFileAtomic(filepath.Join(dir, sshAllowFile), []byte(ssh.String()), 0o600),
		writeFileAtomic(filepath.Join(dir, devicesFile), b, 0o600))
}

// commitLocked 保存一次改动：先写状态，成功后再写名单。任一步失败就用 undo 撤回内存改动，
// 并把状态文件与名单重写成撤回后的内容（design: commit-or-restore）。
func (s *store) commitLocked(undo func()) error {
	err := s.save()
	if err == nil {
		err = s.exportLocked()
	}
	if err == nil {
		return nil
	}
	undo()
	return errors.Join(err, s.save(), s.exportLocked())
}

func (s *store) find(id string) *device {
	for _, d := range s.data.Devices {
		if d.ID == id {
			return d
		}
	}
	return nil
}

type deviceStatus int

const (
	deviceOK deviceStatus = iota
	deviceUnknown
	deviceRevoked
	deviceExpired
	deviceUnsaved // 证书切换没能存盘
)

func (st deviceStatus) code() string {
	return [...]string{"", "device_unknown", "device_revoked", "device_expired", "state_unavailable"}[st]
}

// lookup 按证书指纹判断设备状态；新证书首次使用时让旧证书作废。
func (s *store) lookup(fp string) (device, deviceStatus) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, d := range s.data.Devices {
		i := slices.IndexFunc(d.Certs, func(c deviceCert) bool { return c.SHA256 == fp })
		if i < 0 {
			continue
		}
		switch {
		case d.RevokedAt != nil:
			return *d, deviceRevoked
		case !now.Before(d.Certs[i].NotAfter):
			return *d, deviceExpired
		}
		if i > 0 {
			old := d.Certs
			d.Certs = slices.Clone(old[i:])
			if s.commitLocked(func() { d.Certs = old }) != nil {
				return *d, deviceUnsaved // 旧证书继续有效，下次请求重试
			}
		}
		return *d, deviceOK
	}
	return device{}, deviceUnknown
}

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func (s *store) addDevice(d device) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d.CreatedAt = s.now()
	s.data.Devices = append(s.data.Devices, &d)
	return s.commitLocked(func() { s.data.Devices = s.data.Devices[:len(s.data.Devices)-1] })
}

func (s *store) addCert(id string, c deviceCert) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.find(id)
	if d == nil || d.RevokedAt != nil {
		return errors.New("设备不可用")
	}
	// 只保留正在用的那张与最新签发的一张。
	old := d.Certs
	d.Certs = []deviceCert{old[0], c}
	return s.commitLocked(func() { d.Certs = old })
}

// revoke 吊销设备并删除它的动态码密钥、会话与上游登录。写失败时不撤回：内存里保持已吊销，由人重试到成功。
func (s *store) revoke(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.find(id)
	if d == nil {
		return errNoDevice
	}
	if d.RevokedAt == nil {
		now := s.now()
		d.RevokedAt = &now
	}
	d.TOTPSecret, d.Upstream = nil, nil
	s.dropSessionsLocked(id)
	return errors.Join(s.save(), s.exportLocked())
}

func (s *store) dropSessionsLocked(id string) (n int) {
	before := len(s.data.Sessions)
	s.data.Sessions = slices.DeleteFunc(s.data.Sessions, func(x session) bool { return id == "" || x.DeviceID == id })
	return before - len(s.data.Sessions)
}

// dropSessions 注销某台设备的全部会话；id 为空时注销所有设备。
func (s *store) dropSessions(id string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id != "" && s.find(id) == nil {
		return 0, errNoDevice
	}
	n := s.dropSessionsLocked(id)
	return n, s.save()
}

// login 校验动态码，成功时在同一把锁内推进时间步并建立会话，保证并发提交同一个码只成功一次。
func (s *store) login(id, code string) (token string, res totpResult, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	d := s.find(id)
	if d == nil || d.RevokedAt != nil || len(d.TOTPSecret) == 0 {
		return "", totpWrong, nil
	}
	res, step := checkTOTP(d.TOTPSecret, code, now, d.LastStep)
	if res != totpOK {
		return "", res, nil
	}
	d.LastStep, d.LastSeenAt = step, now
	raw := make([]byte, 32)
	rand.Read(raw)
	token = base64.RawURLEncoding.EncodeToString(raw)
	s.data.Sessions = slices.DeleteFunc(s.data.Sessions, func(x session) bool { return !x.valid(now) })
	own := 0
	for i := len(s.data.Sessions) - 1; i >= 0; i-- { // 从新到旧数，超出上限的旧会话淘汰
		if s.data.Sessions[i].DeviceID == id {
			if own++; own >= maxSessionsPerDev {
				s.data.Sessions = slices.Delete(s.data.Sessions, i, i+1)
			}
		}
	}
	s.data.Sessions = append(s.data.Sessions, session{Hash: sessionHash(token), DeviceID: id, CreatedAt: now, LastSeen: now})
	return token, totpOK, s.save()
}

func sessionHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// session 返回该设备名下的有效会话，并按小时刷新最近使用时间。
func (s *store) session(token, deviceID string) (session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	h, now := sessionHash(token), s.now()
	for i := range s.data.Sessions {
		x := &s.data.Sessions[i]
		if x.Hash != h {
			continue
		}
		if x.DeviceID != deviceID || !x.valid(now) {
			return session{}, false
		}
		if now.Sub(x.LastSeen) >= touchInterval {
			x.LastSeen = now
			if d := s.find(deviceID); d != nil {
				d.LastSeenAt = now
			}
			_ = s.save()
		}
		return *x, true
	}
	return session{}, false
}

func (s *store) logout(token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := sessionHash(token)
	s.data.Sessions = slices.DeleteFunc(s.data.Sessions, func(x session) bool { return x.Hash == h })
	return s.save()
}

func (s *store) upstream(id string) *upstreamLogin {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d := s.find(id); d != nil && d.Upstream != nil {
		u := *d.Upstream
		return &u
	}
	return nil
}

func (s *store) setUpstream(id string, u upstreamLogin) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.find(id)
	if d == nil || d.RevokedAt != nil {
		return errors.New("设备不可用")
	}
	d.Upstream = &u
	return s.save()
}

type deviceInfo struct {
	ID       string    `json:"id"`
	Label    string    `json:"label"`
	Status   string    `json:"status"`
	SSH      bool      `json:"ssh"`
	NotAfter time.Time `json:"not_after"`
	LastSeen time.Time `json:"last_seen"`
	Sessions int       `json:"sessions"`
}

func (s *store) list() []deviceInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	out := []deviceInfo{}
	for _, d := range s.data.Devices {
		last := d.Certs[len(d.Certs)-1].NotAfter
		info := deviceInfo{ID: d.ID, Label: d.Label, Status: statusActive, SSH: d.SSH, NotAfter: last, LastSeen: d.LastSeenAt}
		switch {
		case d.RevokedAt != nil:
			info.Status = statusRevoked
		case !now.Before(last):
			info.Status = "expired"
		}
		for _, x := range s.data.Sessions {
			if x.DeviceID == d.ID && x.valid(now) {
				info.Sessions++
			}
		}
		out = append(out, info)
	}
	return out
}

func (s *store) totpSecret(id string) (label string, secret []byte, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.find(id)
	if d == nil || len(d.TOTPSecret) == 0 {
		return "", nil, errors.New("没有这个设备，或它已被吊销")
	}
	return d.Label, slices.Clone(d.TOTPSecret), nil
}
