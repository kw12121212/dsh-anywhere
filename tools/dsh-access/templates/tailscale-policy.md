# Tailscale 策略：禁止公网主机访问家里

在 Tailscale 后台修改，本工具不会自动改。改之前先把现有策略全文另存一份，回退就是贴回去。

Tailscale 默认拒绝一切，只能写「允许」，没有「禁止某台机器」的写法。所以要做两件事：

1. **给公网主机打标签。** 在 `tagOwners` 里加一行，再到 Machines 页面给公网主机加上 `tag:public-relay`。打标签后它不再算某个用户的设备。

   ```json
   "tagOwners": { "tag:public-relay": ["autogroup:admin"] }
   ```

2. **收窄现有的允许规则。** 凡是来源写着 `"*"` 的规则都会放行公网主机。把来源改成 `autogroup:member`，它不包含打了标签的机器。如果还有别的带标签的机器要用，单独为它们写规则。不要给 `tag:public-relay` 写任何允许访问家里的规则。

再把下面这段合并进策略的 `tests`。以后谁改策略时放开了公网主机，保存就会失败：

```json
"tests": [
  {
    "src": "tag:public-relay",
    "deny": [
{{.DenyList}}
    ]
  }
]
```

保存后在公网主机上实测，全部超时才算生效：

```sh
dsh-access check --config site.json --at relay-host --lan-ca root-ca.pem --out evidence
```

`30-discovery` 执行前也会自动做同样的实测，没有生效就不会继续。
