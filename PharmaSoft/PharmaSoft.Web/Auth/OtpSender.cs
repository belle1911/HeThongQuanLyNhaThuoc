using System.Net;
using System.Net.Mail;

namespace PharmaSoft.Web.Auth;

/// <summary>
/// Gửi mã OTP qua email nếu đã cấu hình SMTP (mục "Smtp" trong appsettings).
/// Chưa cấu hình SMTP thì chạy chế độ demo: API trả mã OTP về để giao diện hiển thị (Auth:ExposeOtp).
/// </summary>
public class OtpSender
{
    private readonly IConfiguration _config;
    private readonly ILogger<OtpSender> _log;

    public OtpSender(IConfiguration config, ILogger<OtpSender> log) { _config = config; _log = log; }

    public bool SmtpConfigured => !string.IsNullOrWhiteSpace(_config["Smtp:Host"]);

    /// <summary>Có trả mã OTP về giao diện hay không (chỉ dùng khi chưa có SMTP).</summary>
    public bool ExposeOtp => !SmtpConfigured && _config.GetValue("Auth:ExposeOtp", true);

    public async Task<bool> SendAsync(string email, string name, string code, string purpose)
    {
        if (!SmtpConfigured) return false;
        try
        {
            using var client = new SmtpClient(_config["Smtp:Host"], _config.GetValue("Smtp:Port", 587))
            {
                EnableSsl = _config.GetValue("Smtp:EnableSsl", true),
                Credentials = new NetworkCredential(_config["Smtp:User"], _config["Smtp:Password"]),
            };
            var from = _config["Smtp:From"] ?? _config["Smtp:User"] ?? "no-reply@pharmasoft.vn";
            var subject = purpose == "register" ? "PHARMASOFT - Mã xác minh đăng ký" : "PHARMASOFT - Mã khôi phục mật khẩu";
            var body = $"Xin chào {name},\n\nMã OTP của bạn là: {code}\nMã có hiệu lực trong 5 phút. Không chia sẻ mã này cho bất kỳ ai.\n\nPHARMASOFT";
            await client.SendMailAsync(new MailMessage(from, email, subject, body));
            return true;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Không gửi được email OTP tới {Email}", email);
            return false;
        }
    }
}
