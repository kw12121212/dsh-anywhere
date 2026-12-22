package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	shutdownTimeout   = 10 * time.Second
	maxStatusBodySize = 4 << 10
	maxImportBodySize = 32 << 20
)

// validateLoopbackListen 强制监听地址必须是本机 loopback，杜绝意外绑定公网网卡
// （tech/diagnostics 规则 diagserve-tailnet-exposure-only）。
func validateLoopbackListen(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("监听地址 %q 格式非法（应为 host:port）: %w", addr, err)
	}
	if port == "" {
		return fmt.Errorf("监听地址 %q 缺少端口", addr)
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("监听地址 %q 不是本机 loopback（仅允许 localhost、127.0.0.0/8 或 ::1）", addr)
	}
	return nil
}

// Handler 是管理入口：/api/diagnostics/ 下的报告提交、问题列表、详情、状态变更与导入端点，
// 以及 /dsh-updates/ 只读静态应用更新分发。没有应用层鉴权，所以只监听本机地址；对外入口见 public.go。
type Handler struct {
	store           *Store
	updatesDir      string
	discovery       http.HandlerFunc // 启用对外入口时才有
	logger          *slog.Logger
	rejectedBatches atomic.Int64
}

func NewHandler(store *Store, logger *slog.Logger) *Handler {
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	return &Handler{store: store, logger: logger}
}

// WithUpdatesDir 配置 /dsh-updates/ 只读静态分发目录。
func (h *Handler) WithUpdatesDir(dir string) *Handler {
	h.updatesDir = dir
	return h
}

// RejectedBatches 返回自启动以来被 4xx 拒绝的提交批次数（供日志与测试核对）。
func (h *Handler) RejectedBatches() int64 {
	return h.rejectedBatches.Load()
}

// Routes 注册全部 HTTP 路由并套上无凭据访问日志中间件。
func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", h.healthz)
	mux.HandleFunc("POST /api/diagnostics/reports", h.submit)
	mux.HandleFunc("GET /api/diagnostics/issues", h.list)
	mux.HandleFunc("GET /api/diagnostics/issues/{id}", h.get)
	mux.HandleFunc("POST /api/diagnostics/issues/{id}/status", h.setStatus)
	mux.HandleFunc("POST /api/diagnostics/import", h.importIssues)
	mux.HandleFunc("GET /dsh-updates/", h.serveUpdates)
	if h.discovery != nil {
		mux.HandleFunc("GET "+discoveryPath, h.discovery)
	}
	return h.accessLog(mux)
}

type submitRequest struct {
	Reports []Report `json:"reports"`
}

type statusRequest struct {
	Status  string `json:"status"`
	Version int64  `json:"version"`
}

type importRequest struct {
	Items []IssueDetail `json:"items"`
}

type errorBody struct {
	Error   string `json:"error"`
	Message string `json:"message"`
}

func (h *Handler) healthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handler) submit(w http.ResponseWriter, r *http.Request) {
	var req submitRequest
	if status, code, msg, ok := decodeJSON(w, r, &req, MaxSubmitBytes); !ok {
		total := h.rejectedBatches.Add(1)
		h.logger.Warn("诊断报告批次被拒绝", "status", status, "code", code, "reason", msg, "rejected_batches", total)
		writeError(w, status, code, msg)
		return
	}
	result, err := h.store.Submit(req.Reports, Source{})
	if err != nil {
		var invalidErr *InvalidError
		if errors.As(err, &invalidErr) {
			total := h.rejectedBatches.Add(1)
			h.logger.Warn("诊断报告批次校验拒绝", "status", http.StatusBadRequest, "reason", invalidErr.Error(), "rejected_batches", total)
		}
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	values := r.URL.Query()
	q := Query{
		Status:   values.Get("status"),
		Platform: values.Get("platform"),
		Cursor:   values.Get("cursor"),
	}
	if raw := values.Get("limit"); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit <= 0 {
			writeError(w, http.StatusBadRequest, "invalid_input", "limit 必须是正整数")
			return
		}
		q.Limit = limit
	}
	page, err := h.store.List(q)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	detail, err := h.store.Get(r.PathValue("id"))
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (h *Handler) setStatus(w http.ResponseWriter, r *http.Request) {
	var req statusRequest
	if status, code, msg, ok := decodeJSON(w, r, &req, maxStatusBodySize); !ok {
		writeError(w, status, code, msg)
		return
	}
	issue, err := h.store.SetStatus(r.PathValue("id"), req.Status, req.Version)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, issue)
}

func (h *Handler) importIssues(w http.ResponseWriter, r *http.Request) {
	var req importRequest
	if status, code, msg, ok := decodeJSON(w, r, &req, maxImportBodySize); !ok {
		writeError(w, status, code, msg)
		return
	}
	stats, err := h.store.Import(req.Items)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (h *Handler) fail(w http.ResponseWriter, err error) {
	var invalidErr *InvalidError
	switch {
	case errors.As(err, &invalidErr):
		writeError(w, http.StatusBadRequest, "invalid_input", invalidErr.Error())
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", ErrNotFound.Error())
	case errors.Is(err, ErrConflict):
		writeError(w, http.StatusConflict, "conflict", ErrConflict.Error())
	default:
		h.logger.Error("诊断接口内部错误", "error", err.Error())
		writeError(w, http.StatusInternalServerError, "internal_error", "服务内部错误")
	}
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, errorBody{Error: code, Message: message})
}

// decodeJSON 读取不超过 limit 字节的单个 JSON 对象，拒绝未知字段与尾部多余数据。
func decodeJSON(w http.ResponseWriter, r *http.Request, dst any, limit int64) (int, string, string, bool) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(dst)
	if err == nil {
		switch _, extra := decoder.Token(); {
		case errors.Is(extra, io.EOF):
		case errors.As(extra, new(*http.MaxBytesError)):
			err = extra
		default:
			err = errors.New("请求体只能包含一个 JSON 对象")
		}
	}
	if err == nil {
		return 0, "", "", true
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return http.StatusRequestEntityTooLarge, "request_too_large", "请求体超过上限", false
	}
	return http.StatusBadRequest, "invalid_input", "请求体不是合法的 JSON：" + err.Error(), false
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// accessLog 只记录方法、路径、状态码与耗时，不记录 query、header 或请求体。
func (h *Handler) accessLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		h.logger.Info("http_request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", rec.status,
			"duration_ms", time.Since(start).Milliseconds(),
		)
	})
}

// resolveListenAddr 决定监听地址：显式 --listen > $DIAGSERVE_LISTEN > 127.0.0.1:18791。
func resolveListenAddr(explicit string) string {
	if s := strings.TrimSpace(explicit); s != "" {
		return s
	}
	if s := strings.TrimSpace(os.Getenv("DIAGSERVE_LISTEN")); s != "" {
		return s
	}
	return defaultListenAddr
}

type serveOptions struct {
	listen, store, updates string
	public                 *publicConfig // nil 表示只开管理入口
}

// listening 是实际监听地址；未启用或尚未就绪的入口为空。
type listening struct {
	management, lan, relay, tailnet string
}

func newHTTPServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(slog.DiscardHandler, slog.LevelError), // 标准库的错误文本带来访者可控内容
	}
}

// serveContext 启动管理入口与（可选的）对外入口，直到 ctx 取消后优雅退出；ready 非 nil 时在监听建立后通知实际地址。
func serveContext(ctx context.Context, o serveOptions, logger *slog.Logger, ready func(listening)) error {
	if err := validateLoopbackListen(o.listen); err != nil {
		return err
	}
	if o.store == "" {
		var err error
		o.store, err = defaultStorePath()
		if err != nil {
			return err
		}
	}
	if o.updates == "" {
		var err error
		o.updates, err = defaultUpdatesDir()
		if err != nil {
			return err
		}
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(os.Stderr, nil))
	}
	store, err := OpenStore(o.store, logger)
	if err != nil {
		return err
	}
	ln, err := net.Listen("tcp", o.listen)
	if err != nil {
		return fmt.Errorf("监听 %s 失败: %w", o.listen, err)
	}
	defer ln.Close()

	var mu sync.Mutex
	var servers []*http.Server
	stopped := false
	errCh := make(chan error, 4) // 最多四个监听，各发一次，不会阻塞
	serve := func(ln net.Listener, h http.Handler) {
		srv := newHTTPServer(h)
		mu.Lock()
		defer mu.Unlock()
		if stopped { // 局域网入口可能在停止过程中才就绪
			ln.Close()
			return
		}
		servers = append(servers, srv)
		go func() { errCh <- srv.Serve(ln) }()
	}
	ctx, cancel := context.WithCancel(ctx) // 任何原因退出都要停掉局域网重试
	defer cancel()
	stop := sync.OnceFunc(func() {
		cancel()
		mu.Lock()
		stopped = true
		list := slices.Clone(servers)
		mu.Unlock()
		shutCtx, done := context.WithTimeout(context.Background(), shutdownTimeout)
		defer done()
		var wg sync.WaitGroup
		for _, srv := range list {
			wg.Go(func() {
				if srv.Shutdown(shutCtx) != nil {
					srv.Close() // 大文件下载不会自己结束
				}
			})
		}
		wg.Wait()
	})
	defer stop()

	handler := NewHandler(store, logger).WithUpdatesDir(o.updates)
	at := listening{management: ln.Addr().String()}
	if o.public != nil {
		handler.discovery = o.public.serveDiscovery(time.Now())
		if at.lan, at.relay, at.tailnet, err = startPublic(ctx, *o.public, handler, serve, logger); err != nil {
			return err
		}
	}
	serve(ln, handler.Routes())
	logger.Info("diagserve 已启动", "listen", at.management, "store", o.store, "updates_dir", o.updates, "public", o.public != nil)
	if ready != nil {
		ready(at)
	}

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		stop()
		logger.Info("diagserve 已优雅停止")
		return nil
	}
}

func runServe(o serveOptions, stderr io.Writer) int {
	o.listen = resolveListenAddr(o.listen)
	if err := validateLoopbackListen(o.listen); err != nil {
		fmt.Fprintf(stderr, "diagserve serve: %v\n", err)
		return exitUsage
	}
	logger := slog.New(slog.NewJSONHandler(stderr, nil))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := serveContext(ctx, o, logger, nil); err != nil {
		fmt.Fprintf(stderr, "diagserve serve: %v\n", err)
		return exitFailure
	}
	return exitOK
}
