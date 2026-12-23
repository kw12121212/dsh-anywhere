#!/usr/bin/env python3
"""变异测试：在临时副本里逐项破坏实现，对应测试必须变红。有一项没变红或没改到代码就退出 1。"""
import concurrent.futures as cf, pathlib, shutil, subprocess, sys, tempfile
ROOT = pathlib.Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=pathlib.Path(__file__).parent, capture_output=True, text=True, check=True).stdout.strip())
L, M, S, R = "templates/lib.sh", "templates/main.sh", "templates/steps/", "templates/remote/"
CASES = [
 ("有效期超过 800 天", "certs.go", "leafValidity = 800 * day", "leafValidity = 830 * day", "TestCertsIssue"),
 ("到期才续期", "certs.go", "c.NotAfter.Sub(now) >= renewBefore", "c.NotAfter.Sub(now) >= 0", "TestCertsRenewDue"),
 ("总是续期", "certs.go", "c.NotAfter.Sub(now) >= renewBefore", "c.NotAfter.Sub(now) >= 9000*day", "TestCertsRenewDue"),
 ("不核对 CA 与私钥成对", "certs.go", "case !ok || !pub.Equal(&key.PublicKey):\n\t\treturn nil, errors.New(\"CA", "case !ok || pub == nil:\n\t\treturn nil, errors.New(\"CA", "TestCertsRejectBadCA"),
 ("不核对 CA 剩余期限", "certs.go", "cert.NotAfter.Before(leafEnd)", "cert.NotAfter.Before(nowFunc())", "TestCertsRejectBadCA"),
 ("覆盖已有证书", "certs.go", ("err == nil && len(entries) > 0", "os.Remove(dir)"), ("err == nil && len(entries) > 99", "os.RemoveAll(dir)"), "TestCertsKeepExisting|TestRootsKeepExisting"),
 ("私钥权限放宽", "certs.go", 'n+"-key.pem"), kb, 0o600', 'n+"-key.pem"), kb, 0o644', "TestCertsIssue"),
 ("状态不看私钥权限", "certs.go", "st.Mode().Perm()&0o077 != 0", "st == nil", "TestCertsStatus"),
 ("根证书包不拒绝叶证书", "certs.go", "!c.IsCA || c.CheckSignatureFrom(c) != nil", "false", "TestRootsBundle"),
 ("备用根与在用根相同也放行", "certs.go", "certs[0].Equal(certs[1])", "false", "TestRootsBundle"),
 ("接受未知配置项", "render.go", "dec.DisallowUnknownFields()", "", "TestRenderRejectsUnsafe"),
 ("主机名不校验", "render.go", "{hostRe.MatchString(s.Host),", "{true,", "TestRenderRejectsUnsafe"),
 ("ssh 目标不校验", "render.go", "{sshRe.MatchString(s.RelaySSH),", "{true,", "TestRenderRejectsUnsafe"),
 ("公网地址不校验", "render.go", "!relay.IsPrivate()", "true", "TestRenderRejectsUnsafe"),
 ("程序目录不校验", "render.go", "{pathRe.MatchString(s.BinSrc) &&", "{true ||", "TestRenderRejectsUnsafe"),
 ("占位符没填也输出", "render.go", '"<公网IP>", s.RelayIP, ', "", "TestRenderAll"),
 ("映射不看 PROXY 版本", "render.go", 't.ProxyProtocol == 2:\n\t\treturn "tcp+proxy2 "', 't.ProxyProtocol >= 0:\n\t\treturn "tcp "', "TestStepsRestore"),
 ("内嵌单元与组件不一致", "units/dsh-authgw.service", "LimitNOFILE=8192", "LimitNOFILE=4096", "TestUnitTemplatesMatchComponents"),
 ("公网单元去掉加固", "units/dsh-relay-server.service", "ProtectSystem=strict\n", "", "TestUnitsHardened"),
 ("续期单元去掉加固", "units/dsh-access-renew.service", "NoNewPrivileges=yes\n", "", "TestUnitsHardened"),
 ("防火墙默认就执行", "templates/firewall.ps1", "if ($Run -and -not $onHost)", "if (-not $onHost)", "TestFirewallPowerShell"),
 ("少一道防火墙", "templates/firewall.ps1", "if ($Run -and -not $onWsl)", "if ($false)", "TestFirewallPowerShell"),
 ("打印模式也执行", L, 'if [ "$MODE" != print ]; then "$@"; fi', '"$@"', "TestStepsPrintByDefault"),
 ("前提检查失效", L, 'die "前提不满足：$what"', 'say "前提不满足：$what"', "TestDiscoveryNeedsIsolation"),
 ("核对失败不停", L, 'die "核对未通过：$what"', 'say "核对未通过：$what"', "TestFrontDoorRollbackOrder|TestWrapNeedsApproval|TestExpectStops"),
 ("重复执行覆盖保存", L, ('if [ -e "$SAVED" ]; then\n    say "  沿用', 'mv "$SAVED.partial" "$SAVED"'), ('if false; then\n    say "  沿用', 'rm -rf "$SAVED"; mv "$SAVED.partial" "$SAVED"'), "TestStepsRestore"),
 ("回退不恢复文件", L, 'act cp -a "$SAVED/file-$n" "$f"', ":", "TestStepsRestore"),
 ("不查日志 token", L, '&& ! [[ "$log" =~ token=[^*[:space:]] ]]', "", "TestJournalClean"),
 ("批准检查失效", L, 'if [ "$APPROVED" != yes ]; then', "if false; then", "TestWrapNeedsApproval"),
 ("在 dsh-web 里也执行", L, "*/dsh-web.service*", "*/never*", "TestWrapRefusesInsideDshWeb"),
 ("时间窗失效", M, '-lt 8 ]', '-lt 0 ]', "TestStepsTimeWindow"),
 ("回退也受时间窗限制", M, "    MODE=rollback\n", "    MODE=rollback\n    [ \"$(date +%H)\" -ge 8 ]\n", "TestStepsTimeWindow"),
 ("不看后续步骤", M, 'if [ -e "$STATE/$d/saved" ]', "if false", "TestRollbackOrderHint"),
 ("接受多余参数", M, "if [ $# -gt 1 ]", "if false", "TestStepsPrintByDefault"),
 ("失败后继续", L, "set -euo pipefail", "set -uo pipefail", "TestStepsStopOnFailure"),
 ("隔离结果不明也继续", L, "= BLOCKED ]", "!= REACHABLE ]", "TestDiscoveryNeedsIsolation"),
 ("发现回退不看隔离", S + "30-discovery.sh", 'if [ "$MODE" = print ] || home_isolated; then', "if true; then", "TestDiscoveryNeedsIsolation"),
 ("前门回退不先停中转", S + "80-front-door.sh", "    act systemctl --user disable --now dsh-relay-agent.service\n", "    :\n", "TestFrontDoorRollbackOrder"),
 ("前门不查已登记设备", S + "80-front-door.sh", "grep -q '\"active\"' \"$GATEWAY_STATE/export/devices.json\"", "true", "TestFrontDoorPrerequisites"),
 ("前门不查现有映射", S + "80-front-door.sh", 'need "tailnet 的 13080 是预期的映射" mapping_in 13080 "https $OLD" "$NEW"', ":", "TestFrontDoorPrerequisites"),
 ("SSH 不查加固", S + "90-ssh.sh", "grep -qx 'permitrootlogin no' <<<\"$c\" &&", "", "TestFrontDoorPrerequisites"),
 ("中转指到 dsh-web", S + "60-tailnet-test.sh", "tcp://127.0.0.1:13081; }", "tcp://127.0.0.1:13080; }", "TestNeverPointsRelayAtDshWeb"),
 ("公网私钥权限", R + "relay-server.sh", "install -m 0640", "install -m 0644", "TestRemoteRelayServer"),
 ("公网卸载不恢复", R + "relay-server.sh", 'cp -a "$BEFORE/relay/bin" "$BIN"', ":", "TestRemoteRelayServer"),
 ("批准参数后面多写也接受", M, '&& [ $# = 2 ] &&', '&& [ $# -ge 2 ] &&', "TestApprovalRejectsExtraArgs"),
 ("公网回退一律启用", R + "relay-server.sh", 'if [ "$(<"$2/enabled")" = enabled ]; then', "if true; then", "TestRollbackKeepsUnitStates"),
 ("公网回退一律启动", R + "relay-server.sh", 'if [ "$(<"$2/active")" = active ]; then', "if true; then", "TestRollbackKeepsUnitStates"),
 ("frps 重复执行覆盖原状态", R + "relay-server.sh", 'if [ ! -e "$BEFORE/frp" ]; then\n      rm -rf "$BEFORE/frp.partial"', 'if true; then\n      rm -rf "$BEFORE/frp" "$BEFORE/frp.partial"', "TestRollbackKeepsUnitStates"),
 ("本机单元原来没启用也启用", L, 'if was enabled "$u" enabled; then act', "if true; then act", "TestRollbackKeepsUnitStates"),
 ("本机单元原来停着也启动", L, 'if was active "$u" active; then', "if true; then", "TestRollbackKeepsUnitStates"),
 ("frpc 回退不恢复状态", S + "95-frp-down.sh", "  units_down\n  units_up\n", "  act systemctl --user enable --now frpc.service\n", "TestRollbackKeepsUnitStates"),
 ("旧入口回退一律启用", S + "80-front-door.sh", "  units_down\n  units_up\n", "  act systemctl --user enable --now dsh-lan.socket\n", "TestRollbackKeepsUnitStates"),
 ("不核对公网 frps", S + "95-frp-down.sh", '  expect "公网主机上 frps 已停，7000 没有人监听" remote frp-stopped\n', "", "TestFrpDownChecksRelayHost"),
 ("不看 7000 监听", R + "relay-server.sh", "END { exit f }", "END { exit 0 }", "TestFrpDownChecksRelayHost"),
 ("回退不看原映射 18791", S + "30-discovery.sh", 'was mapping 18791 "$SAFE"', "false", "TestRollbackKeepsMappings"),
 ("回退不看原映射 13084", S + "60-tailnet-test.sh", 'was mapping 13084 "$NEW"', "false", "TestRollbackKeepsMappings"),
 ("回退不看原映射 13080", S + "80-front-door.sh", 'was mapping 13080 "https $OLD"', "true", "TestRollbackKeepsMappings"),
 ("包装还在就能退网关", S + "20-gateway.sh", " 70-dsh-web-wrap", "", "TestRollbackNeedsDependentsFirst"),
 ("dsh-web 没运行也包装", S + "70-dsh-web-wrap.sh", '  need "dsh-web 正在运行" active dsh-web.service\n', "", "TestWrapNeedsRunningDshWeb"),
 ("生成带标记的包装单元", "render.go", ("if u.Name() == wrapUnit {", '		"<公网IP>", s.RelayIP, ', "|@[A-Za-z_]+@`"), ("if false {", '		"<原命令>", "@DSH_WEB_COMMAND@", "<公网IP>", s.RelayIP, ', "`"), "TestRenderAll"),
 ("接受配置后的多余内容", "render.go", "err != io.EOF", "err == errUsage(\"\")", "TestRenderRejectsTrailing"),
 ("本机证书不核对签发者", "certs.go", "Roots: roots, CurrentTime: now}); err != nil {", "Roots: roots, CurrentTime: now}); err != nil && false {", "TestCheckHomeCertificates|TestCertsStatus"),
 ("本机证书不核对主机名", "certs.go", "if c.VerifyHostname(host) != nil {", "if false {", "TestCheckHomeCertificates|TestCertsStatus"),
 ("过期只说该续期", "certs.go", "if now.After(c.NotAfter) {\n		return c.NotAfter, \"已过期\"", "if false {\n		return c.NotAfter, \"已过期\"", "TestCheckHomeCertificates"),
 ("公网不查 13084", "check.go", "13082, 13084, 18792", "13082, 18792", "TestCheckPublic"),
 ("手册命令缺必填参数", "../../docs/public-access-runbook.md", "certs status --dir ~/.config/dsh-access/certs --ca ~/.dsh/tls/root-ca.pem", "certs status --dir ~/.config/dsh-access/certs", "TestRunbook"),
 ("打印时不列恢复命令", L, '      act systemctl --user restart "$u"\n      act systemctl --user stop "$u"\n      continue', "      continue", "TestStepsPrintByDefault"),
 ("公网检查不看数据", "check.go", 'c.add(id, p.data == 0, "确实', 'c.add(id, true, "确实', "TestCheckPublic"),
 ("公网检查不验家里证书", "check.go", "case !p.ours:", "case false:", "TestCheckPublic"),
 ("不查多开的端口", "check.go", "c.add(fmt.Sprintf(\"public-closed-%d\", port), !up,", "c.add(fmt.Sprintf(\"public-closed-%d\", port), true || up,", "TestCheckPublic"),
 ("被拒绝也算隔离", "check.go", "timedOut(err), ", "err != nil, ", "TestCheckRelayHost"),
 ("Tailscale 停了也算隔离", "check.go", 'c.add("tailscale-running", err == nil,', 'c.add("tailscale-running", true || err == nil,', "TestCheckRelayHost"),
 ("不查更新要证书", "check.go", '"/dsh-updates/latest.json", true) == 401', '"/dsh-updates/latest.json", true) > 0', "TestCheckLAN"),
 ("不查日志里的 token", "check.go", "!leakedToken.MatchString(log)", "log != \"\"", "TestCheckHome"),
 ("未验证算通过", "check.go", "result{id, unverified, why}", "result{id, pass, why}", "TestCheckHome"),
 ("失败也退出 0", "check.go", "if count[fail] > 0 {", "if false {", "TestCheckPublic"),
 ("证据目录权限", "check.go", "os.Chmod(dir, 0o700)", "os.Chmod(dir, 0o755)", "TestCheckEvidence"),
 ("证据文件权限", "check.go", "os.O_WRONLY, 0o600)", "os.O_WRONLY, 0o644)", "TestCheckEvidence"),
]

def run(case):
    name, file, old, new, tests = case
    with tempfile.TemporaryDirectory(prefix="ao-mut-") as d:
        d = pathlib.Path(d)
        for t in ("dsh-access", "dsh-relay", "dsh-authgw", "diagserve"):
            shutil.copytree(ROOT / "tools" / t, d / "tools" / t)
        shutil.copytree(ROOT / "docs", d / "docs")
        shutil.copy(ROOT / ".gitignore", d)
        p = d / "tools/dsh-access" / file
        s = p.read_text()
        for a, b in zip(*((old, new) if isinstance(old, tuple) else ((old,), (new,)))):
            if a not in s:
                return name, "没有匹配到代码"
            s = s.replace(a, b, 1)
        p.write_text(s)
        r = subprocess.run(["go", "test", "-count=1", "-run", f"^({tests})$", "."], cwd=d / "tools/dsh-access", capture_output=True, text=True)
        out = r.stdout + r.stderr
        if "[build failed]" in out or "[setup failed]" in out:
            return name, "编译失败，不算数"
        return name, "红" if r.returncode and "--- FAIL" in out else "没有变红"

with cf.ThreadPoolExecutor(6) as ex:
    res = list(ex.map(run, CASES))
for i, (n, r) in enumerate(res, 1):
    print(f"{i:02d} {r} {n}")
bad = [n for n, r in res if r != "红"]
print(f"共 {len(res)} 项，变红 {len(res) - len(bad)} 项")
sys.exit(bool(bad))
