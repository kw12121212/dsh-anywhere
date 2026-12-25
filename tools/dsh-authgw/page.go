package main

import (
	"html/template"
	"net/http"
	"os"
)

func readFile(path string) ([]byte, error) { return os.ReadFile(path) }

// 登录页只给浏览器备用，客户端走 JSON 接口。页面不含脚本。
var loginPage = template.Must(template.New("login").Parse(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>验证身份 · DSH</title>
<style>
body{font:16px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:Canvas;color:CanvasText;color-scheme:light dark}
form{width:min(20rem,90vw)}
label,input,button{display:block;width:100%;box-sizing:border-box}
input,button{font:inherit;padding:.6rem;margin:.4rem 0 1rem}
input{letter-spacing:.3em;text-align:center}
[role=alert]{color:#c0262d}
@media(prefers-color-scheme:dark){[role=alert]{color:#ff8f8f}}
</style>
<form method="post" action="/__gw/login">
<h1>验证身份</h1>
<p>设备：{{.Label}}</p>
{{if .Message}}<p role="alert">{{.Message}}</p>{{end}}
<label for="code">六位动态码</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus>
<input type="hidden" name="next" value="{{.Next}}">
<button>登录</button>
</form>
</html>
`))

func writeLoginPage(w http.ResponseWriter, status int, label, next, message string) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "same-origin") // no-referrer 会让表单提交的 Origin 变成 null，被来源检查拒绝
	w.WriteHeader(status)
	_ = loginPage.Execute(w, struct{ Label, Next, Message string }{label, next, message})
}
