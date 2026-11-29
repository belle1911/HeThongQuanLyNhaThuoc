using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PharmaSoft.Web.Auth;

/// <summary>Nội dung token: mã tài khoản, phiên bản token của tài khoản, mã phiên, hạn dùng (Unix giây), có ghi nhớ đăng nhập.</summary>
public record TokenPayload(string U, int V, string S, long E, bool R);

/// <summary>
/// Token đăng nhập có chữ ký HMAC-SHA256: "payload.chữ-ký" (base64url).
/// Server không cần lưu phiên vào ổ đĩa, nên khởi động lại (vd: Render ngủ rồi thức, deploy bản mới) người dùng không bị đăng xuất,
/// miễn là khóa ký giữ nguyên (cấu hình Auth:TokenKey, hoặc Proxy:Key, hoặc file data/private/token.key khi chạy ở máy).
/// Thu hồi token: tăng TokenVersion của tài khoản (đổi mật khẩu, khóa, đổi vai trò...) hoặc đưa mã phiên vào danh sách đã đăng xuất.
/// </summary>
public class TokenService
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly byte[] _key;

    public TokenService(byte[] key)
    {
        if (key.Length < 16) throw new ArgumentException("Khóa ký token quá ngắn (cần ít nhất 16 byte).");
        _key = key;
    }

    /// <summary>Lấy khóa ký: cấu hình (Auth:TokenKey → Proxy:Key) hoặc tạo ngẫu nhiên và lưu vào data/private/token.key.</summary>
    public static byte[] LoadKey(string? configured, string keyFile)
    {
        if (!string.IsNullOrWhiteSpace(configured))
            return SHA256.HashData(Encoding.UTF8.GetBytes("pharmasoft-token:" + configured.Trim()));
        if (File.Exists(keyFile) && File.ReadAllText(keyFile).Trim() is { Length: > 0 } saved)
            return Convert.FromBase64String(saved);
        var key = RandomNumberGenerator.GetBytes(32);
        Directory.CreateDirectory(Path.GetDirectoryName(keyFile)!);
        File.WriteAllText(keyFile, Convert.ToBase64String(key));
        return key;
    }

    private static string B64(byte[] b) => Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    private static byte[] FromB64(string s)
    {
        s = s.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(s.PadRight(s.Length + (4 - s.Length % 4) % 4, '='));
    }

    public string Issue(TokenPayload payload)
    {
        var body = B64(JsonSerializer.SerializeToUtf8Bytes(payload, Json));
        return body + "." + B64(HMACSHA256.HashData(_key, Encoding.ASCII.GetBytes(body)));
    }

    /// <summary>Kiểm tra chữ ký và hạn dùng. Trả về null nếu token sai, bị sửa hoặc đã hết hạn.</summary>
    public TokenPayload? Validate(string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return null;
        var parts = token.Split('.');
        if (parts.Length != 2) return null;
        try
        {
            var expected = HMACSHA256.HashData(_key, Encoding.ASCII.GetBytes(parts[0]));
            if (!CryptographicOperations.FixedTimeEquals(expected, FromB64(parts[1]))) return null;
            var payload = JsonSerializer.Deserialize<TokenPayload>(FromB64(parts[0]), Json);
            if (payload == null || payload.E <= DateTimeOffset.UtcNow.ToUnixTimeSeconds()) return null;
            return payload;
        }
        catch (FormatException) { return null; }
        catch (JsonException) { return null; }
    }
}
