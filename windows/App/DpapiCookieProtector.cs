using System.Security.Cryptography;
using System.Text;
using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// Windows DPAPI（DataProtectionScope.CurrentUser）会话 cookie 加密保护器。
/// </summary>
public sealed class DpapiCookieProtector : ICookieProtector
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("work.keepwriting.dsh-anywhere.cookies.v1");

    public byte[] Protect(byte[] plaintext) =>
        ProtectedData.Protect(plaintext, Entropy, DataProtectionScope.CurrentUser);

    public byte[] Unprotect(byte[] ciphertext) =>
        ProtectedData.Unprotect(ciphertext, Entropy, DataProtectionScope.CurrentUser);
}
