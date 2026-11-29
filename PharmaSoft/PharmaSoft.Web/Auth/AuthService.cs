using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using PharmaSoft.Web.Data;
using PharmaSoft.Web.Infrastructure;

namespace PharmaSoft.Web.Auth;

public class UserAccount
{
    public string Id { get; set; } = "";
    public string Username { get; set; } = "";
    public string Name { get; set; } = "";
    public string Initials { get; set; } = "";
    public string Role { get; set; } = Roles.Customer;
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public string Description { get; set; } = "";
    public string CreatedAt { get; set; } = "";
    public string Status { get; set; } = "active";
    public string PasswordHash { get; set; } = "";
    public string? LastLoginAt { get; set; }
    public bool PhoneVerified { get; set; }
    /// <summary>Ảnh đại diện dạng data URL (đã nén ở giao diện, tối đa ~300KB).</summary>
    public string? Avatar { get; set; }
    /// <summary>Tăng lên để thu hồi mọi token đã cấp cho tài khoản (đổi mật khẩu, khóa, đổi vai trò, đăng xuất thiết bị khác).</summary>
    public int TokenVersion { get; set; }

    /// <summary>Chỉ có trong file seed/dữ liệu cũ; bị xóa ngay sau khi băm.</summary>
    [JsonPropertyName("password")]
    public string? LegacyPassword { get; set; }
}

/// <summary>Kết quả xử lý: ok + dữ liệu trả về, hoặc mã lỗi HTTP + thông báo.</summary>
public record AuthResult(bool Ok, int Status, string? Error, object? Data)
{
    public static AuthResult Success(object? data = null) => new(true, 200, null, data);
    public static AuthResult Fail(string error, int status = 400) => new(false, status, error, null);
    public IResult ToHttp() => Ok ? Results.Ok(Data ?? new { ok = true }) : Results.Json(new { error = Error }, statusCode: Status);
}

/// <summary>
/// Quản lý tài khoản, phiên đăng nhập, OTP đăng ký/khôi phục mật khẩu.
/// Dữ liệu lưu ở thư mục riêng (data/private), không đi qua API dữ liệu chung.
/// </summary>
public class AuthService
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private const int MaxFailedLogins = 5;
    private static readonly TimeSpan LockoutTime = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan OtpLifetime = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan OtpResendDelay = TimeSpan.FromSeconds(60);
    private const int OtpMaxAttempts = 5;

    private static readonly Regex EmailRule = new(@"^[^\s@]+@[^\s@]+\.[^\s@]+$", RegexOptions.Compiled);
    private static readonly Regex PhoneRule = new(@"^(0|\+84)[0-9]{9,10}$", RegexOptions.Compiled);
    private static readonly Regex UsernameRule = new(@"^[a-zA-Z0-9._-]{4,30}$", RegexOptions.Compiled);

    private readonly string _usersFile;
    private readonly string _revokedFile;
    private readonly TokenService _tokens;
    private readonly string _seedFile;
    private readonly OtpSender _otp;
    private readonly ILogger<AuthService> _log;
    private readonly SemaphoreSlim _lock = new(1, 1);
    private readonly object _memoryLock = new();

    private List<UserAccount> _users = new();
    /// <summary>Mã phiên đã đăng xuất → hạn dùng của token (giữ tới khi token hết hạn).</summary>
    private Dictionary<string, DateTime> _revoked = new();
    private readonly Dictionary<string, (int Count, DateTime? LockedUntilUtc)> _failures = new();
    private readonly Dictionary<string, OtpChallenge> _challenges = new();
    private readonly Dictionary<string, (string UserId, DateTime ExpiresAtUtc)> _resetTokens = new();
    private Dictionary<string, string> _seedPasswords = new();

    private class OtpChallenge
    {
        public string Purpose { get; init; } = "";
        public string Email { get; init; } = "";
        public string Name { get; init; } = "";
        public string? UserId { get; init; }
        public string? Phone { get; init; }
        public UserAccount? Pending { get; init; }
        public string CodeHash { get; set; } = "";
        public DateTime ExpiresAtUtc { get; set; }
        public DateTime SentAtUtc { get; set; }
        public int Attempts { get; set; }
    }

    public AuthService(string dataDir, string seedDir, OtpSender otp, ILogger<AuthService> log, string? tokenKey = null)
    {
        var privateDir = Path.Combine(dataDir, "private");
        Directory.CreateDirectory(privateDir);
        _usersFile = Path.Combine(privateDir, "users.json");
        _revokedFile = Path.Combine(privateDir, "revoked.json");
        _tokens = new TokenService(TokenService.LoadKey(tokenKey, Path.Combine(privateDir, "token.key")));
        _seedFile = Path.Combine(seedDir, "users.json");
        _otp = otp;
        _log = log;
    }

    // ───────────────────────── Khởi tạo ─────────────────────────

    /// <summary>Database Postgres đang dùng (null = lưu file). Tài khoản lưu trong database để không mất khi server (Render) khởi động lại.</summary>
    private IDataStore? _db;
    /// <summary>Tên collection riêng trong database (không trả qua API dữ liệu, xem Permissions.Reserved).</summary>
    public const string UsersKey = "auth-users", RevokedKey = "auth-revoked";

    private async Task<string?> ReadPrivateAsync(string path, string key) =>
        _db != null ? await _db.GetAsync(key) : File.Exists(path) ? await File.ReadAllTextAsync(path, Encoding.UTF8) : null;

    private async Task WritePrivateAsync(string path, string key, string content)
    {
        if (_db != null) await _db.SaveAsync(key, content, "Hệ thống", Array.Empty<AuditEntry>());
        else await WriteAtomicAsync(path, content);
    }

    public async Task InitAsync(IDataStore store)
    {
        // Chỉ Postgres lưu tài khoản trong database; Oracle vẫn đọc file users.json để chép sang bảng quan hệ
        _db = store is PostgresDataStore ? store : null;
        if (File.Exists(_seedFile))
        {
            var seed = JsonSerializer.Deserialize<List<UserAccount>>(await File.ReadAllTextAsync(_seedFile, Encoding.UTF8), Json) ?? new();
            _seedPasswords = seed.Where(u => !string.IsNullOrEmpty(u.LegacyPassword)).ToDictionary(u => u.Id, u => u.LegacyPassword!);
        }

        var savedUsers = await ReadPrivateAsync(_usersFile, UsersKey);
        // Chuyển sang database lần đầu: lấy tài khoản từ file cũ nếu còn
        if (savedUsers == null && _db != null && File.Exists(_usersFile)) savedUsers = await File.ReadAllTextAsync(_usersFile, Encoding.UTF8);
        if (savedUsers != null)
        {
            _users = JsonSerializer.Deserialize<List<UserAccount>>(savedUsers, Json) ?? new();
        }
        else
        {
            // Lần đầu: chuyển tài khoản cũ (lưu mật khẩu dạng chữ trong collection "users") hoặc nạp tài khoản mẫu
            var legacy = await store.GetAsync("users");
            var source = legacy ?? (File.Exists(_seedFile) ? await File.ReadAllTextAsync(_seedFile, Encoding.UTF8) : "[]");
            _users = JsonSerializer.Deserialize<List<UserAccount>>(source, Json) ?? new();
            _log.LogInformation("Khởi tạo {Count} tài khoản từ {Source}", _users.Count, legacy != null ? "dữ liệu cũ" : "Seed/users.json");
        }

        // Bỏ vai trò Quản lý cửa hàng, Thu ngân, Bác sĩ: xóa tài khoản mẫu của các vai trò này, tài khoản khác chuyển sang vai trò thay thế
        var changed = _users.RemoveAll(u => Roles.Legacy.ContainsKey(u.Role) && Roles.RemovedDemoUsernames.Contains(u.Username)) > 0;
        foreach (var u in _users)
        {
            if (Roles.Legacy.TryGetValue(u.Role, out var replacement))
            {
                _log.LogInformation("Chuyển tài khoản {User} từ vai trò {Old} sang {New}", u.Username, u.Role, replacement);
                u.Role = replacement;
                u.TokenVersion++;
                changed = true;
            }
            if (!string.IsNullOrEmpty(u.LegacyPassword))
            {
                u.PasswordHash = PasswordHasher.Hash(u.LegacyPassword);
                u.LegacyPassword = null;
                changed = true;
            }
            if (!Roles.IsValid(u.Role)) { u.Role = Roles.Customer; changed = true; }
            if (string.IsNullOrEmpty(u.Initials)) { u.Initials = InitialsOf(u.Name); changed = true; }
        }
        if (changed || await ReadPrivateAsync(_usersFile, UsersKey) == null) await SaveUsersAsync();

        // Xóa bản dữ liệu cũ chứa mật khẩu dạng chữ
        if (await store.GetAsync("users") != null) await store.DeleteAsync("users");

        if (await ReadPrivateAsync(_revokedFile, RevokedKey) is { } revokedJson)
        {
            var saved = JsonSerializer.Deserialize<Dictionary<string, DateTime>>(revokedJson, Json) ?? new();
            _revoked = saved.Where(p => p.Value > DateTime.UtcNow).ToDictionary(p => p.Key, p => p.Value);
        }
        // Phiên lưu kiểu cũ không còn dùng (token có chữ ký không cần lưu phiên)
        var legacySessions = Path.Combine(Path.GetDirectoryName(_usersFile)!, "sessions.json");
        if (File.Exists(legacySessions)) File.Delete(legacySessions);
    }

    private async Task SaveUsersAsync() => await WritePrivateAsync(_usersFile, UsersKey, JsonSerializer.Serialize(_users, Json));
    private async Task SaveRevokedAsync()
    {
        Dictionary<string, DateTime> snapshot;
        lock (_memoryLock)
        {
            foreach (var k in _revoked.Where(p => p.Value <= DateTime.UtcNow).Select(p => p.Key).ToList()) _revoked.Remove(k);
            snapshot = new(_revoked);
        }
        await WritePrivateAsync(_revokedFile, RevokedKey, JsonSerializer.Serialize(snapshot, Json));
    }

    /// <summary>Cấp token mới cho tài khoản (12 giờ, hoặc 30 ngày khi ghi nhớ đăng nhập).</summary>
    private (string Token, DateTime ExpiresAtUtc) IssueToken(UserAccount user, bool remember)
    {
        var expires = DateTime.UtcNow + (remember ? TimeSpan.FromDays(30) : TimeSpan.FromHours(12));
        var token = _tokens.Issue(new TokenPayload(user.Id, user.TokenVersion, PasswordHasher.NewToken(12), new DateTimeOffset(expires).ToUnixTimeSeconds(), remember));
        return (token, expires);
    }

    private static async Task WriteAtomicAsync(string path, string content)
    {
        var tmp = path + ".tmp";
        await File.WriteAllTextAsync(tmp, content, Encoding.UTF8);
        File.Move(tmp, path, overwrite: true);
    }

    // ───────────────────────── Tiện ích ─────────────────────────

    public static string InitialsOf(string name) =>
        string.Concat(name.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries).TakeLast(2).Select(w => char.ToUpperInvariant(w[0]))) is { Length: > 0 } s ? s : "?";

    private static string Digits(string s) => new(s.Where(char.IsDigit).ToArray());

    public static object ToPublic(UserAccount u) => new
    {
        id = u.Id,
        username = u.Username,
        name = u.Name,
        initials = u.Initials,
        role = u.Role,
        roleLabel = Roles.LabelOf(u.Role),
        email = u.Email,
        phone = u.Phone,
        description = string.IsNullOrWhiteSpace(u.Description) ? Roles.Descriptions.GetValueOrDefault(u.Role, "") : u.Description,
        createdAt = u.CreatedAt,
        status = u.Status,
        lastLoginAt = u.LastLoginAt,
        phoneVerified = u.PhoneVerified,
        avatar = u.Avatar,
        menus = Roles.Menus[u.Role],
        home = Roles.Home[u.Role],
    };

    private UserAccount? FindByIdentifier(string identifier)
    {
        var id = identifier.Trim().ToLowerInvariant();
        return _users.FirstOrDefault(u => u.Username.ToLowerInvariant() == id || u.Email.ToLowerInvariant() == id);
    }

    private string NextId(string role)
    {
        if (role == Roles.Customer)
        {
            string id;
            do { id = "KH" + System.Security.Cryptography.RandomNumberGenerator.GetInt32(100000, 999999); } while (_users.Any(u => u.Id == id));
            return id;
        }
        var max = _users.Where(u => u.Id.StartsWith("TK")).Select(u => int.TryParse(u.Id[2..], out var n) ? n : 0).DefaultIfEmpty(0).Max();
        return $"TK{max + 1:000}";
    }

    /// <summary>Kiểm tra thông tin hồ sơ chung khi đăng ký / tạo / sửa tài khoản.</summary>
    private string? ValidateProfile(string name, string email, string phone, string? username, string? ignoreUserId)
    {
        if (string.IsNullOrWhiteSpace(name) || name.Trim().Length < 2) return "Vui lòng nhập họ và tên.";
        if (name.Length > 100) return "Họ tên không được dài quá 100 ký tự.";
        if (!EmailRule.IsMatch(email)) return "Email không đúng định dạng.";
        if (!PhoneRule.IsMatch(phone.Replace(" ", ""))) return "Số điện thoại không đúng định dạng Việt Nam (10–11 số, bắt đầu bằng 0 hoặc +84).";
        if (username != null && !UsernameRule.IsMatch(username)) return "Username cần 4–30 ký tự, chỉ gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang.";
        var others = _users.Where(u => u.Id != ignoreUserId).ToList();
        if (others.Any(u => u.Email.Equals(email, StringComparison.OrdinalIgnoreCase))) return "Email này đã được sử dụng.";
        if (username != null && others.Any(u => u.Username.Equals(username, StringComparison.OrdinalIgnoreCase))) return "Username này đã tồn tại.";
        if (others.Any(u => Digits(u.Phone) == Digits(phone) && Digits(phone).Length > 0)) return "Số điện thoại này đã được đăng ký.";
        return null;
    }

    // ───────────────────────── Phiên đăng nhập ─────────────────────────

    /// <summary>Tìm tài khoản theo token (header Authorization: Bearer ...). Tài khoản bị khóa coi như chưa đăng nhập.</summary>
    public UserAccount? Authenticate(string? token)
    {
        var payload = _tokens.Validate(token);
        if (payload == null) return null;
        lock (_memoryLock)
        {
            if (_revoked.ContainsKey(payload.S)) return null;
            var user = _users.FirstOrDefault(u => u.Id == payload.U);
            return user is { Status: "active" } && user.TokenVersion == payload.V ? user : null;
        }
    }

    public async Task<AuthResult> LoginAsync(string? identifier, string? password, bool remember)
    {
        if (string.IsNullOrWhiteSpace(identifier) || string.IsNullOrEmpty(password))
            return AuthResult.Fail("Vui lòng nhập username/email và mật khẩu.");
        var key = identifier.Trim().ToLowerInvariant();

        await _lock.WaitAsync();
        try
        {
            lock (_memoryLock)
            {
                if (_failures.TryGetValue(key, out var f) && f.LockedUntilUtc > DateTime.UtcNow)
                {
                    var minutes = Math.Ceiling((f.LockedUntilUtc.Value - DateTime.UtcNow).TotalMinutes);
                    return AuthResult.Fail($"Bạn đã nhập sai quá {MaxFailedLogins} lần. Vui lòng thử lại sau {minutes} phút.", 429);
                }
            }

            var user = FindByIdentifier(identifier);
            if (user == null || !PasswordHasher.Verify(password, user.PasswordHash))
            {
                int remaining;
                lock (_memoryLock)
                {
                    var count = (_failures.TryGetValue(key, out var f) && f.LockedUntilUtc == null ? f.Count : 0) + 1;
                    _failures[key] = count >= MaxFailedLogins ? (0, DateTime.UtcNow + LockoutTime) : (count, null);
                    remaining = MaxFailedLogins - count;
                }
                return AuthResult.Fail(remaining > 0
                    ? $"Tên đăng nhập hoặc mật khẩu không đúng. Còn {remaining} lần thử."
                    : $"Bạn đã nhập sai quá {MaxFailedLogins} lần. Tài khoản tạm khóa đăng nhập {LockoutTime.TotalMinutes} phút.", 401);
            }
            if (user.Status != "active") return AuthResult.Fail("Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.", 403);

            lock (_memoryLock) _failures.Remove(key);
            var (token, expiresAt) = IssueToken(user, remember);
            user.LastLoginAt = VnTime.Stamp(VnTime.Now);
            await SaveUsersAsync();
            return AuthResult.Success(new { token, expiresAt, user = ToPublic(user) });
        }
        finally { _lock.Release(); }
    }

    public async Task LogoutAsync(string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return;
        await _lock.WaitAsync();
        try
        {
            if (_tokens.Validate(token) is { } payload)
            {
                lock (_memoryLock) _revoked[payload.S] = DateTimeOffset.FromUnixTimeSeconds(payload.E).UtcDateTime;
                await SaveRevokedAsync();
            }
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> LogoutOthersAsync(UserAccount me, string? token)
    {
        await _lock.WaitAsync();
        try
        {
            RevokeSessions(me);
            await SaveUsersAsync();
            var (newToken, expiresAt) = IssueToken(me, _tokens.Validate(token)?.R ?? false);
            return AuthResult.Success(new { message = "Đã đăng xuất tài khoản khỏi các thiết bị khác.", token = newToken, expiresAt });
        }
        finally { _lock.Release(); }
    }

    /// <summary>Đăng xuất mọi thiết bị của tài khoản (đổi mật khẩu, bị khóa, đổi vai trò...): mọi token đã cấp hết hiệu lực.
    /// Thiết bị đang thao tác (nếu cần giữ) được cấp token mới ngay sau đó.</summary>
    private static void RevokeSessions(UserAccount user) => user.TokenVersion++;

    // ───────────────────────── Hồ sơ cá nhân ─────────────────────────

    public async Task<AuthResult> UpdateProfileAsync(UserAccount me, string? name, string? phone, string? email, string? avatar = null, bool removeAvatar = false)
    {
        name = name?.Trim() ?? me.Name; phone = phone?.Trim() ?? me.Phone; email = (email ?? me.Email).Trim().ToLowerInvariant();
        if (avatar != null && (!avatar.StartsWith("data:image/") || avatar.Length > 400_000))
            return AuthResult.Fail("Ảnh đại diện phải là ảnh JPG/PNG/WebP, dung lượng tối đa khoảng 300KB.");
        await _lock.WaitAsync();
        try
        {
            var error = ValidateProfile(name, email, phone, null, me.Id);
            if (error != null) return AuthResult.Fail(error);
            if (Digits(me.Phone) != Digits(phone)) me.PhoneVerified = false;
            me.Name = name; me.Phone = phone; me.Email = email; me.Initials = InitialsOf(name);
            if (avatar != null) me.Avatar = avatar;
            if (removeAvatar) me.Avatar = null;
            await SaveUsersAsync();
            return AuthResult.Success(new { user = ToPublic(me) });
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> ChangePasswordAsync(UserAccount me, string? current, string? next, string? token)
    {
        if (!PasswordHasher.Verify(current ?? "", me.PasswordHash)) return AuthResult.Fail("Mật khẩu hiện tại không chính xác.");
        var error = PasswordHasher.Validate(next);
        if (error != null) return AuthResult.Fail(error);
        if (current == next) return AuthResult.Fail("Mật khẩu mới phải khác mật khẩu hiện tại.");
        await _lock.WaitAsync();
        try
        {
            me.PasswordHash = PasswordHasher.Hash(next!);
            RevokeSessions(me);
            await SaveUsersAsync();
            var (newToken, expiresAt) = IssueToken(me, _tokens.Validate(token)?.R ?? false);
            return AuthResult.Success(new { message = "Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.", token = newToken, expiresAt });
        }
        finally { _lock.Release(); }
    }

    // ───────────────────────── OTP: đăng ký & khôi phục ─────────────────────────

    private async Task<object> IssueOtpAsync(string id, OtpChallenge c)
    {
        var code = System.Security.Cryptography.RandomNumberGenerator.GetInt32(100000, 1000000).ToString();
        c.CodeHash = PasswordHasher.Sha256(id + ":" + code);
        c.ExpiresAtUtc = DateTime.UtcNow + OtpLifetime;
        c.SentAtUtc = DateTime.UtcNow;
        c.Attempts = 0;
        lock (_memoryLock)
        {
            foreach (var k in _challenges.Where(p => p.Value.ExpiresAtUtc < DateTime.UtcNow).Select(p => p.Key).ToList()) _challenges.Remove(k);
            _challenges[id] = c;
        }
        var emailed = await _otp.SendAsync(c.Email, c.Name, code, c.Purpose);
        return new
        {
            challengeId = id,
            sentTo = MaskEmail(c.Email),
            expiresIn = (int)OtpLifetime.TotalSeconds,
            resendIn = (int)OtpResendDelay.TotalSeconds,
            maxAttempts = OtpMaxAttempts,
            delivery = emailed ? "email" : "demo",
            devOtp = !emailed && _otp.ExposeOtp ? code : null,
        };
    }

    private static string MaskEmail(string email)
    {
        var at = email.IndexOf('@');
        if (at <= 1) return email;
        return email[0] + new string('*', Math.Max(1, at - 2)) + email[at - 1] + email[at..];
    }

    /// <summary>Kiểm tra mã OTP. Trả về challenge nếu đúng.</summary>
    private AuthResult CheckOtp(string? challengeId, string? code, string purpose, out OtpChallenge? challenge)
    {
        challenge = null;
        if (string.IsNullOrEmpty(challengeId)) return AuthResult.Fail("Phiên xác minh không hợp lệ. Vui lòng thực hiện lại.");
        lock (_memoryLock)
        {
            if (!_challenges.TryGetValue(challengeId, out var c) || c.Purpose != purpose)
                return AuthResult.Fail("Phiên xác minh không tồn tại hoặc đã hết hạn. Vui lòng thực hiện lại.", 410);
            if (c.ExpiresAtUtc < DateTime.UtcNow) return AuthResult.Fail("Mã OTP đã hết hạn. Vui lòng gửi lại mã mới.", 410);
            if (c.Attempts >= OtpMaxAttempts) return AuthResult.Fail($"Bạn đã nhập sai quá {OtpMaxAttempts} lần. Vui lòng gửi lại mã mới.", 429);
            if (code == null || !Regex.IsMatch(code, @"^\d{6}$")) return AuthResult.Fail("Vui lòng nhập mã OTP gồm đúng 6 chữ số.");
            if (PasswordHasher.Sha256(challengeId + ":" + code) != c.CodeHash)
            {
                c.Attempts++;
                var left = OtpMaxAttempts - c.Attempts;
                return new AuthResult(false, 400, left > 0 ? $"Mã OTP không chính xác. Bạn còn {left} lần thử." : $"Bạn đã nhập sai quá {OtpMaxAttempts} lần. Vui lòng gửi lại mã mới.", new { attemptsRemaining = left });
            }
            _challenges.Remove(challengeId);
            challenge = c;
            return AuthResult.Success();
        }
    }

    /// <summary>Xác minh số điện thoại (bước 1): tạo OTP. Chưa có nhà cung cấp SMS nên mã gửi qua email hoặc hiện ở chế độ demo.</summary>
    public async Task<AuthResult> BeginPhoneVerifyAsync(UserAccount me, string? phone)
    {
        phone = (phone ?? me.Phone).Trim();
        if (!PhoneRule.IsMatch(phone.Replace(" ", ""))) return AuthResult.Fail("Số điện thoại không đúng định dạng Việt Nam.");
        if (_users.Any(u => u.Id != me.Id && Digits(u.Phone) == Digits(phone))) return AuthResult.Fail("Số điện thoại này đã được tài khoản khác sử dụng.");
        var challenge = new OtpChallenge { Purpose = "phone", Email = me.Email, Name = me.Name, UserId = me.Id, Phone = phone };
        return AuthResult.Success(await IssueOtpAsync(PasswordHasher.NewToken(18), challenge));
    }

    /// <summary>Xác minh số điện thoại (bước 2): đúng mã thì lưu số điện thoại và đánh dấu đã xác minh.</summary>
    public async Task<AuthResult> CompletePhoneVerifyAsync(UserAccount me, string? challengeId, string? code)
    {
        var check = CheckOtp(challengeId, code, "phone", out var c);
        if (!check.Ok) return check;
        if (c!.UserId != me.Id) return AuthResult.Fail("Phiên xác minh không thuộc tài khoản này.", 403);
        await _lock.WaitAsync();
        try
        {
            me.Phone = c.Phone!; me.PhoneVerified = true;
            await SaveUsersAsync();
            return AuthResult.Success(new { message = $"Đã xác minh số điện thoại {c.Phone}.", user = ToPublic(me) });
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> ResendOtpAsync(string? challengeId)
    {
        OtpChallenge? c;
        lock (_memoryLock) _challenges.TryGetValue(challengeId ?? "", out c);
        if (c == null) return AuthResult.Fail("Phiên xác minh không tồn tại hoặc đã hết hạn. Vui lòng thực hiện lại.", 410);
        var wait = c.SentAtUtc + OtpResendDelay - DateTime.UtcNow;
        if (wait > TimeSpan.Zero) return AuthResult.Fail($"Vui lòng chờ {Math.Ceiling(wait.TotalSeconds)} giây trước khi gửi lại mã.", 429);
        return AuthResult.Success(await IssueOtpAsync(challengeId!, c));
    }

    public async Task<AuthResult> BeginRegisterAsync(string? name, string? email, string? phone, string? username, string? password)
    {
        name = name?.Trim() ?? ""; email = email?.Trim().ToLowerInvariant() ?? ""; phone = phone?.Trim() ?? ""; username = username?.Trim() ?? "";
        await _lock.WaitAsync();
        try
        {
            var error = ValidateProfile(name, email, phone, username, null) ?? PasswordHasher.Validate(password);
            if (error != null) return AuthResult.Fail(error);
            var pending = new UserAccount
            {
                Username = username, Name = name, Email = email, Phone = phone, Role = Roles.Customer,
                Initials = InitialsOf(name), PasswordHash = PasswordHasher.Hash(password!),
                Description = "Tài khoản khách hàng PHARMASOFT",
            };
            var challenge = new OtpChallenge { Purpose = "register", Email = email, Name = name, Pending = pending };
            return AuthResult.Success(await IssueOtpAsync(PasswordHasher.NewToken(18), challenge));
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> CompleteRegisterAsync(string? challengeId, string? code)
    {
        var check = CheckOtp(challengeId, code, "register", out var c);
        if (!check.Ok) return check;
        await _lock.WaitAsync();
        try
        {
            var p = c!.Pending!;
            // Có thể ai đó đã đăng ký trùng trong lúc chờ OTP
            var error = ValidateProfile(p.Name, p.Email, p.Phone, p.Username, null);
            if (error != null) return AuthResult.Fail(error, 409);
            p.Id = NextId(Roles.Customer);
            p.CreatedAt = VnTime.Date(VnTime.Now);
            lock (_memoryLock) _users.Add(p);
            await SaveUsersAsync();
            return AuthResult.Success(new { message = "Đăng ký và xác minh tài khoản thành công.", username = p.Username });
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> BeginRecoveryAsync(string? identifier)
    {
        if (string.IsNullOrWhiteSpace(identifier)) return AuthResult.Fail("Vui lòng nhập email hoặc username.");
        var user = FindByIdentifier(identifier);
        if (user == null) return AuthResult.Fail("Không tìm thấy tài khoản phù hợp.", 404);
        if (user.Status != "active") return AuthResult.Fail("Tài khoản đang bị khóa. Không thể đặt lại mật khẩu.", 403);
        var challenge = new OtpChallenge { Purpose = "recover", Email = user.Email, Name = user.Name, UserId = user.Id };
        return AuthResult.Success(await IssueOtpAsync(PasswordHasher.NewToken(18), challenge));
    }

    public AuthResult VerifyRecovery(string? challengeId, string? code)
    {
        var check = CheckOtp(challengeId, code, "recover", out var c);
        if (!check.Ok) return check;
        var token = PasswordHasher.NewToken();
        lock (_memoryLock) _resetTokens[PasswordHasher.Sha256(token)] = (c!.UserId!, DateTime.UtcNow.AddMinutes(10));
        return AuthResult.Success(new { resetToken = token, expiresIn = 600 });
    }

    public async Task<AuthResult> ResetPasswordAsync(string? resetToken, string? password)
    {
        var error = PasswordHasher.Validate(password);
        if (error != null) return AuthResult.Fail(error);
        (string UserId, DateTime ExpiresAtUtc) entry;
        lock (_memoryLock)
        {
            var key = PasswordHasher.Sha256(resetToken ?? "");
            if (!_resetTokens.TryGetValue(key, out entry) || entry.ExpiresAtUtc < DateTime.UtcNow)
                return AuthResult.Fail("Phiên đặt lại mật khẩu đã hết hạn. Vui lòng thực hiện lại.", 410);
            _resetTokens.Remove(key);
        }
        await _lock.WaitAsync();
        try
        {
            var user = _users.FirstOrDefault(u => u.Id == entry.UserId);
            if (user == null) return AuthResult.Fail("Tài khoản không còn tồn tại.", 404);
            user.PasswordHash = PasswordHasher.Hash(password!);
            RevokeSessions(user);
            lock (_memoryLock) _failures.Remove(user.Username.ToLowerInvariant());
            await SaveUsersAsync();
            return AuthResult.Success(new { message = "Mật khẩu đã được cập nhật. Bạn có thể đăng nhập bằng mật khẩu mới." });
        }
        finally { _lock.Release(); }
    }

    /// <summary>Tài khoản mẫu còn dùng mật khẩu mặc định (hiển thị ở màn hình đăng nhập bản demo).</summary>
    public object DemoAccounts()
    {
        lock (_memoryLock)
            return _users
                .Where(u => u.Status == "active" && _seedPasswords.TryGetValue(u.Id, out var pw) && PasswordHasher.Verify(pw, u.PasswordHash))
                .Select(u => new { id = u.Id, username = u.Username, password = _seedPasswords[u.Id], role = u.Role, roleLabel = Roles.LabelOf(u.Role), initials = u.Initials })
                .ToList();
    }

    // ───────────────────────── Quản lý tài khoản (admin / quản lý) ─────────────────────────

    public IReadOnlyList<object> ListUsers()
    {
        lock (_memoryLock) return _users.Select(ToPublic).ToList();
    }

    public async Task<AuthResult> CreateUserAsync(UserAccount actor, string? username, string? name, string? email, string? phone, string? role, string? password)
    {
        role ??= ""; username = username?.Trim() ?? ""; name = name?.Trim() ?? ""; email = email?.Trim().ToLowerInvariant() ?? ""; phone = phone?.Trim() ?? "";
        if (!Roles.IsValid(role)) return AuthResult.Fail("Vai trò không hợp lệ.");
        if (!Permissions.CanManageRole(actor.Role, role)) return AuthResult.Fail("Bạn không có quyền tạo tài khoản với vai trò này.", 403);
        await _lock.WaitAsync();
        try
        {
            var error = ValidateProfile(name, email, phone, username, null) ?? PasswordHasher.Validate(password);
            if (error != null) return AuthResult.Fail(error);
            var user = new UserAccount
            {
                Id = NextId(role), Username = username, Name = name, Email = email, Phone = phone, Role = role,
                Initials = InitialsOf(name), PasswordHash = PasswordHasher.Hash(password!), CreatedAt = VnTime.Date(VnTime.Now),
                Description = Roles.Descriptions[role],
            };
            lock (_memoryLock) _users.Add(user);
            await SaveUsersAsync();
            return AuthResult.Success(new { user = ToPublic(user) });
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> UpdateUserAsync(UserAccount actor, string id, string? name, string? email, string? phone, string? role)
    {
        await _lock.WaitAsync();
        try
        {
            var user = _users.FirstOrDefault(u => u.Id == id);
            if (user == null) return AuthResult.Fail("Không tìm thấy tài khoản.", 404);
            role ??= user.Role;
            if (!Roles.IsValid(role)) return AuthResult.Fail("Vai trò không hợp lệ.");
            if (!Permissions.CanManageRole(actor.Role, user.Role) || !Permissions.CanManageRole(actor.Role, role))
                return AuthResult.Fail("Bạn không có quyền chỉnh sửa tài khoản này.", 403);
            if (user.Id == actor.Id && role != user.Role) return AuthResult.Fail("Không thể tự thay đổi vai trò của chính mình.");
            if (user.Role == Roles.Admin && role != Roles.Admin && _users.Count(u => u.Role == Roles.Admin && u.Status == "active") <= 1)
                return AuthResult.Fail("Hệ thống cần ít nhất một quản trị viên đang hoạt động.");
            name = name?.Trim() ?? user.Name; email = (email ?? user.Email).Trim().ToLowerInvariant(); phone = phone?.Trim() ?? user.Phone;
            var error = ValidateProfile(name, email, phone, null, user.Id);
            if (error != null) return AuthResult.Fail(error);
            var roleChanged = user.Role != role;
            user.Name = name; user.Email = email; user.Phone = phone; user.Initials = InitialsOf(name);
            if (roleChanged) { user.Role = role; user.Description = Roles.Descriptions[role]; RevokeSessions(user); }
            await SaveUsersAsync();
            return AuthResult.Success(new { user = ToPublic(user) });
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> SetStatusAsync(UserAccount actor, string id, string? status)
    {
        if (status is not ("active" or "locked")) return AuthResult.Fail("Trạng thái không hợp lệ.");
        await _lock.WaitAsync();
        try
        {
            var user = _users.FirstOrDefault(u => u.Id == id);
            if (user == null) return AuthResult.Fail("Không tìm thấy tài khoản.", 404);
            if (!Permissions.CanManageRole(actor.Role, user.Role)) return AuthResult.Fail("Bạn không có quyền thay đổi tài khoản này.", 403);
            if (user.Id == actor.Id) return AuthResult.Fail("Không thể tự khóa tài khoản của chính mình.");
            if (status == "locked" && user.Role == Roles.Admin && _users.Count(u => u.Role == Roles.Admin && u.Status == "active") <= 1)
                return AuthResult.Fail("Hệ thống cần ít nhất một quản trị viên đang hoạt động.");
            user.Status = status;
            if (status == "locked") RevokeSessions(user);
            await SaveUsersAsync();
            return AuthResult.Success(new { user = ToPublic(user) });
        }
        finally { _lock.Release(); }
    }

    public async Task<AuthResult> AdminResetPasswordAsync(UserAccount actor, string id, string? password)
    {
        var error = PasswordHasher.Validate(password);
        if (error != null) return AuthResult.Fail(error);
        await _lock.WaitAsync();
        try
        {
            var user = _users.FirstOrDefault(u => u.Id == id);
            if (user == null) return AuthResult.Fail("Không tìm thấy tài khoản.", 404);
            if (!Permissions.CanManageRole(actor.Role, user.Role)) return AuthResult.Fail("Bạn không có quyền đặt lại mật khẩu tài khoản này.", 403);
            user.PasswordHash = PasswordHasher.Hash(password!);
            RevokeSessions(user);
            lock (_memoryLock) _failures.Remove(user.Username.ToLowerInvariant());
            await SaveUsersAsync();
            return AuthResult.Success(new { message = $"Đã đặt lại mật khẩu cho {user.Username}." });
        }
        finally { _lock.Release(); }
    }
}
