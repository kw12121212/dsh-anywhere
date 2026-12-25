package main

import (
	"bufio"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"sync"
	"syscall"
	"time"
)

const (
	maxWrapLine       = 1 << 20
	signalGrace       = 3 * time.Second
	redactedLongLine  = "[单行超过 1 MiB，已省略]\n"
	launchFilePattern = `dsh web: (https?://\S+)`
)

var (
	launchLine = regexp.MustCompile(launchFilePattern)
	tokenValue = regexp.MustCompile(`(?i)(\btoken=)[^\s&"'<>#)]+`)
)

// wrap 运行命令并转发输出：启动地址存入 urlFile，输出里的 token 值替换为 ***。返回被包住程序的退出码。
func wrap(urlFile string, argv []string, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	if err := os.MkdirAll(filepath.Dir(urlFile), 0o700); err != nil {
		return 0, err
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stdin = stdin
	outPipe, err1 := cmd.StdoutPipe()
	errPipe, err2 := cmd.StderrPipe()
	if err := errors.Join(err1, err2); err != nil {
		return 0, err
	}
	// 先接管信号再启动，避免启动瞬间收到停止信号时留下孤儿进程。
	sigs := make(chan os.Signal, 4)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sigs)
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	exited := make(chan struct{})
	go func() {
		// systemd 默认会把停止信号发给整个服务组，被包住的程序自己会收到。立即再转发一次，
		// 会被有的程序当成「第二次信号」而强制退出，所以只在它迟迟不退时才补发。
		select {
		case s := <-sigs:
			select {
			case <-exited:
			case <-time.After(signalGrace):
				_ = cmd.Process.Signal(s)
			}
		case <-exited:
		}
	}()
	var wg sync.WaitGroup
	wg.Go(func() { relayOutput(outPipe, stdout, urlFile, stderr) })
	wg.Go(func() { relayOutput(errPipe, stderr, urlFile, stderr) })
	wg.Wait()
	err := cmd.Wait()
	close(exited)
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return 0, err
	}
	if code := cmd.ProcessState.ExitCode(); code >= 0 {
		return code, nil
	}
	return exitFailure, nil // 被信号终止
}

func relayOutput(r io.Reader, w io.Writer, urlFile string, warn io.Writer) {
	br := bufio.NewReaderSize(r, maxWrapLine)
	for {
		line, err := br.ReadSlice('\n')
		if errors.Is(err, bufio.ErrBufferFull) {
			for errors.Is(err, bufio.ErrBufferFull) {
				_, err = br.ReadSlice('\n')
			}
			io.WriteString(w, redactedLongLine)
		} else if len(line) > 0 {
			if m := launchLine.FindSubmatch(line); m != nil {
				if writeFileAtomic(urlFile, append(m[1], '\n'), 0o600) != nil {
					io.WriteString(warn, "dsh-authgw wrap: 无法写入启动地址文件\n")
				}
			}
			w.Write(tokenValue.ReplaceAll(line, []byte("${1}***")))
		}
		if err != nil {
			return
		}
	}
}
